# CCP CRM — Мастер-план производительности и плавности

> **Статус:** В реализации — **Спринт 1 (`P0-0`…`P0-4`), Спринт 2 (`P0-5`, `P0-6`, `P3-1`, миграции `108–110`), Спринт 3 (`P1-1`…`P1-5`), Спринт 4 (`P2-1`, `P2-4`, `P2-5`) и Спринт 5 (`P2-2`, `P2-3`) завершены** *(миграции `108–110` готовы к применению в Supabase SQL Editor)*; далее Спринт 6 (`P3-2`, `P3-3`, `P3-4`, миграция `111`)  
> **Охват:** Вся CRM — Frontend (`React 19.3 / Vite 8 / TS / Tailwind 4`), Supabase Migrations (`108–111`), Edge Function (`send-push-notification`), Google Apps Script (`Code.gs`)  
> **Предпосылка:** Полный цикл QOL-улучшений (`docs/QOL_PLAN.md`, Спринты 1–6, миграции `103–107`, `Code.gs v2.6`) завершён.  
> **Ключевые решения и ограничения из интервью (`/grill-me`):**
> - **Масштаб и железо:** Активный рост базы (ориентир — **5–10+ тыс.** студентов/записей в горизонте года), основная работа на обычных рабочих ноутбуках + периодически с телефонов. Все оптимизации проектируем с запасом под масштаб и нетоповое железо.
> - **Политика `<Activity>` (`KEPT_PAGES`):** Умный гибрид — 5 основных рабочих вкладок (`dashboard`, `enrollments`, `students`, `outcomes`, `todos`) остаются в `<Activity>` всегда; тяжёлые инструменты (`analytics`, `documents`, `pdf-forms`, `cheque-reqs`, `settings`) держатся по **LRU (1–2 последние)** с освобождением тяжёлых canvas/DOM-превью при скрытии и сохранением черновиков.
> - **Виртуализация длинных таблиц:** Виртуализируем все длинные списки через `@tanstack/react-virtual` (`OutcomesList`, `OutreachLists`, `ViewerCourseRoster`, `StudentList` в all-режиме, `Todos/Done` + тюнинг `StatusColumn` на порог 24 и `overscan: 4`); команда использует встроенный поиск (`/`) и `Cmd+K`, поэтому 60 fps приоритетнее браузерного `Ctrl+F`.
> - **Визуал vs GPU («быстро и дорого»):** Убираем всё, что реально создаёт фризы (`box-shadow`/`width`-анимации, 200ms `width`-переход сайдбара, `backdrop-blur` на модалках и ≥90%-непрозрачных слоях, `auto-animate` на > 30 строках и в скрытых `<Activity>`), но **сохраняем** лёгкий frosted-эффект на едином верхнем хедере десктопа и чистые GPU-переходы (`transform`/`opacity`) вкладок (`<ViewTransition>`) и модалок.
> - **Загрузка истории `enrollments`:** Продолжаем загружать **все** записи (чтобы на Доске были бейджи прошлых курсов и не было задержек в `Completed`/`Analytics`), но **поэтапно частями без конкуренции с первым экраном**: Фаза 1 — активные статусы (`requested`, `invited`, `confirmed` — 100% точный порядок очереди по времени регистрации и приоритету) + последние 30 дней; Фаза 2 — сразу *после* Фазы 1 догружаем остальную историю контролируемыми чанками по точному `count` (без пустых хвостовых запросов и без ложной двойной перекачки при параллельном `INSERT`).
> - **Серверный охват и Realtime:** Внедряем полный стек (`Frontend` + миграции `108–111` + `send-push-notification` + `Code.gs`); снимаем 8 редко меняемых таблиц шаблонов с постоянной глобальной подписки Realtime (обновляем по мутации / при визите вкладки), схлопываем 4 корневых WS-канала в 1 и отключаем 10s/60s/5m поллинг при живом WebSocket (оставляя fallback при обрыве).
> - **Контроль метрик:** Количественная матрица «До / После и ожидаемый выигрыш» ведётся в этом файле + в Спринте 1 (`P0-0`) добавляем лёгкий встроенный инструментарий без новых npm-зависимостей (`?perf=1` на `PerformanceObserver`, Vitest-микробенчмарки горячих функций и отчёт размеров чанков после `vite build`).

---

## Метрики, базовый срез и ожидаемый выигрыш

> Цифры в столбце **«Базовый срез (сейчас)»** получены прямым статическим анализом кодовой базы (и расчётом сложности для масштаба 1–10 тыс. записей); значения в **«После оптимизации»** фиксируются реальными замерами `P0-0` после каждого спринта.

### 1. Сеть, старт, Realtime и нагрузка на Supabase

| Метрика | Базовый срез (сейчас) | После оптимизации (цель) | Ожидаемый выигрыш |
| :--- | :--- | :--- | :--- |
| **HTTP-запросы на холодном старте админки** | 12–15+ запросов (включая полную выгрузку `admin_todos`, 3× `invite_dates`, конкурентный `historyRead` и 4× `dashboard_stats`) | **5–6 лёгких запросов** до первого интерактивного экрана (история `enrollments` идёт чанками *после* Фазы 1) | **−55…65% запросов** на критическом пути, первый экран готов заметно быстрее |
| **Запросы при переключении `<Activity>`-вкладок** | До **9 запросов** на Dashboard и **4+** на Board (31 короткий `staleTime: 0–60s` поверх Realtime) | **0 запросов** при живом Realtime | **−100% лишних сетевых рывков** при работе между вкладками |
| **WebSocket-каналы и глобальные подписки** | **4–5 отдельных WS-каналов**, **22 таблицы** в `global_sync`, **2** таймера `setupSleepAndWakeListener` (48 тиков/мин) | **1 WS-канал** (`global_sync`), **14 живых таблиц**, **1** wake-детектор | **−75% WS-каналов**, −36% WAL-подписок, 0 двойных реконнектов |
| **Фоновый трафик на `Outcomes` / `Outreach` в покое** | **360 запросов/час** (`useCallClaims` каждые 10 с) + тройная инвалидация при каждом локе | **0 запросов/час** при живом WS (fallback только при обрыве), 1 обновление на лок | **−100% холостого поллинга** |
| **Ввод 2 букв в `Cmd+K` (`CommandPalette`)** | Скачивание **всей `cheque_requisitions` (`select('*')` + JSONB)** через `fetchAllPages` | 1 лёгкий RPC `get_cheque_suppliers_summary()` (кэш 5 мин, < 5 KB) | **−95…99% трафика** на поиске в `Cmd+K` |
| **Повторный ретрай 4xx ошибок PostgREST** | **3× попытки** (~3 с задержки) из-за проверки отсутствующего `error.status` | **1 попытка** (мгновенный отказ по `PostgrestError.code`) | **−3 с** на любой 4xx-ошибке |

### 2. Бандл и загрузка JS

| Метрика | Базовый срез (сейчас) | После оптимизации (цель) | Ожидаемый выигрыш |
| :--- | :--- | :--- | :--- |
| **Случайные статические утечки исходников в `App` / экраны** | **133.7 KB** TS-кода (`documentUtils`/`documentRender`/`excelExport`) в корне `App` + **246.4 KB** (`StudentDetail`/`EnrollmentModal`/`MergeModal`/`documentPdf`) в `StudentList`/`Board`/`Analytics` + **~300+ KB** TipTap в `CourseList`/`Settings` | **0 KB** утечек — строго ленивая подгрузка по клику/вкладке | **−30…45% веса** начальной загрузки `App` и основных рабочих вкладок |
| **Стабильные vendor-чанки (`vite.config.ts`)** | `pdfjs-dist`, `pdf-lib`, `docx-preview`, `tesseract.js` не выделены в отдельные `chunkGroups` | Изолированные долгоживущие чанки с `immutable`-кэшем | **~2–4 MB** библиотек не перекачиваются после обычного деплоя фич |
| **Блокирующие скрипты и шрифты на публичных `/c/:token`, `/status`** | 2 блокирующих `<script>` в `<head>` + загрузка `JetBrains Mono` | 1 объединённый мини-скрипт, только `Inter Variable` | **−1 RTT** на холодном FCP, легче мобильная загрузка |

### 3. Плавность UI, рендеринг, DOM и память (масштаб 1k → 10k записей)

| Метрика | Базовый срез (сейчас) | После оптимизации (цель) | Ожидаемый выигрыш |
| :--- | :--- | :--- | :--- |
| **Рендеры на Доске при Drag & Drop / чекбоксе / открытии `Cmd+K`** | **100% промах `React.memo(StatusColumn)`** (все 4 колонки + все карточки) + пересоздание 2× `ResizeObserver` + reflow в `ChipScroller` на каждый рендер | Перерисовываются **только** затронутые 1–2 карточки/колонка; **0 ре-рендеров** Доски от `Cmd+K`/сайдбара | **−90…98% React-работы** на Доске, стабильные **60 fps** при DnD |
| **Сложность `normalizeCorkAddress` (Analytics / `DrillDownModal`)** | **407 `new RegExp()`** на каждый вызов (**407 000** компиляций на 1 000 адресов + 4-уровневый 2D Levenshtein на каждую клавишу поиска!) | Предкомпилированные паттерны + LRU `Map` (O(1)) + 1D banded Levenshtein | **100×–1 000× ускорение** (сотни мс → **< 1–3 ms** на всю когорту) |
| **DOM-узлы на `Students` / `Outcomes` / `Outreach` / `ViewerRoster`** | 2× DOM в `StudentList`; **~18 000 узлов** при 660 выпускниках (и ~50 000+ при 2k); без виртуализации | 1 активный layout (`useIsSmallScreen`) + **~25–35 строк** в DOM (виртуализация) | **−50% DOM** на Students, **−90…95% DOM** и **O(1) память** на длинных таблицах |
| **Ввод в поиск (`Todos`, `Students`, `Outcomes`, `Cmd+K`, `Roster`)** | Полный синхронный ре-рендер всей таблицы на каждый символ; в `Todos` — `sessionStorage.setItem` на клавишу; в `Cmd+K` — `O(N²)` на движение мыши | **INP < 50 ms** (изоляция инпута / `useDeferredValue`, `O(N)` в `Cmd+K`, 0 `sessionStorage` на символ) | Полное исчезновение «залипания» клавиатуры даже на слабых ноутбуках |
| **CSS/GPU-нагрузка на композитор** | **208** `transition-all` (с `width`/`height`/`box-shadow`/`filter`), **26** `backdrop-blur` (включая 95%-слои и модалки), 200ms `width`-reflow сайдбара | Композитные `transform`/`opacity` переходы, единый frosted-хедер, мгновенный snap сайдбара | Ровные **60 fps** на интегрированных GPU и телефонах |
| **RAM в долгой сессии (8 часов работы)** | 10 вечно смонтированных `<Activity>` + утечка **15–20 MB GPU** на каждую PDF-страницу + вечный скрытый `<iframe>` | 5 основных `<Activity>` + 1–2 LRU-инструмента + очистка GPU-canvas (`width = height = 0`) + `IntersectionObserver` | **−60…80% пикового RAM/GPU**, отсутствие деградации к концу дня |

### 4. Тяжёлые движки (Word / PDF / OCR)

| Метрика | Базовый срез (сейчас) | После оптимизации (цель) | Ожидаемый выигрыш |
| :--- | :--- | :--- | :--- |
| **Открытие/переключение превью Word (`DocxLivePreview`, `InvoicePreview`)** | Жёсткий **`setTimeout(500)`** + O(N) interleaved `getComputedStyle`/`setProperty` + перезапуск при клике по чужому чекбоксу | Без искусственного `500ms` сна, 2-pass DOM, 0 лишних перезапусков | **−500…800 ms** на каждом переключении участника/шаблона |
| **Пакетная генерация 50 PDF Forms** | 100% на **main thread** (фриз UI), повторный парсинг PDF + Arimo TTF на каждую строку; в фоновой вкладке `setTimeout(0)` троттлится до **≥ 50 с** | Выделенный **Web Worker** (0 фризов UI, кэш шрифта, без троттлинга в фоне) | **0 ms блокировки UI**, **3×–10× быстрее** в фоновой вкладке |
| **OCR пачки из 5 сканов / поворот 90° (`ChequeRequisitions`)** | Новый WASM + `eng.traineddata.gz` (~10–15 MB) на каждый файл/поворот + 6.3M px `evenLighting` на main thread + буферизация всех 3000px страниц (~300 MB на 12 стр.) | Тёплый кэш Tesseract-воркера (idle TTL 60–90 с) + Worker для `evenLighting` + стриминг по 1 странице | **−2…5 с** на каждом повторном скане/повороте, **−90% пика RAM** на многостраничных PDF |
| **Конвертация архива `.docx → PDF` (`documentPdf.ts`)** | Синхронный `DEFLATE` поверх готовых JPEG PDF на main thread | `STORE`-ZIP + yield между файлами | **−70…90% времени** финальной сборки архива без зависания вкладки |

### 5. Supabase (PostgreSQL / RLS / Edge Function) и Google Apps Script

| Метрика | Базовый срез (сейчас) | После оптимизации (цель) | Ожидаемый выигрыш |
| :--- | :--- | :--- | :--- |
| **`change_enrollment_status` (перетаскивание / массовый статус)** | **2× Full Seq Scan** всей `enrollments` из-за `OR EXISTS` + per-row `session_last_day()` | **Index Scan** через `UNION` + 1 `LEFT JOIN invite_dates` | **5×–30× быстрее** на 5–10k записей (**< 10–15 ms**) |
| **`outreach_contacts` (список 1 000 контактов)** | **3 000** вызовов `SECURITY DEFINER` + Full Seq Scan (пропавший индекс `list_id`) + 1 000 bare RLS-проверок | **1 set-based RPC** `get_outreach_contacts` + индекс `(list_id, created_at DESC, id)` + InitPlan RLS | **10×–40× быстрее** (сотни мс → **< 15–30 ms**) |
| **Поиск по `students` (`get_admin_students_page`, `get_viewer_students_directory`)** | **0 `pg_trgm`-индексов**, Seq Scan + 2× `regexp_replace`/строку + generic-plan `CASE ORDER BY` + глобальный `ROW_NUMBER()` до `LIMIT` | `GIN (search_text gin_trgm_ops)` + динамический SQL + пагинация до агрегации | **10×–50× быстрее** на 5–10k студентов (**< 10–25 ms**) |
| **RLS на 13 таблицах + `storage.objects`** | Неинлайнируемые `is_app_admin()` / `can_manage_*()` на **каждую строку** + дубли `SELECT`-политик | InitPlan `(SELECT ...)` 1 раз на запрос, без дублей | **−30…70% CPU БД** на чтениях и Realtime WAL-авторизации |
| **`get_viewer_upcoming_courses` и `get_course_enrollment_counts`** | 3× скан `enrollments` + `O(даты × история)` джойн; `COUNT(e.id)` с heap fetch | 1 проход с предфильтром; `COUNT(*)` Index-Only Scan | **5×–20× быстрее** на росте истории |
| **Edge Function `send-push-notification`** | `3 + M` сетевых хопов (N+1 `auth.admin.getUserById`) + пересоздание клиента/VAPID + N+1 `DELETE` | **1 RPC** `claim_enrollment_confirmation_push` + module-scope клиент + 1 batch `DELETE` + `timeout: 5000` | **−60…80% задержки пуша**, 0 риска rate-limit Auth API и эхо-петли Realtime |
| **Google Apps Script `Code.gs` (`syncFromSupabase` / `CRM Mirror`)** | **30–60 с** часовой лок (блокирует `onFormSubmit`), **25 колонок ≈ 88+ Sheets API RPC**, 100% перезапись даже при 0 изменений, N+1 `PATCH` (50 шт./батч) | **< 300 ms** на пустом часе (watermark), **~2–5 с** (2–3 Sheets API RPC) при изменениях, раздельные локи, 1 `bulk_patch_students` RPC на 150 строк | **−95% времени** в пустые часы, **6×–15× быстрее** обновление Mirror, **0 блокировок** заявок с Google Form |

### Фактические замеры по спринтам (Журнал `P0-0`)

| Показатель (`perfBenchmarks` / `build:report`) | Baseline (до Спринта 1) | После Спринта 1 (`P0-0`…`P0-4`) | После Спринта 2 (`P0-5`, `P0-6`, `P3-1` · Миграции `108–110`) | После Спринта 3 (`P1-1`…`P1-5`) | После Спринта 4 (`P2-1`, `P2-4`, `P2-5`) | После Спринта 5 (`P2-2`, `P2-3`) | Факт |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`normalizeCorkAddress` (2 000 вызовов)** | **918.0 ms** | **43.5 ms** cold / **3.93 ms** warm LRU | **43.5 ms** cold / **3.93 ms** warm LRU | **44.1 ms** cold / **2.83 ms** warm LRU | **44.1 ms** cold / **2.83 ms** warm LRU | Без изменений | **~21×** быстрее на холодную, **233×–324×** на тёплом кэше |
| **`levenshteinDistance` (10 000 пар)** | **25.9 ms** | **16.2 ms** (1D `Int32Array` + early-exit `maxDistance`) | **16.2 ms** | **16.2–23.8 ms** (1D `Int32Array`, 0 аллокаций 2D-матриц) | Без изменений | Без изменений | Без аллокаций 2D-матриц + early-exit |
| **`sortColumn` (3 000 × 2) / `sortOutcomeRows` (2 500 × 2) / `Todos` (3 000)** | 88.9 ms / 93.1 ms / 33.5 ms | 88.9 ms / 93.1 ms / 33.5 ms | 88.9 ms / 93.1 ms / 33.5 ms | **24.7 ms** / **13.2 ms** / **20.3 ms** (Schwartzian + `COLLATOR` + предпарсинг поиска) | Без изменений | Без изменений | **3.6×** (`sortColumn`), **7.1×** (`sortOutcomeRows`), **1.7×** (`Todos`) быстрее |
| **Архитектура `App`, `<Activity>` и глобальные модалки (`P1-1`)** | Монолит `App.tsx` (1 283 L), 10 вечных `<Activity>`, 2× хедера (`2× NotificationBell`), модалки не размонтируются | — | — | `App.tsx` ~593 L + `AppShellChrome` + `GlobalModalsHost` + `appShellStore`; 5 core + **LRU-2** тяжёлых вкладок; 1× хедер; `useDialogMount` размонтирует через `320 ms` | + ленивый `BulkEmailModalHost` (0 загрузки до клика) | Без изменений | **0 ре-рендеров** активной страницы при открытии `Cmd+K`/модалок и сворачивании сайдбара |
| **Виртуализация, Single-Branch DOM и CSS/GPU (`P1-2`…`P1-4`)** | 2× Mobile+Desktop DOM в 5 экранах; нет виртуализации на `Students`/`Outcomes`/`Outreach`/`Roster`/`Todos`; `StatusColumn` threshold 48 + `.cv-auto-card`; `transition-all` с `box-shadow`/`width`; 26 `backdrop-blur` | — | — | Single-branch (`useIsSmallScreen`/`useIsPhone`); `@tanstack/react-virtual` (`usePageVirtualizer` + `safeMeasureElement` под `<Activity>`) на 5 таблицах + `StatusColumn` (threshold **24**, `overscan: 4`); `0 sessionStorage.setItem` на клавишу в `Todos`; `O(N)` `CommandPalette`; GPU-only transitions + frosted desktop header; root `TooltipProvider`; `OverlayCardPreview` + `boardCollisionDetection`; `TabVisibilityContext` паузит `auto-animate` и `useNowMinute` | Без изменений | Без изменений | **−50% DOM** на single-branch экранах, **−90%+ DOM** на длинных таблицах, 0 FLIP-рывков `<Activity>`, 0 перемонтирований `Tooltip` |
| **Корневые WS-каналы и таблицы Realtime** | **4** канала (`global_sync`, `system_health`, `confirmation_notifier`, `todo_realtime_notifier`), **22** таблицы, **2** wake-таймера | 4 канала, 21 таблица, 2 wake-таймера | **1** корневой канал (`global_sync` + `realtimeBus`), **13** глобальных таблиц (+1 локальная `outcome_call_claims` = **14**), **1** wake-таймер (`20s`/`5s`) | Без изменений (**1** WS-канал, **14** таблиц, **1** wake-таймер) | Без изменений + `useGlobalRealtimeSync` инвалидирует единый `['invite_dates']` | Без изменений | **−75% WS-каналов**, **−36% WAL-подписок**, 0 холостого поллинга при живом WS |
| **Короткие `staleTime: 0–60s` и дублирующиеся/фоновые запросы (`P0-5`, `P2-4`, `P2-5`)** | **25+** переопределений; 3× `invite_dates`; `fetchOptedOutEmails` по сети; конкурентный `historyRead` + пустые хвостовые страницы; eager-запросы вкладок `SettingsPage`; фоновые поллинги в скрытых вкладках | 25+ переопределений | **0** коротких `staleTime`; `org_settings` в React Query; 4 лёгких RPC | Без изменений | **3→1** `invite_dates` (`inviteDatesCache.ts`); общий `['course_enrollment_counts']`; **0-RTT** `fetchOptedOutEmails` из кэша; оптимистичный UX + откат на 8 группах мутаций + батчевый `useBulkUpdateTodos`; 2-фазная загрузка `useEnrollments` без конкуренции (`concurrency: 2` + exact `count` + per-partition check); узкий `fetchCourses` (on-demand `email_templates`); отложенные бейджи `SettingsPage` (**3→0** на General); `visibilityState`-гарды в `ConfirmationPage`/`UpdateNotice` и стабильный интервал в `LoginPage` | Без изменений | **0 пустых хвостовых страниц**, 0 ложных перекачек при `+1 INSERT`, мгновенный оптимистичный UX и 0 фонового трафика в скрытых вкладках |
| **Тяжёлые движки Word / PDF / OCR и редакторы (`P2-2`, `P2-3`)** | 500ms `setTimeout` на превью Word; interleaved `getComputedStyle`/`getBoundingClientRect`; утечка 15–20 MB GPU/стр. в `PdfPage` и `CertificatePreview`; `pdf-lib` + 6.3M px `evenLighting` на main thread; холодный Tesseract на каждый скан; 300 MB буфер 12 стр.; `DEFLATE` ZIP в `documentPdf`; двойной `getOperatorList` в `pdfToDocx`; ре-рендер на каждый пиксель в `TemplateEditor` | — | — | — | — | `waitForDocxLayout` (0 ms сна) + 2-pass `lineHeights`/`placeAnchors` + `docxForPreview.documentXml` + Blob SVG + 10s idle iframe teardown; `PdfPage` `IntersectionObserver` (`600px`) + offscreen swap (0 вспышек) + `width=height=0` / `page.cleanup()`; `TemplateEditor` rAF `translate3d` drag (0 ре-рендеров); инкрементальный `TagHighlight` + `inTable`-gate в `EmailEditor`; **2 новых ES Web Worker'а** (`pdfWorker` 8.6 kB + `ocrPreprocessWorker` 1.5 kB) + кэш `supportedChars` + `yieldToMain`; тёплый кэш Tesseract (`75s` idle / `pagehide`) + стриминг `readScannedPdf` (1 стр. в RAM) + 1× `pageAngle`; `STORE`-ZIP в `documentPdf`; 1-pass `pdfToDocx` + очистка canvas; `downloadBlob` | **−500…800 ms** на превью Word, **0 ms** блокировки UI в `pdf-lib`/OCR-предобработке, **−90% пика RAM** на сканах и PDF, **60 fps** drag в `TemplateEditor` |
| **SQL-миграции и схема (`supabase/`)** | — | — | `108` (RLS InitPlan), `109` (индексы + `pg_trgm`), `110` (10 переписанных + 4 новых RPC) + `schema.sql` | Без изменений (миграции `108–110`) | Без изменений (миграции `108–110`) | Без изменений (миграции `108–110`) | Готово к применению в Supabase SQL Editor (идемпотентно) |
| **Route closures (`npm run build:report --strict`, gzip)** | `index` 186.5 kB · `App` 311.0 kB · `Board` 447.2 kB · `CourseList` 603.0 kB · `Settings` 631.5 kB · `PdfForms` 406.2 kB | `index` 186.6 kB · `App` 311.6 kB · `perfTelemetry` 1.0 kB | `index` 186.7 kB · `App` 313.0 kB · `realtimeBus` 0.36 kB (vite build `5.52s`) | `index` 187.0 kB · `App` 316.3 kB · `Board` 454.6 kB · `CourseList` 608.4 kB · `Settings` 637.1 kB · `PdfForms` 411.6 kB (6 утечек) | **`0 tracked leaks`** (`--strict` PASS): `App` **300.1 kB** (−16.2) · `Board` **397.8 kB** (−56.8) · `StudentList` **329.1 kB** (−48.1) · `Analytics` **449.4 kB** (−49.0) · `CourseList` **308.0 kB** (**−49.4%**) · `Settings` **335.8 kB** (**−47.3%**) · `PdfForms` **318.9 kB** (`own` **51.5 → 6.7 kB**, **−87%**) · `pdfjs`/`pdf-lib`/`docx-preview`/`ocr` в отдельных чанках · `JetBrains Mono` в `App.css` · 1 `/boot.js` | **`0 tracked leaks`** (`--strict` PASS): `App` **300.1 kB** · `PdfForms` **318.9 kB** (`own` **6.7 kB**) · `ChequeRequisitions` **391.0 kB** · `DocumentGenerator` **392.6 kB** · +2 воркера (`pdfWorker` **8.6 kB**, `ocrPreprocessWorker` **1.5 kB**; vite build `6.79s`) | **0 утечек**, воркеры собраны изолированно без утяжеления маршрутов |
| **Проверка качества (`frontend/`)** | — | `tsc` ✓ · `eslint` ✓ · Vitest 175/176 (1 657/1 658) | `tsc` ✓ · `eslint --max-warnings 0` ✓ · Vitest **176/177** (**1 671/1 672**) | `tsc` ✓ · `eslint --max-warnings 0` ✓ · Vitest **179/180** (**1 682/1 683**) | `tsc` ✓ · `eslint --max-warnings 0` ✓ · `build:report --strict` ✓ · Vitest **180/181** (**1 689/1 690**) | `tsc` ✓ · `eslint --max-warnings 0` ✓ · `build:report --strict` ✓ · Vitest **180/181** файлов (**1 693/1 694** тестов; единственный фейл — предсуществующий воскресный date-флейк `ViewerHome.test.tsx:153`) | +4 новых регрессионных теста Спринта 5 (`docxPreview`, `EmailEditor`, `ocr`, `fill`) |

---

## Содержание

1. [Уже реализованный базис производительности (не дублировать)](#1-уже-реализованный-базис-производительности-не-дублировать)
2. [Карта новых миграций Supabase (108–111)](#2-карта-новых-миграций-supabase-108111)
3. [Фаза P0 — Измерения, критичные тормоза, ре-рендер штормы и SQL-регрессии](#3-фаза-p0--измерения-критичные-тормоза-ре-рендер-штормы-и-sql-регрессии)
4. [Фаза P1 — Плавность интерфейса (60 fps), виртуализация и отклик ввода](#4-фаза-p1--плавность-интерфейса-60-fps-виртуализация-и-отклик-ввода)
5. [Фаза P2 — Скорость загрузки, бандл, тяжёлые движки (PDF / Word / OCR) и оптимистичный UX](#5-фаза-p2--скорость-загрузки-бандл-тяжёлые-движки-pdf--word--ocr-и-оптимистичный-ux)
6. [Фаза P3 — Глубокая оптимизация БД, триггеров, Edge Function и Google Apps Script](#6-фаза-p3--глубокая-оптимизация-бд-триггеров-edge-function-и-google-apps-script)
7. [Рекомендуемый порядок спринтов, методика замеров и верификация](#7-рекомендуемый-порядок-спринтов-методика-замеров-и-верификация)

---

## 1. Уже реализованный базис производительности (не дублировать)

В кодовой базе уже заложен сильный инженерный фундамент, который нужно **сохранить и развивать**, а не переписывать с нуля:

- **Кэш и сеть:** глобальный `staleTime: 5m` / `gcTime: 30m` / `refetchOnWindowFocus: false` (`src/main.tsx:28-42`), дельта-патчинг записей без полной перезагрузки (`src/lib/enrollmentCache.ts`), структурный шеринг строк `shareRowsById`, коалесинг Realtime-событий (250 ms / 1 s), дедупликация сессий (`src/lib/authIdentity.ts`), `<link rel="preconnect">` к Supabase (`frontend/index.html:13`).
- **Рендеринг и UI:** singleton `matchMedia` стор без лишних `resize`-подписок (`src/hooks/useScreenSize.ts`), мемоизированный `AuthContext` (`src/contexts/AuthContext.tsx:149`), изолированный 30-секундный таймер заголовка `DashboardHeading` (`src/components/Dashboard.tsx:73-95`), заморозка закрывающихся модалок `<Freeze>` (`src/components/ui/Freeze.tsx`), отключение `backdrop-blur` на touch-устройствах (`src/index.css:352-359`), лексикографическая сортировка ISO-дат в очередях (`src/lib/queuePositions.ts:44`), бакетирование дубликатов по телефону/DOB (`src/lib/duplicates.ts:141-182`).
- **Документы и сборка:** пакетная генерация `.docx` в ES Module Web Worker с zero-copy передачей `ArrayBuffer` и `scheduler.yield()` (`src/lib/documentWorker.ts`, `src/lib/documentRender.ts`), нативный векторный рендер чеков `pdf-lib` с кэшем шрифта Arimo и ленивым `@pdf-lib/fontkit` (`src/lib/chequeReq/pdf.ts`), корректное освобождение `PDFDocumentProxy` / Blob URL в `closeInvoice` (`src/components/ChequeRequisitions/useOpenInvoice.ts:450-453`), динамический импорт `write-excel-file` (`src/lib/excelExport.ts`), базовое разбиение vendor-чанков в `frontend/vite.config.ts`.
- **БД:** `idx_enrollments_queue_requested`, `idx_students_email_normalized`, `idx_enrollments_completion_pending`, InitPlan-политики для базовых таблиц из миграции `83` и `audit_log`/`org_settings` из `100`/`103`.

---

## 2. Карта новых миграций Supabase (108–111)

Все миграции должны быть идемпотентными, безопасными при повторном запуске, с корректными правами (`REVOKE ALL ... FROM PUBLIC, anon`), фиксированным `SET search_path = public` и `NOTIFY pgrst, 'reload schema'`.

| № | Файл | Назначение | Какие задачи разблокирует |
| :-: | :--- | :--- | :--- |
| **108** | `supabase/108_perf_rls_initplan_and_consolidation.sql` | 1) Обернуть все голые вызовы `is_app_admin()`, `can_manage_outreach()`, `can_manage_pdf_forms()` в `(SELECT ...)` (InitPlan) на 13 публичных таблицах (`outreach_contacts`, `outreach_lists`, `admin_todos`, `admin_todo_comments`, `cheque_requisitions`, `outcome_call_claims`, `sync_runs`, `sicap_templates`, `document_settings`, `document_generations`, `pdf_form_templates`, `email_opt_outs`, `certificate_templates`) и на `storage.objects`. 2) Исправить голые `auth.role()`/`auth.jwt()` внутри `is_outreach_manager()`. 3) Устранить дублирующие permissive `SELECT`-политики на `email_opt_outs` и `certificate_templates`. 4) Убрать лишний SPI-подзапрос `(SELECT auth.jwt())` в `restrict_outreach_api_requests()`. | `P0-6` |
| **109** | `supabase/109_perf_indexes_and_trgm.sql` | 1) Удалить 4 точных/префиксных дубликата индексов (`idx_employment_status_student`, `idx_courses_name`, `idx_student_non_duplicates_a`, `idx_enrollments_course_id`). 2) Включить `pg_trgm`, добавить stored generated колонки `students.phone_digits` и `students.search_text` + GIN-индекс `idx_students_search_text_trgm` (и per-column trigram-индексы + `idx_students_created_at_id`). 3) Восстановить отсутствующий после миграции 104 индекс `idx_outreach_contacts_list_created` + `idx_outreach_contacts_email_norm`. 4) Добавить композитные/покрывающие индексы на `enrollments` (`course_status_created`, `active_created_id`, `updated_at_id`, covering `completed_outcomes`, `invited_course_date`, GIN `invited_dates`, `student_status_course`), `invite_dates`, `outcome_call_claims(expires_at)`, `admin_todos(created_at DESC, id DESC)`, `audit_log(actor_email, created_at DESC)` и `audit_log` trigram по `summary`. | `P0-6`, `P3-1` |
| **110** | `supabase/110_perf_rpc_hot_paths.sql` | 1) Устранить двойной Seq Scan (`OR EXISTS`) и per-row `session_last_day()` в `change_enrollment_status()`. 2) Заменить чтение `outreach_contacts_view` (3×N `SECURITY DEFINER`) на set-based RPC `get_outreach_contacts(p_list_id)`. 3) Восстановить `ORDER BY` и агрегировать `completed` до джойна в `get_outcome_graduates()`. 4) Переписать `get_admin_students_page()` на динамический SQL с `search_text` + `pg_trgm` (разблокируя `LIMIT`-стриминг по индексу) и убрать лишний `COUNT(*) OVER()` при `offset > 0`. 5) Переписать `get_viewer_upcoming_courses()` (убрать 3× скан `enrollments` и декартов join), `get_viewer_students_directory()` / `get_viewer_course_roster()` / `get_student_detail_restricted()` / `get_viewer_courses()` (`STABLE`, пагинация до агрегации, inlinable `course_variant_key()`). 6) Заменить `COUNT(e.id)` на `COUNT(*)` в `get_course_enrollment_counts()` (Index-Only Scan). 7) Добавить лёгкие RPC: `get_admin_todo_badge_counts()`, `get_outreach_lists_summary()`, `get_cheque_suppliers_summary()`, `claim_enrollment_confirmation_push(UUID)`. | `P0-5`, `P0-6`, `P2-5`, `P3-1`, `P3-3` |
| **111** | `supabase/111_perf_triggers_and_batch_rpcs.sql` | 1) Добавить `UPDATE OF status` + `WHEN`-условие и проверку `crm.restoring_enrollments` на `trg_enrollment_confirmed_push`. 2) Добавить early-return на active→active переходах в `trg_prevent_duplicate_course_enrollment` (+ 64-bit `hashtextextended`). 3) Сузить `trg_normalize_students` до `UPDATE OF first_name, last_name, email`. 4) Подавить повторный Realtime-эхо в `update_enrollments_updated_at` при обновлении одного лишь `confirmed_push_sent_at`. 5) Переписать row-by-row циклы в `restore_enrollments`, `restore_graduate_outcomes`, `restore_outreach_contacts`, `mark_students_outcomes_pending` и `claim_next_outcome_call` на set-based SQL. 6) Оптимизировать `merge_students_unchecked` и `public_confirm_enrollment` (per-`(course_id, date)` advisory lock вместо `FOR UPDATE` строки `courses`). 7) Добавить `bulk_patch_students(JSONB)` и `get_mirror_watermark()` для `Code.gs`. | `P3-2`, `P3-4` |

---

## 3. Фаза P0 — Измерения, критичные тормоза, ре-рендер штормы и SQL-регрессии

Сначала ставим воспроизводимые замеры (`P0-0`), затем закрываем задачи с наибольшим мгновенным приростом скорости и плавности.

### `P0-0` · Лёгкий встроенный инструментарий замеров (Baseline → После каждого спринта)
- **Размер:** `S` · **Миграция БД:** Нет · **Новых npm-зависимостей:** 0
- **Задача:** Обеспечить объективные цифры «До / После» на каждом спринте, чтобы выигрыш не оценивался «на глаз».
- **Решение:**
  1. **Opt-in телеметрия в браузере (`src/lib/perfTelemetry.ts`):** включается только по `?perf=1` или `localStorage.crm_perf = '1'` (0 overhead в обычном режиме, динамически импортируется из `main.tsx` только при активном флаге). Подписывается на `PerformanceObserver` (`event` / INP, `longtask` > 50 ms, `largest-contentful-paint`), считает FPS-просадки, количество и длительность фетчей `queryClient.getQueryCache().subscribe(...)` по ключам, и выводит сводку `window.__CRM_PERF__.report()` в `console.table` (+ опциональный компактный мини-HUD в углу).
  2. **Vitest микробенчмарки горячих JS-функций (`src/lib/perfBenchmarks.test.ts`):** синтетический датасет на 5 000–10 000 записей для `normalizeCorkAddress`, `levenshteinDistance`, `sortEnrollments`, `sortOutcomes`, `filterTodos`, `searchUtils` — фиксирует baseline и страхует от регрессий.
  3. **Отчёт размеров чанков (`frontend/scripts/bundle-report.mjs` + скрипт `npm run build:report`):** парсит `dist/assets/*.js` после `vite build`, печатает raw + gzip размеры entry-чанка `App` и всех vendor-чанков и проверяет отсутствие утечек (`documentRender`, `StudentDetail`, `tiptap`, `pizzip`) в `App`.
- **Файлы:** `frontend/src/lib/perfTelemetry.ts` (новый), `frontend/src/lib/perfBenchmarks.test.ts` (новый), `frontend/scripts/bundle-report.mjs` (новый), `frontend/src/main.tsx`, `frontend/package.json`
- **Чек-лист готовности:**
  - [x] В обычном режиме без `?perf=1` код телеметрии не загружается и не исполняется (`perfTelemetry` вынесен в отдельный lazy-чанк 1.0 kB gzip).
  - [x] С `?perf=1` доступны живые показатели INP, Long Tasks, кол-ва запросов на старт/переключение вкладок и `window.__CRM_PERF__.report()`.
  - [x] `npm run build:report` печатает таблицу чанков (raw + gzip) и снимает базовый срез до начала Спринта 1.

### `P0-1` · Починить сломанную мемоизацию Kanban-доски (`StatusColumn` + `EnrollmentCard`), `ChipScroller` и `DateCalendarPicker`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. `EnrollmentBoard.tsx:1025` передаёт в `StatusColumn` инлайн-стрелку `onToggleCollapse={() => toggleCollapseColumn(status)}`, а `StatusColumn.tsx:898` проверяет `prev.onToggleCollapse !== next.onToggleCollapse` — **весь 85-строчный `React.memo(StatusColumn)` сбрасывается на 100% рендеров** (любой старт/конец перетаскивания, выделение чекбокса, открытие модалки или тик таймера перерисовывает все 4 колонки).
  2. `App.tsx:986, 989` передаёт инлайн `onOpenApprovals={() => setApprovalsModalOpen(true)}` и `onQuickTodo={seed => openQuickTodo(seed)}`. Это пробивает и `StatusColumn.tsx:883`, и `EnrollmentCard.tsx:1127` (`sameCardData`), перерисовывая **все смонтированные карточки на Доске** при любом изменении стейта в `App.tsx` (открытие Cmd+K, сворачивание сайдбара, обновление To-Do).
  3. `EnrollmentBoard.tsx:520-522, 620, 696-741` зависит от целикового объекта `bulkActions` (новый объект на каждом рендере `useBulkActions.ts:414-436`), а `:984` передаёт `byStatus[status] || []` (свежий массив при пустой колонке) и `:696` фильтрует все `enrollments` даже при `selectedIds.size === 0`. Кроме того, `onCohortOpenDocuments` (`:1035`) забыт в компараторе `StatusColumn.tsx:868-953`.
  4. `EnrollmentBoard/FilterBar.tsx:117-124` (`ChipScroller`, 2 экземпляра на Доске): `useEffect` написан **без массива зависимостей** — на каждый рендер отключает `ResizeObserver`, принудительно вызывает synchronous reflow (`scrollLeft`/`clientWidth`/`scrollWidth`) и создаёт новый `ResizeObserver`.
  5. `EnrollmentBoard/DateCalendarPicker.tsx:128-150` (4 экземпляра в модалке фильтров): сканирует все `enrollments` и парсит `new Date(...)` на всех 4 пикерах сразу, даже когда `isOpen === false`.
- **Решение:**
  1. Изменить сигнатуру `StatusColumn.onToggleCollapse` на `(status: EnrollmentStatus) => void` и передавать стабильный `toggleCollapseColumn` напрямую; вынести `const EMPTY_ITEMS: EnrollmentRow[] = []`; добавить проверку `onCohortOpenDocuments` в компаратор `StatusColumn`.
  2. Стабилизировать `onOpenApprovals` / `onQuickTodo` в `App.tsx` через `useCallback`; в `EnrollmentBoard` деструктурировать стабильные методы из `bulkActions` (и мемоизировать возврат `useBulkActions`); в `bulkActionBar` делать ранний выход при `selectedIds.size === 0`.
  3. В `FilterBar.tsx`: добавить `[measure]` в `useEffect` (и rAF-троттлинг на `onScroll`), обернуть `FilterBar` в `React.memo`.
  4. В `DateCalendarPicker.tsx`: возвращать пустой `Map`/массив при `!isOpen` (или монтировать тело календаря только при `isOpen`).
- **Файлы:** `frontend/src/App.tsx`, `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/EnrollmentBoard/StatusColumn.tsx`, `frontend/src/components/EnrollmentBoard/FilterBar.tsx`, `frontend/src/components/EnrollmentBoard/DateCalendarPicker.tsx`, `frontend/src/hooks/useBulkActions.ts`
- **Чек-лист готовности:**
  - [x] В React Profiler старт/конец Drag & Drop и переключение чекбокса не перерисовывают неизменённые `StatusColumn` и соседние `EnrollmentCard` (покрыто регрессионным тестом компаратора `StatusColumn.test.tsx`).
  - [x] `ChipScroller` создаёт `ResizeObserver` один раз на mount, без пересоздания на каждом рендере (покрыто тестом в `FilterBar.test.tsx`).
  - [x] Закрытые `DateCalendarPicker` не выполняют вычислений по `enrollments`.

### `P0-2` · Устранить CPU-бомбу `normalizeCorkAddress` и двойной пересчёт в `Analytics`
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:**
  1. `Analytics/analyticsUtils.ts:293-454`: на **каждый** вызов `normalizeCorkAddress()` заново компилируются **407 `new RegExp()`** (380 алиасов в `DISTRICT_DEFINITIONS` + 27 в `OUTSIDE_COUNTIES`). Нераспознанные адреса без Eircode проваливаются в 4-уровневый цикл с `alias.split(/\s+/)` и 2D-матрицей `levenshteinDistance()` (`lib/similarity.ts:18-40`). Функция вызывается на каждого студента в `insights.ts:368`, `multiCourseUtils.ts:123`, `Overview.tsx:806` и — хуже всего — **на каждую нажатую клавишу поиска по всей когорте в `DrillDownModal.tsx:96`**.
  2. `Analytics.tsx:142-155`: `deferredPeriod` отложен через `useDeferredValue`, а `preset` и `compareMode` — нет; `runs` зависит от неотложенного `scoped`. Смена пресета (например, `YTD → All Time`) запускает тяжёлый `buildInsights` **дважды подряд**.
  3. `Analytics.tsx:30, 343-349`: `memo(MultiCourseCompletersTab)` сломан инлайн-колбэком `onOpenStudent={student => ...}`, а `Overview` вообще не обёрнут в `React.memo` (открытие `DrillDownModal` или `SummaryReportModal` перерисовывает все Recharts-графики).
  4. `Analytics/multiCourseUtils.ts:160-177` клонирует каждый профиль (`{ ...profile }`) *до* фильтрации по поиску.
- **Решение:**
  1. Предкомпилировать все RegExp (или объединённые паттерны) и предварительно разбитые `aliasTokens` (`len >= 5`) один раз на уровне модуля `analyticsUtils.ts`.
  2. Добавить ограниченный LRU-кэш `Map<string, NormalizedLocation>` (например, 4 000 записей) по ключу `${rawAddr}\0${rawEir}`.
  3. Оптимизировать `levenshteinDistance` (`lib/similarity.ts:18-40`) на 1D-буфер с ранним выходом по порогу `maxDist` (везде проверяется только `<= 1` или `<= 2`).
  4. В `Analytics.tsx`: деферить единый объект `{ period, preset, compareMode }` (или использовать `useTransition` на смене пресета), стабилизировать `onOpenStudent` через `useCallback`, обернуть `Overview` в `React.memo`, вынести статические пропсы Recharts (`margin`, `radius`) в константы модуля, а в `multiCourseUtils.ts` фильтровать до клонирования.
- **Файлы:** `frontend/src/components/Analytics/analyticsUtils.ts`, `frontend/src/lib/similarity.ts`, `frontend/src/components/Analytics.tsx`, `frontend/src/components/Analytics/Overview.tsx`, `frontend/src/components/Analytics/DrillDownModal.tsx`, `frontend/src/components/Analytics/multiCourseUtils.ts`
- **Чек-лист готовности:**
  - [x] `normalizeCorkAddress` не вызывает `new RegExp()` в рантайме и возвращает кэшированный результат за O(1) (**918.0 ms → 43.5 ms** cold / **3.93 ms** warm LRU).
  - [x] Поиск в `DrillDownModal` и смена периода в `Analytics` проходят без фризов (< 16 ms на кадр) и без двойного вызова `buildInsights`.
  - [x] Добавлен бенчмарк/unit-тест на корректность и кэширование `normalizeCorkAddress` + `levenshteinDistance`.

### `P0-3` · Остановить фоновые 10-секундные ре-рендер штормы и тройную инвалидацию `useCallClaims`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. `hooks/useCallClaims.ts:31, 92-109, 165-194`: опрашивает БД каждые **10 секунд** (`refetchInterval: 10_000`, `staleTime: 0`, `refetchOnWindowFocus: true`) даже при полностью здоровом WebSocket. На каждый 10-секундный тик меняется `dataUpdatedAt` → меняется `effectiveNowMs` → `useMemo` создаёт **новые ссылки `claimsById` (`Map`), `otherClaimedIds` (`Set`) и `activeColleagues` (`Array`) даже когда `rawClaims.length === 0`**! Это каждые 10 секунд перерисовывает целиком `OutcomesList` (1 835 строк) и `OutreachLists` (1 997 строк) со всеми смонтированными строками и закрытыми модалками (`OutcomeCallModeModal`, `OutcomeFiltersSheet`).
  2. При наличии активных локов дополнительный `setInterval` каждые 15 секунд (`useCallClaims.ts:167`) вызывает `setNowMs(Date.now())`, снова перерисовывая всю таблицу только ради текста возраста лока.
  3. **Тройная инвалидация** при каждом `claim`/`release`/heartbeat: одновременно срабатывают (a) Broadcast `claim_changed`, (b) `postgres_changes` в `outcome_call_claims:<targetType>` (без фильтра по `target_type`!), и (c) `postgres_changes` на `outcome_call_claims` в `useGlobalRealtimeSync.ts:227-231`. Плюс при каждом показе `<Activity>`-вкладки `useCallClaims.ts:151` вызывает `triggerRefresh()` параллельно с маунт-запросом `useQuery`, и на `:236-252` заново вызывает `getSession()` + вешает `onAuthStateChange` вместо чтения `useOptionalAuth()`.
- **Решение:**
  1. При `rawClaims.length === 0` возвращать модульные пустые константы `EMPTY_CLAIMS_MAP`, `EMPTY_SET`, `EMPTY_ARRAY` без зависимости от `dataUpdatedAt`. При непустом списке сравнивать подпись активных локов перед выдачей новых ссылок `Map`/`Set`.
  2. Отключить `refetchInterval: 10_000` при живом Realtime (`realtimeConnected === true`), оставив fallback-поллинг (например, 60 s) только при обрыве сокета.
  3. Убрать 15-секундный `setInterval` из `useCallClaims`: перенести относительное время лока в листовой компонент `<ClaimAge />`, а для протухания лока ставить один точный `setTimeout` на ближайший `min(expires_at)`.
  4. Убрать дублирующий слушатель `outcome_call_claims` из `useGlobalRealtimeSync` (или убрать `postgres_changes` из `useCallClaims` и оставить Broadcast + `global_sync` с фильтром по `target_type`), удалить избыточный `triggerRefresh()` на `:151`, брать `access_token` из `useOptionalAuth()`.
  5. Вынести строки `OutcomesList` и `OutreachLists` в `React.memo`-компоненты с примитивными пропсами `claimedByOther: boolean` / `claimerName: string | null`, чтобы при реальной смене лока перерисовывалась ровно 1 строка *(вынос строк объединяется с виртуализацией таблиц в Спринте 3 `P1-2`; листовой таймер уже изолирован в `memo(CallClaimBadge)`).*
- **Файлы:** `frontend/src/hooks/useCallClaims.ts`, `frontend/src/hooks/useGlobalRealtimeSync.ts`, `frontend/src/components/OutcomeBadges.tsx`
- **Чек-лист готовности:**
  - [x] В покое (0 активных звонков) на `Outcomes` и `OutreachLists` — **0 сетевых запросов в минуту** и **0 ре-рендеров таблицы** (покрыто тестами в `useCallClaims.test.tsx`).
  - [x] При клике `Claim` / `Release` broadcast + `postgres_changes` схлопываются в 1 обновление, собственные `postgres_changes`-эхо отфильтровываются, а минутный тикер изолирован внутри `memo(CallClaimBadge)`.

### `P0-4` · Починить критичные сетевые и кэш-баги (`retry`, `SYNC_RUNS_QUERY_KEY`, `PendingApprovalsModal`, `StudentList`, `ChequeRequisitions`)
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:**
  1. `main.tsx:34-39`: функция `retry` проверяет числовой `error.status`, но `PostgrestError` в `@supabase/supabase-js` не имеет `.status` (только строковый `.code`: `42501`, `PGRST205`, `23505` и т.д.). В результате **все 4xx ошибки PostgREST переповторяются ещё 2 раза** с задержкой ~3 с. Кроме того, `refetchOnReconnect` оставлен `true` и конфликтует с `useGlobalRealtimeSync.resyncAll()`.
  2. `Dashboard.tsx:194-198` (`limit=10`) и `Settings/SyncHealthPanel.tsx:55-59` (`limit=40`) используют один и тот же ключ `['sync_runs']`, перезатирая данные друг друга.
  3. `PendingApprovalsModal.tsx:205-211, 234, 249, 274`: `handleUndoSingleApprove` инвалидирует два несуществующих ключа (`['pending_approvals_count']`, `['pending_approvals_list']` вместо `['pending_completions']`) и вызывает `invalidateQueries(['enrollments'])` (полная перезагрузка всей таблицы записей вместо `refreshCachedEnrollments` по 1 ID!), а `handleApproveSingle`/`Batch`/`Reject` вызывают лишний `refetch()` поверх инвалидации мутации и Realtime-эха (3× `get_pending_completions` на клик).
  4. `StudentList.tsx:411-412`: кнопка «Select all matching» в обычном режиме скачивает **всю таблицу `students` постранично в последовательном цикле**, чтобы затем сразу обрезать до `all.slice(0, 500)`.
  5. `ChequeRequisitions.tsx:272-277`: `useEffect(() => () => queueRef.current?.forEach(s => closeInvoice(s.invoice)), [])` срабатывает при **скрытии `<Activity>`-вкладки**, уничтожая `PDFDocumentProxy` и Blob URL открытых счетов, пока React-стейт `queue` всё ещё их показывает.
  6. `PdfForms/CrmRosterSource.tsx:112`: `.order('created_at', { ascending: true })` в `fetchAllPages` без tie-breaker `.order('id')` (риск пропуска/дублирования строк на границе 1 000 записей).
  7. `OutcomesList.tsx:596-598`: вызывает одновременно `fetchGraduates()` и `invalidateQueries(['outcomes_graduates'])` на соседних строках (+ Realtime-эхо → 3× вызов тяжёлого RPC).
- **Решение:**
  1. В `main.tsx`: проверять `code` (`/^(PGRST|22|23|42)/`) в `retry` и выставить `refetchOnReconnect: false`.
  2. В `Dashboard` и `SyncHealthPanel`: стандартизировать ключ `['sync_runs', limit]` (или везде грузить 40 лёгких строк и брать `.slice(0, 10)` на Dashboard).
  3. В `PendingApprovalsModal`: исправить ключи на `['pending_completions']`, заменить `invalidateQueries(['enrollments'])` на `refreshCachedEnrollments(queryClient, [item.enrollment_id])`, удалить дублирующие `refetch()`.
  4. В `StudentList`: заменить `fetchAllStudents()` в «Select all matching» на прямой запрос `.range(0, 499)` (1 запрос вместо N).
  5. В `ChequeRequisitions`: не закрывать живые инвойсы в cleanup-эффекте скрываемой `<Activity>`-вкладки (закрывать только при явном удалении из очереди / замене / закрытии окна `pagehide`, либо очищать очередь синхронно).
  6. Добавить `.order('id')` в `CrmRosterSource.tsx:112` (и вообще переиспользовать `['enrollments']` для админов), убрать дублирующий вызов в `OutcomesList.tsx:596-598`.
- **Файлы:** `frontend/src/main.tsx`, `frontend/src/lib/queryRetry.ts`, `frontend/src/lib/syncHealth.ts`, `frontend/src/components/Dashboard.tsx`, `frontend/src/components/Settings/SyncHealthPanel.tsx`, `frontend/src/hooks/useApprovals.ts`, `frontend/src/components/PendingApprovalsModal.tsx`, `frontend/src/components/Students/studentListData.ts`, `frontend/src/components/StudentList.tsx`, `frontend/src/components/ChequeRequisitions.tsx`, `frontend/src/components/ChequeRequisitions/Editor.tsx`, `frontend/src/components/PdfForms/CrmRosterSource.tsx`, `frontend/src/components/OutcomesList.tsx`
- **Чек-лист готовности:**
  - [x] 4xx ошибки PostgREST не ретраятся (`queryRetry.test.ts`).
  - [x] «Select all matching» делает ровно 1 запрос (`.range(0, 499)`, покрыто `studentListData.test.ts`).
  - [x] Переход с `Cheque Requisitions` на другую вкладку и обратно не ломает превью открытого счёта (починено в `ChequeRequisitions.tsx` и `ChequeRequisitions/Editor.tsx`).
  - [x] Approve / Reject / Undo в `PendingApprovalsModal` не перезагружает всю таблицу `enrollments` (покрыто `PendingApprovalsModal.test.tsx`).

### `P0-5` · Остановить штормы запросов при старте, переключении `<Activity>` и в Realtime
- **Размер:** `L` · **Миграция БД:** Миграция 110 (лёгкие RPC `get_admin_todo_badge_counts`, `get_cheque_suppliers_summary`)
- **Проблема:**
  1. **31 короткий `staleTime: 0–60s` поверх живого Realtime:** при переходе `<Activity>` `hidden → visible` TanStack Query переподписывает все `QueryObserver` и перезапрашивает каждый stale-кэш: `Dashboard` стреляет до **9 HTTP-запросов** (`dashboard_stats` ×4, `reminders_sent` ×2, `course_sessions`, `admin_todos`, `sync_runs`), `EnrollmentBoard` — 4+, `DocumentGenerator` / `Settings` / `PdfForms` — ещё по 2–3. Плюс `GeneralTab.tsx:239-288` ходит в `org_settings` сырым `useEffect` без кэша и вызывает `getPushStatus()` дважды при alt-tab (`focus` + `visibilitychange`).
  2. **Полный дамп `admin_todos` в корне `App.tsx:186`:** `useAdminTodoStats` грузит всю таблицу `admin_todos` (включая все завершённые задачи, описания до 5 KB, JSONB чек-листы и джойны) на **каждом старте** только ради счётчика в сайдбаре, и перезагружает её целиком при любом изменении задач/комментариев.
  3. **Полный дамп `cheque_requisitions` при вводе 2 символов в `Cmd+K` (`CommandPalette.tsx:144`):** скачивает `select('*')` со всеми `form` и `meta` JSONB (включая массивы координат PDF) просто ради подсказок поставщиков.
  4. **4–5 отдельных WebSocket-каналов + 22 таблицы + двойной `setupSleepAndWakeListener`:** на старте открываются `global_sync` (22 таблицы, включая 8 редко меняемых таблиц шаблонов), `todo_realtime_notifier`, `confirmation_notifier`, `system_health` (+ `outcome_call_claims`). При подтверждении курса `confirmation_notifier` делает 2 лишних DB-запроса параллельно с `global_sync`. Два независимых 2.5-секундных таймера `setupSleepAndWakeListener` (`8s` и `10s`) устраивают двойной реконнект и срабатывают ложно, когда OCR/PDF грузит главный поток > 8 с!
  5. **Слепая инвалидация в `useGlobalRealtimeSync.ts:127, 160-172`:** любое изменение в `enrollments` (даже заметка или приоритет) инвалидирует 10 ключей включая `outcomes_graduates`, `dashboard_stats` и всегда-смонтированный `pending_completions`; собственные мутации получают эхо через 250 ms и перезапрашивают данные повторно; а `resyncAll()` сбрасывает даже неизменяемые бинарные буферы `['doc_tpl_bytes', path]`.
- **Решение:**
  1. Убрать переопределения `staleTime: 0–60s` со всех Realtime-таблиц (оставить общий 5-минутный default), перевести `org_settings` на React Query и склеить `focus`/`visibilitychange` в `GeneralTab`.
  2. Перевести бейдж сайдбара в `App.tsx` на лёгкий RPC `get_admin_todo_badge_counts()`, а подсказки в `CommandPalette` — на RPC `get_cheque_suppliers_summary()` (и в `ChequeRequisitions.tsx:356` брать кэш без принудительного `staleTime: 30_000`).
  3. Схлопнуть 4 корневых Realtime-канала (`todo_realtime_notifier`, `confirmation_notifier`, `system_health`) в единый `global_sync` (передавать события и статус канала через лёгкий EventTarget/колбэки; `confirmation_notifier` переиспользует строку из `patchCachedEnrollments`) и снять 8 редко меняемых таблиц шаблонов с глобальной подписки (22 → 14 таблиц; шаблоны обновляются по локальной мутации / при визите вкладки).
  4. Оставить один экземпляр `setupSleepAndWakeListener` с порогом `20_000 ms` (и не запускать реконнект, пока идёт локальная CPU-задача или `visibilityState === 'visible'` без реального обрыва).
  5. Сделать обработчик `enrollments` в `useGlobalRealtimeSync` умным: инвалидировать `outcomes_graduates` только если затронут `status === 'completed'`, `pending_completions` — только при изменении `completion_request_status`, а локальные мутации отмечать коротким fingerprint-окном (2 s), чтобы гасить повторный эхо-перезапрос. Исключить `doc_tpl_bytes` и статичные ключи из `resyncAll()`.
- **Файлы:** `frontend/src/App.tsx`, `frontend/src/hooks/useGlobalRealtimeSync.ts`, `frontend/src/hooks/useNetworkSyncStatus.ts`, `frontend/src/hooks/useConfirmationNotifier.ts`, `frontend/src/hooks/useTodos.ts`, `frontend/src/hooks/useCourseSessions.ts`, `frontend/src/lib/reminders.ts`, `frontend/src/lib/realtimeSync.ts`, `frontend/src/components/Dashboard.tsx`, `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/CommandPalette.tsx`, `frontend/src/components/Settings/GeneralTab.tsx`, `supabase/110_perf_rpc_hot_paths.sql`
- **Чек-лист готовности:**
  - [x] На старте открывается ровно 1 корневой Realtime-канал (`global_sync`, 13 глобальных + 1 локальная `outcome_call_claims` = 14 таблиц; `useNetworkSyncStatus`, `useConfirmationNotifier`, `useTodoRealtimeNotifier` переиспользуют `realtimeBus`) и 1 таймер wake-детектора (`20s`/`5s`).
  - [x] Возврат на Dashboard / Board через 2 минуты делает 0 фоновых HTTP-запросов (сняты все короткие `staleTime` на Realtime-таблицах, `org_settings` переведён в React Query, `getPushStatus` дедуплицирован).
  - [x] Ввод 2 букв в `Cmd+K` не скачивает таблицу `cheque_requisitions` целиком (лёгкий RPC `get_cheque_suppliers_summary()` с graceful fallback; корень `App` использует `get_admin_todo_badge_counts()`).
  - [x] Изменение заметки на карточке не вызывает `get_pending_completions` и `get_outcome_graduates`, а `resyncAll()` не сбрасывает `doc_tpl_bytes` (покрыто `useGlobalRealtimeSync.test.tsx`).

### `P0-6` · Починить критичные SQL-регрессии и RLS InitPlan (Миграции 108–110, первый блок)
- **Размер:** `L` · **Миграция БД:** Миграции 108, 109 (часть `outreach_contacts`), 110 (часть `change_enrollment_status`, `get_outreach_contacts`, `get_outcome_graduates`)
- **Проблема:**
  1. **`change_enrollment_status` (`supabase/106:253-276`):** `WHERE e.id = ANY(v_ids) OR EXISTS (SELECT 1 FROM enrollments c ...)` не сворачивается в Semi-Join в PostgreSQL и выполняет **двойной полный Seq Scan всей таблицы `enrollments`** при каждом перетаскивании карточки или массовой смене статуса, плюс вызывает неинлайнируемый `session_last_day()` на каждую строку при массовом `completed`.
  2. **`outreach_contacts_view` (`supabase/104:55-64, 116-123`):** вызывает **3 отдельных `SECURITY DEFINER SET search_path` функции на каждую строку** (3 000 вызовов на список из 1 000 контактов!), при этом миграция 104 удалила нечастичный индекс по `list_id` (полный скан таблицы на каждую загрузку списка).
  3. **`get_outcome_graduates()` (`supabase/104:132-197`):** случайно потеряла `ORDER BY s.last_name, s.first_name, s.id` (ломая `.range()` пагинацию из миграции 99 при > 1 000 выпускников — риск пропусков/дублей!), и из-за `SET search_path` не инлайнится, пересчитывая всю агрегацию **3–4 раза** на каждую загрузку страницы.
  4. **RLS без InitPlan на 13 таблицах + `storage.objects`:** `is_app_admin()`, `can_manage_outreach()`, `can_manage_pdf_forms()`, `is_outreach_manager()` не могут быть заинлайнены из-за `SECURITY DEFINER` / `SET search_path` и без обёртки `(SELECT ...)` исполняются **на каждую отсканированную строку** (и на каждую проверку RLS в Supabase Realtime WAL). На `email_opt_outs` и `certificate_templates` действуют по 2 пересекающиеся `SELECT`-политики одновременно.
- **Решение:**
  1. **Миграция 108:** перевести все 13 таблиц и `storage.objects` на `(SELECT public.is_app_admin())` / `(SELECT public.can_manage_outreach())` / `(SELECT public.can_manage_pdf_forms())`, исправить `is_outreach_manager()`, объединить дублирующиеся `SELECT`-политики, ускорить `restrict_outreach_api_requests()`.
  2. **Миграция 109:** вернуть композитный индекс `idx_outreach_contacts_list_created (list_id, created_at DESC, id ASC)` и добавить покрывающий частичный индекс `idx_enrollments_completed_outcomes`.
  3. **Миграция 110:** переписать `change_enrollment_status` через `UNION` + `LEFT JOIN invite_dates` для `session_last_day`; заменить чтение `outreach_contacts_view` в `useOutreach.ts` на set-based RPC `get_outreach_contacts(p_list_id)`; вернуть `ORDER BY` и поднять `GROUP BY student_id` до джойна в `get_outcome_graduates()`.
- **Файлы:** `supabase/108_perf_rls_initplan_and_consolidation.sql`, `supabase/109_perf_indexes_and_trgm.sql`, `supabase/110_perf_rpc_hot_paths.sql`, `frontend/src/hooks/useOutreach.ts`
- **Чек-лист готовности:**
  - [x] `change_enrollment_status` переписан на index-backed `UNION` + batch `LEFT JOIN invite_dates` (`supabase/110_perf_rpc_hot_paths.sql`; прогнать `EXPLAIN (ANALYZE, BUFFERS)` после применения в Supabase).
  - [x] Загрузка контактов в `OutreachLists` переведена на set-based RPC `get_outreach_contacts(p_list_id)` + индекс `idx_outreach_contacts_list_created` (покрыто `useOutreach.test.ts` + `OutreachLists.test.tsx`).
  - [x] `get_outcome_graduates()` возвращает детерминированный `ORDER BY` + агрегирует по `student_id` до джойна с `students` под покрывающий индекс `idx_enrollments_completed_outcomes`.
  - [x] Миграция `108` переводит 13 публичных таблиц + `storage.objects` на `(SELECT ...)` InitPlan, консолидирует дублирующиеся `SELECT`-политики (`email_opt_outs`, `certificate_templates`, `storage.objects`) и запускает идемпотентный sweep по `pg_policies`.

---

## 4. Фаза P1 — Плавность интерфейса (60 fps), виртуализация и отклик ввода

Системная очистка React-рендеринга, DOM-веса, CSS-анимаций и main-thread сортировок.

### `P1-1` · Декомпозиция монолитного `App.tsx`, `NetworkStatusContext` и гибридный LRU для `<Activity>`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. `App.tsx` (1 281 строка) держит ~20 стейтов (все глобальные модалки, сайдбар, `searchParams`, `recentStudents`, `usePresence`, `useAdminTodoStats`, `usePendingApprovalsCount`). Любое открытие Cmd+K, клик по сайдбару или изменение To-Do перерисовывает корень, активную вкладку и ставит в очередь фоновый рендер до 9 скрытых `<Activity>`-вкладок (ни одна страница не обёрнута в `React.memo`).
  2. `App.tsx:255-257` вызывает `setVisitedState` прямо во время рендера при первом визите вкладки (лишний синхронный перерендер всего дерева).
  3. `NetworkStatusContext.tsx:12-15` / `useNetworkSyncStatus.ts:209-216` передаёт немемоизированный объект `value`, перерисовывая всех подписчиков при каждом рендере `App`.
  4. `App.tsx:859-945` держит в DOM **оба хедера одновременно** (мобильный `lg:hidden` и десктопный `hidden lg:flex`), дублируя `<NotificationBell>` и `<NetworkStatusIndicator>` с их хуками.
  5. `App.tsx:133, 957-1040` держит в памяти **все 10 посещённых вкладок навсегда** (`KEPT_PAGES`), включая тяжёлые `pdf-forms`, `cheque-reqs`, `documents`, `analytics` с их SVG/canvas/DOM. А `useDialogMount` (`usePresence.ts:49-57`) никогда не размонтирует глобальные модалки после первого открытия.
- **Решение:**
  1. Вынести глобальные модалки и контроллеры (`GlobalModalsHost`, `SidebarBadges`, `DocumentTitleSync`) в отдельные компоненты с маленьким внешним стором (или лёгким pub/sub context для открытия модалок `openQuickTodo` / `openApprovals` / `openStudentDetail`), чтобы открытие Cmd+K или обновление счётчика To-Do не перерисовывало `<main>` и `<Activity>`-вкладки.
  2. Обернуть `useNetworkSyncStatus` return value в `useMemo`; убрать render-time `setVisitedState` (обновлять в `navigate`/эффекте).
  3. Монтировать только активный мобильный или десктопный `<header>` через `useIsMobile()` (`hooks/useScreenSize.ts:19`); рендерить `ConfirmDialog` (`App.tsx:1262`) условно.
  4. **Умный гибрид `<Activity>` (по `/grill-me`):** обернуть страницы внутри `<Activity>` в `React.memo`; 5 основных вкладок (`dashboard`, `enrollments`, `students`, `outcomes`, `todos`) остаются в `<Activity>` всегда, а тяжёлые инструменты (`analytics`, `documents`, `pdf-forms`, `cheque-reqs`, `settings`) держатся по **LRU (1–2 последние)** с принудительной очисткой тяжёлых canvas/DOM-превью при скрытии и сохранением пользовательских черновиков (в т.ч. `chequeReq/draft.ts` и `sessionStorage`). В `useDialogMount` добавить размонтирование после завершения анимации закрытия (`onExited`).
- **Файлы:** `frontend/src/App.tsx`, `frontend/src/contexts/NetworkStatusContext.tsx`, `frontend/src/hooks/useNetworkSyncStatus.ts`, `frontend/src/hooks/usePresence.ts`, `frontend/src/components/ui/DialogLayer.tsx`
- **Чек-лист готовности:**
  - [x] Открытие/закрытие `CommandPalette`, `Shortcuts`, `QuickTodo` и сворачивание сайдбара вызывают **0 ре-рендеров** активной страницы (`GlobalModalsHost`, `AppShellChrome`, `appShellStore`).
  - [x] В DOM смонтирован ровно 1 `<NotificationBell>` и 1 `<NetworkStatusIndicator>` (`AdminHeader` через `useIsMobile()`).
  - [x] 5 основных вкладок переключаются мгновенно; тяжёлые инструменты вытесняются по LRU-2 (`appShellStore.test.ts`) без потери черновиков; закрытые глобальные модалки размонтируются после анимации выхода (`useDialogMount`, `usePresence.test.tsx`).

### `P1-2` · Убрать двойной Mobile+Desktop DOM, виртуализировать длинные таблицы и починить `StatusColumn` virtualizer
- **Размер:** `L` · **Миграция БД:** Нет
- **Проблема:**
  1. **Двойной DOM (`2×` узлов и `2×` React-работы):** `StudentList.tsx:684-908` рендерит одновременно `<ul className="md:hidden">` и `<table className="hidden md:block">` для каждого студента (включая `2×` `<StudentCourses>` с сортировкой в рендере и `4×` `formatPhoneForWhatsApp` на строку!). Аналогичное дублирование mobile+desktop разметки есть в `OutcomesList.tsx:1394-1692`, `OutreachLists.tsx:1509-1700`, `Analytics/Overview.tsx:336-450` и `Viewer/ViewerCourseRoster.tsx:492-504`.
  2. **Отсутствие виртуализации в больших таблицах:** `useProgressiveList` (`hooks/useProgressiveList.ts`) работает только на добавление (никогда не размонтирует проскролленные строки — 660 строк в `OutcomesList` дают ~18 000 DOM-узлов); `ViewerCourseRoster`, `Todos` (включая историю `Done`) и `DuplicateProfilesPanel` рендерят **все строки сразу** без прогрессивной подгрузки и без `.cv-auto-row`.
  3. **Конфликт `.cv-auto-card` с `@tanstack/react-virtual` в `StatusColumn`:** `EnrollmentCard.tsx:430` навешивает `content-visibility: auto; contain-intrinsic-size: 0 120px` прямо на элементы, которые измеряет `rowVirtualizer.measureElement` (`StatusColumn.tsx:546`), вызывая скачки высоты при входе во вьюпорт. Плюс `StatusColumn.tsx:366-368` на каждый тик скролла заново прогоняет 3 немемоизированных цикла (`allSelected`, `someSelected`, `priorityCount`) по всему массиву `items`, а `VIRTUALIZE_THRESHOLD = 48` + `overscan: 8` держит до 188 невиртуализированных карточек.
- **Решение:**
  1. В `StudentList`, `OutcomesList`, `OutreachLists`, `Overview` (`CoursesCard`) и `ViewerCourseRoster` использовать `useIsSmallScreen()` (`hooks/useScreenSize.ts:20`), чтобы монтировать **только** мобильную или десктопную ветку.
  2. Внедрить `@tanstack/react-virtual` (`useWindowVirtualizer` / контейнерный `useVirtualizer`) + `React.memo`-строки со стабильными колбэками (передача `id` вместо per-row стрелок) для `OutcomesList`, `OutreachLists`, `ViewerCourseRoster`, `StudentList` (all-режим) и вкладки `Done` в `Todos`. В остальных списках (`HistoryTab`, `ActivityLogPanel`, `DuplicateProfilesPanel`) добавить `.cv-auto-row` с `contain-intrinsic-size: auto 56px`.
  3. В `StatusColumn` / `EnrollmentCard`: снимать `cv-auto-card` внутри виртуализированного списка и в `DragOverlay`, снизить `VIRTUALIZE_THRESHOLD` до `24` и `overscan` до `4`, вынести виртуальный список в отдельный дочерний компонент (чтобы скролл не перерисовывал шапку колонки), мемоизировать `allSelected`/`someSelected`/`priorityCount` в 1 проход.
- **Файлы:** `frontend/src/components/StudentList.tsx`, `frontend/src/components/OutcomesList.tsx`, `frontend/src/components/OutreachLists.tsx`, `frontend/src/components/Viewer/ViewerCourseRoster.tsx`, `frontend/src/components/Todos.tsx`, `frontend/src/components/Todos/TodoRow.tsx`, `frontend/src/components/Analytics/Overview.tsx`, `frontend/src/components/EnrollmentBoard/StatusColumn.tsx`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/components/ChequeRequisitions/HistoryTab.tsx`, `frontend/src/index.css`
- **Чек-лист готовности:**
  - [x] На странице `Students` (а также `OutcomesList`, `OutreachLists`, `ViewerCourseRoster`, `Overview`, `HistoryTab`) монтируется только 1 ветка (`useIsSmallScreen()` / `useIsPhone()`), сокращая DOM ~в 2 раза.
  - [x] В `OutcomesList`, `OutreachLists`, `ViewerCourseRoster`, `StudentList` и `Todos` (`> 30` строк, включая `Done`) работает `@tanstack/react-virtual` (`usePageVirtualizer` + `safeMeasureElement` под `<Activity>`).
  - [x] Скролл виртуализированной колонки на Доске (`StatusColumnVirtualList`, порог `24`, `overscan: 4`, без `cv-auto-card` внутри virtualizer) не вызывает скачков высоты и не перерисовывает заголовок колонки.

### `P1-3` · Плавный поиск без фризов (`useDeferredValue`, изоляция ввода) и ленивое монтирование закрытых модалок
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. **`Todos.tsx:712-717` + `usePersistentState.ts:38-46`:** `filters.search` хранится в `sessionStorage` без дебаунса — **каждое нажатие клавиши синхронно делает `JSON.stringify` + `sessionStorage.setItem`** и перерисовывает все не-мемоизированные `<TodoRow>` внутри `@formkit/auto-animate`. (Плюс `Todos.tsx:333, 342, 364, 469` передаёт нестабильные обработчики, зависящие от всего объекта `useMutation()` и `[selectedIds]`.)
  2. **Посимвольные полные ре-рендеры списков:** в `StudentList.tsx:173`, `OutcomesList.tsx:185`, `OutreachLists.tsx:170`, `CourseList.tsx:160`, `MultiCourseCompletersTab.tsx:65`, `DuplicateProfilesPanel.tsx:458`, `ActivityLogPanel.tsx:197`, `ViewerStudentsDirectory.tsx:42` и `Dashboard.tsx:145` стейт живого поля ввода лежит в корне страницы и перерисовывает весь список на каждый символ. В `ViewerCourseRoster.tsx:59, 147, 168` хук уже даёт дебаунснутый `search.committed`, но компонент фильтрует, сортирует и пересобирает `ids.join(',')` по недебаунснутому `search.value`!
  3. **`CommandPalette.tsx:571, 655-668` (`O(N²)` на каждом движении мыши/стрелки):** перестраивает все JSX-иконки при каждом рендере и внутри `categories.map` гоняет `items.filter(...)` ×7 + `items.findIndex(...)` на каждый элемент при любом изменении `selectedIndex`.
  4. **Закрытые тяжёлые модалки всегда смонтированы и считают JSX на каждый рендер родителя:** `OutcomeCallModeModal` (909 строк) и `OutcomeFiltersSheet` (605 строк) в `OutcomesList.tsx:1704, 1789`; `SecondaryPanel` (строит все `<SecondaryRow>` при `open={false}`) в `EnrollmentBoard.tsx:1086`; `DrillDownModal` в `Analytics.tsx:367`; `MergeModal` в `StudentDetail.tsx:1679`.
- **Решение:**
  1. Отделить локальный текст поиска от `usePersistentState` в `Todos` (не писать каждый символ в `sessionStorage`), обернуть `TodoRow` в `React.memo`, деструктурировать `updateTodo.mutateAsync`, перевести `toggleSelectRow` на функциональный `setSelectedIds(prev => ...)`.
  2. В `ViewerCourseRoster` фильтровать по `useDeferredValue(search.value)` / `search.committed`. На остальных страницах либо изолировать `<SearchInput>` в лист с дебаунсом/`useDeferredValue`, либо мемоизировать дочернюю таблицу/карточки (включая карточки `Dashboard`), чтобы ввод текста перерисовывал только `<input>`.
  3. В `CommandPalette`: предварительно сгруппировать `items` с индексами в одном `useMemo`, не зависящем от `selectedIndex`.
  4. Обернуть `OutcomeCallModeModal`, `OutcomeFiltersSheet`, `SecondaryPanel` (тело), `DrillDownModal` и `MergeModal` в `useDialogMount(isOpen)`.
- **Файлы:** `frontend/src/components/Todos.tsx`, `frontend/src/components/Todos/TodoRow.tsx`, `frontend/src/components/Viewer/ViewerCourseRoster.tsx`, `frontend/src/components/ViewerStudentsDirectory.tsx`, `frontend/src/components/Dashboard.tsx`, `frontend/src/components/CommandPalette.tsx`, `frontend/src/components/OutcomesList.tsx`, `frontend/src/components/EnrollmentBoard/SecondaryPanel.tsx`, `frontend/src/components/Analytics.tsx`, `frontend/src/components/StudentDetail.tsx`, `frontend/src/components/CourseList.tsx`
- **Чек-лист готовности:**
  - [x] Быстрый набор текста в поиске на `Todos`, `Students`, `Outcomes`, `Outreach`, `ViewerRoster`, `Dashboard`, `MultiCourseCompleters`, `DuplicateProfiles`, `HistoryTab`, `Cmd+K` (`O(N)` предгруппировка) изолирован через `useDeferredValue` и мемоизацию списков.
  - [x] Ввод в поиск `Todos` не вызывает `sessionStorage.setItem` на каждый символ (покрыто регрессионным тестом в `Todos.test.tsx`).
  - [x] Закрытые тяжёлые модалки (`OutcomeCallModeModal`, `OutcomeFiltersSheet`, `SecondaryPanel`, `SessionManagerModal`, `DrillDownModal`, `MergeModal`, `ConfirmDialog`s) гейтятся через `useDialogMount` с неймспейс-ключами и не выполняют хуки/JSX, пока закрыты.

### `P1-4` · Плавный CSS, композитинг, Drag & Drop, `Tooltip` и `@formkit/auto-animate` × `<Activity>`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. **208 использований тяжёлого `transition-all` + анимация `box-shadow`:** `styles/tokens.css:77-80` включает в `--transition-property-all` layout/paint-свойства (`width, height, max-height, max-width, box-shadow, filter, backdrop-filter`), и это применяется к каждой кнопке (`buttonStyles.ts:5`), табам (`Tabs.tsx:72`), дням календаря (`DatePicker.tsx:28`) и ещё ~200 местам. Плюс `index.css:102-112` и `animations.css:54-76, 179-187` анимируют `box-shadow` на всех интерактивных элементах и карточках.
  2. **Бесконечные `animate-pulse` / `animate-bounce` в покое:** `EnrollmentCard.tsx:821, 830` (баннеры подтверждений на десятках карточек), `SendRemindersBanner.tsx:42`, `OutcomeBadges.tsx`, `StatusColumn.tsx:853-855` — держат тики композитора активными даже на статичной странице.
  3. **26 использований `backdrop-blur` и анимация `width` сайдбара:** `App.tsx:622` анимирует `width` сайдбара 200 ms (перестраивая layout всей страницы и дергая все `ResizeObserver` — Recharts, PDF, Word!). Двойной sticky `backdrop-blur-md` в `TemplateEditor.tsx:605`, `ChequeRequisitions/Editor.tsx:1073`, `ViewerCourseRoster.tsx:375`; бессмысленный `backdrop-blur` на 95%-непрозрачных слоях (`EnrollmentCard.tsx:544`, `InvoicePreview.tsx:641, 782`); полноэкранный `backdrop-blur-md` внутри `opacity`-анимируемого `DialogLayer.tsx:43, 62-63` (`CommandPalette.tsx:616`, `KeyboardShortcutsModal.tsx:89`).
  4. **Поломка `Tooltip` (`components/ui/Tooltip.tsx:64-109`):** при первом наведении меняет глубину дерева, **размонтируя и заново монтируя DOM-кнопку** (мигание hover, риск потерять быстрый клик), и оборачивает каждый тултип во вложенный `<TooltipProvider delayDuration={150}>`, ломая общий `skipDelayDuration`.
  5. **Двойной рендер поповеров и непассивные `scroll`-слушатели:** `Menu.tsx:47-68`, `DatePicker.tsx:219-249`, `TimeInput.tsx:122`, `DateCalendarPicker.tsx:108`, `EnrollmentCard.tsx:233` меряют позиции во втором рендере (`useLayoutEffect`) и вешают `window.addEventListener('scroll', ..., true)` без `passive: true`. `Tabs.tsx:144-149` вызывает `scrollTo({ behavior: 'smooth' })` в обход `prefers-reduced-motion`.
  6. **Тяжёлый `DragOverlay` и коллизии при свёрнутых колонках (`EnrollmentBoard.tsx:958, 1059-1076`, `EnrollmentCard.tsx:1147-1169`):** `DragOverlay` монтирует полноценную `EnrollmentCard` (с `useDraggable`, `useNowMinute`, 11 пунктами touch-меню, WhatsApp-строками, hover-тулбаром и `cv-auto-card`), а `closestCenter` ошибочно цепляет узкую свёрнутую колонку `w-11` рядом с широкой.
  7. **`@formkit/auto-animate` × `<Activity>` и виртуализация (`hooks/useListAnimation.ts:61-83`, `Todos.tsx:892-944`, `DashboardActivityFeed.tsx:187-318`):** `useCardsAnimation` навешивает `MutationObserver`/`ResizeObserver` даже при `enabled === false` (виртуализированная колонка!); `Todos` и вложенные `DashboardActivityFeed` не имеют `resetKey` и лимита элементов; скрытие `<Activity>` обнуляет геометрию элементов до `0×0`, вызывая FLIP-скачки при возврате на вкладку.
- **Решение (баланс «быстро и дорого» по `/grill-me`):**
  1. Убрать `width, height, max-height, max-width, filter, backdrop-filter, box-shadow` из `--transition-property-all` (`tokens.css`) и `box-shadow` из базового правила (`index.css:108`) и `card-transition`; заменить `pulse-timer` на псевдоэлемент с `transform`/`opacity`; заменить бесконечные `animate-pulse` на карточках статичным бейджем или `animate-ping-few`.
  2. **Оставить лёгкий frosted-эффект только на едином верхнем хедере десктопа (`App.tsx:892`) и чистые GPU-переходы (`transform`/`opacity`) вкладок (`<ViewTransition>`) и модалок.** Убрать `backdrop-blur-*` с ≥90%-непрозрачных баров, карточек, вложенных sticky-панелей и с `opacity`-анимируемых модалок (`DialogLayer` → чистый scrim `bg-black/45`). На десктопе переключать ширину сайдбара мгновенно (без 200ms layout-анимации `width`). Добавить `contain: layout style` на независимые контейнеры карточек/колонок.
  3. Починить `CustomTooltip`: удалить вложенный `<TooltipProvider>` и убрать перемонтирование триггера при первом наведении.
  4. Перевести все capture `scroll`-слушатели на `{ capture: true, passive: true }`; в `Menu`/`DatePicker` считывать `getBoundingClientRect()` триггера прямо в `onClick` до `setOpen(true)`; учитывать `prefers-reduced-motion` в `Tabs.tsx`.
  5. В `EnrollmentCard`: при `isOverlay === true` рендерить сверхлёгкий `OverlayCardPreview` без хуков/меню/тулбара/`cv-auto-card`; в `EnrollmentBoard` заменить `closestCenter` на `pointerWithin` с fallback на `rectIntersection`/`closestCenter`.
  6. В `useListAnimation.ts`: не вызывать `autoAnimate()` вообще при `!enabled` (полностью отключать контроллер при смене `enabled → false` и при скрытии `<Activity>` через `TabVisibilityContext`), добавить лимит `<= 30` элементов и `resetKey` в `Todos` и убрать вложенный двойной контроллер в `DashboardActivityFeed`.
- **Файлы:** `frontend/src/styles/tokens.css`, `frontend/src/styles/animations.css`, `frontend/src/index.css`, `frontend/src/App.tsx`, `frontend/src/components/ui/buttonStyles.ts`, `frontend/src/components/ui/Tooltip.tsx`, `frontend/src/components/ui/DialogLayer.tsx`, `frontend/src/components/ui/Menu.tsx`, `frontend/src/components/ui/DatePicker.tsx`, `frontend/src/components/ui/TimeInput.tsx`, `frontend/src/components/ui/Tabs.tsx`, `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/hooks/useListAnimation.ts`, `frontend/src/components/Todos.tsx`, `frontend/src/components/Dashboard/DashboardActivityFeed.tsx`, `frontend/src/components/PdfForms/TemplateEditor.tsx`, `frontend/src/components/ChequeRequisitions/Editor.tsx`, `frontend/src/components/ChequeRequisitions/InvoicePreview.tsx`
- **Чек-лист готовности:**
  - [x] При наведении на любую кнопку с тултипом DOM-узел кнопки не пересоздаётся, а общий корневой `<TooltipProvider>` сохраняет `skipDelayDuration` (покрыто `Tooltip.test.tsx`).
  - [x] Из `--transition-property-all`, базового CSS и `card-transition` убраны layout/paint-свойства (`box-shadow`/`width`/`height`/`filter`/`backdrop-filter`), Drag & Drop переведён на лёгкий `OverlayCardPreview` и `boardCollisionDetection`, верхний десктопный хедер сохраняет frosted-эффект, а сайдбар переключает ширину мгновенно (`lg:transition-none`).
  - [x] `TabVisibilityContext` отключает `@formkit/auto-animate` при скрытии `<Activity>`, а `Todos` и `DashboardActivityFeed` имеют `resetKey` и лимит `<= 30` (и виртуализацию сверх лимита), исключая FLIP-рывки.

### `P1-5` · Ускорение сортировок, форматирования дат и листовых вычислений на карточках
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:**
  1. **Тяжёлые компараторы `O(N log N)`:** `boardSort.ts:14, 34-36` клонирует и сортирует `[...e.invited_dates].sort()[0]` на каждом сравнении; `outcomeSort.ts:40-95`, `studentListData.ts:73-94`, `ViewerCourseRoster.tsx:149-165` вызывают некэшированный `localeCompare` и `new Date(...).getTime()`; `dashboardUtils.ts:268-275` пересортировывает ВСЕ `enrollments` при нажатии «Show more»; `lib/todos.ts:259-264` вызывает `addDaysISO` + `new Date` на каждом сравнении; `StudentList.tsx:77` (`StudentCourses`) сортирует курсы внутри рендера каждой строки.
  2. **Некэшированные `Intl.DateTimeFormat` / `Date` в циклах рендера:** `ActivityLogPanel.tsx:90-100, 399, 431` вызывает `toLocaleString` + `formatDetailsPairs` (regex + `JSON.stringify`) даже для свёрнутых строк; `lib/todos.ts:214-224` и `TodoRow.tsx:74, 95-96` создают форматер и `todayISO()` на каждой строке; `viewerUtils.ts:26-33` (`daysFromToday`) выделяет 4 `Date` на вызов (×2 на строку); `dateUtils.ts:12-19` вызывает `JSON.stringify(options)` на каждый вызов.
  3. **Избыточная работа внутри каждой `EnrollmentCard`:** `hasMouse()` вызывает `window.matchMedia(...)` синхронно в рендере каждой карточки (`EnrollmentCard.tsx:154`); строятся `touchMenuItems` (11 объектов + JSX-иконки) на десктопе и `encodeURIComponent(waTemplateText)` на каждый рендер (`:405-417, 655-676`); `useNowMinute` тикает каждую минуту в `useBoardFilters.ts:267` (даже при 0 `invited`) и в теле каждой `invited`-карточки (`:136`).
  4. **Повторная токенизация поисковой строки внутри `.filter()`:** `useBoardFilters.ts:201`, `searchUtils.ts:49-95`, `ViewerCourseRoster.tsx:46-54`, `lib/todos.ts:325` заново сплитят запрос и прогоняют regex на каждую запись. В `ViewerHome.tsx:43-48` — `O(K²)` копирование массивов через spread вместо `.push()`.
- **Решение:**
  1. Вынести общий `const COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true })` и именованные `Intl.DateTimeFormat`-синглтоны (убрав `JSON.stringify(options)`).
  2. Перевести сортировки на Schwartzian transform (предвычисление ключей за `O(N)` до `.sort()`, лексикографическое сравнение ISO-дат); в `Dashboard` резать `.slice(0, activityLimit)` уже отсортированного массива; в `ActivityLogPanel` считать `formatDetailsPairs` только при `expanded === true`.
  3. Перенести `hasMouse()` в singleton `useSyncExternalStore` (в `useScreenSize.ts`); строить `touchMenuItems` только при `isMobile`, а WhatsApp URL — лениво по клику; изолировать тикающий бейдж дедлайна в лист `<InviteExpiryBadge />` и передавать `enabled = hasInvited` в `useNowMinute` (с паузой в скрытой вкладке `document.visibilityState === 'hidden'`).
  4. Предварительно парсить поисковые токены 1 раз до `.filter()`; заменить spread-аккумулятор в `ViewerHome.tsx:43-48` на `.push()`.
- **Файлы:** `frontend/src/lib/dateUtils.ts`, `frontend/src/lib/searchUtils.ts`, `frontend/src/lib/outcomeSort.ts`, `frontend/src/lib/todos.ts`, `frontend/src/hooks/useNow.ts`, `frontend/src/hooks/useScreenSize.ts`, `frontend/src/components/EnrollmentBoard/boardSort.ts`, `frontend/src/components/EnrollmentBoard/useBoardFilters.ts`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/components/Dashboard/dashboardUtils.ts`, `frontend/src/components/Students/studentListData.ts`, `frontend/src/components/Settings/ActivityLogPanel.tsx`, `frontend/src/components/Viewer/viewerUtils.ts`, `frontend/src/components/ViewerHome.tsx`
- **Чек-лист готовности:**
  - [x] Сортировка и фильтрация переведены на Schwartzian transform, единый `COLLATOR`, именованные `Intl.DateTimeFormat` и предпарсинг запросов (`sortColumn` **88.9 → 24.7 ms** = **3.6×**, `sortOutcomeRows` **93.1 → 13.2 ms** = **7.1×**, `Todos` **33.5 → 20.3 ms** = **1.7×**).
  - [x] Минутный тик `useNowMinute` приостанавливается в скрытой вкладке (`useNow.test.tsx`), не тикает на Доске при отсутствии `invited`-карточек и изолирован внутри листового `<InviteExpiryBadge />`.

---

## 5. Фаза P2 — Скорость загрузки, бандл, тяжёлые движки (PDF / Word / OCR) и оптимистичный UX

Уменьшение размера начальной загрузки, устранение фризов при работе с Word/PDF/OCR и мгновенный отклик на все частые действия.

### `P2-1` · Починить code-splitting, чанки `vite.config.ts`, `useTabPrefetch` и критический путь загрузки
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. **Случайные статические импорты ломают разбиение бандла:**
     - `App.tsx:38` импортирует 3-строчную `staffNameOf` из `lib/documentUtils.ts`, затягивая `documentUtils.ts` (843 L) → `documentJob.ts` + `documentRender.ts` (1 784 L / 85 KB) + `excelExport.ts` в корневой чанк `App`!
     - `StudentList.tsx:5,10`, `EnrollmentBoard.tsx:19,32`, `Analytics.tsx:12` статически импортируют `StudentDetail` (102 KB → `StudentDocumentModal` → `documentPdf` → `certificates/pages` → `docxPreview` + `MergeModal` + `OutcomeEditModal`) и `EnrollmentModal` ради редкого standalone-фолбэка — полностью обнуляя `lazyWithRetry` в `App.tsx:67-68`.
     - `CourseList.tsx:13` → `CourseModal.tsx:7` → `EmailEditor.tsx` и `SettingsPage.tsx:23` → `EmailsTab.tsx` → `EmailEditor.tsx` (+ `CertificatesTab`) статически тянут весь TipTap + ProseMirror (`editor` ~300+ KB) при открытии Курсов/Настроек (а `CourseList` ещё и префетчится в idle даже на 3G!).
     - `PdfForms.tsx:15` тянет `pizzip` (`xlsxLite.ts:7`) и `WordConverter` (`documentRender.ts` 85 KB) ещё до выбора файла, и рендерит `<WordConverter>` скрытым через `hidden` даже на вкладке `'sheet'`.
  2. **Неполные `chunkGroups` в `vite.config.ts:6-15`:** тяжёлые общие библиотеки (`pdfjs-dist`, `pdf-lib` + `@pdf-lib/fontkit`, `docx-preview`, `tesseract.js`) не выделены в стабильные долгоживущие чанки, из-за чего их кэш инвалидируется при деплоях приложения.
  3. **Ошибки и потери в `useTabPrefetch.ts`:**
     - Вкладка `courses` (`:13`) префетчит неиспользуемый `['enrollments']`, но пропускает блокирующие `['course_enrollment_counts']` и `['doc_templates']`.
     - Вкладка `documents` (`:17`) пропускает 6 запросов `useDocumentSetup`; `pdf-forms` (`:20`) пропускает `['pdf_form_templates']`; `students` (`:43`) всегда префетчит `['students', '']` даже при сохранённых фильтрах; `outcomes` (`:16`) игнорирует сохранённый `outcomes.view === 'lists'`; `todos` (`:15`) пропускает `['admin_profiles']` и `['courses']`.
     - Viewer idle-префетч (`:80-99`) стреляет **все 8 `import()` залпом** без проверки `saveData`/`2g`/`3g`, а админский на Safari/Firefox (где нет `navigator.connection`) скачивает все 16 чанков включая `recharts`, `pdf-lib`, `tesseract`.
  4. **Шрифты и `<head>`:** `main.tsx:16` грузит `@fontsource-variable/jetbrains-mono` на всех маршрутах включая публичные `/c/:token` и `/status`; `index.html:35-37` держит 2 отдельных render-blocking скрипта (`/theme-init.js` + `/boot-recovery.js`).
- **Решение:**
  1. Вынести `staffNameOf` в `lib/authIdentity.ts`; сделать ленивыми standalone-фолбэки `StudentDetail`/`EnrollmentModal` в `StudentList`/`EnrollmentBoard`/`Analytics`, а также `StudentDocumentModal`, `GenerateDocsModal`, `CourseModal` (или `EmailEditor`), `EmailsTab`, `CertificatesTab`, `WordConverter` (и монтировать его только при переходе на вкладку `'word'`), `BulkEmailModal`; грузить `pizzip` динамически внутри `readXlsxLite()`.
  2. Добавить в `vite.config.ts` `chunkGroups` для `pdfjs`, `pdf-lib` (`['pdf-lib', '@pdf-lib/fontkit']`), `docx-preview`, `ocr` (`['tesseract.js']`).
  3. Исправить карту запросов в `useTabPrefetch.ts` по каждой вкладке; перевести Viewer на последовательный idle-очередь с проверкой `saveData`/`2g`/`3g`; тяжёлые tool-чанки (`Analytics`, `DocumentGenerator`, `PdfForms`, `ChequeRequisitions`) оставить на hover-префетч.
  4. Перенести импорт `@fontsource-variable/jetbrains-mono` из `main.tsx` в `App.tsx` (или заменить системным `ui-monospace` для мелких `<kbd>`), объединить `theme-init.js` + `boot-recovery.js` в 1 мини-скрипт в `<head>` (минус 1 блокирующий RTT на холодном старте).
- **Файлы:** `frontend/vite.config.ts`, `frontend/index.html`, `frontend/src/main.tsx`, `frontend/src/App.tsx`, `frontend/src/lib/authIdentity.ts`, `frontend/src/lib/documentUtils.ts`, `frontend/src/hooks/useTabPrefetch.ts`, `frontend/src/components/StudentList.tsx`, `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/Analytics.tsx`, `frontend/src/components/CourseList.tsx`, `frontend/src/components/Settings/SettingsPage.tsx`, `frontend/src/components/PdfForms.tsx`, `frontend/src/lib/pdfForms/xlsxLite.ts`, `frontend/src/components/StudentDetail.tsx`
- **Чек-лист готовности:**
  - [x] Entry-чанк `App` и рабочие экраны не содержат `documentRender`, `excelExport`, `StudentDetail`, `TipTap` и `pizzip` (`npm run build:report -- --strict` → **PASS, 0 tracked leaks**; `CourseList` −49.4%, `Settings` −47.3%, `PdfForms` own −87%).
  - [x] Ховер по любой вкладке прогревает ровно те ключи React Query, которые нужны для мгновенного открытия без спиннера (`useTabPrefetch.ts` + сетевой sequential idle queue).
  - [x] Публичные страницы `/c/:token` и `/status` не скачивают `jetbrains-mono` (вынесен в `App.css`) и админские модули, а `<head>` грузит единый `/boot.js` (−1 RTT).

### `P2-2` · Мгновенные превью Word/PDF, устранение layout thrashing и утечек GPU-canvas
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. **Искусственная задержка 500 ms:** `DocxLivePreview.tsx:255-257` и `InvoicePreview.tsx:225-227` жёстко спят `setTimeout(500)` на каждом превью. В `DocxLivePreview.tsx:216` + `GenerateTab.tsx:238, 1229` в зависимостях эффекта лежит весь массив `enrollments`, поэтому клик по чекбоксу *другого* студента перезапускает полный рендер Word + 500 ms скелетон для текущего студента!
  2. **O(N) forced style recalculations в `docxPreview.ts:440-443` и `certificates/pages.ts:157-166`:** `lineHeights()` в одном цикле читает `getComputedStyle(span)` и сразу пишет `span.style.setProperty('--font-line', ...)`; `placeAnchors()` в одном цикле читает `getBoundingClientRect()` и пишет `el.style.left/top`.
  3. **Утечки GPU-памяти и вспышки при ресайзе в `PdfPage` (`PdfForms/pdfView.tsx:26-90`) и `CertificatePreview.tsx:74-96`:**
     - `PdfPage` никогда не обнуляет `canvas.width = canvas.height = 0` и не вызывает `page.cleanup()` при размонтировании (15–20 MB GPU на страницу!); `PreviewModal` и `InvoicePreview` рендерят все страницы PDF разом без `IntersectionObserver` (20-страничный PDF ≈ 350 MB GPU + 20 `TextLayer`!).
     - Незатроттленный `useElementWidth` (`pdfHooks.ts:67-80`) + `:37-38` очищают canvas *до* завершения нового рендера — на каждый пиксель ресайза страницы вспыхивают белым.
     - `InvoicePreview.tsx:593-608` вызывает `getBoundingClientRect()` по всем страницам на каждый `onScroll`; `:958` дублирует все полные canvas при открытии fullscreen.
     - `CertificatePreview.tsx:78` не обнуляет `p.canvas` после `canvasUrl()`, допускает гонки параллельных вызовов `drawDocxPages()` на одном скрытом iframe, и удаляет print-iframe по слепому таймеру `500ms`.
  4. **Лаги при перетаскивании полей в `TemplateEditor.tsx:351-369`:** каждый `pointermove` (60–120 Hz) вызывает `getBoundingClientRect()` и `updateField()`, перерисовывая весь 1 118-строчный редактор + `FieldInspector`.
  5. **Накладные расходы в `EmailEditor`:** `EmailEditor.tsx:42` пересоздаёт `createEmailExtensions()` на каждом рендере; `extensions.ts:126` сканирует весь документ в `TagHighlight` на каждый символ; `EditorToolbar.tsx:196-226` гоняет 22 проверки (`can().mergeCells()` и др.) на каждое движение курсора.
- **Решение:**
  1. Заменить `setTimeout(500)` в `DocxLivePreview` и `InvoicePreview` на `document.fonts.ready` + двойной `requestAnimationFrame`; в `DocxLivePreview` при `isPerPerson` зависеть только от `activeEnrollment` (и очищать `host.replaceChildren()` в cleanup).
  2. Разбить `lineHeights()` и `placeAnchors()` на 2 прохода: сначала все чтения (`getComputedStyle` / `getBoundingClientRect`), затем все записи стилей.
  3. В `PdfPage`: обнулять `canvas.width = canvas.height = 0` и вызывать `page.cleanup()` в cleanup; добавить `IntersectionObserver` (`rootMargin: '600px'`, выгружать далёкие страницы); задебаунсить `useElementWidth` (~120 ms, читать `entry.contentRect.width`); рендерить новый масштаб в буферный canvas перед заменой (0 белых вспышек). В `InvoicePreview` перевести определение активной страницы на `IntersectionObserver` и скрывать/паузить фоновые canvas при открытии fullscreen.
  4. В `CertificatePreview`: обнулять canvas в `finally`, сериализовать `drawDocxPages()` очередью с пропуском устаревших задач, удалять print-iframe по событию `afterprint`.
  5. В `TemplateEditor`: кэшировать `rect` на `pointerdown`, двигать поле через CSS `transform: translate3d(...)` в rAF и коммитить в историю один раз на `pointerup`.
  6. В `EmailEditor`: мемоизировать `createEmailExtensions`, маппить неизменённые декорации в `TagHighlight` (`old.map(tr.mapping, tr.doc)`), проверять `canMerge`/`canSplit` в тулбаре только при `inTable === true`.
- **Файлы:** `frontend/src/components/DocumentGenerator/DocxLivePreview.tsx`, `frontend/src/components/ChequeRequisitions/InvoicePreview.tsx`, `frontend/src/lib/chequeReq/docxPreview.ts`, `frontend/src/lib/certificates/pages.ts`, `frontend/src/components/Certificates/CertificatePreview.tsx`, `frontend/src/components/PdfForms/pdfView.tsx`, `frontend/src/components/PdfForms/pdfHooks.ts`, `frontend/src/components/PdfForms/PreviewModal.tsx`, `frontend/src/components/PdfForms/TemplateEditor.tsx`, `frontend/src/components/EmailEditor/EmailEditor.tsx`, `frontend/src/components/EmailEditor/extensions.ts`, `frontend/src/components/EmailEditor/EditorToolbar.tsx`
- **Чек-лист готовности:**
  - [x] Переключение участника в `DocxLivePreview` и снятие галочек с других участников не вызывают 500ms-фриза и лишних перерендеров (`waitForDocxLayout`, 2-pass `lineHeights`, изоляция `targetEnrollment`).
  - [x] Открытие 20-страничного PDF в `PreviewModal` / `InvoicePreview` рендерит только видимые страницы (`IntersectionObserver` `600px`), без белых вспышек при ресайзе (offscreen swap + 120ms debounce `useElementWidth`), паузит фоновый превью в fullscreen и освобождает GPU-память (`canvas.width = canvas.height = 0` + `page.cleanup()`).
  - [x] Перетаскивание полей в `TemplateEditor` идёт плавно в 60 fps (`translate3d` в rAF, 0 ре-рендеров `FieldInspector` до `pointerup`); `EmailEditor` мемоизирует расширения, инкрементально обновляет `TagHighlight` и гейтит `canMerge`/`canSplit` по `inTable`.

### `P2-3` · Web Workers для `pdf-lib` / OCR-предобработки, тёплый кэш Tesseract и ускорение пакетных экспортов
- **Размер:** `L` · **Миграция БД:** Нет
- **Проблема:**
  1. **`pdf-lib` полностью блокирует главный поток (`lib/pdfForms/fill.ts:283-326`, `generate.ts:28, 50-68`):** `FormFiller.fill()` для **каждой строки** заново парсит `PDFDocument.load`, заново встраивает не-сабсетнутый Arimo TTF (~190 KB), строит `new Set(font.getCharacterSet())` и сохраняет PDF на главном потоке. Yield через `setTimeout(0)` браузер троттлит до **≥ 1 секунды на строку в фоновой вкладке** (50 строк = > 50 с зависания!).
  2. **Холодный старт Tesseract на каждый файл/поворот + фриз `evenLighting` (`lib/chequeReq/ocr.ts:221-348, 427-440`):** `readScan()` использует `cacheMethod: 'none'` и сразу делает `worker.terminate()` после каждого прогона — при дропе 5 счетов или повороте на 90° каждый раз заново грузятся WASM + `eng.traineddata.gz` (~10–15 MB). `evenLighting()` обрабатывает 6.3M пикселей (3000px) синхронно на главном потоке, а `scannedPdfPages()` буферизирует **все страницы PDF в памяти сразу** (~300 MB на 12 страниц) до старта OCR. `pageAngle(blocks)` считается дважды.
  3. **Синхронное DEFLATE-сжатие готовых JPEG PDF в `lib/documentPdf.ts:66-103`:** `outZip.generate({ compression: 'DEFLATE' })` вешает main thread на уже сжатых изображениях (в то время как `pdfForms/generate.ts:66` уже использует быстрый `'STORE'`).
  4. **Лишняя работа в `pdfToDocx`, `certificates/pages.ts`, `certificates/output.ts` и `download`:**
     - `pdfToDocx/browser.ts:33-34` прогоняет `getOperatorList()` + `getTextContent()` **дважды** на каждую страницу; `images.ts:65-80` не обнуляет временный canvas и не закрывает `ImageBitmap`.
     - `certificates/pages.ts:217-233, 264-267, 295`: вечно живущий скрытый `<iframe>` (`1600×1200`), двойной `PizZip` одного `.docx` и `encodeURIComponent(multiMbSvg)` (3–4× пик RAM).
     - `certificates/output.ts:71-76, 107-115`: нет yield в цикле `makeWord` и нет `try/finally` очистки canvas при отмене `makePdf`.
     - `analyticsUtils.ts:555-562` и `calendarUtils.ts:122-127` отзывают `URL.revokeObjectURL` синхронно сразу после `.click()` (стоит переиспользовать `lib/download.ts:downloadBlob`).
- **Решение:**
  1. Вынести `FormFiller` + `generateForms` в выделенный ES Module Web Worker (`src/lib/pdfForms/pdfWorker.ts`, аналогично `documentWorker.ts` — у `pdf-lib`/`fontkit`/`pizzip` нет DOM-зависимостей!), кэшировать `supported` charset один раз на шрифт; в фолбэке заменить `setTimeout(0)` на `scheduler.yield()` / `MessageChannel`.
  2. В `lib/chequeReq/ocr.ts`: сделать кэшируемый singleton-воркер Tesseract с idle-таймером на завершение (60–90 с бездействия / `pagehide` / ошибка), перевести `scannedPdfPages()` на потоковую обработку 1 страница → OCR → обнуление canvas, вынести `evenLighting()` в лёгкий Web Worker (передача `Uint8ClampedArray` transferables), передавать вычисленный `angle` в `ocrItems` один раз.
  3. В `documentPdf.ts`: переключить итоговый ZIP на `compression: 'STORE'` + `scheduler.yield()` между документами (или упаковку в воркере).
  4. В `pdfToDocx`: объединить извлечение страниц в 1 проход и обнулять canvas/`ImageBitmap`; в `certificates/pages.ts`: удалять скрытый `<iframe>` по idle-таймеру (10 с), возвращать `documentXml` напрямую из `docxForPreview()` (без второго `PizZip`), использовать `Blob` URL вместо `encodeURIComponent(svg)` (при поддержке CSP `img-src blob:`); добавить yield и `try/finally` в `certificates/output.ts`.
- **Файлы:** `frontend/src/lib/yieldToMain.ts` (новый), `frontend/src/lib/pdfForms/fill.ts`, `frontend/src/lib/pdfForms/generateCore.ts` (новый), `frontend/src/lib/pdfForms/generate.ts`, `frontend/src/lib/pdfForms/pdfWorker.ts` (новый), `frontend/src/lib/chequeReq/evenLighting.ts` (новый), `frontend/src/lib/chequeReq/ocrPreprocessWorker.ts` (новый), `frontend/src/lib/chequeReq/ocr.ts`, `frontend/src/components/ChequeRequisitions/useOpenInvoice.ts`, `frontend/src/lib/documentPdf.ts`, `frontend/src/lib/pdfForms/pdfjs.ts`, `frontend/src/lib/pdfToDocx/extract.ts`, `frontend/src/lib/pdfToDocx/convert.ts`, `frontend/src/lib/pdfToDocx/browser.ts`, `frontend/src/lib/pdfToDocx/images.ts`, `frontend/src/lib/certificates/pages.ts`, `frontend/src/lib/certificates/output.ts`, `frontend/src/components/Analytics/analyticsUtils.ts`, `frontend/src/lib/calendarUtils.ts`
- **Чек-лист готовности:**
  - [x] Пакетная генерация 50+ PDF Forms вынесена в ES Web Worker (`pdfWorker.ts` + `generateCore.ts`, кэш `supportedChars` в `FormFiller`, zero-copy перенос буферов, `yieldToMain` в фолбэке) — не блокирует UI и не замедляется в фоновой вкладке (`fill.test.ts`).
  - [x] Повторный OCR / поворот / пачка сканов переиспользуют тёплый кэш Tesseract (`75 s` idle / `pagehide`), `evenLighting` вынесен в `ocrPreprocessWorker.ts`, `pageAngle` считается 1 раз, а `readScannedPdf` стримит по 1 странице с немедленным освобождением canvas (`ocr.test.ts`).
  - [x] Конвертация архива `.docx → PDF` (`documentPdf.ts`) собирает `STORE`-ZIP с `yieldToMain()`, `pdfToDocx` работает в 1 проход с очисткой временного canvas/inline-bitmap, `certificates/pages.ts` + `output.ts` освобождают iframe/canvas и избегают `encodeURIComponent(svg)`, а CSV/ICS используют `downloadBlob`.

### `P2-4` · Оптимистичные обновления, устранение сетевых водопадов и дублирующих запросов
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. **Ощутимый лаг на частых мутациях (нет `onMutate`):**
     - `useBulkActions.ts:120-160, 189-221` (`mutateBulkStatus`, `mutateBulkNote`): карточки на Доске «висят» в старой колонке до ответа сервера (плюс `mutateBulkNote` делает N отдельных `UPDATE` в `Promise.all`!).
     - `useChequeRequisitions.ts:105-305`: смена статуса чека (`draft`/`ready`/`paid`), правка номера и удаление ждут БД + полный `select('*')` таблицы.
     - `OutcomesList.tsx:591-601, 764-921` и `OutreachLists.tsx:613-950`: сохранение в Call Mode и все массовые действия (Send Survey, No Answer, Reset, Remove, Copy CRM response) ждут полную перезагрузку списка.
     - `useApprovals.ts:37-104`, `StudentDetail.tsx:498-825`, `useTodos.ts:249-286, 413-534` (создание задач и комментарии + N-цикл в `Todos.tsx:480, 503`!), `useStudentFlags.ts:39-56` (`mutateAddFlag`), `useDocumentSetup.ts` (`toggleActive`, `saveCoursePreset`, переменные).
  2. **Дублирующие запросы и водопады:**
     - `invite_dates` запрашивается **3 раза одновременно** на Dashboard и Доске (`reminders_sent`, `reminders_tomorrow_sent`, `course_sessions`), плюс отдельно в `useInviteFlow`, `EnrollmentModal`, `SessionManagerModal` и `fetchDocContext`.
     - `get_course_enrollment_counts` вызывается и в `fetchDashboardStats()` (где разбивка по курсам выбрасывается!), и отдельно в `CourseList.tsx:102`.
     - `fetchOptedOutEmails()` (`lib/emailOptOut.ts:30-45`) ходит в БД последовательным чанковым циклом перед каждым `mailto:`/копированием, хотя `['email_opt_outs']` уже закэширован и синкается по Realtime.
     - `useInviteFlow.ts:762-796` (`handleInviteAndEmail`) выполняет 5 последовательных `await` вместо `Promise.all` (и повторно тянет `courses.email_templates` вместо чтения `['courses']`).
     - `StudentDetail.tsx:309-356` делает безусловный `GET students` (`initialDataUpdatedAt: 0`, без `enabled: open`), отдельный `GET admin_todos` (уже есть в кэше) и выкачивает всю таблицу `student_flags` при открытии с Dashboard.
     - `useDocumentSetup.ts:62-67` ждёт `sicapQuery` перед HEAD-проверкой; `ConfirmationPage.tsx:170-197` ждёт `resolve_confirmation_token` перед `get_course_capacity`; `documentUtils.ts:723-746` перекачивает 8 метаданных в обход React Query.
- **Решение:**
  1. Добавить `onMutate` + откат при ошибке для `mutateBulkStatus`, `useChequeRequisitions`, `OutcomesList`/`OutreachLists`, `useApprovals`, `StudentDetail`, `useTodos` (create/comments + батчевый `UPDATE ... .in('id', ids)` в `runBulkPatch` вместо цикла мутаций), `useStudentFlags` (`mutateAddFlag`) и `useDocumentSetup`. Убрать лишние `invalidateQueries` сразу после `setQueryData` на Realtime-таблицах.
  2. Слить 3 одновременных запроса к `invite_dates` в **1 общий кэш** `['invite_dates']` с `select`-проекциями для `reminders_sent`, `reminders_tomorrow_sent` и `course_sessions`.
  3. Переиспользовать `['course_enrollment_counts']` в `fetchDashboardStats` (убрав 1 из 4 запросов Dashboard и ускорив переход в Courses).
  4. В `fetchOptedOutEmails()`: при наличии свежего кэша `['email_opt_outs']` читать напрямую из `QueryClient` (0 сетевых запросов!).
  5. Распараллелить независимые шаги `handleInviteAndEmail` (`Promise.all`), брать `email_templates` из кэша `['courses']`; в `StudentDetail` добавить `enabled: open`, брать `admin_todos` через `select` из кэша (если загружен) и фильтровать флаги по `student_id` при отсутствии полного кэша `['student_flags']`.
- **Файлы:** `frontend/src/hooks/useBulkActions.ts`, `frontend/src/hooks/useChequeRequisitions.ts`, `frontend/src/hooks/useApprovals.ts`, `frontend/src/hooks/useTodos.ts`, `frontend/src/hooks/useStudentFlags.ts`, `frontend/src/hooks/useInviteFlow.ts`, `frontend/src/hooks/useCourseSessions.ts`, `frontend/src/lib/reminders.ts`, `frontend/src/lib/emailOptOut.ts`, `frontend/src/lib/queries.ts`, `frontend/src/components/OutcomesList.tsx`, `frontend/src/components/OutreachLists.tsx`, `frontend/src/components/StudentDetail.tsx`, `frontend/src/components/Todos.tsx`, `frontend/src/components/DocumentGenerator/useDocumentSetup.ts`
- **Чек-лист готовности:**
  - [x] Массовый перевод статуса на Доске, смена статуса чека, одобрение завершения, Call Mode/Outreach, задачи/комментарии (+ батчевый `useBulkUpdateTodos`), флаги студентов и шаблоны документов обновляют UI оптимистично с откатом при ошибке сети.
  - [x] При открытии Dashboard уходит ровно 1 запрос к `invite_dates` вместо 3 (`inviteDatesCache.ts`, покрыто `inviteDatesCache.test.ts`), а `fetchDashboardStats` переиспользует общий `['course_enrollment_counts']` (`queries.test.ts`).
  - [x] Копирование/отправка писем при наличии свежего кэша `email_opt_outs` не делает лишних round-trip в Supabase (`configureEmailOptOutCache`, покрыто `emailOptOut.test.ts`).

### `P2-5` · Сужение `select('*')`, поэтапная загрузка истории записей частями, умный `fetchAllPages` и чистка фоновых поллингов
- **Размер:** `M` · **Миграция БД:** Миграция 110 (`get_outreach_lists_summary`)
- **Проблема:**
  1. **Конкуренция за канал в `useEnrollments` на старте + гонка двойной загрузки (`hooks/useEnrollments.ts:60-133`, `queries.ts:12-41`):**
     - `useEnrollments.ts:109` запускает `historyRead` (5/6 всей базы — многолетние `completed`/`withdrawn`/`rejected`) **одновременно** с `current` (активные очереди `requested`/`invited`/`confirmed` + последние 30 дней), забивая соединения и канал прямо во время первого рендера Dashboard/Доски.
     - `ENROLLMENT_SELECT` тащит все 24 колонки `enrollments` + `address`/`eircode`/`dob` (которые на Dashboard и карточках Доски не нужны).
     - `FETCH_ALL_PARALLEL_PAGES = 3` запускает страницы 1, 2, 3 вслепую — для таблицы на 1 050 строк 2 запроса гарантированно пустые.
     - Если во время чтения страниц пришёл хотя бы 1 новый `INSERT` (Google Form или коллега), `rows.length < total` запускает повторную полную выкачку всей таблицы (до **6×** при ретраях React Query!).
  2. **N+1 выкачка всех External Lists в Analytics (`Analytics/Overview.tsx:983-998`):** раскрытие `ExternalListsSummaryCard` качает все строки всех списков `outreach_contacts` (`select('*')`) только ради 5 счётчиков.
  3. **Избыточные `select('*')` и eager-запросы в `SettingsPage`:** `courses.select('*')` тащит `email_templates` JSONB для каждого дропдауна; `pdf_form_templates.select('*')` тащит все `fields`/`column_aliases` JSONB на экран списка; `cheque_requisitions.select('*')` тащит 21-полевой `form` + `meta` JSONB на список истории; `SettingsPage.tsx:287-309` сразу грузит `certificate_templates`, `email_opt_outs` и `list_app_users` ради бейджей неактивных вкладок.
  4. **Лишние фоновые поллинги в неактивных вкладках:**
     - `ConfirmationPage.tsx:50, 259-284`: каждые 30 s опрашивает `get_course_capacity` даже в скрытой вкладке браузера, и держит объект `capacity` в `useEffect` deps (пересоздавая `setInterval` на каждый ответ!).
     - `UpdateNotice.tsx:34`: каждые 5 мин делает `fetch('/')` без проверки `document.visibilityState === 'hidden'`.
     - `Viewer/useViewerData.ts:70` (60 s) и `useApprovals.ts:23` (5 m): продолжают поллить даже при живом Realtime.
     - `LoginPage.tsx:74-90`: пересоздаёт `setInterval` каждую секунду из-за `[lockoutSecondsLeft]`.
- **Решение (с учётом решения `/grill-me` о полной поэтапной загрузке):**
  1. **Поэтапная загрузка всех `enrollments` частями без конкуренции с первым экраном:**
     - В `fetchAllPages` (`queries.ts:22-41`): запрашивать `count: 'exact'` на странице 0 и вычислять точное число оставшихся страниц (`Math.ceil((count - pageSize) / pageSize)`), чтобы никогда не слать пустые хвостовые запросы.
     - В `useEnrollments.ts`: **Фаза 1** грузит и сразу отдаёт в UI `current` (`requested`, `invited`, `confirmed` — 100% точные очереди по времени регистрации и приоритету! — + последние 30 дней истории) **без конкуренции с `historyRead`**. **Фаза 2** стартует сразу после завершения Фазы 1 (через `requestIdleCallback` / 50 ms паузу) и догружает остальную историю контролируемыми чанками (по 2 параллельные страницы), постепенно/чисто достраивая кэш для бейджей прошлых курсов, `Completed` и `Analytics`.
     - Сохранить защиту от обрезанной страницы при обновлении JWT-токена (`IncompleteEnrollmentListError`), но сравнивать per-partition count (или допускать естественный сдвиг от параллельного `INSERT` вместо перезагрузки всей таблицы из-за +1 новой заявки).
  2. Перевести `ExternalListsSummaryCard` (`Analytics/Overview.tsx:983`) на 1 RPC `get_outreach_lists_summary()`.
  3. Заменить `select('*')` явными списками колонок в `fetchCourses` (отдельный `fetchCourseEmailTemplates(id)` или проекция), `usePdfForms` (метаданные без `fields` для списка, полная строка при открытии редактора), `useChequeRequisitions` (лёгкие поля списка без `meta.places.anchors`, догрузка по `id` при редактировании), и не запускать запросы бейджей неактивных вкладок `SettingsPage` до перехода на вкладку (или заменить лёгким count).
  4. Поставить `document.visibilityState === 'hidden'` guard в `ConfirmationPage` (+ исправить зависимость на `Boolean(capacity)`) и `UpdateNotice`; отключить `refetchInterval` в `useViewerUpcoming` и `useApprovals` при `realtimeConnected === true` (подписав Viewer на `invite_dates` в `useGlobalRealtimeSync`); в `LoginPage` зависеть от `lockoutSecondsLeft > 0`.
- **Файлы:** `frontend/src/lib/queries.ts`, `frontend/src/hooks/useEnrollments.ts`, `frontend/src/hooks/usePdfForms.ts`, `frontend/src/hooks/useChequeRequisitions.ts`, `frontend/src/hooks/useApprovals.ts`, `frontend/src/components/Analytics/Overview.tsx`, `frontend/src/components/Settings/SettingsPage.tsx`, `frontend/src/components/ConfirmationPage.tsx`, `frontend/src/components/UpdateNotice.tsx`, `frontend/src/components/Viewer/useViewerData.ts`, `frontend/src/components/LoginPage.tsx`
- **Чек-лист готовности:**
  - [x] На холодном старте Фаза 1 (`current` + очереди) не конкурирует за сеть с Фазой 2; вся история гарантированно догружается следом чанками по 2 страницы без пустых хвостовых страниц (`useEnrollments.test.ts`, `queries.test.ts`).
  - [x] Per-partition inline `count: 'exact'` устраняет ложные перекачки при параллельном `+1 INSERT`, сохраняя ретрай партиции и `IncompleteEnrollmentListError` при обрезанной странице (`useEnrollments.test.ts`).
  - [x] Узкие `select` (`fetchCourses` без `email_templates` с on-demand загрузкой в `CourseModal`/`useInviteFlow`, явные списки колонок в `usePdfForms`/`useCertificateTemplates`) и отложенные запросы бейджей неактивных вкладок `SettingsPage` (`SettingsPage.test.tsx`).
  - [x] Раскрытие `ExternalListsSummaryCard` в Analytics делает ровно 1 запрос (`get_outreach_lists_summary` RPC) вместо N+1 *(выполнено в Спринте 2)*.
  - [x] В свёрнутой вкладке браузера `ConfirmationPage` (с `Boolean(capacity)` и `courseDateRef`) и `UpdateNotice` не генерируют фонового трафика, а `LoginPage` держит стабильный интервал `[isLockedOut]` *(60s/5m поллинг `useViewerUpcoming` и `useApprovals` при живом WS уже отключён в Спринте 2)*.

---

## 6. Фаза P3 — Глубокая оптимизация БД, триггеров, Edge Function и Google Apps Script

Серверный и фоновый уровень: миллисекундные SQL-запросы при росте базы до десятков тысяч записей, мгновенные пуши и быстрый, бесконфликтный Google Apps Script.

### `P3-1` · Полная индексация, `pg_trgm`-поиск и оптимизация всех тяжёлых RPC (Миграции 109–110)
- **Размер:** `L` · **Миграция БД:** Миграции 109, 110
- **Проблема:**
  1. **4 дубликата индексов** (`idx_employment_status_student`, `idx_courses_name`, `idx_student_non_duplicates_a`, `idx_enrollments_course_id`) и неиспользуемый `idx_admin_todos_active_order` создают лишнюю нагрузку на `INSERT`/`UPDATE`/VACUUM.
  2. **Поиск по `students` и `audit_log` без `pg_trgm`:** `get_admin_students_page` (`106:349-531`) и `get_viewer_students_directory` (`99:593-831`) выполняют неиндексируемый `NOT EXISTS (WHERE NOT ILIKE '%...%')` + `2× regexp_replace` на каждую строку + `CASE` в `ORDER BY` (который после 5 вызовов кэширует generic plan, ломая использование `idx_students_created_at` даже на пустой первой странице!) + `COUNT(*) OVER()` на каждой странице.
  3. **Тяжёлые Viewer-RPC:**
     - `get_viewer_upcoming_courses()` (`105:72-165`): не помечена `STABLE`, сканирует `enrollments` 3 раза в 4-way `UNION` без индексов по датам, затем делает нефильтрованный `LEFT JOIN enrollments ON e.course_id = fd.course_id` — **квадратичный взрыв `O(даты × вся история курса)`**!
     - `get_viewer_students_directory()` (`99:698-777`): не помечена `STABLE`, считает глобальный `ROW_NUMBER()` по **всем** `requested`-записям в базе с PL/pgSQL `course_variant_key()` и агрегирует флаги/записи **до `LIMIT 50`**.
     - `get_student_detail_restricted()` (`105:225`): не помечена `STABLE`, вызывает `get_enrollment_queue_position(e.id)` **на каждую запись студента** (даже `completed`/`withdrawn`!).
     - `get_course_enrollment_counts()` (`44:43-49`): не помечена `STABLE` и использует `COUNT(e.id)` вместо `COUNT(*)`, запрещая Index-Only Scan по `idx_enrollments_course_status`.
- **Решение:**
  1. **Миграция 109:** удалить 4 дубликата индексов; включить `pg_trgm`; добавить stored generated `students.phone_digits` и `students.search_text` + `idx_students_search_text_trgm` (и `idx_students_created_at_id`); добавить композитные индексы `idx_enrollments_course_status_created`, `idx_enrollments_active_created_id`, `idx_enrollments_updated_at_id`, `idx_enrollments_invited_course_date`, GIN `idx_enrollments_invited_dates_gin`, `idx_enrollments_student_status_course`, `idx_invite_dates_date`, `idx_invite_dates_scheduled`, `idx_outcome_call_claims_expires_only`, `idx_admin_todos_created_id`, `idx_audit_log_actor_created`, `idx_audit_log_summary_trgm`.
  2. **Миграция 110:**
     - Переписать `course_variant_key()` в чистую инлайнируемую `LANGUAGE sql IMMUTABLE`.
     - Перевести `get_admin_students_page()` на динамический `EXECUTE format(...)` (чтобы Postgres всегда строил точный план под активные фильтры и `ORDER BY`, используя `idx_students_created_at_id` на первой странице и Bitmap Index Scan по `idx_students_search_text_trgm` при поиске; возвращать `total_count` без `COUNT(*) OVER()` при `offset > 0` или отдельным быстрым подсчётом).
     - Переписать `get_viewer_upcoming_courses()` в 1 проход по отфильтрованным `enrollments` (только активные будущие даты, `make_interval`) с агрегацией по `(course_id, course_date)` до джойна с `courses`/`invite_dates`.
     - В `get_viewer_students_directory()` пагинировать `students` до `LIMIT 50` *до* расчёта `primary_enrollments`/`flag_stats`/`queue_positions` (при не-`queue` сортировках); в `get_student_detail_restricted()` считать очередь одним CTE только для `status = 'requested'`.
     - Пометить все read-only RPC как `STABLE`; заменить `COUNT(e.id)` на `COUNT(*)` в `get_course_enrollment_counts()`.
     - Обновить клиентский вызов `get_admin_students_page` / `get_viewer_students_directory`, если добавится оптимизация `total_count`.
- **Файлы:** `supabase/109_perf_indexes_and_trgm.sql`, `supabase/110_perf_rpc_hot_paths.sql`, `supabase/schema.sql`
- **Чек-лист готовности:**
  - [x] Миграция `109` включает `pg_trgm`, добавляет `students.phone_digits` / `students.search_text` + GIN-индексы `idx_students_search_text_trgm` / `idx_students_phone_digits_trgm` / `idx_audit_log_summary_trgm`, удаляет 4 дубликата + `idx_admin_todos_active_order` и создаёт 16 целевых индексов (`schema.sql` синхронизирован).
  - [x] `get_admin_students_page` переписан на динамический SQL с триграммным поиском, прямым B-tree стримингом по `idx_students_created_at_id`, подсчётом `COUNT(*)` только на `offset = 0` и лимитом до `500`.
  - [x] `get_course_enrollment_counts()` (`STABLE`, `COUNT(*)`), `get_viewer_courses()`, `get_viewer_upcoming_courses()` (1 проход + `LATERAL`, без квадратичного джойна), `get_viewer_course_roster()`, `get_viewer_students_directory()` (пагинация до агрегации) и `get_student_detail_restricted()` оптимизированы в миграции `110` *(прогнать `EXPLAIN (ANALYZE, BUFFERS)` после применения в Supabase)*.

### `P3-2` · Оптимизация триггеров, set-based батч-RPC и сокращение Realtime WAL-шума (Миграция 111)
- **Размер:** `M` · **Миграция БД:** Миграция 111
- **Проблема:**
  1. **`trg_enrollment_confirmed_push` (`33:113-116`):** нет `WHEN`-условия и `UPDATE OF status` — `SECURITY DEFINER`-триггер срабатывает на **каждый** `UPDATE enrollments` (включая заметки, приоритет, батч из 150 `exclude_from_reports` и собственный штамп `confirmed_push_sent_at`), а массовое подтверждение 30 студентов ставит 30 параллельных `pg_net` HTTP-вызовов и не пропускает Undo (`crm.restoring_enrollments`).
  2. **Эхо-петля `update_enrollments_updated_at` (`schema.sql:586`):** когда Edge Function проставляет `confirmed_push_sent_at`, триггер обновляет `updated_at`, запуская **второй Realtime `UPDATE`** всем клиентам и повторный `fetchChangesSince`.
  3. **`trg_prevent_duplicate_course_enrollment` (`99:317-399`):** берёт 32-bit advisory lock и гоняет 2 запроса даже при обычных переходах активной записи (`requested → invited → confirmed → completed`) без смены `course_variant`.
  4. **`trg_normalize_students` (`02:60-81`):** срабатывает на обновление любых колонок (`phone`, `address`, `dob`), хотя нормализует только `first_name`, `last_name`, `email`.
  5. **Построчные циклы `FOR` в RPC:** `restore_enrollments` (`100:719-779` — 2 запроса × N строк), `restore_graduate_outcomes` (`104:324-340`), `restore_outreach_contacts` (`104:368-379`), `mark_students_outcomes_pending` (`15:44-52`), `claim_next_outcome_call` (`102:233-311` — держит advisory locks на пропущенных кандидатах + 2 `EXISTS` на каждого + неиндексированный `DELETE` без `target_type`), `merge_students_unchecked` (`103:98-138, 272` — N+1 `SELECT courses` + лишний `DELETE student_non_duplicates` после `ON DELETE CASCADE`).
  6. **`public_confirm_enrollment` (`87:61-65, 177-243`):** блокирует всю строку `courses FOR UPDATE` (сериализуя подтверждения на *разные* даты одного курса и блокируя правки курса админом!) и делает до 4 отдельных `EXISTS` на ошибочных ветках.
  7. **22 таблицы в `supabase_realtime` (`schema.sql:1218-1238`):** 8 редко меняемых таблиц шаблонов/настроек (`attendance_templates`, `label_templates`, `sicap_templates`, `document_settings`, `certificate_templates`, `pdf_form_templates`, `template_variables`, `document_templates`) держат лишние WAL-подписки на каждой вкладке, а `outcome_call_claims` имеет `REPLICA IDENTITY FULL` (тяжёлый WAL на каждый heartbeat).
- **Решение:**
  1. Пересоздать `trg_enrollment_confirmed_push` с `AFTER UPDATE OF status ... WHEN (NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed' AND NEW.confirmed_push_sent_at IS NULL)` + проверка `crm.restoring_enrollments`.
  2. В `update_enrollments_updated_at`: не трогать `updated_at`, если изменился только `confirmed_push_sent_at`.
  3. В `trg_prevent_duplicate_course_enrollment`: ранний выход на `UPDATE`, если запись уже была активной и `course_variant` не менялся; перейти на 64-bit `hashtextextended`. Сузить `trg_normalize_students` до `UPDATE OF first_name, last_name, email`.
  4. Переписать `restore_enrollments`, `restore_graduate_outcomes`, `restore_outreach_contacts`, `mark_students_outcomes_pending` и фильтрацию кандидатов в `claim_next_outcome_call` на set-based SQL (`jsonb_to_recordset` / `unnest WITH ORDINALITY`); убрать N+1 `courses` и мёртвый `DELETE` в `merge_students_unchecked`; в `public_confirm_enrollment` заменить `courses FOR UPDATE` на per-`(course_id, date)` `pg_advisory_xact_lock` и объединить 4 диагностических `EXISTS` в 1 `bool_or`-запрос.
  5. Провести ревизию публикации `supabase_realtime`: снять с постоянных подписок в `useGlobalRealtimeSync` 8 редко меняемых таблиц шаблонов (обновлять по мутации / при визите вкладки).
- **Файлы:** `supabase/111_perf_triggers_and_batch_rpcs.sql`, `supabase/schema.sql`, `frontend/src/hooks/useGlobalRealtimeSync.ts`
- **Чек-лист готовности:**
  - [ ] Массовый `restore_enrollments` на 50 строк выполняется за 2 SQL-оператора вместо 100.
  - [ ] Обновление `notes` / `is_priority` / `confirmed_push_sent_at` не триггерит `handle_enrollment_confirmed_push` и не шлёт эхо-обновлений.
  - [ ] Два студента, подтверждающие разные даты одного курса, не блокируют друг друга.

### `P3-3` · Ускорение Edge Function `send-push-notification`
- **Размер:** `S` · **Миграция БД:** Миграция 110 (`claim_enrollment_confirmation_push`)
- **Проблема (`supabase/functions/send-push-notification/index.ts`):**
  1. **N+1 HTTP-запросы к GoTrue Auth Admin (`:174-184`):** на каждое подтверждение курса функция делает `Promise.all(userIds.map(id => supabase.auth.admin.getUserById(id)))` — `M` отдельных сетевых вызовов к Auth API вдобавок к 3 последовательным запросам в БД.
  2. **Инициализация на каждый запрос (`:22-29, 114-126`):** `createClient` и `webpush.setVapidDetails` вызываются внутри `Deno.serve` вместо уровня модуля (теряется переиспользование на тёплых воркерах).
  3. **Нет таймаута отправки и N+1 удаление протухших подписок (`:203-228`):** зависший push-endpoint может держать воркер до лимита исполнения, а каждый `404`/`410` удаляется отдельным `DELETE`-запросом.
- **Решение:**
  1. Вызвать 1 новый `service_role`-RPC `claim_enrollment_confirmation_push(p_enrollment_id)` (Миграция 110), который атомарно проверяет свежесть/статус, ставит `confirmed_push_sent_at = now()`, джойнит `students`/`courses` и возвращает активные подписки только админов через прямой SQL-джойн к `auth.users` — **схлопывая `3 + M` сетевых хопов в 1 DB-вызов**.
  2. Вынести `createClient(..., { auth: { persistSession: false, autoRefreshToken: false } })` (или прямой `fetch` к PostgREST RPC для ускорения холодного старта на 100–250 ms) и `webpush.setVapidDetails` на уровень модуля.
  3. Передать `{ TTL: 3600, timeout: 5000 }` в `webpush.sendNotification`, собрать все `404`/`410` ID после `Promise.allSettled` и удалить их **одним** `.delete().in('id', expiredSubIds)`.
- **Файлы:** `supabase/functions/send-push-notification/index.ts`, `supabase/110_perf_rpc_hot_paths.sql`
- **Чек-лист готовности:**
  - [ ] На 10 подписанных админов функция делает ровно 1 запрос к Postgres (и 0 вызовов `auth.admin.getUserById`) + 1 пакетный `DELETE` при наличии протухших подписок.
  - [ ] Недоступный push-endpoint обрывается через 5 с, не вешая функцию.

### `P3-4` · Ускорение Google Apps Script (`Code.gs`) и бесконфликтный `CRM Mirror`
- **Размер:** `L` · **Миграция БД:** Миграция 111 (`bulk_patch_students`, `get_mirror_watermark`)
- **Проблема (`google-apps-script/Code.gs`):**
  1. **Скриптовый лок на 30–60 с блокирует `onFormSubmit` (`Code.gs:45-66, 259, 1278`):** часовой `syncFromSupabase()` держит `LockService.getScriptLock()` всё время скачивания 5 полных таблиц и форматирования листа `CRM Mirror`, хотя пишет только в `CRM Mirror`, а `onFormSubmit` пишет только в Supabase.
  2. **Холостая ежечасная выкачка 5 таблиц + ~88+ Sheets API RPC (`Code.gs:1276-1460`):** нет проверки, менялось ли что-то за час; `_fetchAll` (`:811-824`) качает страницы строго последовательно; в `enrollments`/`student_flags` вложен `course:courses(name)` на 10 000+ строк вместо маленького справочника `courses`; `writeMirror_()` делает `sheet.clear()` и каждый час заново гоняет ~88+ RPC форматирования/ширин/условных правил по 25 колонкам (`applyMirrorRules_` вешает формулу на весь `sheet.getMaxRows()`, включая пустые строки!).
  3. **N+1 `PATCH` в `syncRowsRange()` (`Code.gs:562-600`) и `syncMissingPhoneNumbers()` (`:1674-1799`):** до 50 последовательных `UrlFetchApp.fetch` PATCH-запросов на батч (~15–30 с); `syncMissingPhoneNumbers` скачивает **всех** студентов (без server-side фильтра по пустому телефону), читает все колонки листа и не имеет защиты `MAX_EXECUTION_TIME` (риск падения по 6-мин таймауту GAS).
  4. **Потери в `syncAllRowsBatched`, `addMissingLanguages`, `warmUpCourseCache` и `log_()`:** на каждый 50-строчный батч перечитываются заголовки, `email_opt_outs` (и удаляются по одному), спится `Utilities.sleep(500)` + `ss.toast()`; `addMissingLanguages()` (`:1825, 1854`) вызывает `findMissingLanguages_()` **дважды** (двойная полная выкачка всей БД!); `warmUpCourseCache()` тянет все курсы на каждый `onFormSubmit` вместо `CacheService`; архивный курс в форме шлёт 50 логов и 50 чтений `PropertiesService` за батч (`:900-903`).
- **Решение:**
  1. **Watermark + разделение блокировок:** в начале `syncFromSupabase()` вызывать лёгкий RPC `get_mirror_watermark()` (`MAX(updated_at)` + counts по 5 таблицам) и сравнивать с `LAST_MIRROR_WATERMARK` в `ScriptProperties` — если ничего не менялось, завершать за **< 300 ms**! Не держать `ScriptLock` во время read-only скачивания из Supabase (брать короткий лок только на время записи в `CRM Mirror`, либо разделить логические блокировки `form_sync` и `mirror_write`).
  2. **Быстрый `CRM Mirror` (~88 RPC → 2–3 RPC):** хранить `MIRROR_SCHEMA_VERSION`; на обычном часовом обновлении обновлять только значения `setValues()` + очистку хвостовых строк `clearContent()` + заметку `A1`, не вызывая `sheet.clear()` и цикл форматирования (пересобирать стили/ширины/правила только при смене версии схемы или росте числа строк, ограничивая условное форматирование фактическим `lastRow`). Заменить `course:courses(name)` на однократную загрузку справочника `courses`, предвычислить map статусов для сортировки и качать страницы `_fetchAll` параллельно через `UrlFetchApp.fetchAll()` (узнавая общее число страниц по `Prefer: count=exact` на странице 0).
  3. **Батч-патчи и чистка циклов:** в `syncRowsRange()` и `syncMissingPhoneNumbers()` заменить 1-by-1 `PATCH` на 1 вызов RPC `bulk_patch_students(JSONB)` (или `UrlFetchApp.fetchAll`); в `syncMissingPhoneNumbers()` фильтровать `or=(phone.is.null,phone.eq.,phone.eq.%2B0000000)` на сервере и добавить `MAX_EXECUTION_TIME`; поднять `BATCH_SIZE` до `150`, читать заголовки/лист/`email_opt_outs` один раз на запуск, убрать `Utilities.sleep(500)` на каждом батче.
  4. **Точечные фиксы:** в `addMissingLanguages()` использовать `Prefer: resolution=ignore-duplicates,return=representation` (убрать 2-й полный дамп БД); кэшировать `courses` в `CacheService.getScriptCache()` на 10 мин для `onFormSubmit`; дедуплицировать предупреждения об архивном курсе в памяти за запуск.
- **Файлы:** `google-apps-script/Code.gs`, `supabase/111_perf_triggers_and_batch_rpcs.sql`
- **Чек-лист готовности:**
  - [ ] Пустой часовой запуск `syncFromSupabase()` завершается < 1 с (статус `ok` / `skipped: unchanged` в `sync_runs`).
  - [ ] Полная перезапись `CRM Mirror` (при наличии изменений) занимает < 5 с вместо 30–60 с и не блокирует входящие заявки `onFormSubmit`.
  - [ ] `syncRowsRange()` на батч из 150 строк делает 1 HTTP-вызов вместо 150 последовательных `PATCH`.

---

## 7. Рекомендуемый порядок спринтов, методика замеров и верификация

Каждый спринт самодостаточен, даёт измеримый результат (фиксируемый через `P0-0`) и может уходить отдельным PR:

1. **Спринт 1 — Инструментарий замеров + быстрые победы на фронтенде (`P0-0` … `P0-4`)**  
   Снятие baseline (`?perf=1`, Vitest-микробенчмарки, `npm run build:report`) + починка `React.memo(StatusColumn)`, `ChipScroller` `ResizeObserver`, `DateCalendarPicker`, CPU-бомбы `normalizeCorkAddress` (407 RegExp), 10-секундных штормов `useCallClaims`, `main.tsx` retry, `SYNC_RUNS_QUERY_KEY`, `PendingApprovalsModal`, `StudentList` Select All и `<Activity>` в `ChequeRequisitions`. *(0 миграций БД — мгновенно ощутимая плавность + объективные цифры «До».)*
2. **Спринт 2 — Фундамент БД: RLS InitPlan, индексы и горячие RPC (`P0-6` + `P3-1` + `P0-5` · Миграции 108–110)**  
   Миграции `108–110` (`pg_trgm`, `change_enrollment_status`, `get_outreach_contacts`, `get_outcome_graduates`, `get_viewer_*`, лёгкие RPC бейджей/поставщиков/сводки) + уборка 31 короткого `staleTime` и схлопывание 4 Realtime-каналов в 1 (22 → 14 таблиц).
3. **Спринт 3 — Плавность 60 fps: рендеринг, виртуализация, ввод и CSS (`P1-1` … `P1-5`)**  
   Декомпозиция `App.tsx` + гибридный `<Activity>` (5 core + 1–2 LRU), отказ от двойного Mobile+Desktop DOM, виртуализация `OutcomesList`/`OutreachLists`/`StudentList`/`ViewerCourseRoster`/`Todos`, плавный поиск, чистка `transition-all`/`backdrop-blur`/`Tooltip`/`auto-animate`/`DragOverlay` (с сохранением frosted-хедера и GPU-переходов), ускорение сортировок и `Intl`.
4. **Спринт 4 — Бандл, оптимистичный UX и поэтапная загрузка данных (`P2-1`, `P2-4`, `P2-5`)**  
   Починка code-splitting (убрать утечки 133.7 KB + 246.4 KB + TipTap) и `vite.config.ts`, точный `useTabPrefetch`, оптимистичные мутации на всех частых действиях, объединение запросов `invite_dates`/`email_opt_outs`, сужение `select('*')`, поэтапная загрузка всех `enrollments` частями без конкуренции с Фазой 1 и чистка фоновых поллингов.
5. **Спринт 5 — Тяжёлые клиентские движки: Word / PDF / OCR (`P2-2`, `P2-3`)**  
   Снятие 500ms-задержек, two-pass DOM в `docxPreview`/`certificates`, `IntersectionObserver` + очистка GPU-canvas в `PdfPage`, Web Worker для `pdf-lib` и OCR-предобработки, тёплый кэш Tesseract-воркера, `STORE`-ZIP в `documentPdf`, плавный `TemplateEditor` и `EmailEditor`.
6. **Спринт 6 — Триггеры, Edge Function и Google Apps Script (`P3-2`, `P3-3`, `P3-4` · Миграция 111)**  
   Оптимизация триггеров и set-based батч-RPC, 1-hop `send-push-notification` и скоростной бесконфликтный `Code.gs` + `CRM Mirror`.

### Как фиксировать «До / После» на каждом спринте
1. **Бандл (`npm run build:report`):** raw/gzip размеры entry-чанка `App`, всех vendor-чанков и автоматическая проверка отсутствия утечек (`documentRender`, `StudentDetail`, `tiptap`, `pizzip`).
2. **Сеть и рантайм (`?perf=1` → `window.__CRM_PERF__.report()`):**
   - Холодный старт Dashboard (кол-во HTTP-запросов, перенесённые KB, число WS-каналов, LCP);
   - Возврат по кругу через 5 вкладок спустя > 2 минуты (цель — **0 запросов**);
   - INP и Long Tasks > 50 ms на Drag & Drop, чекбоксах Доски и быстром вводе в поиск (`Todos`, `Students`, `Outcomes`, `Analytics → DrillDownModal`, `Cmd+K`);
   - Прокрутка `OutcomesList` (600+ строк) и 20-страничного PDF в `InvoicePreview`/`PreviewModal`;
   - Массовый OCR (3–5 сканов) и генерация 50 PDF Forms (включая проверку в фоновой вкладке).
3. **Микробенчмарки (`npm run test:run -- perfBenchmarks`):** время (мс) на 5 000–10 000 записях для `normalizeCorkAddress`, сортировок и фильтров.
4. **База данных:** `EXPLAIN (ANALYZE, BUFFERS)` на `change_enrollment_status`, `get_admin_students_page`, `get_outreach_contacts`, `get_outcome_graduates`, `get_viewer_upcoming_courses` + выборка топ-запросов из `pg_stat_statements`.
5. **Apps Script и Push:** длительность и статус `syncFromSupabase` / `syncAllRecent` в таблице `sync_runs` (и логах Edge Function).

### Стандарт проверки для каждого PR
Перед мерджем каждого спринта обязательно прогонять CI-пайплайн в `frontend/`:
```bash
npm run test:run     # Vitest + Testing Library + perfBenchmarks
npm run lint         # ESLint (--max-warnings 0)
npm run build:report # TypeScript strict + Vite production build + контроль чанков
```
И для каждой миграции `supabase/108..111`: проверка идемпотентности (повторный прогон без ошибок), `EXPLAIN (ANALYZE, BUFFERS)` до/после, проверка RLS-изоляции по всем ролям (`admin` / `viewer` / `outreach` / `forms` / `anon`) и актуализация `supabase/schema.sql`.

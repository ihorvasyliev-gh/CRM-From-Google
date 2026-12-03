# CCP CRM — Мастер-план QOL-улучшений

> **Статус:** В реализации (Спринты 1–2 / P0–P1 завершены)  
> **Охват:** Вся CRM — Frontend (`React 19 / TS / Tailwind 4`), Supabase Migrations (`103+`), Google Apps Script (`Code.gs`)  
> **Целевая аудитория:** Несколько администраторов + активные роли `viewer`, `outreach`, `forms` + участники на публичных страницах  
> **Ключевые ограничения из интервью (`/grill-me`):**
> - Основной стек коммуникаций — **Outlook Desktop + WhatsApp** (отдельный Webmail-режим `forceHelper` не добавляем).
> - Публичные страницы (`/c/:token`, `/status`) остаются **строго на английском**; анонимный self-service `decline` не возвращаем (отозван в миграции 53 ради безопасности — оставляем безопасный `mailto:` с настраиваемым организатором).
> - Многодневные курсы автоматически завершаются **последним днём сессии** + возможность поправить дату на уже завершённой карточке (без модалки на каждый клик).
> - Метрика **«Working after the course»** везде синхронна: главный показатель — **`working / responded`**, рядом подписью — **`working / asked`**.
> - Горячие клавиши `1–9` сохраняются без ломки привычки; добавляем `T` (быстрый To-Do), `A` (Pending Approvals), сворачиваемый сайдбар и компактный колокольчик уведомлений.
> - `Code.gs` + `CRM Mirror` обновляются полностью (включая таблицу `sync_runs` и доп. колонки в Mirror).

---

## Содержание

1. [Уже реализованный QOL-базис (не дублировать)](#1-уже-реализованный-qol-базис-не-дублировать)
2. [Карта новых миграций Supabase (103–107)](#2-карта-новых-миграций-supabase-103107)
3. [Фаза P0 — Критичные баги, потеря данных и расхождения](#3-фаза-p0--критичные-баги-потеря-данных-и-расхождения)
4. [Фаза P1 — Ежедневные Quick Wins](#4-фаза-p1--ежедневные-quick-wins)
5. [Фаза P2 — Глубокий QOL по модулям](#5-фаза-p2--глубокий-qol-по-модулям)
6. [Фаза P3 — Сквозные мосты, автоматизация и надёжность синка](#6-фаза-p3--сквозные-мосты-автоматизация-и-надёжность-синка)
7. [Рекомендуемый порядок внедрения и верификация](#7-рекомендуемый-порядок-внедрения-и-верификация)

---

## 1. Уже реализованный QOL-базис (не дублировать)

Перед стартом любой задачи важно учитывать, что в кодовой базе уже работают следующие механизмы:

- **Навигация и Shell:** `Ctrl/⌘+K` (`CommandPalette`), `?` (`KeyboardShortcutsModal`), `/` (фокус поиска), `N`/`E`, `1–9`, `Ctrl/⌘+Shift+D` (тема), `Ctrl/⌘+Shift+C` (плотность), React `<Activity>` для 9 админ-вкладок, hover/idle prefetch (`useTabPrefetch`), `?student=<id>` и `?todo=<id>` deep-links, глобальный Realtime (`useGlobalRealtimeSync`), `UpdateNotice`.
- **Доска записей:** двухфазная загрузка (`useEnrollments`), очереди `#N` на каждый язык, `@tanstack/react-virtual` (≥48 карточек), сворачиваемые колонки на `xl+`, Top-N выборщик очереди, `Shift+Click`, Drag & Drop пачки карточек, живой таймер дедлайна, 7-секундный Undo с проверкой конкурентных правок (`restore_enrollments`), `SecondaryPanel` (Withdrawn/Rejected), `SessionScheduleEditor` и мульти-даты в приглашениях.
- **Коммуникации:** Outlook-safe HTML движок (`emailTemplates.ts`), авто-перехват длинных `mailto:` (>1800 символов) через `BulkEmailModal`, глобальный `email_opt_outs`, 7-дневные и day-before напоминания на Dashboard.
- **Outcomes & Call Mode:** живые колл-локи (`outcome_call_claims` + Broadcast + 10-мин TTL), `OutcomeCallModeModal` с атомарным `claim_next_outcome_call`, мобильный bottom-sheet фильтров, External Lists (Action 11) с умным импортом и `In CRM` меткой.
- **Инструменты:** Documents Studio с Web Worker, Live `.docx` превью и пресетами курсов; PDF Forms с авто-матчингом Excel, re-anchoring новых ревизий PDF и PDF→Word конвертером; Cheque Requisitions с OCR, click-to-pick, памятью поставщиков и контролем лимита €5 000; публичные `/certificates` с библиотекой шаблонов и PDF-рендером; Settings с TipTap Email Studio и `audit_log` (миграция 100).

---

## 2. Карта новых миграций Supabase (103–107)

Все миграции должны быть идемпотентными, с `SECURITY DEFINER`, фиксированным `SET search_path`, корректными RLS-политиками и `NOTIFY pgrst, 'reload schema'`.

| № | Файл | Назначение | Какие задачи разблокирует |
| :-: | :--- | :--- | :--- |
| **103** | `supabase/103_merge_and_public_settings.sql` | 1) Добавить `email = COALESCE(NULLIF(TRIM(email), ''), v_duplicate.email)` в `merge_students_unchecked()`. 2) Добавить публично-читаемые (через безопасный RPC `get_public_org_contact()`) поля контактов организатора (email, display name) в `app_config` / `user_settings`. 3) Расширить `resolve_confirmation_token()` возвратом `course_description`, `course_details`, `requires_english`, `response_days` и добавить RPC `check_outreach_list_exists(UUID)`. 4) Обновить `list_app_users()` для возврата `full_name` из `raw_user_meta_data`. | `P0-6`, `P2-17`, `P2-18`, `P2-15` |
| **104** | `supabase/104_outcomes_calls_and_phone_only_outreach.sql` | 1) Добавить `call_attempts INT NOT NULL DEFAULT 0` и `notes TEXT` в `employment_status` + `call_attempts INT NOT NULL DEFAULT 0` в `outreach_contacts` (`notes` уже есть). 2) Обновить `get_outcome_graduates()` и `outreach_contacts_view` (добавить `call_attempts`, `notes`, а для `outreach_contacts_view` ещё и `crm_outcome_status` / `crm_is_working` из `employment_status`). 3) Сделать `outreach_contacts.email` nullable, заменить unique-индекс на частичный `WHERE email IS NOT NULL AND btrim(email) <> ''` + добавить частичный индекс/дедуп по нормализованному `phone` при пустом email; обновить `import_outreach_contacts` и `mark_outreach_contacts_pending`. 4) Добавить батчевый RPC для `outcomeUndo` (или разрешить bulk update одним запросом). | `P2-7`, `P2-8`, `P2-9` |
| **105** | `supabase/105_viewer_sessions_and_archive.sql` | 1) Обновить `get_viewer_courses()` и `get_viewer_upcoming_courses()`: отфильтровать/пробросить `c.archived_at`, а в `get_viewer_upcoming_courses()` привязать расписание из `course_sessions` (`location`, `start_time`, `end_time`, `days`). 2) Обновить `get_student_detail_restricted()`: вернуть `invited_dates` и расписание сессий (`course_sessions`). | `P2-16` |
| **106** | `supabase/106_course_sessions_and_variant_edit.sql` | 1) Безопасный админский RPC `delete_invite_date(p_course_id, p_date)` (удаляет дату из `invite_dates` и `course_sessions`, проверяя отсутствие активных записей или с явным флагом) и `reschedule_cohort_session(...)` (копирует `course_sessions` на новую дату). 2) Убедиться, что `UPDATE enrollments SET course_variant = ...` корректно работает с триггером из миграции 99 (`prevent_duplicate_course_enrollment`) без сброса `created_at`. 3) Расширить `get_admin_students_page` фильтрами гигиены (`p_missing_field`, `p_has_flags`). | `P2-1`, `P2-2`, `P2-5` |
| **107** | `supabase/107_sync_runs_observability.sql` | 1) Таблица `public.sync_runs` (`id`, `started_at`, `finished_at`, `source` (`form_submit`/`recent`/`full`/`mirror`), `status` (`ok`/`warn`/`error`), `processed_count`, `skipped_count`, `created_courses`, `message`, `details JSONB`). 2) RLS: `SELECT` только для админов (`is_app_admin()`); запись от `service_role` (Google Apps Script). 3) Авто-очистка записей старше 90 дней / хранение последних 200 записей. | `P3-5` |

---

## 3. Фаза P0 — Критичные баги, потеря данных и расхождения

Задачи с максимальным риском тихой потери данных, сломанных кнопок, нарушения правил opt-out или неверных цифр в отчётах. Рекомендуется закрыть первыми.

### `P0-1` · Кнопка «View» в `Analytics → Course combinations` не открывает карточку студента
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `App.tsx:761` передаёт `onOpenStudentDetail` в `Analytics`, поэтому локальный `<StudentDetail>` в `Analytics.tsx:316` скрыт (`!onOpenStudentDetail && ...`). При этом `MultiCourseCompletersTab` (`Analytics.tsx:271`) получает `onOpenStudent={setSelectedStudent}` вместо `onOpenStudentDetail(student.id)` — клик по «View» вообще ничего не делает.
- **Решение:** Пробрасывать `student => onOpenStudentDetail ? onOpenStudentDetail(student.id) : setSelectedStudent(student)` аналогично `DrillDownModal` (`Analytics.tsx:307-313`).
- **Файлы:** `frontend/src/components/Analytics.tsx`
- **Чек-лист готовности:**
  - [x] Клик по «View» в `Course combinations` открывает глобальную карточку `StudentDetail` и синхронизирует `?student=<id>`.
  - [x] Автономный рендер `Analytics` без `onOpenStudentDetail` продолжает работать.
  - [x] Добавлен регрессионный тест.

### `P0-2` · `copyEmailsToClipboard` в Analytics игнорирует отписавшихся (`email_opt_outs`)
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `analyticsUtils.ts:458-464` (используется в `DrillDownModal.tsx:69-74` и `MultiCourseCompletersTab.tsx:170-175`) не фильтрует `email_opt_outs`, склеивает адреса через `, ` вместо `; ` (в отличие от Outlook-стандарта CRM), не обрабатывает отказ буфера и показывает «Copied!» даже при 0 валидных адресов.
- **Решение:** Фильтровать адреса через `email_opt_outs` (показывать в тосте, сколько отписавшихся и без email пропущено), склеивать через `; `, делать `await navigator.clipboard.writeText(...)` с обработкой ошибок и не показывать «Copied!», если список пуст.
- **Файлы:** `frontend/src/components/Analytics/analyticsUtils.ts`, `frontend/src/components/Analytics/DrillDownModal.tsx`, `frontend/src/components/Analytics/MultiCourseCompletersTab.tsx`
- **Чек-лист готовности:**
  - [x] Отписавшиеся адреса никогда не попадают в буфер из `DrillDownModal` и `MultiCourseCompletersTab`.
  - [x] Разделитель `; `, тост сообщает количество скопированных и пропущенных.
  - [x] Покрыто unit-тестами.

### `P0-3` · Синхронизировать формулу «Working after the course» и починить 4 бага в Analytics
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. `Overview.tsx:93` считает KPI «Working after the course» как `working / responded`, а `OutcomesCard` (`Overview.tsx:421`), `SummaryReportSheet.tsx:152`, `analyticsExcel.ts:62` и `narrative.ts` считают `working / asked` — на экране и в PDF за тот же период разные проценты.
  2. Фильтр курса в `Overview` передаётся в `MultiCourseCompletersTab` (`Analytics.tsx:271`), молча обнуляя «2+ курса».
  3. `MultiCourseCompletersTab.tsx:99-103, 202` не сбрасывает и не зажимает `currentPage` при смене данных (`useAllTimeData`).
  4. `multiCourseUtils.ts:108-117` оставляет первую, а не последнюю дату завершения; `MultiCourseCompletersTab.tsx:81, 149` проверяет несуществующую строку `'Unknown / Outside Cork'`.
- **Решение:**
  1. Везде (KPI-плитка, `OutcomesCard`, `SummaryReportSheet`, `analyticsExcel`, `narrative`) главным выводить **`working / responded`** (реальная занятость среди ответивших) и рядом подписью **`working / asked`** (доля от всех опрошенных).
  2. Передавать в `MultiCourseCompletersTab` все неигнорируемые записи без фильтра одного курса (или показывать явный баннер, если фильтр курса активен, и сбрасывать его).
  3. Зажать `currentPage = Math.min(currentPage, totalPages)` и сбрасывать на `1` при смене `useAllTimeData`.
  4. Сравнивать `completed_date` при дедупликации и синхронизировать константы неизвестных районов с `normalizeCorkAddress`.
- **Файлы:** `frontend/src/components/Analytics.tsx`, `frontend/src/components/Analytics/Overview.tsx`, `frontend/src/components/Analytics/SummaryReportSheet.tsx`, `frontend/src/components/Analytics/analyticsExcel.ts`, `frontend/src/components/Analytics/narrative.ts`, `frontend/src/components/Analytics/MultiCourseCompletersTab.tsx`, `frontend/src/components/Analytics/multiCourseUtils.ts`
- **Чек-лист готовности:**
  - [x] Цифра «Working after the course» идентична на экране, в PDF-отчёте и в Excel (главная `working / responded` + подпись `working / asked`).
  - [x] Выбор курса на Overview не ломает вкладку `Course combinations`.
  - [x] Все 4 бага покрыты unit/component тестами.

### `P0-4` · Защита от потери несохранённых правок в `TodoDetailModal` и синхронизация Realtime
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `TodoDetailModal.tsx:142-154, 256` вычисляет `isDirty` и показывает индикатор «Unsaved changes», но закрывается по `Esc`, клику по фону, `Close`, `Open board` и `Open profile` без подтверждения — правки молча теряются. Также открытая карточка не обновляется при правках другого админа по Realtime, а клик по чек-боксу спамит тостом «Changes saved» и не откатывается при ошибке.
- **Решение:** Добавить `ConfirmDialog` («Discard unsaved changes?») при любом закрытии с `isDirty` (как в `StudentModal`); синхронизировать поля модалки с Realtime-обновлениями (если поле не тронуто локально, иначе показать баннер «Updated by colleague — Reload»); тихое сохранение чек-листа с откатом при ошибке; `Ctrl/Cmd+Enter` для сохранения всей модалки.
- **Файлы:** `frontend/src/components/Todos/TodoDetailModal.tsx`, `frontend/src/components/Todos.tsx`
- **Чек-лист готовности:**
  - [x] Закрытие `TodoDetailModal` с несохранёнными правками спрашивает подтверждение.
  - [x] Изменения коллеги по Realtime видны без переоткрытия.
  - [x] Переключение пунктов чек-листа не спамит тостами и корректно откатывается при ошибке сети.

### `P0-5` · Сломанная кнопка «Open {duplicate}» в `StudentModal` и пропадающие `Edit`/`Delete` в глобальном `StudentDetail`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. В `StudentList.tsx:386-393` (`openExistingStudent`) вызывается локальный `setDetailStudent`, который подавлен в `line 755` при наличии `onOpenStudentDetail` от `App.tsx:746` — кнопка «Open {name}» при дубле просто закрывает модал. В глобальном `StudentModal` (`App.tsx:865-872`) `onOpenExisting` вообще не передаётся.
  2. При открытии `StudentDetail` откуда угодно, кроме `StudentList` (`Cmd+K`, Dashboard, Доска, Outcomes, Todos, `?student=<id>`), `studentDetailActions` равен `null` (`App.tsx:260-289`), поэтому пропадают кнопки `Edit` и `Delete`, а `first_name`/`last_name` в `StudentDetail.tsx:574-583` не редактируются инлайн.
- **Решение:**
  1. Исправить `openExistingStudent` в `StudentList` на вызов `onOpenStudentDetail ?? setDetailStudent` и передать `onOpenExisting={handleOpenStudentDetail}` в глобальный `StudentModal` в `App.tsx`.
  2. В `App.tsx` дать глобальные обработчики редактирования (общий `StudentModal` для edit) и удаления (с cascade-aware `ConfirmDialog`), а в `StudentDetail` добавить инлайн-редактирование имени/фамилии (кнопка-карандаш рядом с заголовком, оставив клик по имени для копирования).
- **Файлы:** `frontend/src/App.tsx`, `frontend/src/components/StudentList.tsx`, `frontend/src/components/StudentDetail.tsx`, `frontend/src/components/StudentModal.tsx`
- **Чек-лист готовности:**
  - [x] Кнопка «Open {duplicate}» работает и из `StudentList`, и из глобального `StudentModal` (`N` / Dashboard / `Cmd+K`).
  - [x] `Edit`, `Delete` и инлайн-правка имени доступны в `StudentDetail` вне зависимости от страницы, с которой карточка открыта.

### `P0-6` · Безопасность слияния (`MergeModal` + SQL `email` coalesce) и предсказуемый preview
- **Размер:** `M` · **Миграция БД:** Миграция 103
- **Проблема:**
  1. `merge_students_unchecked()` (`supabase/99_merge_undo_and_indexes.sql:298-307`) авто-подставляет пустые `first_name`, `last_name`, `phone`, `address`, `eircode`, `dob` от дубля, но **пропускает `email`** (если у primary email пустой, email дубля теряется).
  2. В `MergeModal.tsx:50-62, 258-282` карточки Step 2 не показывают количество записей/курсов, флагов и employment outcome каждого профиля (непонятно, кого выбирать основным), а diff-таблица не показывает явно, что пустые поля primary будут автоматически дополнены значениями дубля.
- **Решение:**
  1. В миграции 103 добавить `email = COALESCE(NULLIF(TRIM(email), ''), v_duplicate.email)` в `merge_students_unchecked()` (после удаления дубля, чтобы не словить unique-конфликт).
  2. В `MergeModal` на Step 2 подгрузить и показать сводку по обоим профилям (активные/завершённые курсы, флаги, статус трудоустройства), авто-подсветить бейджем «Auto-filled from duplicate» пустые поля primary (с возможностью отменить) и предложить вероятных дублей (`similarity.ts`) на Step 1.
  3. После успешного слияния обновлять открытый `StudentDetail` на выжившую запись вместо закрытия.
- **Файлы:** `supabase/103_merge_and_public_settings.sql`, `frontend/src/components/MergeModal.tsx`, `frontend/src/components/StudentDetail.tsx`
- **Чек-лист готовности:**
  - [x] Слияние профиля с пустым email и дубля с email сохраняет email.
  - [x] На Step 2 видны курсы, флаги и outcome обеих карточек; явно показано, что перенесётся в итоговую запись.

### `P0-7` · Починка `BulkEmailModal` (буфер HTML), `ConfirmDateModal` (чужие даты) и `Viewer CommandPalette`
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:**
  1. `BulkEmailModal.tsx:342` всегда пишет «HTML template is already on your clipboard — press Ctrl+V», даже после того как пользователь нажал `Copy all BCC` или `Copy Subject` (перезаписав буфер!), плюс хардкодит `Ctrl+V` вместо `kbdLabel('Mod', 'V')`.
  2. `EnrollmentBoard.tsx:142-150` + `ConfirmDateModal.tsx:44, 96` при смене курса мигают старыми `savedInviteDates` и не передают `courseIdOverride` в `getDateStats`.
  3. `CommandPalette.tsx:266-271` для роли `viewer` пропускает пункт `4 · External Lists`.
  4. `emailTemplates.ts:553` в тексте опроса трудоустройства всё ещё пишет устаревшее `"Is it full-time or part-time?"` (хотя типов занятости уже 4).
  5. `Toast.tsx:18` рисует иконку Undo (`RotateCcw`) даже на кнопках `"Open"` (To-Do уведомления).
- **Решение:**
  1. В `BulkEmailModal`: отслеживать состояние буфера (`html` / `bcc` / `subject`), автоматически перекопировать HTML перед `Open in Email App` (или подсветить кнопку «Re-copy HTML body» при перезаписи буфера), добавить вкладку/раскрывашку предпросмотра HTML-письма, исправить `kbdLabel('Mod', 'V')`, генерировать читаемый `text/plain` fallback.
  2. В `ConfirmDateModal`: очищать список дат при смене `courseId` (показывая краткий скелетон) и передавать `people[0]?.course_id` в `getDateStats`.
  3. В `CommandPalette`: добавить `External Lists` (`shortcut: '4'`) в `viewerNavs`.
  4. Обновить формулировку вопроса в `emailTemplates.ts:553` на актуальную (`"What type of work is it? (Full-time, part-time, self-employed, CE/TUS)"`).
  5. В `Toast.tsx`: показывать `RotateCcw` только если действие является Undo (или через опциональный `actionKind: 'undo' | 'navigate'`).
- **Файлы:** `frontend/src/components/BulkEmailModal.tsx`, `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/EnrollmentBoard/ConfirmDateModal.tsx`, `frontend/src/components/CommandPalette.tsx`, `frontend/src/lib/emailTemplates.ts`, `frontend/src/components/Toast.tsx`
- **Чек-лист готовности:**
  - [x] `BulkEmailModal` не вводит в заблуждение о содержимом буфера и перекопирует HTML при открытии батча.
  - [x] `ConfirmDateModal` никогда не показывает даты и лимиты предыдущего курса.
  - [x] У Viewer в `Cmd+K` есть все 5 разделов (`1–5`).

---

## 4. Фаза P1 — Ежедневные Quick Wins

Быстрые высокоэффективные улучшения (преимущественно фронтенд), которые сразу экономят десятки кликов каждый день.

### `P1-1` · Синхронизация напоминаний доски с Dashboard + Undo для «I've sent it»
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `useInviteFlow.ts:156-215` (`sendReminderEmail`) с доски не записывает `reminder_sent_at` / `reminder_tomorrow_sent_at` в `invite_dates` — баннер на Dashboard продолжает висеть, а на доске не видно, отправлено ли напоминание. На Dashboard случайный клик по «I've sent it» (`Dashboard.tsx:266-278`) необратим (нет Undo), а название курса не кликается.
- **Решение:**
  - При отправке напоминания с доски показывать в тосте действие «Mark reminder sent» (или авто-предложение), а на шапках дат `Confirmed` показывать компактный бейдж `Reminded (7d / 1d)`.
  - На `SendRemindersBanner`: сделать курс/дату кликабельными (переход на доску на эту когорту), отмечать «Draft opened» после клика `Send reminder`, и добавить 8-секундный **Undo** тост при нажатии `I've sent it` (сброс колонки обратно в `null`).
- **Файлы:** `frontend/src/hooks/useInviteFlow.ts`, `frontend/src/components/Dashboard.tsx`, `frontend/src/components/Dashboard/SendRemindersBanner.tsx`, `frontend/src/components/EnrollmentBoard/StatusColumn.tsx`
- **Чек-лист готовности:**
  - [x] Отметка «I've sent it» откатывается кнопкой Undo.
  - [x] Напоминания, отправленные с доски, можно в 1 клик синхронизировать с баннером Dashboard, а статус отправки виден на когорте.

### `P1-2` · Dashboard: честная лента активности, ёмкость на Upcoming Cohorts и кликабельность карточек
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. `dashboardUtils.ts:229-240` сортирует и группирует `Recent Activity` только по `created_at` — студент, подавший заявку месяц назад и подтвердивший место сегодня, тонет внизу списка.
  2. `UpcomingCohortsCard` не показывает `max_capacity` / «Full», время/место сессии (`useCourseSessions`) и открытые To-Do по когорте, а при >12 сессий молча обрезает список.
  3. `ExpiredInvitesCard`: стрелка перехода (`line 94`) не передаёт `inviteFilter`; при ≤5 записях пропадает «View all in Kanban»; на строках нет быстрых Call / WhatsApp / Copy email.
  4. `TodoSummaryCard`: красный бейдж «N overdue» не кликается, нет фильтра «Мои / Команда». `StatusBreakdownCard`: сектора SVG-бублика не кликаются. Поиск в ленте не очищается по `Esc`.
- **Решение:**
  1. В `buildActivityGroups` использовать дату последнего релевантного события (`completed_at` / `confirmed_at` / `invited_at` / `updated_at` / `created_at`) согласно текущему статусу (с фильтром `withdrawn`/`rejected` по желанию).
  2. В `UpcomingCohortsCard`: подтянуть `max_capacity`, время/место из `useCourseSessions`, счётчик открытых To-Do по `(course_id, date)` и кнопку `+ To-Do` при наведении.
  3. В `ExpiredInvitesCard`: передавать `{ courseId, inviteFilter }` в навигацию, всегда показывать «Open in Board →», добавить inline-кнопки Call / WhatsApp / Copy email.
  4. Сделать кликабельными сектора `StatusBreakdownCard`, бейдж `overdue` и добавить переключатель `My / All` в `TodoSummaryCard`, `Esc`-очистку в поиске ленты.
- **Файлы:** `frontend/src/components/Dashboard/dashboardUtils.ts`, `frontend/src/components/Dashboard/UpcomingCohortsCard.tsx`, `frontend/src/components/Dashboard/ExpiredInvitesCard.tsx`, `frontend/src/components/Dashboard/TodoSummaryCard.tsx`, `frontend/src/components/Dashboard/DashboardActivityFeed.tsx`, `frontend/src/components/Dashboard/StatusBreakdownCard.tsx`
- **Чек-лист готовности:**
  - [x] Сегодняшние подтверждения и завершения отображаются в группе «Today».
  - [x] На Upcoming Cohorts видны `confirmed/max`, время/место и связанные To-Do.
  - [x] Из `ExpiredInvitesCard` можно позвонить/написать в WhatsApp или перейти сразу на отфильтрованные просроченные приглашения.

### `P1-3` · Подавление само-пушей, кликабельные уведомления и компактный «Колокольчик» в шапке
- **Размер:** `M` · **Миграция БД:** Нет (локальный/session-буфер + Realtime; опционально хранение последних 30 событий в `localStorage`)
- **Проблема:** `useConfirmationNotifier.ts:36-88` срабатывает даже когда админ сам руками подтвердил 15 студентов на доске (15 лишних пушей себе же!), не показывает ин-апп тост, не переходит по клику на уведомление и не предупреждает, когда когорта достигла `max_capacity`.
- **Решение:**
  - Регистрировать локальные id подтверждений (как `suppressSelfWrite` в `useTodos.ts`), чтобы ручные подтверждения на доске не слали уведомления тому же админу.
  - Добавить компактную иконку **Колокольчика** в топ-баре (рядом с `Search…`) со счётчиком непрочитанного и выпадающей лентой последних событий: онлайн-подтверждения студентов (с датой курса), заполнение когорты до 100% (`Cohort Full!`), назначенные To-Do и комментарии.
  - Клик по уведомлению (и по OS `Notification.onclick`) фокусирует окно и открывает нужного студента, когорту или To-Do. Добавить ин-апп тост при живом онлайн-подтверждении.
- **Файлы:** `frontend/src/hooks/useConfirmationNotifier.ts`, `frontend/src/lib/notifications.ts`, `frontend/src/hooks/useTodos.ts`, `frontend/src/components/NotificationBell.tsx` (новый), `frontend/src/App.tsx`
- **Чек-лист готовности:**
  - [x] Массовое ручное подтверждение на доске не вызывает шквал пушей самому себе.
  - [x] Онлайн-подтверждение студента попадает в Колокольчик и в ин-апп тост; при заполнении последнего места выводится отдельный алерт.
  - [x] Клик по уведомлению переходит прямо к когорте/задаче.

### `P1-4` · Сворачиваемый сайдбар, глобальный быстрый To-Do (`T`), хоткей `A` и апгрейд `Cmd+K`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:** Сайдбар 224px нельзя свернуть (съедает ширину на Kanban, таблицах и 2-панельном редакторе чеков); в карточке аккаунта сайдбара показывается голый email вместо `full_name`; создание To-Do с любой страницы уводит на `/todos`; в `Cmd+K` нет «New Enrollment», поиска по To-Do, поиска поставщиков чеков, `Settings → Activity Log`, недавних студентов, а архивные курсы не отфильтрованы.
- **Решение:**
  - Сделать сворачиваемый сайдбар (`224px ⇄ 64px` icon rail с `Tooltip`, состояние в `localStorage`); показывать `staffNameOf(user)` и клик-переход в `Settings → General` на карточке профиля.
  - Добавить глобальный `QuickTodoModal` (хоткей `T`, кнопка `+ To-Do` в `StudentDetail`, на когортах доски и на Dashboard `TodoSummaryCard`), чтобы создавать задачи без потери текущей страницы; добавить хоткей `A` для `PendingApprovalsModal` (обновить `KeyboardShortcutsModal`).
  - Расширить `CommandPalette`: добавить «New Enrollment» (`E`), «Settings → Activity Log», поиск по активным **Team To-Do** и **Поставщикам чеков**, секцию **Recent students** (последние 5 открытых), кнопку «Показать все совпадения в Students →» и скрыть/пометить архивные курсы (`archived_at`).
- **Файлы:** `frontend/src/App.tsx`, `frontend/src/hooks/useGlobalHotkeys.ts`, `frontend/src/components/CommandPalette.tsx`, `frontend/src/components/KeyboardShortcutsModal.tsx`, `frontend/src/components/Todos/QuickTodoModal.tsx` (новый)
- **Чек-лист готовности:**
  - [x] Сайдбар сворачивается в компактный rail на десктопе и запоминает состояние.
  - [x] Хоткей `T` открывает создание To-Do поверх любой страницы; хоткеи `1–9` работают как раньше.
  - [x] `Cmd+K` ищет To-Do, поставщиков, недавних студентов, открывает `New Enrollment` и `Activity Log`.

### `P1-5` · Доска: `Ctrl/Cmd+Z` для Undo, фикс переключателя Multi-date, «Подряд N дней» и пресеты флагов
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:**
  1. У 7-секундного Undo статусов нет клавиатурного `Ctrl/Cmd+Z`.
  2. В `InviteDateModal.tsx:143` включение «Multiple dates» сбрасывает уже выбранную первую дату.
  3. В `SessionScheduleEditor.tsx:184` `+ Add day` всегда прыгает на `+7 дней` — неудобно для курсов, идущих 2–5 дней подряд.
  4. `EnrollmentBoard.tsx:305-308` при клике Flag на карточке не предвыбирает курс этой карточки, а в `StudentFlagModal` нет быстрых пресетов причин.
  5. В `CourseList.tsx:289-309` архив курсов скрыт `hidden md:flex` на мобильном; `StatusBar` статусы не кликаются; `CourseModal.tsx:247-252` сравнивает `max_capacity` с суммой подтверждённых по *всем* датам сразу.
- **Решение:**
  1. Подключить `Ctrl/Cmd+Z` на доске (когда не в input и активен Undo-снимок).
  2. При переключении `multiDate = true` копировать `inviteDate` в `inviteDates` (если выбран).
  3. В `SessionScheduleEditor` добавить быстрый генератор «Подряд N дней» рядом с «Раз в неделю × N», а `+ Add day` по умолчанию ставить `+1 день` (если предыдущий интервал не 7 дней).
  4. Передавать `enrollment.course_id` в `openFlagModal` и добавить чипы причин (`No-show`, `Cancelled late`, `Failed exam`, `Needs interpreter`).
  5. Вынести переключатель архива курсов в мобильный layout, сделать статусы на карточке курса кликабельными (`initialStatus`), проверять `max_capacity` по максимальной *одной дате*, а не сумме всех дат; добавить сортировку каталога курсов (A–Z / По очереди Requested / По активности) и кнопку «Duplicate course».
- **Файлы:** `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/hooks/useInviteFlow.ts`, `frontend/src/components/EnrollmentBoard/InviteDateModal.tsx`, `frontend/src/components/EnrollmentBoard/SessionScheduleEditor.tsx`, `frontend/src/components/EnrollmentBoard/StudentFlagModal.tsx`, `frontend/src/components/CourseList.tsx`, `frontend/src/components/CourseModal.tsx`
- **Чек-лист готовности:**
  - [x] `Ctrl/Cmd+Z` отменяет последнее перемещение на доске пока активен тост.
  - [x] Включение Multi-date сохраняет уже выбранную дату.
  - [x] Многодневные курсы подряд настраиваются в 1 клик.
  - [x] Архив курсов доступен на мобильном; предупреждение `max_capacity` проверяется на уровне каждой даты.

### `P1-6` · Cheque Requisitions: авто-переход `Draft → Ready`, быстрый ввод Cheque/EFT ref при `Paid` и удаление из очереди
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** Скачанные `.docx`/`.pdf`/`.zip` остаются в статусе `draft` (`useRequisitionExport.ts:95, 146, 209`), захламляя KPI «Drafts to finish»; при отметке `Paid` в `HistoryTab` нельзя сразу ввести `cheque_number` без открытия редактора; из мульти-очереди в `Editor.tsx` нельзя убрать ошибочно брошенный файл; `KnownSupplierPicker` не поддерживает стрелки/Enter.
- **Решение:**
  - При скачивании/экспорте автоматически переводить `draft → ready` (явный `Ctrl+S` сохраняет как `draft`; статус `paid` никогда не понижается).
  - В `HistoryTab` при переключении статуса в `Paid` показывать компактный поповер/инлайн-инпут для `Cheque / EFT ref` и `Notes` (сохранить по Enter или пропустить).
  - В `Editor.tsx` добавить кнопку `×` на чипах очереди (с подтверждением, если были правки) и добавить `↑`/`↓`/`Enter` в `KnownSupplierPicker`.
- **Файлы:** `frontend/src/components/ChequeRequisitions/useRequisitionExport.ts`, `frontend/src/components/ChequeRequisitions/HistoryTab.tsx`, `frontend/src/components/ChequeRequisitions/Editor.tsx`, `frontend/src/components/ChequeRequisitions.tsx`
- **Чек-лист готовности:**
  - [x] Скачивание черновика автоматически переводит его в `Ready`.
  - [x] В `HistoryTab` можно отметить `Paid` и вписать номер чека/EFT без открытия редактора.
  - [x] Лишний файл удаляется из очереди в 1 клик.

---

## 5. Фаза P2 — Глубокий QOL по модулям

Системные доработки, устраняющие главные ежедневные узкие места во всех модулях CRM.

### Доска записей, приглашения и расписание

#### `P2-1` · Менеджер сессий/дат курса и умная дата завершения многодневных курсов
- **Размер:** `L` · **Миграция БД:** Миграция 106
- **Проблема:**
  1. `SessionScheduleEditor` доступен только внутри `InviteDateModal` — невозможно поменять время/место или удалить ошибочную `invite_date` без костыля с переприглашением.
  2. Перенос когорты через `ConfirmDateModal` не копирует расписание на новую дату и не предлагает уведомить подтверждённых.
  3. Завершение многодневного курса (`enrollmentStatus.ts:70-73`) всегда ставит `completed_date = confirmed_date` (День 1), искажая даты в Outcomes и SICAP, а поменять `completed_date` на доске нельзя.
- **Решение:**
  1. Добавить вкладку/секцию **«Sessions & Dates»** в `CourseModal` (и быструю кнопку-карандаш у заголовка даты на доске): список всех `invite_dates` курса с кол-вом confirmed/invited, редактированием времени/места/многодневки (`SessionScheduleEditor`) и безопасным удалением ошибочных/пустых дат (RPC `delete_invite_date`).
  2. В `ConfirmDateModal` (режим «Change Course Date»): показывать опцию «Перенести расписание (время/место) на новую дату» (если на новой дате его нет) и чекбокс/кнопку после переноса «Открыть письмо-уведомление об изменении даты».
  3. При переводе в `completed` автоматически брать **последний день сессии** (`max(session.days)`) из `course_sessions` (если курс многодневный; иначе `confirmed_date || todayISO()`). В меню карточки `Completed` (и в `StudentDetail`) добавить пункт **«Edit completion date…»** и добавить группировку по датам (опционально) в `Completed`.
- **Файлы:** `supabase/106_course_sessions_and_variant_edit.sql`, `frontend/src/components/CourseModal.tsx`, `frontend/src/components/EnrollmentBoard/SessionManagerModal.tsx` (новый), `frontend/src/components/EnrollmentBoard/ConfirmDateModal.tsx`, `frontend/src/lib/enrollmentStatus.ts`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/components/StudentDetail.tsx`
- **Чек-лист готовности:**
  - [ ] Можно отредактировать время/место сессии или удалить ошибочную сохранённую дату без переприглашения.
  - [ ] Завершение 5-дневного или 8-недельного курса автоматически записывает дату последнего дня.
  - [ ] Дату уже завершённой записи можно поправить с карточки.

#### `P2-2` · Редактирование языка (`course_variant`), URL-ссылка на когорту и прямые действия на доске
- **Размер:** `M` · **Миграция БД:** Миграция 106 (проверка триггера)
- **Проблема:**
  1. Нельзя сменить язык записи без удаления и потери `created_at` (места в очереди).
  2. `useBoardFilters.ts:49-90` только *читает* `?course=&date=&invite=`, но никогда не синхронизирует их обратно в URL — нельзя поделиться ссылкой на когорту.
  3. На заголовке группы дат есть только `Select`; в `BulkActionBar` нет массовой заметки, быстрого Excel/CSV ростера и «Add To-Do по когорте».
  4. `EnrollmentModal` скрывает `Save & add another` при `preselectedStudentId`, пассивно читает пустой кэш `enrollments`, не предлагает `Completed` в селекте и не принимает `selectedCourseDate` с доски.
  5. При переключении с Доски на другую вкладку и обратно теряются скролл колонок и выделение (`'enrollments'` нет в `KEPT_PAGES`).
- **Решение:**
  1. Добавить действие «Change language…» в меню `EnrollmentCard` и `StudentDetail` (меняет `course_variant` на месте, сохраняя `created_at`, с понятным сообщением если на целевом языке уже есть активная запись).
  2. Синхронизировать активные `course`, `date`, `invite` в query-параметры URL (`replace: true`) + кнопка «Copy cohort link» в `FilterBar`.
  3. Добавить компактное меню действий на шапке каждой группы дат (Напомнить, Завершить когорту, Скопировать ссылку `/c/:token`, Создать To-Do) и расширить `BulkActionBar`: «Add note», «Export roster (.xlsx)», «Add To-Do».
  4. Доработать `EnrollmentModal`: передавать `selectedCourseDate` с доски, не прятать «Save & add another» (сбрасывать только курс, сохраняя студента!), подгружать `enrollments` при холодном кэше, добавить выбор `response_days` и статус `Completed`.
  5. Сохранять скролл колонок Доски при возврате со смежных вкладок (через `<Activity>` с реакцией на `navKey` аналогично `Todos.tsx`).
- **Файлы:** `frontend/src/components/EnrollmentBoard.tsx`, `frontend/src/components/EnrollmentBoard/useBoardFilters.ts`, `frontend/src/components/EnrollmentBoard/FilterBar.tsx`, `frontend/src/components/EnrollmentBoard/StatusColumn.tsx`, `frontend/src/components/EnrollmentBoard/BulkActionBar.tsx`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/components/EnrollmentModal.tsx`, `frontend/src/App.tsx`
- **Чек-лист готовности:**
  - [ ] Смена языка записи сохраняет исходную дату регистрации и место в очереди.
  - [ ] Кнопка «Copy cohort link» даёт рабочую ссылку, открывающую ту же выборку у коллеги.
  - [ ] В `BulkActionBar` работают массовая заметка, экспорт ростера и создание To-Do с привязкой к курсу и дате.

#### `P2-3` · Коммуникации с доски: превью в `InviteDateModal`, follow-up для `Due in 48h` и WhatsApp/SMS-шаблоны
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. В `InviteDateModal` нет превью письма перед мутацией статусов; после закрытия модалки нельзя повторно скопировать HTML/открыть черновик, если буфер перетёрся.
  2. Напоминание (`Remind`) ограничено только `confirmed` — нельзя в 1 клик послать мягкий follow-up приглашённым (`Due in 48h`), не сбрасывая им дедлайн `invited_at`.
  3. Кнопка `Copy confirm link` копирует голый URL, а иконка WhatsApp на карточке открывает пустой чат без текста.
- **Решение:**
  1. В `InviteDateModal`: добавить сворачиваемую панель **Email Preview** (с реальными выбранными датами, расписанием, адресом и дедлайном); после «Invite & Email» держать кнопку «Re-open / Copy email again» в тосте или коротком баннере (без повторного сброса `invited_at`).
  2. Добавить действие **«Follow up (remind to confirm)»** для выбранных `invited` записей в `BulkActionBar` и на группе `Due in 48h`: формирует мягкое письмо-напоминание с их существующей ссылкой `/c/:token` и оставшимся сроком, не меняя `invited_at`.
  3. Сделать генератор **WhatsApp / SMS сообщения** (`formatWhatsAppInviteMessage` / `formatWhatsAppReminderMessage`): курс, дата(ы), время, место, дедлайн, ссылка `/c/:token`. На `InviteDateModal` и `EnrollmentCard`: кнопка «Copy message (WhatsApp/SMS)» и передача предзаполненного `?text=` в `wa.me/<phone>` (с опцией открыть пустой чат или с шаблоном приглашения/напоминания).
- **Файлы:** `frontend/src/components/EnrollmentBoard/InviteDateModal.tsx`, `frontend/src/hooks/useInviteFlow.ts`, `frontend/src/components/EnrollmentBoard/BulkActionBar.tsx`, `frontend/src/components/EnrollmentBoard/bulkActions.ts`, `frontend/src/components/EnrollmentBoard/EnrollmentCard.tsx`, `frontend/src/lib/contactUtils.ts`, `frontend/src/lib/emailTemplates.ts`
- **Чек-лист готовности:**
  - [ ] Перед отправкой приглашения видно финальное письмо с мульти-датами и расписанием.
  - [ ] Для `Invited` доступно письмо-напоминание без сброса `invited_at`.
  - [ ] Клик по WhatsApp/Copy message сразу даёт готовый текст с датой, адресом и ссылкой подтверждения.

---

### Карточка студента, директория и Approvals

#### `P2-4` · Полный паритет админской `StudentDetail` (флаги, заметки, To-Do, `Prev/Next`, копирование `/c/:token`)
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:** Админская `StudentDetail.tsx` отстаёт от Viewer `StudentDetailDrawer.tsx` и не показывает контекст, критичный для принятия решений: нет **Student Flags**, нет **заметок записей** (`notes`), нет статуса **Email Opt-Out**, нет **связанных Team To-Do**, нет `Prev/Next` (`J`/`K`), нет `mailto:`, нет возраста рядом с DOB, нет 4-шагового `Timeline`, нет кнопки скопировать ссылку `/c/:token` для `invited`, нет Undo на `Complete`/`Withdraw` и инлайн-правки, нет причины при `Reject` pending completion, а `InlineEditField` сбрасывает ввод при ошибке валидации.
- **Решение:**
  - Подключить `useStudentFlags` (просмотр + добавить/удалить флаг прямо из карточки) и `email_opt_outs` (бейдж `Unsubscribed` с 1-click re-subscribe).
  - Показать компактную секцию **«Open To-Dos (N)»** по `student_id` с кликом для открытия и кнопкой `+ To-Do` (открывает глобальный `QuickTodoModal` без закрытия текущей страницы!).
  - В запросе записей (`StudentDetail.tsx:298`) подгружать `notes`, `is_priority`, `response_days`, `confirmation_token`: отображать заметки (с инлайн-правкой), звёздочку приоритета, 4-шаговый `Timeline`, кнопку **Copy `/c/:token`** для `invited`, Undo-тост на `Complete`/`Withdraw`, поле причины при `Reject` completion, передачу `courseDate` и `status` при клике по курсу.
  - Добавить `mailto:` кнопку у Email, расчёт возраста рядом с DOB, `Prev/Next` (`J`/`K`) навигацию при открытии из списков (`StudentList`, `OutcomesList`, `EnrollmentBoard`), не сбрасывать введённый текст в `InlineEditField` при ошибке валидации + Undo на сохранённые поля.
- **Файлы:** `frontend/src/components/StudentDetail.tsx`, `frontend/src/App.tsx`, `frontend/src/components/StudentList.tsx`
- **Чек-лист готовности:**
  - [ ] В `StudentDetail` видны флаги, заметки записей, статус отписки и открытые To-Do по студенту.
  - [ ] Для `invited`-записи можно в 1 клик скопировать `/c/:token` прямо из карточки.
  - [ ] Работают `Prev/Next` (`J`/`K`), `mailto:`, возраст, Undo смены статуса и запрос причины при `Reject`.

#### `P2-5` · Директория студентов (`StudentList`) и `PendingApprovalsModal`
- **Размер:** `M` · **Миграция БД:** Миграция 106 (фильтры гигиены в `get_admin_students_page`)
- **Проблема:**
  1. В `StudentList`: нет `Shift+Click` и `Esc` (вопреки `KeyboardShortcutsModal`), нет 1-click copy email/phone/eircode в таблице, в `StudentBulkBar` нет «Copy BCC Emails / Bulk Email», «Copy Phones» и **«Merge 2 selected»**; фильтры/сортировка не сохраняются; нет фильтров гигиены (`No email`, `No phone`, `No eircode`, `No DOB`, `Has flags`); в `StudentModal` нет «Save & add another» и fuzzy-проверки дублей по имени+DOB.
  2. В `PendingApprovalsModal`: имя студента и название курса не кликаются (нельзя проверить историю/флаги перед апрувом), нет поиска и группировки по курсу («Approve all for Safe Pass»), нет `Shift+Click`, нельзя скопировать email или поправить опечатку в дате завершения перед апрувом, нет Undo на одиночный апрув.
- **Решение:**
  1. В `StudentList` + `StudentBulkBar`: добавить `Shift+Click`, `Esc`, 1-click copy ячеек, кнопки «Copy Emails» (с учётом `email_opt_outs`), «Copy Phones» и «Merge 2 selected» (при `selected.size === 2`), кнопку «Select all N matching» (до разумного лимита), сохранение фильтров через `usePersistentState`, и чипы фильтров гигиены через расширенный `get_admin_students_page`.
  2. В `StudentModal`: добавить «Save & add another», авто-форматирование телефона на blur и мягкое предупреждение о fuzzy-дублях по имени+DOB.
  3. В `PendingApprovalsModal`: сделать имя студента (открывает `StudentDetail`) и курс (открывает доску) кликабельными, добавить фильтр/группировку по курсу, `Shift+Click`, 1-click copy email, инлайн-коррекцию `pending_completion_date` и Undo-тост на одиночный approve.
- **Файлы:** `supabase/106_course_sessions_and_variant_edit.sql`, `frontend/src/components/StudentList.tsx`, `frontend/src/components/Students/StudentBulkBar.tsx`, `frontend/src/components/Students/StudentFilterBar.tsx`, `frontend/src/components/Students/studentListData.ts`, `frontend/src/components/StudentModal.tsx`, `frontend/src/components/PendingApprovalsModal.tsx`
- **Чек-лист готовности:**
  - [ ] В `StudentList` работают `Shift+Click`, `Esc`, 1-click copy, массовое копирование контактов, слияние 2 выбранных и фильтры гигиены.
  - [ ] В `PendingApprovalsModal` можно открыть карточку студента, отфильтровать по курсу и поправить дату перед подтверждением.

---

### Team To-Do

#### `P2-6` · Инлайн-триаж, массовые действия, дублирование задач и фикс счётчиков в `Todos`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. Счётчик бейджа «Due soon» считает `overdue + today`, а клик фильтрует `<= +7 дней`; верхние бейджи (`overdue`, `due today`, `in progress`) не кликаются; нет фильтра `Overdue`.
  2. На `TodoRow` нельзя быстро сделать «Assign to me», перенести срок (`+1d`, `Next Mon`), сменить приоритет или раскрыть/прокликать чек-лист без открытия модалки.
  3. Нет мультивыбора (массово переназначить при отпуске, сдвинуть срок, закрыть), нет «Duplicate task» (со сбросом чек-листа), нет Undo на удаление, комментарии нельзя редактировать, а чужой комментарий удаляется в 1 клик без подтверждения.
  4. `TodoQuickAdd` и `TodoDetailModal` показывают архивные курсы, а `TodoQuickAdd` не показывает чипы ближайших дат сессий (как в `TodoDetailModal`) и не даёт править чек-лист шаблона до создания.
- **Решение:**
  1. Синхронизировать счётчик и фильтр `Due soon`, сделать все KPI-бейджи кликабельными, добавить фильтр `Overdue` и группировку (по сроку / по курсу / по исполнителю).
  2. На `TodoRow`: быстрые поповеры/кнопки (`Me`, `+1d / Next Mon`, приоритет) и раскрывающийся мини-чек-лист; навигация с клавиатуры (`↑`/`↓`, `Space`, `Enter`).
  3. Добавить чекбоксы и компактный bulk-бар (Assign, Reschedule, Complete, Delete с Undo), кнопку «Duplicate» в `TodoDetailModal`, редактирование своих комментариев и подтверждение удаления комментария.
  4. Отфильтровать `!c.archived_at` в селектах курсов, добавить чипы ближайших дат сессий и предпросмотр/правку пунктов чек-листа в `TodoQuickAdd`, `Esc` для сворачивания формы, «Tomorrow / +3d / Next week» в обоих местах.
- **Файлы:** `frontend/src/components/Todos.tsx`, `frontend/src/components/Todos/TodoRow.tsx`, `frontend/src/components/Todos/TodoQuickAdd.tsx`, `frontend/src/components/Todos/TodoDetailModal.tsx`, `frontend/src/lib/todos.ts`, `frontend/src/hooks/useTodos.ts`
- **Чек-лист готовности:**
  - [ ] Бейджи в шапке To-Do точны и кликабельны; архивные курсы не засоряют выбор.
  - [ ] Задачу можно взять себе, сдвинуть срок или прокликать чек-лист прямо в списке.
  - [ ] Поддерживаются массовые операции и дублирование регулярных задач.

---

### Outcomes, Focus Call Mode и External Lists

#### `P2-7` · Прокачка `OutcomeCallModeModal`: Undo/Назад, хоткеи, попытки/заметки и освобождение локов
- **Размер:** `M` · **Миграция БД:** Миграция 104
- **Проблема:**
  1. В Focus Call Mode нет **Undo / Назад** — мисклик `No answer → Next` или `Not working` сразу сохраняет и уходит к следующему.
  2. Нет хоткеев (на десктопе при 30–60 звонках в день всё делается мышкой).
  3. Не видно, какая это по счёту попытка звонка (`called_no_answer_at` перезаписывается), и некуда записать заметку звонка (`"Перезвонить после 16:00"`, `"Неверный номер"`).
  4. Из Call Mode нельзя скопировать email / отправить ссылку на опрос / поправить номер телефона; на External Lists не передан `onOpenProfile` для `In CRM` контактов; нельзя запустить обзвон только по выбранным строкам (`Call selected`) или разрешить повторный обзвон в тот же день.
  5. Колл-локи (`outcome_call_claims`) не снимаются при закрытии вкладки или переключении вкладки в `<Activity>` (висят до 10 мин).
- **Решение:**
  1. Хранить стек истории сессии в `useOutcomeCallSession`: кнопка **«← Back / Undo last»** возвращает предыдущего контакта, восстанавливает его предыдущее состояние и перехватывает claim.
  2. Добавить клавиатурные хоткеи в Call Mode (когда фокус не в текстовом поле) с подсказками в футере: `C` (copy phone), `W` (Working), `U` (Not working), `N` (No answer → Next), `S` (Skip), `Ctrl/Cmd+Enter` (Save & Next), `B` / `Z` (Back/Undo).
  3. Показывать бейдж **`Attempt #N`** (инкремент `call_attempts` при каждом `No answer`) и поле **Call notes** (сохраняется в `employment_status.notes` / `outreach_contacts.notes`), плюс быстрые чипы заметок (`Voicemail`, `Call back later`, `Wrong number`).
  4. Добавить в карточку звонка: кликабельный email (1-click copy), кнопку **«Copy survey link / Email survey»**, инлайн-правку телефона, проброс `onOpenProfile` для `In CRM` в `OutreachLists`, кнопку **«Call selected (N)»** в `OutcomeBulkBar`, и тумблер «Include called today» в Retry-режиме.
  5. Освобождать активный claim при `pagehide` (через `fetch(..., { keepalive: true })`) и при скрытии вкладки Outcomes в `<Activity>`.
- **Файлы:** `supabase/104_outcomes_calls_and_phone_only_outreach.sql`, `frontend/src/components/OutcomeCallModeModal.tsx`, `frontend/src/hooks/useOutcomeCallSession.ts`, `frontend/src/hooks/useCallClaims.ts`, `frontend/src/lib/callClaims.ts`, `frontend/src/lib/callMark.ts`, `frontend/src/components/OutcomeBulkBar.tsx`, `frontend/src/components/OutcomesList.tsx`, `frontend/src/components/OutreachLists.tsx`
- **Чек-лист готовности:**
  - [ ] В Focus Call Mode работают «Back / Undo», хоткеи, счётчик попыток и заметки звонка.
  - [ ] Из окна звонка можно скопировать ссылку на опрос, открыть CRM-профиль (`In CRM`) и поправить телефон.
  - [ ] Закрытие вкладки или уход с Outcomes освобождает колл-лок без 10-минутного ожидания.

#### `P2-8` · Полный паритет CRM Graduates ↔ External Lists, редактирование контактов и phone-only контакты
- **Размер:** `L` · **Миграция БД:** Миграция 104
- **Проблема:**
  1. У CRM Graduates (`OutcomesList`) нет **Excel-экспорта** (в отличие от `OutreachLists`).
  2. `OutreachLists` не сохраняет активный список, фильтры и сортировку; нельзя переименовать список или редактировать контакта (имя, email, телефон, IRIS ID, notes).
  3. `outreach_contacts` требует `email NOT NULL`, блокируя импорт и добавление IRIS-клиентов только с телефоном (хотя Call Mode и бейдж `No email` уже есть!).
  4. В External Lists нет фильтра `In CRM` и не видно, ответил ли человек уже в CRM `employment_status` (риск двойного обзвона/опроса).
  5. `OutreachImportModal` не использует `FileDropzone`, не показывает превью маппинга колонок и первых 5 строк, не сбрасывает `parsed` при редактировании `pasteText` и не даёт выбрать лист в многолистовом `.xlsx`.
- **Решение:**
  1. Добавить styled `.xlsx` экспорт отфильтрованной выборки в `OutcomesList` (по аналогии с `outreachExport.ts`, включая `call_attempts` и `notes`).
  2. Подключить `usePersistentState` для `OutreachLists` (активный список + фильтры + сортировка), добавить **Rename list** и инлайн/модальное **Edit contact details** (имя, email, телефон, IRIS ID, notes) без потери статуса.
  3. Сделать email необязательным в `outreach_contacts` (требовать хотя бы email ИЛИ телефон), обновить `contactImport.ts`, `OutreachAddContactModal` и RPC `import_outreach_contacts`.
  4. В `outreach_contacts_view` пробросить `crm_outcome_status` и `crm_is_working` — в `OutreachLists` добавить фильтр `In CRM / External only` и подсказку «Already responded in CRM» (с кнопкой скопировать ответ в список) + колонку `In CRM` в экспорте.
  5. Перевести `OutreachImportModal` на `FileDropzone`, добавить превью обнаруженных колонок + 5 примеров строк, выбор листа `.xlsx` и сброс `parsed` при правке текста.
- **Файлы:** `supabase/104_outcomes_calls_and_phone_only_outreach.sql`, `frontend/src/components/OutcomesList.tsx`, `frontend/src/lib/outreachExport.ts`, `frontend/src/components/OutreachLists.tsx`, `frontend/src/components/OutreachAddContactModal.tsx`, `frontend/src/components/OutreachImportModal.tsx`, `frontend/src/lib/contactImport.ts`, `frontend/src/hooks/useOutreach.ts`
- **Чек-лист готовности:**
  - [ ] CRM Graduates экспортируются в `.xlsx` с учётом фильтров.
  - [ ] External Lists поддерживает phone-only контакты, редактирование контактов/списков, сохранение фильтров и показывает статус `In CRM`.
  - [ ] Импорт в External Lists поддерживает drag-and-drop, выбор листа и превью первых строк до сохранения.

#### `P2-9` · Outcomes: умные фильтры дожима, KPI по выборке, превью в BulkBar и паритет-фиксы
- **Размер:** `M` · **Миграция БД:** Миграция 104 (батчевый Undo)
- **Проблема:**
  1. KPI-плитки в `OutcomesList` и `OutreachLists` игнорируют активные фильтры (не видно response/employment rate по конкретному курсу/периоду).
  2. Не хватает ключевых фильтров координатора: `Pending > 14d / 30d` (возраст отправки `18d ago`), `Not working > 3 мес` (пора переспросить), `Contactability` (`Has phone`, `Call-only / No email`, `Email eligible`), `Employment Type`.
  3. `OutcomeBulkBar` не показывает до клика, сколько из выбранных реально получат письмо (и сколько пропустятся), и не имеет массовых «Clear no-answer mark», «Reset to Not Contacted» и «Remove from list» (External Lists).
  4. `outcomeUndo.ts` делает последовательный HTTP-цикл `for (await ...)` на каждую строку (60 запросов на 60 человек).
  5. Мелкие баги: `OutreachLists` без `pb-24` при открытом BulkBar, `Clear filters` не чистит `searchQuery`, `OutcomesList` выделяет текст при `Shift+Click`, email на строках не копируется в 1 клик, `Esc` не сбрасывает выбор, `OutcomeEditModal` не даёт снять выбранный `Employment Type`, `MonthPicker` разрешает будущие месяцы, нет кнопки «Copy survey link» для списка в `OutreachLists`, `OutreachShell` не подключает `useGlobalHotkeys`.
- **Решение:**
  1. Считать KPI по отфильтрованной выборке с компактной подписью `of N total` при активных фильтрах.
  2. Добавить фильтры возраста Pending (`>14d`, `>30d`), `Follow-up due (Not working > 3m)`, `Contactability` и `Employment Type`, плюс отображение возраста отправки (`Sent 14 Oct · 18d ago`).
  3. В `OutcomeBulkBar`: бейдж `X eligible` с тултипом разбора пропущенных до клика, плюс «Clear no-answer», «Reset to Not contacted», «Remove from list» (External Lists).
  4. Перевести `outcomeUndo.ts` на один батчевый RPC / групповой запрос.
  5. Закрыть весь список паритет-багов (`pb-24`, `Clear filters`, `Shift+Click`, 1-click copy email, `Esc`, toggle `employmentType`, `max` на `MonthPicker`, «Copy survey link», `useGlobalHotkeys` в `OutreachShell`).
- **Файлы:** `frontend/src/components/OutcomesList.tsx`, `frontend/src/components/OutreachLists.tsx`, `frontend/src/components/OutcomeBulkBar.tsx`, `frontend/src/components/OutcomeEditModal.tsx`, `frontend/src/components/OutreachShell.tsx`, `frontend/src/lib/outcomeUndo.ts`
- **Чек-лист готовности:**
  - [ ] KPI на Outcomes пересчитываются под выбранный курс/период (с показом общего total).
  - [ ] Работают фильтры `Pending > 14d/30d`, `Call-only`, `Employment Type` и превью `eligible` в BulkBar.
  - [ ] Undo массовой рассылки выполняется за 1 запрос вместо N последовательных.

---

### Analytics & Отчёты

#### `P2-10` · Интерактивные drill-downs, фильтр по языку, YoY-сравнение и расширение отчётов
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:**
  1. Многие карточки Overview не кликаются (`Course runs`, `Working after the course`, воронка `Outcomes`, типы и сектора работы, язык/район/возраст, дропауты); клик по бейджу `Waiting now` открывает записи за период вместо текущей очереди курса; таблица `CoursesCard` не сортируется.
  2. Нет фильтра по **языку/варианту**, `courseId` и кастомный период не сохраняются между перезагрузками; нет фильтра «Только игнорируемые запуски» в `CourseRunsCard`; нет YoY-сравнения (год к году) и сравнения Employment/Response Rate.
  3. В `analyticsExcel.ts` нет листа **`Course runs`**, имя файла не содержит название курса, `started_month` сырой (`YYYY-MM`); в `SummaryReportModal` нет кнопки **«Copy narrative summary»** и опциональной заметки координатора; `DrillDownModal` выгружает только CSV вместо `.xlsx` и не имеет фильтров статуса.
  4. `MultiCourseCompletersTab` содержит 1 захардкоженный пресет (`Security + Safe Pass`), не показывает employment status и не имеет «Send Bulk Email».
  5. Нет опциональной сводки по **External Lists (Action 11)** в Analytics.
- **Решение:**
  1. Сделать кликабельными все KPI, сегменты воронки/секторов/демографии/дропаутов (открывают `DrillDownModal`); клик по `Waiting now` открывает текущую очередь курса; добавить сортировку колонок в `CoursesCard`.
  2. Добавить фильтр по языку (`All / English / Ukrainian / …`), сохранение `courseId` и дат, фильтр «Ignored only» + поиск в `CourseRunsCard`, переключатель сравнения (`Previous period / Same period last year (YoY)`).
  3. Добавить лист `Course runs` и колонку сравнения в `analyticsExcel.ts` + имя курса в названии файла; в `SummaryReportModal` — кнопку «Copy summary text» и поле заметки; в `DrillDownModal` — экспорт `.xlsx`, фильтры статуса и колонку `Outcome`.
  4. В `MultiCourseCompletersTab` — авто-чипы топ-3 реальных комбинаций курсов, колонку/фильтр `Employment` и кнопку «Send Bulk Email».
  5. Добавить опциональную сворачиваемую секцию/переключатель **«External Lists (Action 11)»** в конце Overview (не смешивая с основными цифрами курсов по умолчанию).
- **Файлы:** `frontend/src/components/Analytics.tsx`, `frontend/src/components/Analytics/Overview.tsx`, `frontend/src/components/Analytics/insights.ts`, `frontend/src/components/Analytics/analyticsExcel.ts`, `frontend/src/components/Analytics/SummaryReportModal.tsx`, `frontend/src/components/Analytics/DrillDownModal.tsx`, `frontend/src/components/Analytics/MultiCourseCompletersTab.tsx`
- **Чек-лист готовности:**
  - [ ] Все графики, бары и KPI на Overview кликабельны и открывают список стоящих за ними людей.
  - [ ] Работают фильтр по языку, YoY-сравнение, лист `Course runs` в Excel и «Copy summary text».
  - [ ] External Lists доступны как отдельный опциональный блок, не искажающий цифры курсов.

---

### Cheque Requisitions, PDF Forms и Public Certificates

#### `P2-11` · Cheque Requisitions: массовые операции в `HistoryTab` и расширенные фильтры
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:** При подготовке недельной пачки выплат нельзя выбрать несколько строк `Ready` в `HistoryTab`, чтобы скачать один ZIP или массово перевести их в `Paid` (с общим EFT-номером/заметкой); фильтр периода ограничен только годом (нет месяца/квартала/диапазона и фильтра по Action #).
- **Решение:** Добавить чекбоксы (`Shift+Click`) и компактный floating bulk bar в `HistoryTab` (`Download ZIP (Word / PDF)`, `Mark Ready`, `Mark Paid + ref`), плюс фильтры по месяцу/кварталу/датам и `Action Number`.
- **Файлы:** `frontend/src/components/ChequeRequisitions/HistoryTab.tsx`, `frontend/src/components/ChequeRequisitions.tsx`, `frontend/src/components/ChequeRequisitions/useRequisitionExport.ts`
- **Чек-лист готовности:**
  - [ ] Можно выбрать несколько чеков в `HistoryTab`, скачать их одним ZIP-архивом и массово отметить `Paid` с номером платёжки.
  - [ ] Доступна фильтрация по периоду (месяц/квартал/даты) и `Action #`.

#### `P2-12` · PDF Forms: эргономика заполнения (`Shift+Click`, `Prev/Next warning`) и редактора (`Zoom`, поиск, `Ctrl+D`)
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:** В `FillView` нет `Shift+Click` на строках; при проверке 15 жёлтых предупреждений в `RowReviewModal` приходится закрывать и открывать модал 15 раз; в `TemplateEditor` на плотных SICAP-формах (40+ полей) нет зума холста, поиска по списку полей и дублирования поля (`Ctrl+D`).
- **Решение:**
  - В `FillView`: `Shift+Click` выбор диапазона строк.
  - В `RowReviewModal`: кнопки `← Prev` / `Next →` и `Next warning →` (с сохранением правок при переключении).
  - В `TemplateEditor`: зум `75% / 100% / 125% / 150% / 200%`, поиск в списке `Fields`, `Ctrl+D` дублирование выделенного поля со сдвигом и базовые кнопки выравнивания (по левому/верхнему краю).
- **Файлы:** `frontend/src/components/PdfForms/FillView.tsx`, `frontend/src/components/PdfForms/RowReviewModal.tsx`, `frontend/src/components/PdfForms/TemplateEditor.tsx`
- **Чек-лист готовности:**
  - [ ] В `RowReviewModal` можно последовательно пройти все строки с предупреждениями без закрытия модалки.
  - [ ] В `TemplateEditor` работают зум, поиск полей и `Ctrl+D`.

#### `P2-13` · Public Certificates (`/certificates`) и `Settings → Certificates`
- **Размер:** `M` · **Миграция БД:** Нет
- **Проблема:** На `/certificates` нельзя отменить генерацию длинной пачки PDF (`Cancel` / `AbortController`), в `CertificatePreview` нет стрелок `Prev/Next`, fullscreen-зума и прямой кнопки `Print`, в `PeopleList` нет «Clear list», «Title Case» (после копипасты КАПСОМ из Excel) и drag-and-drop `.xlsx`/`.csv`, а у библиотеки шаблонов нет поиска. В `Settings → Certificates` нет живого превью `.docx` и срок действия зашит только в 1–5 лет (хотя БД разрешает 1–600 мес).
- **Решение:**
  - На `/certificates`: добавить `AbortController` + кнопку Cancel во время генерации PDF/Word; стрелки `Prev/Next`, fullscreen-просмотр и кнопку `Print` в `CertificatePreview`; «Clear list», «Fix casing (Title Case)» и дроп `.xlsx`/`.csv` (извлечение колонки имён) в `PeopleList`; поиск в `TemplateLibrary` при >6 шаблонах.
  - В `Settings → Certificates`: подключить превью `.docx` (переиспользовать `DocxLivePreview` / `TemplatePreviewModal`) и добавить пресеты `6 months`, `18 months` и `Custom months` к `1–5 years`.
- **Файлы:** `frontend/src/components/PublicCertificates.tsx`, `frontend/src/components/Certificates/CertificatePreview.tsx`, `frontend/src/components/Certificates/PeopleList.tsx`, `frontend/src/components/CertificateTemplatesSection.tsx`
- **Чек-лист готовности:**
  - [ ] Генерацию сертификатов можно прервать в любой момент кнопкой Cancel.
  - [ ] В превью есть `Prev/Next` и `Print`; список имён поддерживает `Title Case`, очистку и дроп Excel.
  - [ ] В Settings доступен живой просмотр шаблона сертификата и произвольный срок действия.

---

### Settings, Data Hygiene и Аудит

#### `P2-14` · `ActivityLogPanel`: инспектор JSON `details`, ссылки на сущности, фильтры и экспорт
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `ActivityLogPanel.tsx:82` уже загружает `details`, `entity_type`, `entity_id` из `audit_log`, но никогда их не отображает — невозможно увидеть, какие именно поля/роли/профили изменились, перейти на студента/курс или отфильтровать по периоду/админу.
- **Решение:** Сделать строки раскрываемыми (аккордеон с человекочитаемым рендером `details`: old→new роль, слитые email, изменённые поля), добавить кнопку перехода к `entity_id` (для `student` и `course`), фильтры по диапазону дат и админу, и экспорт журнала в `.xlsx`.
- **Файлы:** `frontend/src/components/Settings/ActivityLogPanel.tsx`
- **Чек-лист готовности:**
  - [ ] Клик по записи аудита раскрывает структурированные детали изменения.
  - [ ] Работают переходы к студенту/курсу, фильтр по датам/админу и выгрузка в Excel.

#### `P2-15` · Полировка Settings: `DuplicateProfiles`, `EmailsTab` превью, тест Web Push, имена пользователей и `archived_at` везде
- **Размер:** `M` · **Миграция БД:** Миграция 103 (`list_app_users` с `full_name`)
- **Проблема:**
  1. `DuplicateProfilesPanel` перезапускает полный скан всей БД после каждого «Not duplicates» / Restore, теряя скролл; нет поиска по результатам и быстрого просмотра карточки до слияния.
  2. `EmailsTab` рендерит превью с фейковым `PREVIEW_COURSE_INFO` (нельзя проверить реальный курс) и не имеет кнопки «Скопировать готовое тестовое письмо / Открыть черновик себе».
  3. `GeneralTab` не имеет кнопки «Send test notification» для проверки Web Push.
  4. `UserRolesSection` показывает только голые email (`list_app_users` не возвращает `full_name`).
  5. `courses.archived_at` (миграция 100) игнорируется в `DocumentGenerator`, `CommandPalette`, `Todos` и `StudentList`.
- **Решение:**
  1. В `DuplicateProfilesPanel`: оптимистично обновлять локальный список без повторного полного скана, добавить поиск и кнопку «View profile» (открывает `StudentDetail`).
  2. В `EmailsTab`: добавить выпадашку «Preview with real course» + кнопку «Test draft to myself» (`mailto:` на email текущего админа с HTML в буфере).
  3. В `GeneralTab`: кнопка «Send test notification» (локальный OS notification / проверка подписки).
  4. В `UserRolesSection`: отображать `full_name` рядом с email (миграция 103).
  5. Прокинуть фильтрацию/разделение `!c.archived_at` (с тумблером «Show archived» там, где нужно для истории) в `DocumentGenerator`, `CommandPalette`, `Todos` и `StudentList`.
- **Файлы:** `supabase/103_merge_and_public_settings.sql`, `frontend/src/components/Settings/DuplicateProfilesPanel.tsx`, `frontend/src/components/Settings/EmailsTab.tsx`, `frontend/src/components/Settings/GeneralTab.tsx`, `frontend/src/components/UserRolesSection.tsx`, `frontend/src/components/DocumentGenerator/CoursePicker.tsx`, `frontend/src/components/DocumentGenerator/CoursePresetsPanel.tsx`, `frontend/src/components/StudentList.tsx`
- **Чек-лист готовности:**
  - [ ] Отметка «Not duplicates» не перезагружает весь скан и не сбрасывает скролл.
  - [ ] В Email Studio можно посмотреть шаблон на реальном курсе; в General — протестировать уведомления.
  - [ ] Архивные курсы не путаются с активными во всех модулях админки.

---

### Viewer-портал и не-админ роли

#### `P2-16` · Viewer-портал: расписание и место сессий, заметки записей, даты `Completed`, экспорт из Directory и `full_name`
- **Размер:** `M` · **Миграция БД:** Миграция 105
- **Проблема:**
  1. Viewer RPCs (`get_viewer_upcoming_courses`, `get_student_detail_restricted`) не возвращают расписание и место из `course_sessions` и `invited_dates`, и не учитывают `courses.archived_at` — тьюторы не видят, во сколько и где проходит их занятие.
  2. `get_viewer_course_roster()` уже возвращает `e.notes`, но `ViewerCourseRoster.tsx:593-636` их не отображает; также на вкладке `Completed` скрыты чипы дат (`showDates`).
  3. В `ViewerStudentsDirectory` нет мультивыбора, копирования контактов, Excel-экспорта и фильтра «Has notes / flags» (хотя `notes_count` и `flags_count` уже приходят из RPC).
  4. В `StudentDetailDrawer.tsx:275` кнопка `No phone` остаётся кликабельной пустышкой, а «Open course» не передаёт `?date=&status=`.
  5. У ролей `viewer`, `outreach`, `forms` вообще нет UI для задания своего `full_name` (хотя оно используется в `{user}` PDF Forms и `claimer_name` Call Claims).
- **Решение:**
  1. Миграция 105: добавить поля `course_sessions` и `invited_dates` в Viewer RPCs и исключить/пометить архивные курсы. Отображать время, место (ссылкой в Google Maps) и многодневку в `ViewerHome`, `ViewerCourseRoster` и `StudentDetailDrawer`.
  2. Отобразить иконку/превью `e.notes` на строках `ViewerCourseRoster` и включить чипы дат на вкладке `Completed`.
  3. Добавить в `ViewerStudentsDirectory` чекбоксы (`Shift+Click`), Copy Emails/Phones, Export `.xlsx` и фильтр «Has notes / flags».
  4. В `StudentDetailDrawer`: дизейблить кнопку при отсутствии телефона, передавать `?date=&status=` при клике «Open course».
  5. Добавить компактный диалог/пункт **«My display name»** в меню аккаунта `ViewerHeader` и `OutreachShell` (переиспользуя `StaffNameField`).
- **Файлы:** `supabase/105_viewer_sessions_and_archive.sql`, `frontend/src/components/ViewerHome.tsx`, `frontend/src/components/Viewer/ViewerCourseRoster.tsx`, `frontend/src/components/ViewerStudentsDirectory.tsx`, `frontend/src/components/StudentDetailDrawer.tsx`, `frontend/src/components/Viewer/ViewerHeader.tsx`, `frontend/src/components/OutreachShell.tsx`, `frontend/src/App.tsx`
- **Чек-лист готовности:**
  - [ ] Тьюторы/вьюверы видят время, адрес и многодневное расписание сессий, заметки записей и фильтр дат на `Completed`.
  - [ ] Пользователи `viewer`/`outreach`/`forms` могут указать своё отображаемое имя для PDF Forms и Call Claims.

---

### Публичные страницы (`/c/:token` и `/status`)

#### `P2-17` · Настраиваемые контакты организатора и апгрейд `/c/:token` (на английском)
- **Размер:** `M` · **Миграция БД:** Миграция 103
- **Проблема:**
  1. `PublicPage.tsx:12` и `ConfirmationPage.tsx:559` хардкодят одного сотрудника (`ivasyliev@partnershipcork.ie`, `"Hello Igor,"`), что ломается при нескольких админах.
  2. Участники, получившие ссылку `/c/:token` в WhatsApp/SMS, не видят описание курса (`description`), «что взять с собой» (`details`) и предупреждение `requires_english`.
  3. На `FullyBookedView` скрыто расписание сессии; на `ConfirmedSuccessView` нет «Copy details» и «Print»; проверка места на общем семейном email не показывает, кто именно подтверждён.
- **Решение:**
  1. Вынести `organizerEmail` и `organizerName` в `Settings → General` (или `Emails`) и отдавать на публичные страницы через безопасный RPC `get_public_org_contact()` (с fallback на текущее значение).
  2. Вернуть из `resolve_confirmation_token` безопасные публичные поля курса (`description`, `details`, `requires_english`) и отобразить аккуратный блок «Course details» + предупреждение об уровне английского на `/c/:token`.
  3. Добавить `SessionDetails` в `FullyBookedView`, кнопки «Copy details» и «Print» в `ConfirmedSuccessView`, и показывать имя подтверждённого участника при проверке места на общем email.
- **Файлы:** `supabase/103_merge_and_public_settings.sql`, `frontend/src/components/PublicPage.tsx`, `frontend/src/components/ConfirmationPage.tsx`, `frontend/src/components/ConfirmationPage/ConfirmationViews.tsx`, `frontend/src/components/ConfirmationPage/ConfirmedSuccessView.tsx`, `frontend/src/components/Settings/GeneralTab.tsx`
- **Чек-лист готовности:**
  - [ ] Контакты организатора на `/c/:token` и `/status` настраиваются в Settings без правки кода.
  - [ ] Ссылка `/c/:token` из WhatsApp показывает описание курса, подготовку и предупреждение об английском.

#### `P2-18` · Улучшение UX публичного опроса `/status` (на английском)
- **Размер:** `S` · **Миграция БД:** Миграция 103 (`check_outreach_list_exists`)
- **Проблема:** Невалидный/удалённый `?list=` обнаруживается только после заполнения формы; в выпадающем списке текущего года можно выбрать будущий месяц; поля `started`/`field` жёстко обязательны; нет `?email=` pre-fill; при ошибке несовпадения email нет фокуса на поле и нет `mailto:` fallback с уже введёнными ответами; на экране `pick` спиннер крутится на всех кнопках; нет кнопки «Submit for another family member».
- **Решение:** Проверять валидность `?list=` сразу при загрузке страницы; скрывать/дизейблить будущие месяцы для текущего года; поддержать `?email=` pre-fill; сделать `field_of_work` опциональным (или с понятным «Prefer not to say»); при несовпадении email фокусировать поле и показывать кнопку «Email us your answers instead» с предзаполненным `mailto:`; крутить спиннер только на нажатом человеке в `pick`; добавить кнопку «Submit for another person with this email» на экране успеха.
- **Файлы:** `supabase/103_merge_and_public_settings.sql`, `frontend/src/components/StatusUpdatePage.tsx`
- **Чек-лист готовности:**
  - [ ] Удалённая или битая ссылка `?list=` сразу показывает понятное сообщение до заполнения формы.
  - [ ] Нельзя выбрать будущий месяц; семейные аккаунты могут удобно заполнить опрос за нескольких человек подряд.

---

## 6. Фаза P3 — Сквозные мосты, автоматизация и надёжность синка

Задачи, объединяющие отдельные модули в единую бесшовную систему и закрывающие риски в Google Apps Script.

### `P3-1` · Бесшовный мост «Доска / Курсы / StudentDetail ↔ Documents Studio» + PDF-экспорт в Documents
- **Размер:** `L` · **Миграция БД:** Нет
- **Проблема:**
  1. Из Доски, Курсов и `GenerateDocsModal` нельзя открыть `DocumentGenerator` сразу на нужном курсе, дате и статусе.
  2. В `GenerateTab` участник — статичный текст: заметив опечатку в Live Preview, админ не может открыть `StudentDetail` и поправить её на месте.
  3. Из `StudentDetail` нельзя в 1 клик сгенерировать/скачать один документ (например, confirmation letter) по конкретной записи.
  4. Предупреждение «No venue set for this date» в `GenerateTab` — тупик; `RecentRunsPanel` только для чтения; `WordTemplatesPanel` не поддерживает `multiple` загрузку; в `CoursePresetsPanel` нет «Copy preset from another course».
  5. `DocumentGenerator` выгружает только `.docx`, хотя клиентский `.docx → PDF` рендер уже есть в `/certificates` и `ChequeRequisitions`.
- **Решение:**
  1. Поддержать URL-параметры `/documents?tab=generate&course=<id>&date=<YYYY-MM-DD>&status=confirmed|completed` и добавить кнопку «Open in Documents Studio» в `EnrollmentBoard/GenerateDocsModal`, на шапке когорты и в `CourseList`.
  2. В `GenerateTab`: кнопка-ссылка рядом с каждым участником для открытия `StudentDetail` (после сохранения превью автоматически обновится!), кликабельные строки в `RecentRunsPanel` (восстанавливают курс/дату/статус), и ссылка «Set venue / schedule» на предупреждении об отсутствии места (открывает `SessionManagerModal`).
  3. В `StudentDetail`: кнопка «Document…» на строке записи — быстрый выбор активного шаблона и моментальное скачивание `.docx`/`.pdf` для одного студента.
  4. Добавить переключатель формата вывода **`Word (.docx)` / `PDF (.pdf)`** (клиентская генерация с переиспользованием движка из `lib/certificates/output.ts`) в `GenerateTab` и `GenerateDocsModal`, включить `multiple` в `WordTemplatesPanel` и добавить «Copy preset from…» в `CoursePresetsPanel`.
- **Файлы:** `frontend/src/components/DocumentGenerator.tsx`, `frontend/src/components/DocumentGenerator/GenerateTab.tsx`, `frontend/src/components/DocumentGenerator/RecentRunsPanel.tsx`, `frontend/src/components/DocumentGenerator/WordTemplatesPanel.tsx`, `frontend/src/components/DocumentGenerator/CoursePresetsPanel.tsx`, `frontend/src/components/DocumentGenerator/useArchiveRunner.ts`, `frontend/src/components/EnrollmentBoard/GenerateDocsModal.tsx`, `frontend/src/components/StudentDetail.tsx`, `frontend/src/lib/navigation.ts`
- **Чек-лист готовности:**
  - [ ] Переход из Доски в Documents Studio сразу предвыбирает курс, дату и статус.
  - [ ] Опечатку, увиденную в Live Preview, можно исправить в `StudentDetail` в 1 клик без ухода со страницы.
  - [ ] В `Documents` работает генерация как в `.docx`, так и в `.pdf`.

### `P3-2` · Мост «CRM-ростер → PDF Forms» (заполнение PDF-форм напрямую без Excel-экспорта)
- **Размер:** `L` · **Миграция БД:** Нет
- **Проблема:** `PdfForms/FillView.tsx:273-293` принимает только загруженный `.xlsx`/`.csv` — даже для авторизованных `admin` и `viewer`, у которых все данные студентов и когорт уже внутри CRM. Сейчас приходится экспортировать `Participants.xlsx` и загружать его обратно.
- **Решение:**
  - На Шаге 1 `FillView` (для ролей `admin` и `viewer`) добавить вкладку/переключатель источника: **«Upload spreadsheet (.xlsx / .csv)»** | **«From CRM course roster»**.
  - При выборе CRM-ростера: выбор курса → даты сессии (или всех) → статуса (`Confirmed`, `Completed`, `Invited`, `Requested`).
  - Автоматически собирать виртуальную таблицу (`SheetData`) с теми же стандартными заголовками колонок, что в `Participants.xlsx` (имя, фамилия, email, телефон, адрес, eircode, DOB, курс, дата курса, язык, дата регистрации) и передавать в существующий пайплайн маппинга/превью/редактирования/генерации PDF Forms!
- **Файлы:** `frontend/src/components/PdfForms/FillView.tsx`, `frontend/src/components/PdfForms/CrmRosterSource.tsx` (новый), `frontend/src/lib/pdfForms/crmSource.ts` (новый), `frontend/src/components/PdfForms.tsx`
- **Чек-лист готовности:**
  - [ ] Админы и Viewer-ы могут выбрать когорту курса прямо в PDF Forms без промежуточного Excel.
  - [ ] Авто-маппинг полей и сохранённые `column_aliases` срабатывают на CRM-ростере так же, как на загруженном файле.

### `P3-3` · Мост «PDF → Word → Documents Templates» (сохранение в 1 клик)
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** `PdfForms/WordConverter.tsx:280-286` умеет только скачивать полученный `.docx` на диск — админу приходится скачивать файл, открывать `Documents → Templates` и загружать его обратно.
- **Решение:** При `admin={true}` добавить рядом с `Download Word (.docx)` кнопку **«Save to Documents templates»** (выбор названия, опционально привязка к пресету курса, сохранение напрямую через `createTemplate('document_templates', ...)` и ссылка-переход в Documents).
- **Файлы:** `frontend/src/components/PdfForms/WordConverter.tsx`, `frontend/src/components/DocumentGenerator/useDocumentSetup.ts`
- **Чек-лист готовности:**
  - [ ] Сконвертированный из PDF шаблон сохраняется в `Documents → Word templates` в 1 клик и сразу проходит валидацию тегов.

### `P3-4` · Мост «Доска / Viewer Roster / Documents → Public `/certificates`»
- **Размер:** `S` · **Миграция БД:** Нет
- **Проблема:** Нет удобного способа перенести список выпускников из CRM на страницу `/certificates` — сотрудники вручную копируют имена из Excel.
- **Решение:**
  - В `EnrollmentBoard/BulkActionBar`, `ViewerCourseRoster` (bulk bar) и `DocumentGenerator/GenerateTab` (режим `Completed`) добавить действие **«Copy names (for Certificates)»** (копирует `First Last` по одному на строку) и кнопку **«Open in Certificates»** (открывает `/certificates` в новой вкладке, передавая через `sessionStorage` или безопасный hash-payload имена + дату курса, с возможностью очистить).
- **Файлы:** `frontend/src/components/EnrollmentBoard/BulkActionBar.tsx`, `frontend/src/components/Viewer/ViewerCourseRoster.tsx`, `frontend/src/components/DocumentGenerator/GenerateTab.tsx`, `frontend/src/components/PublicCertificates.tsx`
- **Чек-лист готовности:**
  - [ ] Список подтверждённых/завершивших участников переносится в `/certificates` в 1 клик без ручного копирования.

### `P3-5` · Надёжность Google Apps Script (`Code.gs`), обновлённый `CRM Mirror` и Sync Health в CRM
- **Размер:** `L` · **Миграция БД:** Миграция 107 (`sync_runs`)
- **Проблема:**
  1. `Code.gs:47-55, 215-236`: если `onFormSubmit` не получил `LockService` за 30с (например, во время часового `syncFromSupabase`), заявка **молча теряется** до ручного запуска `Upload the last 20`.
  2. `Code.gs:691-739`: `getCourseId()` игнорирует `archived_at` и молча создаёт новый дублирующий курс при мелкой правке/опечатке в заголовке Google Form.
  3. `Code.gs:377, 530`: пропущенные строки (без email и др.) не считаются и не логируются; успешные запуски Mirror/Recent не пишутся в `SystemLogs`; `setupTriggers` (`line 1178`) сносит даже активный `resumeSyncAllRowsBatched` триггер.
  4. В самой CRM вообще нет видимости здоровья синка (когда последний раз приходили заявки и обновлялся Mirror, есть ли ошибки).
  5. В `CRM Mirror` не хватает полезных колонок (`Unsubscribed`, `Invite Expiry`, `Session Time & Venue`).
- **Решение:**
  1. **Надёжность `Code.gs`:**
     - При коллизии `LockService` в `onFormSubmit` ставить одноразовый отложенный retry-триггер (`syncAllRecent`) через 2 минуты (с дедупликацией триггера).
     - Добавить страховочный периодический триггер `syncAllRecent` (например, раз в час до `syncFromSupabase`).
     - В `setupTriggers()` удалять только известные штатные триггеры, не трогая активный `resumeSyncAllRowsBatched`.
     - В `getCourseId()`: проверять регистр/пробелы, уважать `archived_at` (не писать в архивный курс без явного совпадения / слать `WARN` + алерт), и при создании нового курса обязательно писать `WARN`, логировать в `sync_runs.created_courses` и отправлять алерт на `ALERT_EMAIL`.
     - Считать и логировать `processed_count` / `skipped_count` (включая `notFoundCount` в `syncMissingPhoneNumbers`), добавить пункт меню **`🩺 Sync Health Check`** (проверка Script Properties, `ALERT_EMAIL`, триггеров и последних ошибок).
  2. **Обновление `CRM Mirror`:** добавить колонки `Unsubscribed` (из `email_opt_outs`), `Invite Expiry` (расчёт статуса дедлайна), и `Session Time & Venue` (из `course_sessions`).
  3. **Наблюдаемость в CRM:** таблица `sync_runs` (миграция 107) + запись итогов каждого запуска из `Code.gs` → блок **«Google Form & Mirror Sync»** в `Settings → Data & Hygiene` (последние запуски, статус, пропущенные строки, новые курсы) + жёлтый/красный алерт на **Dashboard**, если последний синк был > 3 часов назад или завершился с ошибкой.
- **Файлы:** `supabase/107_sync_runs_observability.sql`, `google-apps-script/Code.gs`, `frontend/src/components/Settings/SyncHealthPanel.tsx` (новый), `frontend/src/components/Settings/DataHygieneTab.tsx`, `frontend/src/components/Dashboard.tsx`
- **Чек-лист готовности:**
  - [ ] Коллизия лока во время часового Mirror больше не теряет заявки с Google Form.
  - [ ] В CRM виден живой статус синхронизации Google Form и CRM Mirror, а при сбое на Dashboard появляется предупреждение.
  - [ ] Опечатка в заголовке формы не создаёт незамеченный дубликат курса.
  - [ ] `CRM Mirror` показывает `Unsubscribed`, `Invite Expiry` и `Session Time & Venue`.

---

## 7. Рекомендуемый порядок внедрения и верификация

Оптимальная последовательность спринтов (каждый блок самодостаточен и может уходить отдельным PR):

1. **Спринт 1 — Стабилизация (`P0-1` … `P0-7` + миграция 103)**  
   Закрываем все реальные баги (Analytics `View` и `email_opt_outs`, единая формула `% working`, `TodoDetailModal` dirty-guard, `StudentModal`/`StudentDetail`, `MergeModal` + email coalesce, `BulkEmailModal`, `ConfirmDateModal`, Viewer `Cmd+K`).
2. **Спринт 2 — Ежедневный комфорт (`P1-1` … `P1-6`)**  
   Синхронизация напоминаний + Undo, честный Dashboard, Колокольчик + подавление само-пушей, сворачиваемый сайдбар + `T` Quick To-Do + `Cmd+K`, быстрые фиксы Доски/Курсов/Чеков.
3. **Спринт 3 — Ядро: Доска, Студенты, To-Do (`P2-1` … `P2-6` + миграция 106)**  
   Менеджер сессий/дат, многодневный `completed_date`, правка языка записи, превью в `InviteDateModal`, WhatsApp-шаблоны, полноценная `StudentDetail` (флаги/заметки/To-Do/`Prev-Next`), `StudentList` bulk-инструменты, `PendingApprovalsModal`, To-Do инлайн-триаж.
4. **Спринт 4 — Обзвон и Аналитика (`P2-7` … `P2-10` + миграция 104)**  
   Focus Call Mode (Undo, хоткеи, попытки, заметки, снятие локов), паритет Outcomes ↔ External Lists + phone-only контакты, интерактивная Analytics + YoY + расширенные экспорты.
5. **Спринт 5 — Инструменты, Viewer, Публичные страницы (`P2-11` … `P2-18` + миграция 105)**  
   Массовые чеки, PDF Forms Editor/Review, `/certificates`, инспектор Audit Log, Viewer-сессии/заметки/`full_name`, настраиваемый организатор и апгрейд `/c/:token` и `/status`.
6. **Спринт 6 — Сквозные мосты и `Code.gs` (`P3-1` … `P3-5` + миграция 107)**  
   Доска/StudentDetail ↔ Documents (+ PDF-экспорт), CRM-ростер → PDF Forms, PDF→Word → Documents, `/certificates`-мост, неубиваемый `Code.gs` + Sync Health в CRM.

### Стандарт проверки для каждого PR
Перед мерджем каждого этапа обязательно прогонять стандартный CI-пайплайн в `frontend/`:
```bash
npm run test:run   # Vitest + Testing Library (покрытие каждой новой фичи и регрессии)
npm run lint       # ESLint (--max-warnings 0)
npm run build      # TypeScript strict + Vite production build
```
И для каждой миграции `supabase/103..107`: проверка идемпотентности (повторный прогон без ошибок), RLS-изоляции по ролям (`admin` / `viewer` / `outreach` / `forms` / `anon`) и обновление `supabase/schema.sql` / `README.md` при необходимости.

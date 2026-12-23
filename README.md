<div align="center">

<img src="frontend/public/logos-banner.png" alt="Cork City Partnership · SICAP" width="680" />

<h1>CCP CRM</h1>

<p><b>Student enrollment, courses and graduate outcomes for Cork City Partnership, in one place.</b></p>

<p>
Registrations arrive from Google Forms, move across a real-time board,<br/>
and leave as invitations, certificates and outcome surveys.
</p>

<p>
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19"/>
  <img src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 6"/>
  <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 8"/>
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-38B2AC?style=flat-square&logo=tailwind-css&logoColor=white" alt="Tailwind CSS 4"/>
  <img src="https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase"/>
  <img src="https://img.shields.io/badge/Apps_Script-sync-4285F4?style=flat-square&logo=google&logoColor=white" alt="Google Apps Script"/>
  <img src="https://img.shields.io/badge/Vitest-1600%2B_tests-729B1B?style=flat-square&logo=vitest&logoColor=white" alt="1600+ tests"/>
  <img src="https://img.shields.io/badge/Cloudflare-Pages-F38020?style=flat-square&logo=cloudflarepages&logoColor=white" alt="Cloudflare Pages"/>
</p>

<p>
  <a href="#-at-a-glance">At a glance</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-roles">Roles</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-deployment">Deployment</a> ·
  <a href="#-troubleshooting">Troubleshooting</a>
</p>

</div>

---

## 👋 At a glance

A student fills in the registration form. Moments later their card is on the board, and from there every step is a click:

| 1 · Register | 2 · Invite | 3 · Confirm | 4 · Complete | 5 · Follow up |
| :-: | :-: | :-: | :-: | :-: |
| 📝 Google Form | ✉️ Invitation email | 👆 One-tap link | 🎓 Certificate | 📊 Outcome survey |
| Synced by Apps Script, one queue per language | A course date, time and place | The student picks a session | Letters, attendance sheets, labels | Who is working, where, and how |

Everyone on the team sees the same board, live. Nothing is copied between spreadsheets by hand, and student data never leaves the browser to make a document.

> [!TIP]
> Press <kbd>Ctrl</kbd> <kbd>K</kbd> anywhere to find a student, course or action, <kbd>T</kbd> to add a quick team to-do, and <kbd>?</kbd> for every keyboard shortcut.

---

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 📋 Enrollment board
- Drag cards from **Requested → Invited → Confirmed → Completed**; **Withdrawn** and **Rejected** stay to one side
- Live for every coordinator (Supabase Realtime)
- One queue per language with in-place language editing (`course_variant`) and shareable cohort URL filters
- **Ukrainian only for Manual Handling** (migration 118, from 2027): the Ukrainian queues of every other course moved to English by registration date, and a new Ukrainian enrollment there (also an old form answer read again by Apps Script) is saved as English
- Withdrawing one enrollment also withdraws the student's other open ones on that course; a completed or rejected one stays as it is (migration 119)
- **Session schedule manager**: edit or remove saved course dates, add consecutive multi-day dates, and smart completion dates
- Bulk & cohort actions: invite with live email preview, follow-up for invited / due-in-48h students, reminders synced with the dashboard, WhatsApp/SMS templates, Excel roster export, documents, `/certificates` handoff, delete — with **Undo** (<kbd>Ctrl</kbd> <kbd>Z</kbd>)
- Priority stars, notes, queue positions and preset student flags
- Duplicate enrollments blocked in the database, the UI and the sync

</td>
<td width="50%" valign="top">

### ✉️ Invitations & public pages
- Outlook-ready emails and reminders, a template per course, plus configurable organizer contact in **Settings → General**
- Short links (`/c/:token`) to confirm in one tap, showing course details, English-level notice, and printable/copyable confirmation details
- **Several dates in one invite**: the student picks a session; post-invite re-copy and 48h follow-up links
- **Capacity**: a live "places left" count, and the form closes when the course is full
- Google Calendar and `.ics` once confirmed; the place links to Google Maps
- Shared 7-day & day-before session reminders on the dashboard (synced with the board, with Undo)
- **Upcoming courses page** (`/schedule`, migration 117): every course date from today, also the empty ones, with its places, how many people are confirmed and each course's waiting queue (per language too). Pending invitations are not shown, and only counts leave the database. Refreshes every minute; the link is under **Links to share** on the dashboard

</td>
</tr>
<tr>
<td valign="top">

### 👥 Students & data quality
- Instant search by name, email, phone, Eircode or notes, plus data-hygiene filters (`No email`, `No phone`, `No Eircode`, `No DOB`, `Has flags`)
- Duplicate finder (email, phone, fuzzy and swapped names) with a safe **merge tool** and remembered "Not a duplicate" choices
- Full profile drawer (`J`/`K` Prev/Next, flags, enrollment notes, opt-out badge, linked To-Dos, inline `/c/:token` copy, 1-click `.docx` document generation)
- Bulk copy emails/phones and merge 2 selected; international phone formatting (`+353…`, `+44…`, `+380…`) and shared unsubscribe list
- **Cork City check** (migration 115): who lives outside the Cork City Council boundary, from the Eircode or address. A red **Outside** mark on the profile, the board cards and the student list, filters for it, a question before a bulk invite that includes them, and **Take anyway** in the profile. Nobody is rejected automatically
- **Not eligible** (migration 116): a hand-set mark with a reason (working, student or other) for people who work or study full-time. It shows on the profile, the board cards and the student list, has its own filters (plus **Hide not ours**, which hides both this and Outside) and is named in the bulk-invite question. Amber **Works?** / **Student?** hints come from the person's own answer on the confirmation page, a full-time job in the outcome survey, a college email or a student-accommodation address; they are only hints, and **They're fine** in the profile hides them. Nobody is rejected automatically. The confirmation page also asks everyone **Your current situation**, and the form's **How did you hear about us?** answer is kept on the profile

</td>
<td valign="top">

### 📄 Documents
- Letters and certificates from `.docx` templates, plus attendance sheets and address labels
- Multi-file template upload with tag checks, live `.docx` preview, Archive Tree manifest and clickable Recent Runs restore
- Optional single file per template, copyable per-course presets, custom variables (fixed text or date math like `{expire}`), and shared Excel columns
- 1-click bridges from Enrollment Board, Courses and Student Detail, plus opening participants straight in `/certificates`
- Rendered in a Web Worker (one-person trial run, progress bar, cancel) + styled Excel exports

</td>
</tr>
<tr>
<td valign="top">

### 🎓 Graduate outcomes
- Survey graduates; track who answered, who works, in what field, full- or part-time, with smart follow-up filters, selection KPIs and single-request batch Undo
- **Focus Call Mode**: Back/Undo, keyboard shortcuts, call attempt counter, call notes and live multi-caller claim locks
- Public self-report page (`/status`) with `?list=` pre-validation, `?email=` pre-fill and multi-person family submission
- **External lists** (e.g. Action 11 from IRIS): import from Excel, inline contact editing, **phone-only contacts**, `In CRM` outcome hints and Excel exports

</td>
<td valign="top">

### 📊 Analytics
- One page for a chosen period, course and language: people registered, people who completed, course runs and a unified share working after the course
- Interactive drill-downs by month, course, queue, outcomes and demographics, plus **Year-over-Year (YoY)** comparison and **Course combinations**
- Plain-language summary written from the figures (no AI service) and a 1–2 page A4 **PDF report**
- Multi-sheet Excel export of figures and underlying rosters · **Ignore in reports** toggle per course run

</td>
</tr>
<tr>
<td valign="top">

### ✅ Team To-Do & Notifications
- Shared team tasks linked to students and courses, with a global quick-add modal (<kbd>T</kbd> from anywhere)
- Inline triage, checklists, task duplication, due/overdue filters and bulk actions
- Realtime sync across admins with an unsaved-changes guard
- Header **Notification bell** (in-app feed) + Web Push for new confirmations, with self-push suppression and a test push button in Settings

</td>
<td valign="top">

### 🩺 Sync Health & Audit
- **Sync Health** monitor in **Settings → Data & Hygiene** and stale/error alerts on the dashboard powered by Apps Script v2.6 run logs (migration 107)
- Automatic 2-minute lock-contention retry and hourly safety-net sync in Google Sheets
- **Audit Log** inspector with structured JSON details, clickable entity links, filters and export
- Unified archive/restore (`archived_at`) across courses, templates and presets

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### 🧾 PDF & Word Forms
Fill flat PDF forms **or Word (`.docx`) forms** (such as SICAP registration, intake, and referral forms) from a spreadsheet or a live CRM cohort, one form per row, made for people who are not "computer people":

- **Three plain steps:** your spreadsheet (or a **CRM course roster**) → who needs a form → download. Drop a spreadsheet on the page and the right PDF or Word form opens, or pick a live course directly without exporting Excel.
- **Word (`.docx`) forms supported natively:** works with both Word templates containing `{placeholders}` and plain blank Word forms (empty table cells, underscore/date blanks, Word Content Controls, legacy form fields, and `☐` / Wingdings checkboxes), with live visual Word preview and combined `.docx` or `.zip` download.
- **Guided set-up:** the blank PDF or Word file, an example spreadsheet, check and save. Fields are matched to columns and checkbox labels automatically, and the editor shows the example's real answers, so a wrong link is obvious.
- **Messy spreadsheets welcome:** several sheets, titles above the header, repeated or missing column names, totals, hidden rows, Windows-encoded CSV.
- **New revision of the PDF or Word file?** Fields follow their labels/placeholders onto the new version; anything uncertain is flagged.
- **PDF → Word:** turn a PDF form into a Word template, laid out exactly like the PDF, with placeholders on its blanks — then **Set up to fill from Excel** or **Save to Documents** in one click.

<details>
<summary><b>Everything PDF & Word Forms handles</b></summary>

<br/>

**Filling**
- Fill directly from a **CRM course roster** (admins and viewers) or from Excel/CSV
- One PDF or Word (`.docx`) file per row (ZIP) and/or one combined file for printing; a warning when the ZIP gets big
- Large spreadsheets (hundreds of registrations): search, `Shift+Click` range select, and pick the people you need
- "Select one option" questions tick the first answer and warn about the rest; `Prev/Next` warning review lets you jump straight to flagged rows; a box can be ticked on every form (e.g. CO type "Local community group")
- Any form can be checked and edited before it is made
- Date blanks (`__/__/20__`, `——/——/——`) get day, month and year from a date column; the registration date is today and "LDC Staff Member" is whoever is signed in
- Eircode is added to the address when the form has no Eircode box; long answers are written between the ruled lines of "Describe …" boxes

**Setting up a form**
- Checkboxes and table cells are read from the PDF itself: click a cell to place a field, click boxes to build a question
- Editor ergonomics: zoom controls, field search, `Ctrl+D` duplicate, Undo / Redo; a field's settings open beside the page, the rest is in three tabs (Fields · Spreadsheet · More settings)
- Column names may differ between files (similar names match, and matches can be remembered); answers match loosely ("Youth (Aged <18 Years)" ticks "Youth")
- Values are chosen from lists, never typed as codes

**Reading spreadsheets**
- The sheet with the form's columns is used, or pick another; header rows below a title or blank lines are found
- Sheets with **no column names** (e.g. an extract of an export) borrow them from the sheet they came from, or you say where the names are (a row, another sheet, or Excel letters)
- Files that Excel opens but the main reader rejects go to a second, more forgiving reader; data validations down to the last row (as in IRIS exports) are cut out before reading; "very hidden" sheets are skipped

**PDF → Word**
- Every line of text, shaded cell, border and logo is placed at the PDF's own coordinates, so the `.docx` prints like the PDF and stays editable
- Blanks are found automatically (empty cells, `____` lines, `__/__/20__` dates, checkboxes); a blank whose label says what it asks gets the matching placeholder (`{firstName}`, `{mobileNumber}`, `{dateOfBirth}`, `{registeredAt}`…)
- Click a blank, then a placeholder (custom variables included for admins), or type fixed text; ticked boxes become real Word check boxes
- Save straight into **Documents → Word templates** in one click (and optionally link to a course preset), or download the `.docx`

The spreadsheet and the PDF never leave the browser.

</details>

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### 🧾 Cheque requisitions
Drop a supplier invoice (PDF, Word, a scan or a photo) and the SICAP cheque requisition is filled in from it, ready to check, edit and download as Word. For admins, plus a public link that saves nothing (below).

- **Any invoice layout:** the invoice number, dates, PO number, total, supplier name and address, VAT number, IBAN and the invoice lines are found next to their labels, wherever they sit on the page.
- **Shows what to check:** each field says where it came from. Orange is a guess, red was not found, blue is as last time for this supplier; click a field to see it highlighted on the invoice.
- **Learns each supplier:** the payee name and address, quote details and the wording of the description are taken from the last requisition for the same supplier (matched by VAT number, IBAN, email domain, email address, phone number or a close name; two different VAT numbers or IBANs are never one supplier, contacts in the customer's block are ours, not the supplier's, and the payee's note says which requisition it came from and why). Only short, general description wording is learnt, never sentences typed about one event.
- **Pick a value on the invoice:** the pointer button in a field, then a click on the invoice's text (or a box drawn round it, or Word text selected) fills it. Where the amount, PO number or item was picked is kept with the requisition, and the supplier's next invoice is read there: beside the same label ("Gross Amount", a column header), so more lines above don't throw it.
- **Checks before you submit:** a missing PO number or "SICAP" on the invoice, lines that don't add up to the total, people named against the quantity charged, an invoice already done, and the €5,000 a year (excl. VAT) three-quotations rule.
- **Workflow & history:** auto-advances `Draft → Ready` once checks pass, prompts for a quick Cheque/EFT reference when marking `Paid`, lets you remove items from the batch queue, and keeps every requisition (migration 88) with bulk status updates, extended supplier/status filters and each supplier's total for the year.
- **The invoice as it looks:** beside the form, a PDF shows its pages, with pdf.js's text layer over them so its text can be selected and copied into the form, and a Word invoice is laid out as Word shows it (docx-preview, with logos, text boxes, page borders and line spacing put right), scaled to the panel.
- **Scans and photos too:** a scanned PDF or a phone photo is read by OCR (Tesseract, in the browser): the lighting is evened out and a tilted photo is levelled first. Everything read off a picture is marked to check, since a letter or digit can be misread.
- **A link without signing in:** `/cheque` (**Copy the public link** on the page) does the same for anyone with the link: read the invoice, check the form, download it. Nothing is saved, and nothing from the CRM is shown: no history, supplier memory or totals for the year.

The invoice is read in the browser and never uploaded; the OCR engine and its English model ship with the app (the CSP allows WebAssembly with `'wasm-unsafe-eval'`).

### 🎓 Certificates without signing in
`/certificates` is open to anyone with the link. Choose a Word template with `{placeholders}` (`{firstName} {lastName}`, `{courseDate}`, `{tutor}` …): each one becomes a box. Names are typed for each person (or pasted as a list, straight from Excel), the rest is typed once for everyone, and any field can be switched to "each person". A preview shows the certificate as the PDF will look; downloads are Word (the template filled in) or PDF, everyone in one file or a file each in a ZIP. The PDF is drawn in the browser (docx-preview, with pictures anchored to the page put in their places) with the fonts on the device.

- **1-click handoff from CRM:** send participants straight from the Enrollment Board, Viewer Roster or Documents Studio into `/certificates` with names, course and date pre-filled — while `/certificates` itself stays completely anonymous with zero CRM/auth imports.
- **Certificates kept in Settings:** admins add Word templates in **Settings → Certificates** (migration 89): a name, how long each one is valid (none, or 1–5 years), on/off, order, and a link that opens the page with that certificate chosen (`/certificates?template=<id>`). The page lists the ones that are on; anyone can still bring their own Word file.
- **Dates:** picked on a calendar or typed (a span like `21–23/09/2026` is printed as typed). The expiry date (`{expire}`, `{expiryDate}`) counts 1–5 years from the course date to the same day, or takes a date of its own; `{courseMonth}` follows the course date.
- **Numbers and the tutor:** `{certNo}` counts up from the first number typed (`ASC-2026-009`, `…010`); the tutor is remembered in the browser for next time.
- Nothing typed is uploaded or saved. The page reads only the templates that are on, signed out, through a client of its own.

</td>
</tr>
</table>

**And everywhere:** <kbd>Ctrl</kbd> <kbd>K</kbd> command palette · global Quick To-Do (<kbd>T</kbd>) · keyboard shortcuts (<kbd>?</kbd>) · number keys for every section · collapsible sidebar · next date and places on every course card · confirm for a date or return to the queue from the student profile · header notification bell · light and dark themes · compact density · pages that stay as you left them · smooth page transitions, dialogs that animate in and out and keep keyboard focus, lists that glide instead of jumping (reduced motion respected) · stacked, swipeable notifications · mobile bottom navigation · offline / sync indicator · web push with self-push suppression.

---

## 🧭 How it works

```mermaid
flowchart LR
    subgraph Google["Google Workspace"]
        Form["📝 Registration<br/>Google Form"] --> Sheet["Form responses"]
        Sheet -->|onFormSubmit| GAS["⚙️ Code.gs"]
        GAS --> Mirror["📊 CRM Mirror sheet"]
    end

    subgraph Supabase["Supabase"]
        DB[("PostgreSQL<br/>+ RLS")]
        RPC["SECURITY DEFINER<br/>RPCs"]
        RT["Realtime"]
        ST[("Storage<br/>templates")]
    end

    subgraph Web["React SPA · Cloudflare Pages"]
        Admin["🧑‍💼 Admin"]
        Viewer["👀 Viewer"]
        Outreach["📋 External Lists"]
        Public["🌐 /c/:token · /status · /schedule"]
    end

    GAS <-->|REST upsert / mirror| DB
    Admin & Viewer & Outreach <-->|PostgREST| DB
    Admin & Viewer <-.->|live updates| RT
    Admin <--> ST
    Public -->|anonymous| RPC --> DB
```

<details>
<summary><b>Enrollment lifecycle</b></summary>

<br/>

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Requested: Google Form
    Requested --> Invited: invitation email
    Invited --> Confirmed: student taps link
    Confirmed --> Completed: course done
    Completed --> [*]: outcome survey
    Requested --> Withdrawn
    Invited --> Withdrawn
    Confirmed --> Withdrawn
    Requested --> Rejected
```

</details>

---

## 🔐 Roles

Roles live in Supabase `auth.users.app_metadata.role`. New sign-ups join as **viewers**; admins promote them in **Settings → Users & Roles**.

| Role | Sees | Can |
| :-- | :-- | :-- |
| 🧑‍💼 **Admin** | Everything | Manage students, courses, enrollments, team to-dos, templates, analytics, cheque requisitions, sync health, audit log, settings and user roles |
| 👀 **Viewer** | Home · Students · Courses · External Lists · PDF Forms | Read rosters (with session schedules, venues & enrollment notes), bulk copy/export directory, request course completion for admin approval, send rosters to `/certificates`, fill PDF forms from CRM cohorts or spreadsheets, edit own display name |
| 📋 **External Lists** | External Lists · PDF Forms | Import, edit (including phone-only contacts), survey and export outreach contacts; fill PDF forms; edit own display name |
| 🧾 **PDF Forms** | PDF Forms | Set up PDF form templates (forms, new revisions, column links) and fill them; edit own display name |

> [!NOTE]
> Public pages (`/confirm`, `/c/:token`, `/status`, `/schedule`) never touch tables directly. They call hardened `SECURITY DEFINER` functions with a pinned `search_path`, and anonymous `EXECUTE` is revoked everywhere else. The public cheque requisition page (`/cheque`) makes no database calls at all; `/certificates` only reads the certificate templates switched on in Settings (migration 89), signed out.

---

## 🛠 Tech stack

| Layer | Choice |
| :-- | :-- |
| **UI** | React 19 (`<ViewTransition>` between pages, `<Activity>` keeps visited pages alive), TypeScript 6, Tailwind CSS 4 (+ `tw-animate-css`), Lucide icons, Radix Tooltip, self-hosted Inter & JetBrains Mono |
| **Motion** | One dialog layer for every modal, sheet and drawer (focus trap, exit animations), `sonner` toasts, `@formkit/auto-animate` lists |
| **Routing & data** | React Router 7, TanStack Query 5 (cache, prefetch on hover, realtime patches) |
| **Board** | `@dnd-kit/core` |
| **Email editor** | TipTap 3 (ProseMirror), Outlook-safe HTML output |
| **Charts** | Recharts 3 |
| **Documents** | `docxtemplater` + `pizzip` in a Web Worker |
| **Spreadsheets** | `write-excel-file` for exports; a small built-in `.xlsx` reader for imports |
| **PDF forms** | `pdf-lib` (+ `@pdf-lib/fontkit`, Arimo font), `pdfjs-dist` |
| **Invoice OCR** | `tesseract.js` (WebAssembly, English model shipped with the app) for scanned and photographed invoices |
| **Backend** | Supabase: PostgreSQL, Row Level Security, RPCs, Realtime, Storage, an Edge Function for web push |
| **Automation** | Google Apps Script v2.10 (registration form sync, CRM Mirror sheet, sync run telemetry, Cork City check, "How did you hear about us?") |
| **Quality** | Vitest 5 + Testing Library (VM pool, ~20 s), ESLint 10 (zero warnings), `tsc` strict, GitHub Actions CI on every pull request |
| **Build & hosting** | Vite 8 (Rolldown, long-lived vendor chunks), Cloudflare Pages with strict security headers and a CSP |
| **Backups** | Nightly encrypted Supabase backup to Cloudflare R2 (GitHub Actions) |

---

## 🚀 Quick start

**You need:** Node.js 24 LTS (at least 20.19 / 22.12, required by Vite 8) and a Supabase project.

```bash
git clone https://github.com/ihorvasyliev-gh/CRM-From-Google.git
cd CRM-From-Google/frontend
cp ../.env.example .env        # then fill in the two values below
npm install
npm run dev                    # http://localhost:5173
```

```env
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-public-key
```

<details>
<summary><b>🗄️ Database</b></summary>

<br/>

1. In the Supabase **SQL Editor**, run [`supabase/schema.sql`](supabase/schema.sql).
2. Apply the numbered migrations in [`supabase/`](supabase/) in order, from `01_…` to the latest.
3. **Storage:** migration 32 creates the `templates` bucket for `.docx` templates (migration 73 makes it private), and migration 75 creates the private `pdf-forms` bucket. If the SQL Editor may not change storage, they print what to set up by hand.
4. *(Optional, web push)* deploy [`supabase/functions/send-push-notification`](supabase/functions/send-push-notification).

</details>

<details>
<summary><b>⚙️ Google Apps Script (v2.10)</b></summary>

<br/>

1. Open the Google Sheet linked to the registration form → **Extensions → Apps Script**.
2. Paste [`google-apps-script/Code.gs`](google-apps-script/Code.gs).
3. In **Project Settings → Script Properties**, add:
   - `SUPABASE_URL`: your project URL
   - `SUPABASE_KEY`: the `service_role` or `sb_secret_…` key (the sync bypasses RLS, so keep it secret)
   - `ALERT_EMAIL` *(optional)*: email address to receive throttled error and archived-course alerts
4. Reload the sheet and choose **🔄 CRM Sync → 🛠 Settings: Triggers** to install the form submit trigger, the hourly safety-net catch-up (`syncAllRecent`), the hourly `CRM Mirror` refresh, and the 10-minute Cork City check (`checkStudentAreas`).

**Cork City check (v2.8, migration 115):**
- The database marks an Eircode whose routing key lies wholly outside the city (`P51`, `D08`, `V94`…) as outside at once. The 9 keys that straddle the boundary (`T12`, `T23`, `T34`, `T45`, `T56`, `P14`, `P31`, `P32`, `P43`), and addresses without an Eircode, are placed on the map by Apps Script's built-in Google Maps geocoder and tested against the official boundary ([Cork City Council, CC BY 4.0](https://data.corkcity.ie/)) stored in `service_area`.
- It reads the CRM, not the sheet, so students added by hand in the CRM are checked too, within 10 minutes; a changed Eircode or address is checked again.
- It is free: no API key or billing. Google allows 1,000 lookups a day on a personal account (10,000 on Workspace); if the quota runs out, it pauses 3 hours and goes on. Only the Eircode or address is sent, never a name.
- **🔄 CRM Sync → 📍 Check who lives in Cork City now** runs it at once (use it after applying migration 115 to check everyone); **📍 Re-check every address** checks everyone again.

**"How did you hear about us?" (v2.9, migration 116):**
- The sync keeps the first answer to a form question titled like *How did you hear about us?* in the student's profile (`students.heard_about`). It is never treated as a course.
- Order matters: apply migration 116, paste Code.gs v2.9, and only then add the question to the form. An older Code.gs turns every unknown column into a course.

**Built-in reliability & observability (v2.6):**
- Every run logs status, counts and errors to `sync_runs` (migration 107), visible in **Settings → Data & Hygiene → Sync Health** and as stale/error banners on the Dashboard.
- Lock contention automatically schedules a one-shot 2-minute retry (`syncAllRecentRetry_`), while the hourly safety-net catches anything missed.
- Course matching prefers active courses over archived ones and alerts `ALERT_EMAIL` if a registration hits an archived course.
- `CRM Mirror` includes `Unsubscribed`, `Invite Expiry` and `Session Time & Venue` columns; use **🔄 CRM Sync → 🩺 Sync Health Check** to inspect trigger and connection health right from Google Sheets.

Employment outcome responses are submitted directly through the CRM's public `/status` page; the old Google Form script is archived in [`google-apps-script/legacy/EmploymentFormSync.gs`](google-apps-script/legacy/EmploymentFormSync.gs).

Large backfills run in batches and resume on their own, so they stay under Apps Script's 6-minute limit.

</details>

<details>
<summary><b>🧬 Database types (optional)</b></summary>

<br/>

The Supabase CLI can write TypeScript types for every table, view and RPC of the live database, so queries are checked by `tsc`. With a [personal access token](https://supabase.com/dashboard/account/tokens) and the project ref (the `xxxx` in `xxxx.supabase.co`):

```bash
cd frontend
npx supabase login
npx supabase gen types typescript --project-id <project-ref> --schema public > src/lib/database.types.ts
```

Then pass the `Database` type to `createClient<Database>(…)` in [`src/lib/supabase.ts`](frontend/src/lib/supabase.ts). Run it again after each migration.

</details>

<details>
<summary><b>🧪 Checks</b></summary>

<br/>

```bash
npm run test:run   # unit & component tests (Vitest)
npm run lint       # ESLint, zero warnings allowed
npm run build      # tsc + production build
```

The same three run on GitHub for every pull request and push to `main` ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

</details>

---

## 🌐 Deployment

**Cloudflare Pages**

| Setting | Value |
| :-- | :-- |
| Root directory | `frontend` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Environment variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` |
| Node.js | 24 LTS, pinned by [`frontend/.node-version`](frontend/.node-version). CI and the backup read the same file and always fetch the newest 24.x |

Security headers, the CSP and cache rules ship from [`frontend/public/_headers`](frontend/public/_headers). SPA routing works out of the box.

**Backups:** [`.github/workflows/supabase-backup.yml`](.github/workflows/supabase-backup.yml) saves the database and Storage to Cloudflare R2 every night, encrypted. Setup, restore and manual options are in [`backups/README.md`](backups/README.md).

---

## 🩺 Troubleshooting

| Symptom | Likely cause | Fix |
| :-- | :-- | :-- |
| `401` / RLS errors | Session expired, or the role lacks access | Sign in again; check the role in **Settings → Users & Roles** |
| Invitation link says **expired** | Past the `response_days` window | Resend the invitation from the board |
| Confirmation page says **course full** | Capacity reached | Raise `max_capacity` on the course, or offer another date |
| Apps Script timeout | A very large backfill | Use **Export ALL answers**; it batches and resumes on its own |
| A student shows **Area?** | Their Eircode and address couldn't be placed (e.g. the address says "yes") | Open the profile and choose **Lives in Cork City** or **Lives outside**; a corrected Eircode is checked again on its own |
| Google Form responses not appearing / stale sync banner | Trigger missing, lock contention or script error | Check **Settings → Data & Hygiene → Sync Health** for recent run errors, or run **🔄 CRM Sync → 🩺 Sync Health Check** in Google Sheets |
| Template placeholders left empty | A misspelled tag | Upload and generation list unknown placeholders; use a name from **Documents → Available variables** (e.g. `{firstName}`, `{courseTitle}`, `{courseDate}`) or add a custom variable |
| Student missing from a bulk email | They unsubscribed | See **Settings → Unsubscribed emails** |
| Browser console on the live site shows nothing | Production keeps the console silent ([`quietConsole.ts`](frontend/src/lib/quietConsole.ts)) | Run `localStorage.setItem('crm:debug', '1')` in the console and reload to see warnings and errors; `localStorage.removeItem('crm:debug')` turns it off |
| Stuck on **Loading Portal…**, or *"A new version is available"* | A deploy replaced the code while the page was open | The app re-downloads and reloads on its own (`public/boot-recovery.js`); open tabs show a **Reload** bar. If it still hangs, press **Try again** on the loading screen |

---

## 📁 Project structure

```text
CRM-From-Google/
├── frontend/                      React + Vite SPA
│   ├── public/                    _headers (CSP, caching), service worker, boot scripts, logos
│   └── src/
│       ├── components/
│       │   ├── Analytics/         overview, YoY, drill-downs, PDF report, figures + wording
│       │   ├── Certificates/      anonymous public certificate generator
│       │   ├── ChequeRequisitions/ requisition editor, history, invoice preview
│       │   ├── ConfirmationPage/  public /c/:token session confirmation
│       │   ├── Dashboard/         KPIs, activity feed, reminders, sync health alerts
│       │   ├── DocumentGenerator/ templates, presets, live preview, report
│       │   ├── EmailEditor/       TipTap editor for email templates
│       │   ├── EnrollmentBoard/   columns, cards, filters, bulk bar, sessions, invites
│       │   ├── PdfForms/          form editor, fill view (Excel & CRM roster), PDF → Word
│       │   ├── Settings/          general, data & hygiene, sync health, audit log, roles
│       │   ├── Students/          directory filters, bulk actions, profile drawer
│       │   ├── Todos/             team to-do list, quick-add, detail modal
│       │   ├── Viewer/            read-only viewer portal
│       │   └── ui/                Modal, Button, Badge, Tabs, Tooltip, StatTile…
│       ├── contexts/              auth, network status
│       ├── hooks/                 data, realtime, modal and presence hooks
│       ├── lib/                   Supabase queries, email templates, documents
│       │   ├── certificates/      certificate rendering and CRM handoff helpers
│       │   ├── chequeReq/         invoice reading, requisition draft and checks, Word output
│       │   ├── pdfForms/          spreadsheet reading, CRM roster adapter, field mapping, PDF filling
│       │   └── pdfToDocx/         PDF → Word conversion
│       ├── App.tsx                admin shell, navigation, shortcuts, notification bell
│       └── main.tsx               routes, public pages, query client
├── supabase/
│   ├── schema.sql                 base schema
│   ├── NN_*.sql                   numbered migrations, applied in order
│   └── functions/                 send-push-notification Edge Function
├── google-apps-script/
│   ├── Code.gs                    v2.10 registration form ⇄ Supabase ⇄ CRM Mirror + sync logs + Cork City check
│   └── legacy/
│       └── EmploymentFormSync.gs  archived employment form sync (replaced by /status)
├── docs/
│   └── QOL_PLAN.md                roadmap & specification for QOL improvements
├── backups/                       backup scripts and guide
└── .github/workflows/             CI (lint, tests, build) and the nightly backup to Cloudflare R2
```

---

<div align="center">

**Private repository. All rights reserved.**<br/>
Built for <b>Cork City Partnership CLG</b> education & community training programmes, supported by <b>SICAP</b>.

</div>

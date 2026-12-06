-- ============================================================
-- Migration 109: Performance Indexes, Duplicate Cleanup & pg_trgm
--
-- Performance Plan Phases P0-6 & P3-1 (Sprint 2):
--   1. Drop 4 exact/prefix duplicate indexes (+ unused active_order
--      index on admin_todos) to reduce write & VACUUM overhead.
--   2. Enable pg_trgm and add stored generated columns
--      students.phone_digits and students.search_text with a GIN
--      trigram index (plus deterministic created_at/id B-tree) so
--      substring searches across name/email/address/eircode/phone
--      use Bitmap Index Scan instead of Seq Scan + regexp_replace.
--   3. Restore the missing non-partial list_id index on
--      outreach_contacts (dropped in migration 104 when email became
--      nullable) and add normalized email lookup index.
--   4. Add targeted composite, partial, covering, and GIN indexes
--      on enrollments, invite_dates, outcome_call_claims,
--      admin_todos, and audit_log for all hot CRM queries and RPCs.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. Drop redundant duplicate & unused indexes
-- ------------------------------------------------------------
-- Duplicates UNIQUE (student_id) on employment_status
DROP INDEX IF EXISTS public.idx_employment_status_student;
-- Duplicates UNIQUE (name) on courses
DROP INDEX IF EXISTS public.idx_courses_name;
-- Prefix of PRIMARY KEY (student_a_id, student_b_id) on student_non_duplicates
DROP INDEX IF EXISTS public.idx_student_non_duplicates_a;
-- Prefix of idx_enrollments_course_status (course_id, status)
DROP INDEX IF EXISTS public.idx_enrollments_course_id;
-- Unused ordering index (admin_todos queries order by created_at DESC, id DESC)
DROP INDEX IF EXISTS public.idx_admin_todos_active_order;

-- ------------------------------------------------------------
-- 2. Enable pg_trgm + stored searchable columns on students
-- ------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS phone_digits TEXT GENERATED ALWAYS AS (
        regexp_replace(COALESCE(phone, ''), '\D', '', 'g')
    ) STORED;

ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS search_text TEXT GENERATED ALWAYS AS (
        lower(
            COALESCE(first_name, '') || ' ' ||
            COALESCE(last_name, '') || ' ' ||
            COALESCE(email, '') || ' ' ||
            COALESCE(address, '') || ' ' ||
            COALESCE(eircode, '') || ' ' ||
            replace(COALESCE(eircode, ''), ' ', '') || ' ' ||
            COALESCE(phone, '') || ' ' ||
            regexp_replace(COALESCE(phone, ''), '\D', '', 'g')
        )
    ) STORED;

-- Deterministic default page-1 streaming index for get_admin_students_page & get_viewer_students_directory
CREATE INDEX IF NOT EXISTS idx_students_created_at_id
    ON public.students (created_at DESC NULLS LAST, id ASC);

-- Resolve gin_trgm_ops schema dynamically (works whether pg_trgm lives in extensions or public)
DO $$
DECLARE
    v_trgm_schema TEXT;
BEGIN
    SELECT n.nspname INTO v_trgm_schema
    FROM pg_opclass oc
    JOIN pg_namespace n ON n.oid = oc.opcnamespace
    WHERE oc.opcname = 'gin_trgm_ops'
    ORDER BY (n.nspname = 'extensions') DESC, (n.nspname = 'public') DESC
    LIMIT 1;

    IF v_trgm_schema IS NOT NULL THEN
        EXECUTE format(
            'CREATE INDEX IF NOT EXISTS idx_students_search_text_trgm ON public.students USING gin (search_text %I.gin_trgm_ops)',
            v_trgm_schema
        );
        EXECUTE format(
            'CREATE INDEX IF NOT EXISTS idx_students_phone_digits_trgm ON public.students USING gin (phone_digits %I.gin_trgm_ops)',
            v_trgm_schema
        );

        IF to_regclass('public.audit_log') IS NOT NULL THEN
            EXECUTE format(
                'CREATE INDEX IF NOT EXISTS idx_audit_log_summary_trgm ON public.audit_log USING gin (summary %I.gin_trgm_ops)',
                v_trgm_schema
            );
        END IF;
    ELSE
        RAISE WARNING 'pg_trgm operator class gin_trgm_ops not found; skipped trigram GIN indexes.';
    END IF;
END $$;

-- ------------------------------------------------------------
-- 3. Outreach contacts indexes (restores list_id lookup lost in 104)
-- ------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.outreach_contacts') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_outreach_contacts_list_created
            ON public.outreach_contacts (list_id, created_at DESC, id ASC);

        CREATE INDEX IF NOT EXISTS idx_outreach_contacts_email_norm
            ON public.outreach_contacts (lower(trim(email)))
            WHERE email IS NOT NULL AND btrim(email) <> '';
    END IF;
END $$;

-- ------------------------------------------------------------
-- 4. Enrollments composite, partial, covering & GIN indexes
-- ------------------------------------------------------------
-- Per-course status filtering & chronological board/roster scans
CREATE INDEX IF NOT EXISTS idx_enrollments_course_status_created
    ON public.enrollments (course_id, status, created_at DESC, id ASC);

-- Phase-1 active enrollments read (requested / invited / confirmed)
CREATE INDEX IF NOT EXISTS idx_enrollments_active_created_id
    ON public.enrollments (created_at DESC, id ASC)
    WHERE status IN ('requested', 'invited', 'confirmed');

-- Incremental delta catch-up (fetchChangesSince) and history pagination
CREATE INDEX IF NOT EXISTS idx_enrollments_updated_at_id
    ON public.enrollments (updated_at DESC, id ASC);

-- Covering partial index for get_outcome_graduates() (enables Index-Only Scan)
CREATE INDEX IF NOT EXISTS idx_enrollments_completed_outcomes
    ON public.enrollments (student_id, course_id)
    INCLUDE (completed_date, confirmed_date, completed_at, invited_date, created_at)
    WHERE status = 'completed';

-- Upcoming invited cohorts lookup (get_viewer_upcoming_courses / reminders)
CREATE INDEX IF NOT EXISTS idx_enrollments_invited_course_date
    ON public.enrollments (course_id, invited_date)
    WHERE status = 'invited' AND invited_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_enrollments_invited_dates_gin
    ON public.enrollments USING gin (invited_dates)
    WHERE invited_dates IS NOT NULL;

-- Fast per-student status/course checks (change_enrollment_status, duplicate guard, student filters)
CREATE INDEX IF NOT EXISTS idx_enrollments_student_status_course
    ON public.enrollments (student_id, status, course_id);

-- ------------------------------------------------------------
-- 5. Supporting feature-table indexes
-- ------------------------------------------------------------
-- Upcoming course dates & scheduled sessions
CREATE INDEX IF NOT EXISTS idx_invite_dates_date
    ON public.invite_dates (invite_date);

CREATE INDEX IF NOT EXISTS idx_invite_dates_scheduled
    ON public.invite_dates (course_id, invite_date)
    WHERE start_time IS NOT NULL OR end_time IS NOT NULL OR location IS NOT NULL OR days IS NOT NULL;

-- Call claim expiry cleanup across target types
DO $$
BEGIN
    IF to_regclass('public.outcome_call_claims') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_outcome_call_claims_expires_only
            ON public.outcome_call_claims (expires_at);
    END IF;

    IF to_regclass('public.admin_todos') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_admin_todos_created_id
            ON public.admin_todos (created_at DESC, id DESC);
    END IF;

    IF to_regclass('public.audit_log') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_audit_log_actor_created
            ON public.audit_log (actor_email, created_at DESC);
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Migration 118: Ukrainian only for Manual Handling
--
--   From 2027 the registration form offers Ukrainian for Manual
--   Handling only. This migration moves the Ukrainian waiting
--   queues of every other course into English, and keeps them
--   there.
--
--   1. One-time move: every 'requested' enrollment in Ukrainian,
--      on any course except Manual Handling, becomes English.
--      created_at (the registration date) is not changed, so each
--      person takes their place in the English queue by the date
--      they registered (priority stars first, as always).
--      A person already waiting in English for the same course
--      keeps one place: the earlier of the two registrations, with
--      the priority star and the notes of both. A Ukrainian
--      request of someone already invited, confirmed or done in
--      English is a leftover and is removed.
--      Invited, confirmed and completed people, and withdrawn or
--      rejected ones, keep their language: they belong to a date
--      that was in Ukrainian.
--      Every row this changes or removes is copied first to
--      public.enrollments_backup_118 (admins and SQL only).
--
--   2. From now on a new Ukrainian enrollment on any course except
--      Manual Handling is saved as English. Older answers in the
--      form's sheet still say Ukrainian, and Apps Script reads the
--      last rows again every hour ("Sync all rows" reads them all):
--      without this they would come back as Ukrainian. Adding a
--      person by hand in Ukrainian goes to English too. To allow
--      Ukrainian again:
--        DROP TRIGGER trg_enrollment_retired_language ON public.enrollments;
--
--   Manual Handling is any course whose name contains "manual
--   handling" (any case).
--
-- To look before moving anything: run sections 0 and 1 only, then
--   SELECT * FROM public.preview_ukrainian_queue_move();
-- (it changes nothing), and then the whole file.
--
-- Safe to run more than once (idempotent).
-- Needs migration 81 (course_variant_key).
-- ============================================================

-- ------------------------------------------------------------
-- 0. Which course keeps Ukrainian
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.course_keeps_ukrainian(p_course_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT COALESCE(p_course_name, '') ILIKE '%manual handling%';
$$;

REVOKE EXECUTE ON FUNCTION public.course_keeps_ukrainian(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.course_keeps_ukrainian(TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 1. The plan: each Ukrainian queue place and what happens to it
-- ------------------------------------------------------------
-- action:
--   'to_english'         no English place yet: the row becomes English
--   'keep_ukrainian_row' also waiting in English, registered later there:
--                        the English row goes, this one becomes English
--   'keep_english_row'   also waiting in English, registered earlier there
--                        (or the same day): this row goes, the English one stays
--   'leftover'           already invited, confirmed or done in English: this row goes
CREATE OR REPLACE FUNCTION public.preview_ukrainian_queue_move()
RETURNS TABLE (
    action             TEXT,
    course_name        TEXT,
    student_id         UUID,
    student_name       TEXT,
    ukrainian_id       UUID,
    ukrainian_variant  TEXT,
    ukrainian_created  TIMESTAMPTZ,
    english_id         UUID,
    english_status     TEXT,
    english_variant    TEXT,
    english_created    TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT
        CASE
            WHEN en.id IS NULL THEN 'to_english'
            WHEN en.status <> 'requested' THEN 'leftover'
            WHEN u.created_at IS NOT NULL AND (en.created_at IS NULL OR u.created_at < en.created_at) THEN 'keep_ukrainian_row'
            ELSE 'keep_english_row'
        END,
        c.name,
        u.student_id,
        btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')),
        u.id,
        u.course_variant,
        u.created_at,
        en.id,
        en.status,
        en.course_variant,
        en.created_at
    FROM public.enrollments u
    JOIN public.courses c ON c.id = u.course_id
    LEFT JOIN public.students s ON s.id = u.student_id
    LEFT JOIN LATERAL (
        SELECT e.id, e.status, e.course_variant, e.created_at
        FROM public.enrollments e
        WHERE e.student_id = u.student_id
          AND e.course_id = u.course_id
          AND e.id <> u.id
          AND e.status NOT IN ('withdrawn', 'rejected')
          AND public.course_variant_key(c.name, e.course_variant) = 'english'
        ORDER BY (e.status = 'requested'), e.created_at
        LIMIT 1
    ) en ON true
    WHERE u.status = 'requested'
      AND public.course_variant_key(c.name, u.course_variant) = 'ukrainian'
      AND NOT public.course_keeps_ukrainian(c.name)
    ORDER BY c.name, u.created_at;
$$;

REVOKE EXECUTE ON FUNCTION public.preview_ukrainian_queue_move() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. Backup of every row the move touches
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.enrollments_backup_118 AS
    SELECT now() AS backed_up_at, e.*
    FROM public.enrollments e
    WITH NO DATA;

ALTER TABLE public.enrollments_backup_118 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.enrollments_backup_118 FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 3. The move (one transaction: all of it or nothing)
-- ------------------------------------------------------------
DO $$
DECLARE
    v_counts TEXT;
BEGIN
    DROP TABLE IF EXISTS _ukr_move;
    CREATE TEMP TABLE _ukr_move ON COMMIT DROP AS
        SELECT * FROM public.preview_ukrainian_queue_move();

    SELECT COALESCE(string_agg(action || ': ' || n, ', ' ORDER BY action), 'nothing to move')
    INTO v_counts
    FROM (SELECT action, COUNT(*) AS n FROM _ukr_move GROUP BY action) t;
    RAISE NOTICE 'Ukrainian queue → English: %', v_counts;

    -- Backup first
    INSERT INTO public.enrollments_backup_118
    SELECT now(), e.*
    FROM public.enrollments e
    WHERE e.id IN (SELECT ukrainian_id FROM _ukr_move)
       OR e.id IN (SELECT english_id FROM _ukr_move WHERE english_id IS NOT NULL);

    -- Also waiting in English, and registered there first: the English place takes the star and the notes
    UPDATE public.enrollments en
    SET is_priority = COALESCE(en.is_priority, false) OR COALESCE(u.is_priority, false),
        notes = CASE
            WHEN NULLIF(btrim(u.notes), '') IS NULL OR btrim(COALESCE(en.notes, '')) = btrim(u.notes) THEN en.notes
            WHEN NULLIF(btrim(en.notes), '') IS NULL THEN u.notes
            ELSE en.notes || E'\n' || u.notes
        END
    FROM _ukr_move m
    JOIN public.enrollments u ON u.id = m.ukrainian_id
    WHERE m.action = 'keep_english_row'
      AND en.id = m.english_id;

    -- Rows that go: the later of two queue places, and leftovers
    DELETE FROM public.enrollments
    WHERE id IN (SELECT ukrainian_id FROM _ukr_move WHERE action IN ('keep_english_row', 'leftover'));

    -- Registered in Ukrainian first: that registration becomes the English place
    UPDATE public.enrollments u
    SET is_priority = COALESCE(u.is_priority, false) OR COALESCE(en.is_priority, false),
        notes = CASE
            WHEN NULLIF(btrim(en.notes), '') IS NULL OR btrim(COALESCE(u.notes, '')) = btrim(en.notes) THEN u.notes
            WHEN NULLIF(btrim(u.notes), '') IS NULL THEN en.notes
            ELSE u.notes || E'\n' || en.notes
        END
    FROM _ukr_move m
    JOIN public.enrollments en ON en.id = m.english_id
    WHERE m.action = 'keep_ukrainian_row'
      AND u.id = m.ukrainian_id;

    DELETE FROM public.enrollments
    WHERE id IN (SELECT english_id FROM _ukr_move WHERE action = 'keep_ukrainian_row');

    -- Now in English. The language is written 'English', the way Apps Script writes it, unless
    -- an old withdrawn or rejected row already holds that exact text (one row per text):
    -- then it stays empty, which every part of the CRM reads as English.
    UPDATE public.enrollments u
    SET course_variant = CASE
            WHEN EXISTS (
                SELECT 1 FROM public.enrollments x
                WHERE x.student_id = u.student_id
                  AND x.course_id = u.course_id
                  AND x.id <> u.id
                  AND x.course_variant = 'English'
            ) THEN NULL
            ELSE 'English'
        END
    FROM _ukr_move m
    WHERE m.action IN ('to_english', 'keep_ukrainian_row')
      AND u.id = m.ukrainian_id;
END;
$$;

-- ------------------------------------------------------------
-- 4. From now on: Ukrainian is saved as English, except Manual Handling
-- ------------------------------------------------------------
-- Fires before trg_prevent_duplicate_course_enrollment (triggers run in name order), so a
-- second English place is skipped there as usual.
CREATE OR REPLACE FUNCTION public.enrollment_retired_language()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_course_name TEXT;
BEGIN
    -- Undo (restore_enrollments) puts rows back exactly as they were
    IF current_setting('crm.restoring_enrollments', true) = 'on' THEN
        RETURN NEW;
    END IF;
    IF NEW.course_variant IS NULL OR NEW.course_variant !~* 'ukrain' THEN
        RETURN NEW;
    END IF;

    SELECT name INTO v_course_name FROM public.courses WHERE id = NEW.course_id;
    IF public.course_variant_key(v_course_name, NEW.course_variant) = 'ukrainian'
       AND NOT public.course_keeps_ukrainian(v_course_name)
    THEN
        NEW.course_variant := 'English';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enrollment_retired_language() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enrollment_retired_language ON public.enrollments;
CREATE TRIGGER trg_enrollment_retired_language
    BEFORE INSERT ON public.enrollments
    FOR EACH ROW
    EXECUTE FUNCTION public.enrollment_retired_language();

-- ------------------------------------------------------------
-- 5. Check: nothing left to move (0), and how many rows were backed up
-- ------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM public.preview_ukrainian_queue_move()) AS ukrainian_queue_left_outside_manual_handling,
    (SELECT COUNT(*) FROM public.enrollments_backup_118) AS rows_in_backup;

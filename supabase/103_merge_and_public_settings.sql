-- ============================================================
-- Migration 103: Student Merge Email Preservation, Public Org
--                Contact Settings, Rich Confirmation Token &
--                Staff Display Names in User Management
--
-- 1. merge_students_unchecked(): also fills missing/blank
--    primary student email from the duplicate record (after
--    deleting the duplicate so unique constraints never clash).
-- 2. public.org_settings + public.get_public_org_contact():
--    admin-configurable organizer name & email surfaced safely
--    to public confirmation (/c/:token) and survey (/status)
--    pages without exposing any private tables to anon.
-- 3. resolve_confirmation_token(): returns safe public course
--    metadata (course_description, course_details,
--    requires_english) so WhatsApp/SMS invitees see full
--    course preparation notes and English-level warnings.
-- 4. check_outreach_list_exists(): lets /status?list=<id>
--    verify that a list link is valid before the participant
--    fills out the entire form.
-- 5. list_app_users(): includes staff full_name from
--    auth.users.raw_user_meta_data for Settings -> Users.
--
-- Safe to run more than once (idempotent).
-- ============================================================

-- ------------------------------------------------------------
-- 1. merge_students_unchecked() — preserve email when primary
--    email is blank/null
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_students_unchecked(p_primary_id UUID, p_duplicate_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_primary students%ROWTYPE;
    v_duplicate students%ROWTYPE;

    v_enrollment RECORD;
    v_course_name TEXT;
    v_dup_variant_key TEXT;
    v_existing_id UUID;
    v_existing_status TEXT;
    v_dup_rank INT;
    v_existing_rank INT;

    v_flag RECORD;
    v_existing_flag_id UUID;
    v_existing_flag_comment TEXT;

    v_prim_emp_id UUID;
    v_prim_emp_status TEXT;
    v_prim_working BOOLEAN;
    v_prim_started TEXT;
    v_prim_field TEXT;
    v_prim_type TEXT;
    v_prim_invited TIMESTAMPTZ;
    v_prim_responded TIMESTAMPTZ;
    v_prim_called_no_answer TIMESTAMPTZ;

    v_dup_emp_id UUID;
    v_dup_emp_status TEXT;
    v_dup_working BOOLEAN;
    v_dup_started TEXT;
    v_dup_field TEXT;
    v_dup_type TEXT;
    v_dup_invited TIMESTAMPTZ;
    v_dup_responded TIMESTAMPTZ;
    v_dup_called_no_answer TIMESTAMPTZ;
BEGIN
    IF p_primary_id = p_duplicate_id THEN
        RAISE EXCEPTION 'Cannot merge a student into themselves.';
    END IF;

    -- Lock both student rows in deterministic order to prevent deadlocks
    IF p_primary_id < p_duplicate_id THEN
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
    ELSE
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
    END IF;

    -- 1. Fetch details of both students
    SELECT * INTO v_primary FROM public.students WHERE id = p_primary_id;
    SELECT * INTO v_duplicate FROM public.students WHERE id = p_duplicate_id;

    IF v_primary.id IS NULL THEN
        RAISE EXCEPTION 'Primary student with ID % not found.', p_primary_id;
    END IF;
    IF v_duplicate.id IS NULL THEN
        RAISE EXCEPTION 'Duplicate student with ID % not found.', p_duplicate_id;
    END IF;

    -- 2. Consolidate Enrollments (respecting per-language requested queues from migration 81)
    FOR v_enrollment IN
        SELECT * FROM public.enrollments
        WHERE student_id = p_duplicate_id
        ORDER BY
            CASE status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END,
            created_at ASC
    LOOP
        SELECT name INTO v_course_name
        FROM public.courses
        WHERE id = v_enrollment.course_id;

        v_dup_variant_key := public.course_variant_key(v_course_name, v_enrollment.course_variant);
        v_existing_id := NULL;
        v_existing_status := NULL;

        SELECT id, status INTO v_existing_id, v_existing_status
        FROM public.enrollments
        WHERE student_id = p_primary_id
          AND course_id = v_enrollment.course_id
          AND (
              v_enrollment.status IS DISTINCT FROM 'requested'
              OR status NOT IN ('requested', 'withdrawn', 'rejected')
              OR public.course_variant_key(v_course_name, course_variant) = v_dup_variant_key
              OR COALESCE(course_variant, '') = COALESCE(v_enrollment.course_variant, '')
          )
        ORDER BY
            (CASE WHEN public.course_variant_key(v_course_name, course_variant) = v_dup_variant_key THEN 0 ELSE 1 END),
            (CASE status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END),
            created_at ASC
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            v_dup_rank := CASE v_enrollment.status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END;
            v_existing_rank := CASE v_existing_status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END;

            UPDATE public.enrollments
            SET
                status = CASE
                    WHEN v_dup_rank < v_existing_rank THEN v_enrollment.status
                    ELSE status
                END,
                created_at = LEAST(created_at, v_enrollment.created_at),
                is_priority = (COALESCE(is_priority, false) OR COALESCE(v_enrollment.is_priority, false)),
                exclude_from_reports = (COALESCE(exclude_from_reports, false) OR COALESCE(v_enrollment.exclude_from_reports, false)),
                invited_date = COALESCE(invited_date, v_enrollment.invited_date),
                invited_dates = CASE
                    WHEN invited_dates IS NOT NULL AND v_enrollment.invited_dates IS NOT NULL THEN
                        (SELECT array_agg(DISTINCT d ORDER BY d) FROM unnest(invited_dates || v_enrollment.invited_dates) AS d)
                    ELSE COALESCE(invited_dates, v_enrollment.invited_dates)
                END,
                confirmed_date = COALESCE(confirmed_date, v_enrollment.confirmed_date),
                completed_date = COALESCE(completed_date, v_enrollment.completed_date),
                invited_at = COALESCE(invited_at, v_enrollment.invited_at),
                confirmed_at = COALESCE(confirmed_at, v_enrollment.confirmed_at),
                completed_at = COALESCE(completed_at, v_enrollment.completed_at),
                confirmed_push_sent_at = COALESCE(confirmed_push_sent_at, v_enrollment.confirmed_push_sent_at),
                response_days = COALESCE(response_days, v_enrollment.response_days),
                course_variant = CASE
                    WHEN v_dup_rank < v_existing_rank AND NULLIF(TRIM(v_enrollment.course_variant), '') IS NOT NULL
                        THEN v_enrollment.course_variant
                    ELSE COALESCE(NULLIF(TRIM(course_variant), ''), v_enrollment.course_variant)
                END,
                notes = CASE
                    WHEN notes IS NOT NULL AND v_enrollment.notes IS NOT NULL AND TRIM(notes) <> '' AND TRIM(v_enrollment.notes) <> '' AND notes <> v_enrollment.notes
                        THEN TRIM(notes || ' | ' || v_enrollment.notes)
                    ELSE COALESCE(NULLIF(TRIM(notes), ''), v_enrollment.notes)
                END,
                updated_at = now()
            WHERE id = v_existing_id;

            DELETE FROM public.enrollments WHERE id = v_enrollment.id;
        ELSE
            UPDATE public.enrollments
            SET student_id = p_primary_id,
                updated_at = now()
            WHERE id = v_enrollment.id;
        END IF;
    END LOOP;

    -- 3. Consolidate Student Flags
    FOR v_flag IN SELECT * FROM public.student_flags WHERE student_id = p_duplicate_id LOOP
        v_existing_flag_id := NULL;
        v_existing_flag_comment := NULL;

        SELECT id, comment INTO v_existing_flag_id, v_existing_flag_comment
        FROM public.student_flags
        WHERE student_id = p_primary_id AND course_id = v_flag.course_id
        LIMIT 1;

        IF v_existing_flag_id IS NOT NULL THEN
            UPDATE public.student_flags
            SET comment = CASE
                WHEN v_flag.comment IS NOT NULL AND v_existing_flag_comment IS NOT NULL AND v_flag.comment <> v_existing_flag_comment
                    THEN v_existing_flag_comment || '; ' || v_flag.comment
                ELSE COALESCE(v_existing_flag_comment, v_flag.comment)
            END
            WHERE id = v_existing_flag_id;

            DELETE FROM public.student_flags WHERE id = v_flag.id;
        ELSE
            UPDATE public.student_flags SET student_id = p_primary_id WHERE id = v_flag.id;
        END IF;
    END LOOP;

    -- 4. Consolidate Employment Status (preserving called_no_answer_at)
    SELECT id, status, is_working, started_month, field_of_work, employment_type, last_invited_at, last_responded_at, called_no_answer_at
    INTO v_prim_emp_id, v_prim_emp_status, v_prim_working, v_prim_started, v_prim_field, v_prim_type, v_prim_invited, v_prim_responded, v_prim_called_no_answer
    FROM public.employment_status
    WHERE student_id = p_primary_id;

    SELECT id, status, is_working, started_month, field_of_work, employment_type, last_invited_at, last_responded_at, called_no_answer_at
    INTO v_dup_emp_id, v_dup_emp_status, v_dup_working, v_dup_started, v_dup_field, v_dup_type, v_dup_invited, v_dup_responded, v_dup_called_no_answer
    FROM public.employment_status
    WHERE student_id = p_duplicate_id;

    IF v_prim_emp_id IS NOT NULL AND v_dup_emp_id IS NOT NULL THEN
        IF v_dup_emp_status = 'responded' AND v_prim_emp_status <> 'responded' THEN
            UPDATE public.employment_status
            SET is_working = v_dup_working,
                started_month = v_dup_started,
                field_of_work = v_dup_field,
                employment_type = v_dup_type,
                status = 'responded',
                last_invited_at = COALESCE(last_invited_at, v_dup_invited),
                last_responded_at = v_dup_responded,
                called_no_answer_at = GREATEST(called_no_answer_at, v_dup_called_no_answer)
            WHERE id = v_prim_emp_id;
        ELSE
            UPDATE public.employment_status
            SET last_invited_at = COALESCE(last_invited_at, v_dup_invited),
                last_responded_at = COALESCE(last_responded_at, v_dup_responded),
                called_no_answer_at = GREATEST(called_no_answer_at, v_dup_called_no_answer)
            WHERE id = v_prim_emp_id;
        END IF;

        DELETE FROM public.employment_status WHERE id = v_dup_emp_id;
    ELSIF v_dup_emp_id IS NOT NULL THEN
        UPDATE public.employment_status SET student_id = p_primary_id WHERE id = v_dup_emp_id;
    END IF;

    -- 5. Reassign Admin To-Do links before deleting duplicate student
    IF to_regclass('public.admin_todos') IS NOT NULL THEN
        UPDATE public.admin_todos
        SET student_id = p_primary_id
        WHERE student_id = p_duplicate_id;
    END IF;

    -- 6. Delete Duplicate Student Profile
    DELETE FROM public.students WHERE id = p_duplicate_id;

    -- 7. Clean up any student_non_duplicates records pointing to deleted duplicate
    DELETE FROM public.student_non_duplicates WHERE student_a_id = p_duplicate_id OR student_b_id = p_duplicate_id;

    -- 8. Enrich Primary Student Info (ONLY fill missing / NULL fields; NEVER overwrite chosen values)
    UPDATE public.students
    SET
        first_name = COALESCE(NULLIF(TRIM(first_name), ''), v_duplicate.first_name),
        last_name  = COALESCE(NULLIF(TRIM(last_name), ''), v_duplicate.last_name),
        email      = COALESCE(NULLIF(TRIM(email), ''), v_duplicate.email),
        phone      = COALESCE(NULLIF(TRIM(phone), ''), v_duplicate.phone),
        address    = COALESCE(NULLIF(TRIM(address), ''), v_duplicate.address),
        eircode    = COALESCE(NULLIF(TRIM(eircode), ''), v_duplicate.eircode),
        dob        = COALESCE(dob, v_duplicate.dob),
        created_at = LEAST(created_at, v_duplicate.created_at)
    WHERE id = p_primary_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.merge_students_unchecked(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. Public organization contact settings (singleton row)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_settings (
    id              SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    organizer_name  TEXT NOT NULL DEFAULT 'Cork City Partnership'
                        CHECK (char_length(btrim(organizer_name)) > 0 AND char_length(organizer_name) <= 120),
    organizer_email TEXT NOT NULL DEFAULT 'ivasyliev@partnershipcork.ie'
                        CHECK (char_length(btrim(organizer_email)) > 0 AND char_length(organizer_email) <= 200),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.org_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.org_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.org_settings FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.org_settings TO authenticated;

DROP POLICY IF EXISTS "Admins manage org settings" ON public.org_settings;
CREATE POLICY "Admins manage org settings"
    ON public.org_settings
    FOR ALL
    TO authenticated
    USING ((SELECT public.is_app_admin()))
    WITH CHECK ((SELECT public.is_app_admin()));

CREATE OR REPLACE FUNCTION public.get_public_org_contact()
RETURNS TABLE (
    organizer_name  TEXT,
    organizer_email TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    SELECT
        COALESCE(NULLIF(btrim(os.organizer_name), ''), 'Cork City Partnership')::TEXT,
        COALESCE(NULLIF(btrim(os.organizer_email), ''), 'ivasyliev@partnershipcork.ie')::TEXT
    FROM public.org_settings os
    WHERE os.id = 1;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'Cork City Partnership'::TEXT, 'ivasyliev@partnershipcork.ie'::TEXT;
    END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_public_org_contact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_org_contact() TO anon, authenticated;

-- ------------------------------------------------------------
-- 3. resolve_confirmation_token() — include public course info
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.resolve_confirmation_token(TEXT);

CREATE FUNCTION public.resolve_confirmation_token(p_token TEXT)
RETURNS TABLE (
    course_id          UUID,
    course_date        DATE,
    course_name        TEXT,
    course_dates       DATE[],
    course_description TEXT,
    course_details     TEXT,
    requires_english   BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    SELECT
        ct.course_id,
        ct.course_date,
        c.name,
        COALESCE(ct.course_dates, ARRAY[ct.course_date]),
        NULLIF(btrim(COALESCE(c.email_templates ->> 'description', '')), ''),
        NULLIF(btrim(COALESCE(c.email_templates ->> 'details', '')), ''),
        COALESCE(c.requires_english, false)
    FROM public.confirmation_tokens ct
    JOIN public.courses c ON c.id = ct.course_id
    WHERE ct.token = p_token
      AND ct.expires_at > now();
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_confirmation_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_confirmation_token(TEXT) TO anon, authenticated;

-- ------------------------------------------------------------
-- 4. check_outreach_list_exists() — validate /status?list=<id>
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_outreach_list_exists(p_list_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_list_id IS NULL THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.outreach_lists ol
        WHERE ol.id = p_list_id
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_outreach_list_exists(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_outreach_list_exists(UUID) TO anon, authenticated;

-- ------------------------------------------------------------
-- 5. list_app_users() — include staff full_name
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.list_app_users();

CREATE FUNCTION public.list_app_users()
RETURNS TABLE (
    id              UUID,
    email           TEXT,
    full_name       TEXT,
    role            TEXT,
    created_at      TIMESTAMPTZ,
    last_sign_in_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can view users' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        u.id,
        u.email::TEXT,
        NULLIF(btrim(COALESCE(u.raw_user_meta_data ->> 'full_name', '')), '')::TEXT AS full_name,
        COALESCE(NULLIF(u.raw_app_meta_data ->> 'role', ''), 'admin')::TEXT AS role,
        u.created_at,
        u.last_sign_in_at
    FROM auth.users u
    WHERE u.deleted_at IS NULL
    ORDER BY u.created_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.list_app_users() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_app_users() TO authenticated;

NOTIFY pgrst, 'reload schema';

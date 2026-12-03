-- ============================================================
-- Migration 106: Course Sessions Manager, Multi-day Completion
--                Date & Admin Student Hygiene Filters
--
-- Supports Sprint 3 QOL (P2-1, P2-2, P2-5):
--   1. delete_invite_date(course_id, date, force): safely removes an
--      erroneous or unused course date from public.invite_dates.
--   2. reschedule_cohort_session(course_id, from_date, to_date): copies
--      schedule (start_time, end_time, location, shifted multi-day
--      dates) onto the destination date if it has no schedule yet.
--   3. change_enrollment_status(): when moving to 'completed', stamps
--      completed_date as the LAST day of a multi-day course session
--      from public.invite_dates.days (falling back to confirmed_date
--      or p_today).
--   4. get_admin_students_page(): adds optional p_missing_field
--      ('email' | 'phone' | 'eircode' | 'dob') and p_has_flags
--      filters for data-hygiene triage on the Students page.
--
-- Note on P2-2 (course_variant edit): migration 99's
-- prevent_duplicate_course_enrollment() already permits in-place
-- UPDATE OF course_variant while preserving created_at, rejecting
-- with 23505 only if another active row already uses the target
-- language variant.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. Helper: last day of a course session (from invite_dates.days)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.session_last_day(
    p_course_id UUID,
    p_start_date DATE
)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT COALESCE(
        (
            SELECT GREATEST(
                p_start_date,
                COALESCE(
                    (
                        SELECT MAX((elem->>'date')::date)
                        FROM jsonb_array_elements(idt.days) AS elem
                        WHERE jsonb_typeof(idt.days) = 'array'
                          AND elem ? 'date'
                          AND (elem->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
                    ),
                    p_start_date
                )
            )
            FROM public.invite_dates idt
            WHERE idt.course_id = p_course_id
              AND idt.invite_date = p_start_date
            LIMIT 1
        ),
        p_start_date
    );
$$;

REVOKE EXECUTE ON FUNCTION public.session_last_day(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.session_last_day(UUID, DATE) TO authenticated;

-- ------------------------------------------------------------
-- 2. Safely delete an invite_dates row (admin-only)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_invite_date(
    p_course_id UUID,
    p_date      DATE,
    p_force     BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_active_count INT := 0;
    v_deleted      INT := 0;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can delete course dates' USING ERRCODE = '42501';
    END IF;

    IF p_course_id IS NULL OR p_date IS NULL THEN
        RAISE EXCEPTION 'course_id and date are required' USING ERRCODE = '22023';
    END IF;

    SELECT COUNT(*)::INT INTO v_active_count
    FROM public.enrollments e
    WHERE e.course_id = p_course_id
      AND e.status IN ('invited', 'confirmed')
      AND (
          e.confirmed_date = p_date
          OR e.invited_date = p_date
          OR (e.invited_dates IS NOT NULL AND p_date = ANY (e.invited_dates))
      );

    IF v_active_count > 0 AND NOT COALESCE(p_force, FALSE) THEN
        RAISE EXCEPTION 'Cannot delete a course date that still has % active invited/confirmed enrollment(s)', v_active_count
            USING ERRCODE = 'P0001';
    END IF;

    DELETE FROM public.invite_dates
    WHERE course_id = p_course_id
      AND invite_date = p_date;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'deleted', v_deleted > 0,
        'active_count', v_active_count
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_invite_date(UUID, DATE, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_invite_date(UUID, DATE, BOOLEAN) TO authenticated;

-- ------------------------------------------------------------
-- 3. Carry over session schedule when rescheduling a cohort
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reschedule_cohort_session(
    p_course_id UUID,
    p_from_date DATE,
    p_to_date   DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_src        public.invite_dates%ROWTYPE;
    v_dst        public.invite_dates%ROWTYPE;
    v_has_dst    BOOLEAN := FALSE;
    v_delta      INT;
    v_next_days  JSONB := NULL;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can reschedule course sessions' USING ERRCODE = '42501';
    END IF;

    IF p_course_id IS NULL OR p_from_date IS NULL OR p_to_date IS NULL THEN
        RAISE EXCEPTION 'course_id, from_date, and to_date are required' USING ERRCODE = '22023';
    END IF;

    IF p_from_date = p_to_date THEN
        RETURN jsonb_build_object('copied', FALSE, 'reason', 'same_date');
    END IF;

    SELECT * INTO v_src
    FROM public.invite_dates
    WHERE course_id = p_course_id AND invite_date = p_from_date;

    IF NOT FOUND OR (
        v_src.start_time IS NULL
        AND v_src.end_time IS NULL
        AND v_src.location IS NULL
        AND v_src.days IS NULL
    ) THEN
        RETURN jsonb_build_object('copied', FALSE, 'reason', 'no_source_schedule');
    END IF;

    SELECT * INTO v_dst
    FROM public.invite_dates
    WHERE course_id = p_course_id AND invite_date = p_to_date;
    v_has_dst := FOUND;

    IF v_has_dst AND (
        v_dst.start_time IS NOT NULL
        OR v_dst.end_time IS NOT NULL
        OR v_dst.location IS NOT NULL
        OR v_dst.days IS NOT NULL
    ) THEN
        RETURN jsonb_build_object('copied', FALSE, 'reason', 'destination_already_scheduled');
    END IF;

    v_delta := p_to_date - p_from_date;

    IF v_src.days IS NOT NULL AND jsonb_typeof(v_src.days) = 'array' THEN
        SELECT jsonb_agg(
            CASE
                WHEN elem ? 'date' AND (elem->>'date') ~ '^\d{4}-\d{2}-\d{2}$' THEN
                    jsonb_set(elem, '{date}', to_jsonb(to_char(((elem->>'date')::date + v_delta), 'YYYY-MM-DD')))
                ELSE elem
            END
        ) INTO v_next_days
        FROM jsonb_array_elements(v_src.days) AS elem;
    END IF;

    INSERT INTO public.invite_dates (course_id, invite_date, start_time, end_time, location, days)
    VALUES (p_course_id, p_to_date, v_src.start_time, v_src.end_time, v_src.location, v_next_days)
    ON CONFLICT (course_id, invite_date) DO UPDATE
    SET start_time = EXCLUDED.start_time,
        end_time   = EXCLUDED.end_time,
        location   = EXCLUDED.location,
        days       = EXCLUDED.days;

    RETURN jsonb_build_object(
        'copied', TRUE,
        'from_date', p_from_date,
        'to_date', p_to_date
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reschedule_cohort_session(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_cohort_session(UUID, DATE, DATE) TO authenticated;

-- ------------------------------------------------------------
-- 4. Update change_enrollment_status(): multi-day completed_date
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_enrollment_status(
    p_ids            UUID[],
    p_status         TEXT,
    p_confirmed_date DATE DEFAULT NULL,
    p_invited_date   DATE DEFAULT NULL,
    p_today          DATE DEFAULT CURRENT_DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_now        TIMESTAMPTZ := now();
    v_ids        UUID[];
    v_update_ids UUID[];
    v_previous   JSONB;
    v_updated    JSONB;
    v_removed    JSONB := '[]'::jsonb;
BEGIN
    IF p_status IS NULL OR p_status NOT IN ('requested', 'invited', 'confirmed', 'completed', 'withdrawn', 'rejected') THEN
        RAISE EXCEPTION 'Unknown enrollment status: %', p_status USING ERRCODE = '22023';
    END IF;

    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids
    FROM unnest(p_ids) AS x
    WHERE x IS NOT NULL;

    IF v_ids IS NULL THEN
        RETURN jsonb_build_object('previous', '[]'::jsonb, 'updated', '[]'::jsonb, 'removed', '[]'::jsonb);
    END IF;

    -- Lock the chosen rows and the student's other rows on those courses in
    -- deterministic id order to avoid deadlocks on overlapping batch edits
    PERFORM e.id
    FROM public.enrollments e
    WHERE e.id = ANY (v_ids)
       OR EXISTS (
            SELECT 1 FROM public.enrollments c
            WHERE c.id = ANY (v_ids) AND c.student_id = e.student_id AND c.course_id = e.course_id
       )
    ORDER BY e.id
    FOR UPDATE OF e;

    -- Every chosen row must exist and be visible to the caller (RLS)
    IF (SELECT count(*) FROM public.enrollments WHERE id = ANY (v_ids)) < cardinality(v_ids) THEN
        RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
            USING ERRCODE = 'P0002';
    END IF;

    -- Rows written: the chosen ones, plus for a withdrawal the student's other rows on the course
    SELECT array_agg(e.id ORDER BY e.id) INTO v_update_ids
    FROM public.enrollments e
    WHERE e.id = ANY (v_ids)
       OR (p_status = 'withdrawn' AND EXISTS (
            SELECT 1 FROM public.enrollments c
            WHERE c.id = ANY (v_ids) AND c.student_id = e.student_id AND c.course_id = e.course_id
       ));

    -- As they were, for Undo
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', e.id, 'status', e.status,
        'confirmed_date', e.confirmed_date, 'confirmed_at', e.confirmed_at,
        'invited_date', e.invited_date, 'invited_dates', e.invited_dates, 'invited_at', e.invited_at,
        'completed_date', e.completed_date, 'completed_at', e.completed_at
    )), '[]'::jsonb) INTO v_previous
    FROM public.enrollments e
    WHERE e.id = ANY (v_update_ids);

    WITH changed AS (
        UPDATE public.enrollments e SET
            status = p_status,
            confirmed_date = CASE
                WHEN p_status IN ('requested', 'rejected') THEN NULL
                WHEN p_status = 'confirmed' AND p_confirmed_date IS NOT NULL THEN p_confirmed_date
                ELSE e.confirmed_date END,
            invited_date = CASE
                WHEN p_status IN ('requested', 'rejected') THEN NULL
                WHEN p_status = 'invited' AND p_invited_date IS NOT NULL THEN p_invited_date
                ELSE e.invited_date END,
            invited_dates = CASE WHEN p_status IN ('requested', 'rejected') THEN NULL ELSE e.invited_dates END,
            invited_at = CASE WHEN p_status IN ('requested', 'rejected') THEN NULL ELSE e.invited_at END,
            confirmed_at = CASE
                WHEN p_status = 'confirmed' THEN v_now
                WHEN p_status = 'completed' THEN COALESCE(e.confirmed_at, v_now)
                ELSE NULL END,
            -- Completing stamps the last day of a multi-day session (if configured),
            -- otherwise confirmed_date (or p_today)
            completed_date = CASE
                WHEN p_status = 'completed' THEN
                    CASE
                        WHEN e.confirmed_date IS NOT NULL THEN public.session_last_day(e.course_id, e.confirmed_date)
                        ELSE p_today
                    END
                ELSE NULL END,
            completed_at = CASE WHEN p_status = 'completed' THEN v_now ELSE NULL END,
            updated_at = v_now
        WHERE e.id = ANY (v_update_ids)
        RETURNING e.id, e.status, e.confirmed_date, e.confirmed_at, e.invited_date, e.invited_dates,
                  e.invited_at, e.completed_date, e.completed_at, e.updated_at
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(changed)), '[]'::jsonb) INTO v_updated FROM changed;

    -- Completing removes the student's still-"requested" duplicates on the same course
    IF p_status = 'completed' THEN
        WITH removed AS (
            DELETE FROM public.enrollments e
            WHERE e.status = 'requested'
              AND NOT (e.id = ANY (v_ids))
              AND EXISTS (
                  SELECT 1 FROM public.enrollments c
                  WHERE c.id = ANY (v_ids) AND c.student_id = e.student_id AND c.course_id = e.course_id
              )
            RETURNING e.*
        )
        SELECT COALESCE(jsonb_agg(to_jsonb(removed)), '[]'::jsonb) INTO v_removed FROM removed;
    END IF;

    RETURN jsonb_build_object('previous', v_previous, 'updated', v_updated, 'removed', v_removed);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) TO authenticated;

-- ------------------------------------------------------------
-- 5. Extend get_admin_students_page() with data-hygiene filters
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT);

CREATE OR REPLACE FUNCTION public.get_admin_students_page(
    p_search        TEXT    DEFAULT '',
    p_course_id     UUID    DEFAULT NULL,
    p_status        TEXT    DEFAULT NULL,
    p_no_courses    BOOLEAN DEFAULT FALSE,
    p_sort_key      TEXT    DEFAULT 'created_at',
    p_sort_dir      TEXT    DEFAULT 'desc',
    p_limit         INT     DEFAULT 30,
    p_offset        INT     DEFAULT 0,
    p_missing_field TEXT    DEFAULT NULL,
    p_has_flags     BOOLEAN DEFAULT NULL
)
RETURNS TABLE (
    id          UUID,
    first_name  TEXT,
    last_name   TEXT,
    email       TEXT,
    phone       TEXT,
    address     TEXT,
    eircode     TEXT,
    dob         DATE,
    created_at  TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_search  TEXT    := NULLIF(btrim(COALESCE(p_search, '')), '');
    v_status        TEXT    := NULLIF(NULLIF(lower(btrim(COALESCE(p_status, ''))), ''), 'all');
    v_no_courses    BOOLEAN := COALESCE(p_no_courses, FALSE);
    v_sort_key      TEXT    := lower(btrim(COALESCE(p_sort_key, 'created_at')));
    v_sort_dir      TEXT    := CASE WHEN lower(btrim(COALESCE(p_sort_dir, 'desc'))) = 'asc' THEN 'asc' ELSE 'desc' END;
    v_limit         INT     := LEAST(200, GREATEST(1, COALESCE(p_limit, 30)));
    v_offset        INT     := GREATEST(0, COALESCE(p_offset, 0));
    v_missing_field TEXT    := NULLIF(lower(btrim(COALESCE(p_missing_field, ''))), '');
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can list students' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    WITH search_terms AS (
        SELECT
            raw_term,
            replace(replace(replace(raw_term, '\', '\\'), '%', '\%'), '_', '\_') AS escaped_term,
            replace(replace(replace(upper(replace(raw_term, ' ', '')), '\', '\\'), '%', '\%'), '_', '\_') AS escaped_eircode,
            (raw_term ~ '^[0-9+().-]+$') AS is_phone_like,
            regexp_replace(raw_term, '\D', '', 'g') AS digits
        FROM (
            SELECT btrim(t) AS raw_term
            FROM regexp_split_to_table(COALESCE(v_clean_search, ''), '\s+') AS t
            WHERE length(btrim(t)) > 0
        ) raw_split
    ),
    filtered_students AS (
        SELECT
            s.id         AS f_id,
            s.first_name AS f_first_name,
            s.last_name  AS f_last_name,
            s.email      AS f_email,
            s.phone      AS f_phone,
            s.address    AS f_address,
            s.eircode    AS f_eircode,
            s.dob        AS f_dob,
            s.created_at AS f_created_at
        FROM public.students s
        WHERE (
            v_clean_search IS NULL
            OR NOT EXISTS (
                SELECT 1
                FROM search_terms st
                WHERE NOT (
                    COALESCE(s.first_name, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR COALESCE(s.last_name, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR (COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')) ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR COALESCE(s.email, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR COALESCE(s.address, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR COALESCE(s.eircode, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR COALESCE(s.normalized_eircode, upper(replace(COALESCE(s.eircode, ''), ' ', ''))) ILIKE '%' || st.escaped_eircode || '%' ESCAPE '\'
                    OR COALESCE(s.phone, '') ILIKE '%' || st.escaped_term || '%' ESCAPE '\'
                    OR (
                        st.is_phone_like
                        AND length(st.digits) >= 3
                        AND (
                            regexp_replace(COALESCE(s.phone, ''), '\D', '', 'g') LIKE '%' || st.digits || '%'
                            OR (
                                st.digits LIKE '0%'
                                AND regexp_replace(COALESCE(s.phone, ''), '\D', '', 'g') LIKE '%' || substr(st.digits, 2) || '%'
                            )
                        )
                    )
                )
            )
        )
        AND (
            CASE
                WHEN v_no_courses THEN
                    NOT EXISTS (
                        SELECT 1
                        FROM public.enrollments e
                        WHERE e.student_id = s.id
                    )
                WHEN p_course_id IS NOT NULL OR v_status IS NOT NULL THEN
                    EXISTS (
                        SELECT 1
                        FROM public.enrollments e
                        WHERE e.student_id = s.id
                          AND (p_course_id IS NULL OR e.course_id = p_course_id)
                          AND (v_status IS NULL OR e.status = v_status)
                    )
                ELSE TRUE
            END
        )
        AND (
            CASE v_missing_field
                WHEN 'email'   THEN NULLIF(btrim(COALESCE(s.email, '')), '') IS NULL
                WHEN 'phone'   THEN NULLIF(btrim(COALESCE(s.phone, '')), '') IS NULL
                WHEN 'eircode' THEN NULLIF(btrim(COALESCE(s.eircode, '')), '') IS NULL
                WHEN 'dob'     THEN s.dob IS NULL
                ELSE TRUE
            END
        )
        AND (
            CASE
                WHEN p_has_flags IS TRUE THEN
                    EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)
                WHEN p_has_flags IS FALSE THEN
                    NOT EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)
                ELSE TRUE
            END
        )
    ),
    enrollment_counts AS (
        SELECT
            e.student_id AS ec_student_id,
            COUNT(*)::INT AS course_count
        FROM public.enrollments e
        WHERE v_sort_key = 'courses'
          AND e.student_id IN (SELECT fs_sub.f_id FROM filtered_students fs_sub)
        GROUP BY e.student_id
    )
    SELECT
        fs.f_id                      AS id,
        fs.f_first_name              AS first_name,
        fs.f_last_name               AS last_name,
        fs.f_email                   AS email,
        fs.f_phone                   AS phone,
        fs.f_address                 AS address,
        fs.f_eircode                 AS eircode,
        fs.f_dob                     AS dob,
        fs.f_created_at              AS created_at,
        COUNT(*) OVER()::BIGINT      AS total_count
    FROM filtered_students fs
    LEFT JOIN enrollment_counts ec ON ec.ec_student_id = fs.f_id
    ORDER BY
        -- Empty/null phone & eircode ALWAYS sort last regardless of direction
        CASE WHEN v_sort_key = 'phone'   THEN (NULLIF(btrim(fs.f_phone), '') IS NULL)   END ASC NULLS LAST,
        CASE WHEN v_sort_key = 'eircode' THEN (NULLIF(btrim(fs.f_eircode), '') IS NULL) END ASC NULLS LAST,

        -- Primary sort (ASC)
        CASE WHEN v_sort_key = 'name'    AND v_sort_dir = 'asc'  THEN lower(btrim(COALESCE(fs.f_first_name, '') || ' ' || COALESCE(fs.f_last_name, ''))) END ASC NULLS LAST,
        CASE WHEN v_sort_key = 'phone'   AND v_sort_dir = 'asc'  THEN lower(NULLIF(btrim(fs.f_phone), '')) END ASC NULLS LAST,
        CASE WHEN v_sort_key = 'eircode' AND v_sort_dir = 'asc'  THEN lower(NULLIF(btrim(fs.f_eircode), '')) END ASC NULLS LAST,
        CASE WHEN v_sort_key = 'courses' AND v_sort_dir = 'asc'  THEN COALESCE(ec.course_count, 0) END ASC NULLS LAST,
        CASE WHEN v_sort_key NOT IN ('name', 'phone', 'eircode', 'courses') AND v_sort_dir = 'asc' THEN fs.f_created_at END ASC NULLS LAST,

        -- Primary sort (DESC)
        CASE WHEN v_sort_key = 'name'    AND v_sort_dir = 'desc' THEN lower(btrim(COALESCE(fs.f_first_name, '') || ' ' || COALESCE(fs.f_last_name, ''))) END DESC NULLS LAST,
        CASE WHEN v_sort_key = 'phone'   AND v_sort_dir = 'desc' THEN lower(NULLIF(btrim(fs.f_phone), '')) END DESC NULLS LAST,
        CASE WHEN v_sort_key = 'eircode' AND v_sort_dir = 'desc' THEN lower(NULLIF(btrim(fs.f_eircode), '')) END DESC NULLS LAST,
        CASE WHEN v_sort_key = 'courses' AND v_sort_dir = 'desc' THEN COALESCE(ec.course_count, 0) END DESC NULLS LAST,
        CASE WHEN v_sort_key NOT IN ('name', 'phone', 'eircode', 'courses') AND v_sort_dir = 'desc' THEN fs.f_created_at END DESC NULLS LAST,

        -- Deterministic tie-breakers
        fs.f_created_at DESC NULLS LAST,
        fs.f_id ASC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN)
    TO authenticated;

NOTIFY pgrst, 'reload schema';

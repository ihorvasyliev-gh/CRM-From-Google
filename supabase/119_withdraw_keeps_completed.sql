-- ============================================================
-- 119: Withdrawing one enrollment keeps the finished ones
--
-- A student can have several enrollments on one course (a second
-- language, or taking it again). change_enrollment_status() withdrew
-- all of them together, so withdrawing the open one also turned a
-- COMPLETED one into "withdrawn" and erased its completion date, and
-- a rejected one became "withdrawn" too.
--
-- Now a withdrawal takes along only the open enrollments (requested,
-- invited, confirmed), as the student's own confirmation page does.
-- Everything else is the same as in migration 113.
--
-- It changes no existing rows. Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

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
    v_now         TIMESTAMPTZ := now();
    v_ids         UUID[];
    v_related_ids UUID[];
    v_update_ids  UUID[];
    v_previous    JSONB;
    v_updated     JSONB;
    v_removed     JSONB := '[]'::jsonb;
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

    -- Collect the chosen rows plus same-(student_id, course_id) sibling rows via UNION
    WITH chosen AS (
        SELECT e.id, e.student_id, e.course_id
        FROM public.enrollments e
        WHERE e.id = ANY (v_ids)
    ),
    pairs AS (
        SELECT DISTINCT c.student_id, c.course_id FROM chosen c
    ),
    related AS (
        SELECT c.id FROM chosen c
        UNION
        SELECT e.id
        FROM public.enrollments e
        JOIN pairs p ON p.student_id = e.student_id AND p.course_id = e.course_id
    )
    SELECT array_agg(r.id ORDER BY r.id) INTO v_related_ids
    FROM related r;

    IF v_related_ids IS NULL THEN
        RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
            USING ERRCODE = 'P0002';
    END IF;

    -- Lock all target + sibling rows in deterministic id order (PK index scan, deadlock-free)
    PERFORM e.id
    FROM public.enrollments e
    WHERE e.id = ANY (v_related_ids)
    ORDER BY e.id
    FOR UPDATE OF e;

    -- Every chosen row must exist and be visible to the caller (RLS)
    IF (SELECT count(*) FROM public.enrollments WHERE id = ANY (v_ids)) < cardinality(v_ids) THEN
        RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
            USING ERRCODE = 'P0002';
    END IF;

    -- Rows written: chosen ones, plus for a withdrawal the sibling rows still open on the same course
    IF p_status = 'withdrawn' THEN
        SELECT array_agg(e.id ORDER BY e.id) INTO v_update_ids
        FROM public.enrollments e
        WHERE e.id = ANY (v_related_ids)
          AND (e.id = ANY (v_ids) OR e.status NOT IN ('completed', 'withdrawn', 'rejected'));
    ELSE
        v_update_ids := v_ids;
    END IF;

    -- As they were, for Undo
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', e.id, 'status', e.status,
        'confirmed_date', e.confirmed_date, 'confirmed_at', e.confirmed_at,
        'invited_date', e.invited_date, 'invited_dates', e.invited_dates, 'invited_at', e.invited_at,
        'completed_date', e.completed_date, 'completed_at', e.completed_at,
        'exclude_from_reports', e.exclude_from_reports
    )), '[]'::jsonb) INTO v_previous
    FROM public.enrollments e
    WHERE e.id = ANY (v_update_ids);

    -- Precompute multi-day session end dates once per distinct (course_id, confirmed_date)
    WITH session_ends AS (
        SELECT
            d.course_id,
            d.confirmed_date,
            GREATEST(
                d.confirmed_date,
                COALESCE(
                    (
                        SELECT MAX((elem->>'date')::date)
                        FROM jsonb_array_elements(
                            CASE WHEN jsonb_typeof(idt.days) = 'array' THEN idt.days ELSE '[]'::jsonb END
                        ) AS elem
                        WHERE elem ? 'date'
                          AND (elem->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
                    ),
                    d.confirmed_date
                )
            ) AS last_day
        FROM (
            SELECT DISTINCT e0.course_id, e0.confirmed_date
            FROM public.enrollments e0
            WHERE p_status = 'completed'
              AND e0.id = ANY (v_update_ids)
              AND e0.confirmed_date IS NOT NULL
        ) d
        LEFT JOIN public.invite_dates idt
          ON idt.course_id = d.course_id
         AND idt.invite_date = d.confirmed_date
    ),
    target_rows AS (
        SELECT e1.id, se.last_day
        FROM public.enrollments e1
        LEFT JOIN session_ends se
          ON se.course_id = e1.course_id
         AND se.confirmed_date = e1.confirmed_date
        WHERE e1.id = ANY (v_update_ids)
    ),
    changed AS (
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
            completed_date = CASE
                WHEN p_status = 'completed' THEN
                    CASE
                        WHEN e.confirmed_date IS NOT NULL THEN COALESCE(tr.last_day, e.confirmed_date)
                        ELSE p_today
                    END
                ELSE NULL END,
            completed_at = CASE WHEN p_status = 'completed' THEN v_now ELSE NULL END,
            exclude_from_reports = CASE WHEN p_status = 'requested' THEN false ELSE e.exclude_from_reports END,
            updated_at = v_now
        FROM target_rows tr
        WHERE e.id = tr.id
        RETURNING e.id, e.status, e.confirmed_date, e.confirmed_at, e.invited_date, e.invited_dates,
                  e.invited_at, e.completed_date, e.completed_at, e.exclude_from_reports, e.updated_at
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(changed)), '[]'::jsonb) INTO v_updated FROM changed;

    -- Completing removes the student's still-"requested" duplicates on the same course (PK index scan)
    IF p_status = 'completed' THEN
        WITH removed AS (
            DELETE FROM public.enrollments e
            WHERE e.id = ANY (v_related_ids)
              AND e.status = 'requested'
              AND NOT (e.id = ANY (v_ids))
            RETURNING e.*
        )
        SELECT COALESCE(jsonb_agg(to_jsonb(removed)), '[]'::jsonb) INTO v_removed FROM removed;
    END IF;

    RETURN jsonb_build_object('previous', v_previous, 'updated', v_updated, 'removed', v_removed);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) TO authenticated;

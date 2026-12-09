-- ============================================================
-- Migration 113: Fix Requested Queue Counts & Report Flags
--
--   1. One-time cleanup:
--      a) Reset exclude_from_reports = false on any status = 'requested'
--         rows that were accidentally hidden when "Ignore in reports"
--         was toggled on a dateless ("No date") completed course run
--         (which shared the `<course>|<language>|no-date` key).
--      b) Delete leftover status = 'requested' duplicate rows for
--         (student_id, course_id) pairs where the student already has
--         a status = 'completed' enrollment for the same course
--         (previously left behind by approve_course_completion).
--   2. Update approve_course_completion() so approving a viewer
--      completion request also deletes the student's leftover
--      still-requested enrollments in other languages of the same
--      course (matching change_enrollment_status), and returns
--      removed_count / removed_ids.
--   3. Update change_enrollment_status() so moving a row back to
--      'requested' also clears exclude_from_reports = false and
--      captures the previous exclude_from_reports value for Undo.
--   4. Update restore_enrollments() to restore exclude_from_reports
--      when present in the undo snapshot (backward compatible).
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. One-time cleanup of poisoned requested rows
-- ------------------------------------------------------------

-- 1a. Waiting-queue rows are never part of an ignored course run
UPDATE public.enrollments
SET exclude_from_reports = false,
    updated_at = now()
WHERE status = 'requested'
  AND exclude_from_reports = true;

-- 1b. Remove leftover requested rows where the student already completed that course
DELETE FROM public.enrollments r
WHERE r.status = 'requested'
  AND EXISTS (
      SELECT 1
      FROM public.enrollments c
      WHERE c.student_id = r.student_id
        AND c.course_id = r.course_id
        AND c.status = 'completed'
  );

-- ------------------------------------------------------------
-- 2. approve_course_completion(): also remove leftover requested siblings
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_course_completion(
    p_enrollment_ids UUID[]
)
RETURNS JSONB AS $$
DECLARE
    v_count       INTEGER := 0;
    v_removed_ids UUID[] := ARRAY[]::UUID[];
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can approve completion requests' USING ERRCODE = '42501';
    END IF;

    IF p_enrollment_ids IS NULL OR array_length(p_enrollment_ids, 1) = 0 THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', 'No enrollments provided',
            'updated_count', 0,
            'removed_count', 0,
            'removed_ids', '[]'::jsonb
        );
    END IF;

    WITH updated AS (
        UPDATE public.enrollments
        SET
            status = 'completed',
            completed_date = COALESCE(pending_completion_date, confirmed_date, invited_date, CURRENT_DATE),
            completed_at = now(),
            completion_request_status = 'approved',
            updated_at = now()
        WHERE id = ANY(p_enrollment_ids)
        RETURNING id, student_id, course_id
    ),
    approved_pairs AS (
        SELECT DISTINCT student_id, course_id
        FROM updated
    ),
    removed AS (
        DELETE FROM public.enrollments e
        USING approved_pairs p
        WHERE e.student_id = p.student_id
          AND e.course_id = p.course_id
          AND e.status = 'requested'
          AND NOT (e.id = ANY(p_enrollment_ids))
        RETURNING e.id
    )
    SELECT
        (SELECT count(*)::INTEGER FROM updated),
        COALESCE((SELECT array_agg(id ORDER BY id) FROM removed), ARRAY[]::UUID[])
    INTO v_count, v_removed_ids;

    RETURN jsonb_build_object(
        'success', true,
        'updated_count', v_count,
        'removed_count', COALESCE(array_length(v_removed_ids, 1), 0),
        'removed_ids', to_jsonb(v_removed_ids),
        'message', format('Successfully approved completion for %s enrollment(s)', v_count)
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.approve_course_completion(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_course_completion(UUID[]) TO authenticated;

-- ------------------------------------------------------------
-- 3. change_enrollment_status(): clear exclude_from_reports on 'requested'
--    (keeps all set-based performance optimizations from migration 110)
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

    -- Rows written: chosen ones, plus for a withdrawal every sibling row on the same course
    IF p_status = 'withdrawn' THEN
        v_update_ids := v_related_ids;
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

-- ------------------------------------------------------------
-- 4. restore_enrollments(): preserve exclude_from_reports on Undo
--    (keeps set-based locking & batch UPDATE from migration 111)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restore_enrollments(
    p_rows    JSONB,
    p_removed JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_rows            JSONB := COALESCE(p_rows, '[]'::jsonb);
    v_removed         JSONB := COALESCE(p_removed, '[]'::jsonb);
    v_restored        INT := 0;
    v_skipped         UUID[] := ARRAY[]::UUID[];
    v_missing_unguard BOOLEAN := false;
BEGIN
    IF jsonb_typeof(v_rows) <> 'array' THEN
        v_rows := '[]'::jsonb;
    END IF;
    IF jsonb_typeof(v_removed) <> 'array' THEN
        v_removed := '[]'::jsonb;
    END IF;

    -- Keep duplicate-enrollment and push triggers bypassed across BOTH updates and inserts
    PERFORM set_config('crm.restoring_enrollments', 'on', true);

    IF jsonb_array_length(v_rows) > 0 THEN
        -- Lock all target rows in deterministic ID order in 1 statement (deadlock-free)
        PERFORM e.id
        FROM public.enrollments e
        JOIN (
            SELECT DISTINCT (elem ->> 'id')::UUID AS id
            FROM jsonb_array_elements(v_rows) AS elem
            WHERE NULLIF(btrim(elem ->> 'id'), '') IS NOT NULL
        ) ids ON ids.id = e.id
        ORDER BY e.id ASC
        FOR UPDATE;

        -- Evaluate optimistic concurrency guards and detect missing unguarded rows in 1 query
        WITH parsed AS (
            SELECT
                s.id,
                NULLIF(btrim(s.expected_updated_at), '')::TIMESTAMPTZ AS exp_updated_at,
                NULLIF(btrim(s.expected_status), '')                  AS exp_status
            FROM jsonb_to_recordset(v_rows) AS s(
                id                  UUID,
                expected_updated_at TEXT,
                expected_status     TEXT
            )
        ),
        evaluated AS (
            SELECT
                p.id,
                (p.exp_updated_at IS NOT NULL OR p.exp_status IS NOT NULL) AS is_guarded,
                (e.id IS NULL) AS is_missing,
                (
                    (p.exp_updated_at IS NOT NULL OR p.exp_status IS NOT NULL)
                    AND (
                        e.id IS NULL
                        OR (p.exp_status IS NOT NULL AND e.status IS DISTINCT FROM p.exp_status)
                        OR (p.exp_updated_at IS NOT NULL AND e.updated_at IS DISTINCT FROM p.exp_updated_at)
                    )
                ) AS should_skip
            FROM parsed p
            LEFT JOIN public.enrollments e ON e.id = p.id
        )
        SELECT
            COALESCE(bool_or((NOT is_guarded) AND is_missing), false),
            COALESCE(array_agg(id ORDER BY id ASC) FILTER (WHERE should_skip), ARRAY[]::UUID[])
        INTO v_missing_unguard, v_skipped
        FROM evaluated;

        IF v_missing_unguard THEN
            PERFORM set_config('crm.restoring_enrollments', 'off', true);
            RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
                USING ERRCODE = 'P0002';
        END IF;

        -- Single set-based UPDATE for all rows that passed the guard
        UPDATE public.enrollments e
        SET
            status               = s.status,
            confirmed_date       = s.confirmed_date,
            confirmed_at         = s.confirmed_at,
            invited_date         = s.invited_date,
            invited_dates        = s.invited_dates,
            invited_at           = s.invited_at,
            completed_date       = s.completed_date,
            completed_at         = s.completed_at,
            exclude_from_reports = COALESCE(s.exclude_from_reports, e.exclude_from_reports)
        FROM jsonb_to_recordset(v_rows) AS s(
            id                   UUID,
            status               TEXT,
            confirmed_date       DATE,
            confirmed_at         TIMESTAMPTZ,
            invited_date         DATE,
            invited_dates        DATE[],
            invited_at           TIMESTAMPTZ,
            completed_date       DATE,
            completed_at         TIMESTAMPTZ,
            exclude_from_reports BOOLEAN
        )
        WHERE e.id = s.id
          AND NOT (s.id = ANY(v_skipped));

        GET DIAGNOSTICS v_restored = ROW_COUNT;
    END IF;

    -- Only re-insert deleted duplicate rows if every guarded row restored cleanly
    IF jsonb_array_length(v_removed) > 0 AND COALESCE(array_length(v_skipped, 1), 0) = 0 THEN
        INSERT INTO public.enrollments
        SELECT * FROM jsonb_populate_recordset(NULL::public.enrollments, v_removed)
        ON CONFLICT (id) DO NOTHING;
    END IF;

    PERFORM set_config('crm.restoring_enrollments', 'off', true);

    RETURN jsonb_build_object(
        'restored_count', v_restored,
        'skipped_ids',    to_jsonb(v_skipped)
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_enrollments(JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_enrollments(JSONB, JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';

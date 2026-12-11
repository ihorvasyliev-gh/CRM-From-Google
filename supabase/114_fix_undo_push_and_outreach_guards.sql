-- ============================================================
-- Migration 114: Fix Undo, repeat confirmation pushes and
--                External Lists CRM lookups
--
--   1. restore_enrollments(): the row lock added in migration 111
--      (and copied into 113) used plain FOR UPDATE over a join with a
--      SELECT DISTINCT subquery, which Postgres rejects with
--      "FOR UPDATE is not allowed with DISTINCT clause". Every Undo
--      of a status change failed. Lock only the enrollments rows
--      (FOR UPDATE OF e). Nothing else in the function changes.
--   2. Confirmation push: enrollments.confirmed_push_sent_at (migration
--      98) was never cleared, so a student who was moved back and then
--      confirmed again never produced a second push. Clear it when a
--      row leaves the confirmed track (requested, invited, withdrawn,
--      rejected). Completing a course keeps it.
--   3. outreach_email_in_crm(), outreach_crm_outcome_status() and
--      outreach_crm_is_working(): migration 104 dropped the
--      can_manage_outreach() check that migration 65 had. Put it back,
--      so only roles that can open External Lists get an answer.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. restore_enrollments(): lock only public.enrollments rows
--    (body identical to migration 113 apart from FOR UPDATE OF e)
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
        FOR UPDATE OF e;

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

-- ------------------------------------------------------------
-- 2. Clear the push stamp when a row leaves the confirmed track
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reset_confirmed_push_sent_at()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status IN ('requested', 'invited', 'withdrawn', 'rejected')
       AND NEW.confirmed_push_sent_at IS NOT NULL THEN
        NEW.confirmed_push_sent_at := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.reset_confirmed_push_sent_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_reset_confirmed_push_sent_at ON public.enrollments;
CREATE TRIGGER trg_reset_confirmed_push_sent_at
    BEFORE UPDATE OF status ON public.enrollments
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION public.reset_confirmed_push_sent_at();

-- Rows already moved off the confirmed track keep no stale stamp
UPDATE public.enrollments
SET confirmed_push_sent_at = NULL
WHERE status IN ('requested', 'invited', 'withdrawn', 'rejected')
  AND confirmed_push_sent_at IS NOT NULL;

-- ------------------------------------------------------------
-- 3. External Lists CRM lookups: only for roles that can use them
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.outreach_email_in_crm(p_email TEXT)
RETURNS BOOLEAN AS $$
    SELECT public.can_manage_outreach()
       AND p_email IS NOT NULL
       AND btrim(p_email) <> ''
       AND EXISTS (
           SELECT 1 FROM public.students s
           WHERE lower(trim(s.email)) = lower(trim(p_email))
       );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.outreach_email_in_crm(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_email_in_crm(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.outreach_crm_outcome_status(p_email TEXT)
RETURNS TEXT AS $$
    SELECT es.status
    FROM public.students s
    JOIN public.employment_status es ON es.student_id = s.id
    WHERE public.can_manage_outreach()
      AND p_email IS NOT NULL
      AND btrim(p_email) <> ''
      AND lower(trim(s.email)) = lower(trim(p_email))
    ORDER BY (es.status = 'responded') DESC, es.last_responded_at DESC NULLS LAST, es.last_invited_at DESC NULLS LAST, es.id DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.outreach_crm_outcome_status(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_crm_outcome_status(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.outreach_crm_is_working(p_email TEXT)
RETURNS BOOLEAN AS $$
    SELECT es.is_working
    FROM public.students s
    JOIN public.employment_status es ON es.student_id = s.id
    WHERE public.can_manage_outreach()
      AND p_email IS NOT NULL
      AND btrim(p_email) <> ''
      AND lower(trim(s.email)) = lower(trim(p_email))
      AND es.status = 'responded'
    ORDER BY es.last_responded_at DESC NULLS LAST, es.last_invited_at DESC NULLS LAST, es.id DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.outreach_crm_is_working(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_crm_is_working(TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

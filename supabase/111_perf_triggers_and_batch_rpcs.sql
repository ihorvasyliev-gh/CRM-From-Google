-- ============================================================
-- Migration 111: Trigger Guards, Set-Based Batch RPCs, Realtime
--                WAL Reduction & Apps Script Watermark/Patch RPCs
--
-- Part of Performance & Smoothness Plan — Sprint 6 (P3-2, P3-4):
--
--   1. Narrowed & guarded triggers:
--      - trg_enrollment_confirmed_push: AFTER UPDATE OF status with
--        WHEN clause (status -> 'confirmed' AND confirmed_push_sent_at IS NULL)
--        plus crm.restoring_enrollments Undo bypass.
--      - update_enrollments_updated_at: skips bumping updated_at when ONLY
--        confirmed_push_sent_at is stamped (eliminates Realtime echo loop).
--      - trg_prevent_duplicate_course_enrollment: fast early return on UPDATE
--        when row is already active and (student_id, course_id, course_variant)
--        are unchanged; 64-bit hashtextextended advisory lock.
--      - trg_normalize_students: narrowed to BEFORE INSERT OR UPDATE OF
--        first_name, last_name, email.
--
--   2. Set-based batch RPCs & lock contention fixes:
--      - restore_enrollments(): 2 SQL statements (batch lock + validate +
--        single set-based UPDATE) instead of 2*N per-row queries.
--      - restore_graduate_outcomes(): 2 set-based statements (DELETE + UPDATE).
--      - restore_outreach_contacts(): 1 set-based UPDATE.
--      - mark_students_outcomes_pending(): 1 set-based INSERT ... ON CONFLICT
--        (preserving SECURITY INVOKER + SET search_path = public).
--      - claim_outcome_call() & claim_next_outcome_call(): unified 64-bit
--        hashtextextended locks, set-based candidate pre-filtering before
--        acquiring advisory locks, indexed expired-claim cleanup.
--      - merge_students_unchecked(): eliminates N+1 courses lookup (LEFT JOIN)
--        and redundant DELETE on student_non_duplicates (ON DELETE CASCADE).
--      - public_confirm_enrollment(): per-(course_id, date) advisory lock
--        instead of courses FOR UPDATE; 1 bool_or diagnostic query instead of 4.
--
--   3. Realtime WAL reduction:
--      - Removes 8 rarely-changed template/settings tables from
--        supabase_realtime publication (matches useGlobalRealtimeSync).
--      - Switches outcome_call_claims from REPLICA IDENTITY FULL to DEFAULT
--        (PK (target_type, target_id) already covers Realtime filters & DELETE).
--
--   4. Google Apps Script (Code.gs v2.7) service_role RPCs:
--      - get_mirror_watermark(): fast 1-call change signature across the 6
--        CRM Mirror tables (< 300 ms idle hourly runs).
--      - bulk_patch_students(JSONB): 1-call set-based student patching for
--        syncRowsRange() and syncMissingPhoneNumbers().
--
-- Safe to run more than once (idempotent).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Narrowed & guarded triggers
-- ------------------------------------------------------------

-- 1.1 Push notification trigger: fire ONLY when status transitions to 'confirmed'
--     with confirmed_push_sent_at IS NULL, and skip during Undo restores.
CREATE OR REPLACE FUNCTION public.handle_enrollment_confirmed_push()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_headers          JSONB;
    v_auth_header      TEXT;
    v_apikey           TEXT;
    v_req_headers      JSON;
    v_req_headers_text TEXT;
    v_host             TEXT;
    v_url              TEXT;
BEGIN
    -- Never trigger confirmation pushes during Undo (restore_enrollments)
    IF current_setting('crm.restoring_enrollments', true) = 'on' THEN
        RETURN NEW;
    END IF;

    IF NEW.status = 'confirmed'
       AND OLD.status IS DISTINCT FROM 'confirmed'
       AND NEW.confirmed_push_sent_at IS NULL
    THEN
        BEGIN
            v_headers := jsonb_build_object('Content-Type', 'application/json');

            -- Default URL to local Kong container
            v_url := 'http://kong:8000/functions/v1/send-push-notification';

            v_req_headers_text := current_setting('request.headers', true);

            IF v_req_headers_text IS NOT NULL AND v_req_headers_text <> '' THEN
                v_req_headers := v_req_headers_text::json;

                v_host := lower(COALESCE(v_req_headers ->> 'x-forwarded-host', v_req_headers ->> 'host'));
                v_auth_header := COALESCE(v_req_headers ->> 'authorization', v_req_headers ->> 'Authorization');
                v_apikey := COALESCE(v_req_headers ->> 'apikey', v_req_headers ->> 'ApiKey');

                IF v_auth_header IS NOT NULL THEN
                    v_headers := v_headers || jsonb_build_object('Authorization', v_auth_header);
                END IF;

                IF v_apikey IS NOT NULL THEN
                    v_headers := v_headers || jsonb_build_object('apikey', v_apikey);
                    -- Anonymous requests have no Authorization header: use the apikey as Bearer token
                    IF v_auth_header IS NULL THEN
                        v_headers := v_headers || jsonb_build_object('Authorization', 'Bearer ' || v_apikey);
                    END IF;
                END IF;

                -- Exactly "<project-ref>.supabase.co" (optionally with :443), nothing else
                IF v_host ~ '^[a-z0-9-]+\.supabase\.co(:443)?$' THEN
                    v_url := 'https://' || split_part(v_host, ':', 1) || '/functions/v1/send-push-notification';
                END IF;
            END IF;

            -- Async HTTP POST; failures never block the UPDATE
            PERFORM net.http_post(
                url := v_url,
                headers := v_headers,
                body := jsonb_build_object('enrollment_id', NEW.id)
            );
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Failed to trigger send-push-notification Edge Function: %', SQLERRM;
        END;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_enrollment_confirmed_push() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enrollment_confirmed_push ON public.enrollments;
CREATE TRIGGER trg_enrollment_confirmed_push
    AFTER UPDATE OF status ON public.enrollments
    FOR EACH ROW
    WHEN (
        NEW.status = 'confirmed'
        AND OLD.status IS DISTINCT FROM 'confirmed'
        AND NEW.confirmed_push_sent_at IS NULL
    )
    EXECUTE FUNCTION public.handle_enrollment_confirmed_push();

-- 1.2 enrollments.updated_at trigger: do not bump updated_at when ONLY
--     confirmed_push_sent_at changes (prevents Realtime echo loop & extra delta sync).
CREATE OR REPLACE FUNCTION public.update_enrollments_updated_at_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF NEW.confirmed_push_sent_at IS DISTINCT FROM OLD.confirmed_push_sent_at
       AND (to_jsonb(NEW) - 'confirmed_push_sent_at' - 'updated_at')
           = (to_jsonb(OLD) - 'confirmed_push_sent_at' - 'updated_at')
    THEN
        RETURN NEW;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS update_enrollments_updated_at ON public.enrollments;
CREATE TRIGGER update_enrollments_updated_at
    BEFORE UPDATE ON public.enrollments
    FOR EACH ROW
    EXECUTE FUNCTION public.update_enrollments_updated_at_fn();

-- 1.3 Duplicate enrollment guard: early return on UPDATE when already active and
--     key columns (student_id, course_id, course_variant) are unchanged; 64-bit lock.
CREATE OR REPLACE FUNCTION public.prevent_duplicate_course_enrollment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_existing_id     UUID;
    v_course_name     TEXT;
    v_entering_active BOOLEAN;
BEGIN
    -- Set only inside restore_enrollments(): rows put back exactly as they were
    IF current_setting('crm.restoring_enrollments', true) = 'on' THEN
        RETURN NEW;
    END IF;

    -- Withdrawn and rejected rows are inactive and never count as active duplicates
    IF NEW.status IN ('withdrawn', 'rejected') THEN
        RETURN NEW;
    END IF;

    -- Fast path on UPDATE: normal active transitions (requested -> invited -> confirmed -> completed)
    -- without changing student_id, course_id, or course_variant cannot introduce a new duplicate
    IF TG_OP = 'UPDATE'
       AND OLD.status NOT IN ('withdrawn', 'rejected')
       AND NEW.student_id IS NOT DISTINCT FROM OLD.student_id
       AND NEW.course_id IS NOT DISTINCT FROM OLD.course_id
       AND NEW.course_variant IS NOT DISTINCT FROM OLD.course_variant
    THEN
        RETURN NEW;
    END IF;

    -- Serialize concurrent inserts/updates for the same (student_id, course_id) with a 64-bit key
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.student_id::text || ':' || NEW.course_id::text, 0));

    SELECT name INTO v_course_name FROM public.courses WHERE id = NEW.course_id;

    IF TG_OP = 'INSERT' THEN
        -- Another language may join while the student's active enrollments on the course are all
        -- still queued; the same language, or anything once one of them has moved on, is skipped
        SELECT id INTO v_existing_id
        FROM public.enrollments
        WHERE student_id = NEW.student_id
          AND course_id = NEW.course_id
          AND status NOT IN ('withdrawn', 'rejected')
          AND (
              status <> 'requested'
              OR NEW.status IS DISTINCT FROM 'requested'
              OR public.course_variant_key(v_course_name, course_variant) = public.course_variant_key(v_course_name, NEW.course_variant)
          )
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            -- Silently skip inserting duplicate active enrollment
            RETURN NULL;
        END IF;
    ELSE
        -- TG_OP = 'UPDATE': ignore self (id <> NEW.id).
        v_entering_active := (NEW.student_id IS DISTINCT FROM OLD.student_id)
                          OR (NEW.course_id IS DISTINCT FROM OLD.course_id)
                          OR (OLD.status IN ('withdrawn', 'rejected'));

        SELECT id INTO v_existing_id
        FROM public.enrollments
        WHERE student_id = NEW.student_id
          AND course_id = NEW.course_id
          AND id <> NEW.id
          AND status NOT IN ('withdrawn', 'rejected')
          AND (
              public.course_variant_key(v_course_name, course_variant) = public.course_variant_key(v_course_name, NEW.course_variant)
              OR (
                  v_entering_active
                  AND (status <> 'requested' OR NEW.status IS DISTINCT FROM 'requested')
              )
          )
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            RAISE EXCEPTION 'Student already has an active enrollment for this course and language'
                USING ERRCODE = '23505';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prevent_duplicate_course_enrollment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_duplicate_course_enrollment ON public.enrollments;
CREATE TRIGGER trg_prevent_duplicate_course_enrollment
    BEFORE INSERT OR UPDATE OF student_id, course_id, status, course_variant ON public.enrollments
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_duplicate_course_enrollment();

-- 1.4 Student normalization trigger: fire ONLY when first_name, last_name, or email change.
CREATE OR REPLACE FUNCTION public.trg_students_normalize_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF NEW.first_name IS NOT NULL THEN
        NEW.first_name := INITCAP(TRIM(NEW.first_name));
    END IF;
    IF NEW.last_name IS NOT NULL THEN
        NEW.last_name := INITCAP(TRIM(NEW.last_name));
    END IF;
    IF NEW.email IS NOT NULL THEN
        NEW.email := LOWER(TRIM(NEW.email));
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_normalize_students ON public.students;
CREATE TRIGGER trg_normalize_students
    BEFORE INSERT OR UPDATE OF first_name, last_name, email ON public.students
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_students_normalize_fn();

-- ------------------------------------------------------------
-- 2. Set-based batch RPCs & lock contention fixes
-- ------------------------------------------------------------

-- 2.1 restore_enrollments(): set-based locking + concurrency check + 1 batch UPDATE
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
            status         = s.status,
            confirmed_date = s.confirmed_date,
            confirmed_at   = s.confirmed_at,
            invited_date   = s.invited_date,
            invited_dates  = s.invited_dates,
            invited_at     = s.invited_at,
            completed_date = s.completed_date,
            completed_at   = s.completed_at
        FROM jsonb_to_recordset(v_rows) AS s(
            id             UUID,
            status         TEXT,
            confirmed_date DATE,
            confirmed_at   TIMESTAMPTZ,
            invited_date   DATE,
            invited_dates  DATE[],
            invited_at     TIMESTAMPTZ,
            completed_date DATE,
            completed_at   TIMESTAMPTZ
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

-- 2.2 restore_graduate_outcomes(): set-based DELETE + UPDATE
CREATE OR REPLACE FUNCTION public.restore_graduate_outcomes(p_rows JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total INT;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can restore graduate outcomes' USING ERRCODE = '42501';
    END IF;

    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RETURN 0;
    END IF;

    v_total := jsonb_array_length(p_rows);
    IF v_total = 0 THEN
        RETURN 0;
    END IF;

    -- 1. Delete rows that did not exist before the undone action
    DELETE FROM public.employment_status es
    WHERE es.student_id IN (
        SELECT DISTINCT (elem ->> 'student_id')::UUID
        FROM jsonb_array_elements(p_rows) AS elem
        WHERE COALESCE((elem ->> 'had_row')::BOOLEAN, TRUE) = FALSE
    );

    -- 2. Restore existing rows in one set-based UPDATE (last entry wins if duplicate student_id)
    UPDATE public.employment_status es
    SET
        status              = COALESCE(r.elem ->> 'status', es.status),
        last_invited_at     = CASE WHEN r.elem ? 'last_invited_at' THEN (r.elem ->> 'last_invited_at')::TIMESTAMPTZ ELSE es.last_invited_at END,
        called_no_answer_at = CASE WHEN r.elem ? 'called_no_answer_at' THEN (r.elem ->> 'called_no_answer_at')::TIMESTAMPTZ ELSE es.called_no_answer_at END,
        call_attempts       = CASE WHEN r.elem ? 'call_attempts' THEN COALESCE((r.elem ->> 'call_attempts')::INT, 0) ELSE es.call_attempts END,
        notes               = CASE WHEN r.elem ? 'notes' THEN r.elem ->> 'notes' ELSE es.notes END
    FROM (
        SELECT DISTINCT ON ((t.elem ->> 'student_id')::UUID)
            (t.elem ->> 'student_id')::UUID AS student_id,
            t.elem
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS t(elem, ord)
        WHERE COALESCE((t.elem ->> 'had_row')::BOOLEAN, TRUE) = TRUE
        ORDER BY (t.elem ->> 'student_id')::UUID, t.ord DESC
    ) r
    WHERE es.student_id = r.student_id;

    RETURN v_total;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_graduate_outcomes(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_graduate_outcomes(JSONB) TO authenticated;

-- 2.3 restore_outreach_contacts(): single set-based UPDATE
CREATE OR REPLACE FUNCTION public.restore_outreach_contacts(p_rows JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total INT;
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'Insufficient permissions to restore outreach contacts' USING ERRCODE = '42501';
    END IF;

    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RETURN 0;
    END IF;

    v_total := jsonb_array_length(p_rows);
    IF v_total = 0 THEN
        RETURN 0;
    END IF;

    UPDATE public.outreach_contacts oc
    SET
        status              = COALESCE(r.elem ->> 'status', oc.status),
        last_invited_at     = CASE WHEN r.elem ? 'last_invited_at' THEN (r.elem ->> 'last_invited_at')::TIMESTAMPTZ ELSE oc.last_invited_at END,
        called_no_answer_at = CASE WHEN r.elem ? 'called_no_answer_at' THEN (r.elem ->> 'called_no_answer_at')::TIMESTAMPTZ ELSE oc.called_no_answer_at END,
        call_attempts       = CASE WHEN r.elem ? 'call_attempts' THEN COALESCE((r.elem ->> 'call_attempts')::INT, 0) ELSE oc.call_attempts END,
        notes               = CASE WHEN r.elem ? 'notes' THEN r.elem ->> 'notes' ELSE oc.notes END
    FROM (
        SELECT DISTINCT ON ((t.elem ->> 'id')::UUID)
            (t.elem ->> 'id')::UUID AS id,
            t.elem
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS t(elem, ord)
        ORDER BY (t.elem ->> 'id')::UUID, t.ord DESC
    ) r
    WHERE oc.id = r.id;

    RETURN v_total;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_outreach_contacts(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_outreach_contacts(JSONB) TO authenticated;

-- 2.4 mark_students_outcomes_pending(): 1 set-based UPSERT (preserving SECURITY INVOKER)
CREATE OR REPLACE FUNCTION public.mark_students_outcomes_pending(p_student_ids UUID[])
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
    IF p_student_ids IS NULL OR COALESCE(array_length(p_student_ids, 1), 0) = 0 THEN
        RETURN;
    END IF;

    INSERT INTO public.employment_status (student_id, status, last_invited_at)
    SELECT DISTINCT s_id, 'pending', now()
    FROM unnest(p_student_ids) AS s_id
    WHERE s_id IS NOT NULL
    ON CONFLICT (student_id)
    DO UPDATE SET
        status = 'pending',
        last_invited_at = now();
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_students_outcomes_pending(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_students_outcomes_pending(UUID[]) TO authenticated;

-- 2.5 claim_outcome_call() & claim_next_outcome_call():
--     Unified 64-bit hashtextextended locks + set-based candidate pre-filtering
--     (avoids holding advisory locks on skipped candidates & per-row EXISTS loops)
--     + target_type-scoped expired cleanup.
CREATE OR REPLACE FUNCTION public.claim_outcome_call(
    p_target_type TEXT,
    p_target_id   UUID,
    p_session_id  TEXT,
    p_force       BOOLEAN DEFAULT false,
    p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid          UUID := (SELECT auth.uid());
    v_session      TEXT := left(btrim(COALESCE(p_session_id, '')), 80);
    v_ttl          INTEGER := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 600), 1800));
    v_claimer_name TEXT;
    v_existing     public.outcome_call_claims%ROWTYPE;
    v_claim        public.outcome_call_claims%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF p_target_type = 'graduate' THEN
        IF NOT public.is_app_admin() THEN
            RAISE EXCEPTION 'Only admins can claim graduate calls' USING ERRCODE = '42501';
        END IF;
    ELSIF p_target_type = 'outreach' THEN
        IF NOT public.can_manage_outreach() THEN
            RAISE EXCEPTION 'Insufficient permissions for outreach calls' USING ERRCODE = '42501';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid target_type: %', p_target_type USING ERRCODE = '22023';
    END IF;

    IF p_target_id IS NULL OR v_session = '' THEN
        RAISE EXCEPTION 'target_id and session_id are required' USING ERRCODE = '22023';
    END IF;

    -- Serialize concurrent claims for the same target row (shared 64-bit lock with claim_next_outcome_call)
    PERFORM pg_advisory_xact_lock(hashtextextended('outcome_call_claim:' || p_target_type || ':' || p_target_id::text, 0));

    SELECT *
    INTO v_existing
    FROM public.outcome_call_claims
    WHERE target_type = p_target_type
      AND target_id = p_target_id
      AND expires_at > now();

    IF FOUND
       AND (v_existing.user_id <> v_uid OR v_existing.session_id <> v_session)
       AND NOT COALESCE(p_force, false) THEN
        RETURN jsonb_build_object(
            'status', 'conflict',
            'claim', to_jsonb(v_existing)
        );
    END IF;

    SELECT left(COALESCE(
        NULLIF(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        NULLIF(btrim(u.raw_user_meta_data ->> 'name'), ''),
        NULLIF(btrim(u.email::text), ''),
        'Colleague'
    ), 120)
    INTO v_claimer_name
    FROM auth.users u
    WHERE u.id = v_uid;

    v_claimer_name := COALESCE(v_claimer_name, 'Colleague');

    -- One active call per browser session: release any previous claim by this session
    DELETE FROM public.outcome_call_claims
    WHERE user_id = v_uid
      AND session_id = v_session
      AND NOT (target_type = p_target_type AND target_id = p_target_id);

    INSERT INTO public.outcome_call_claims (
        target_type, target_id, user_id, session_id, claimer_name, claimed_at, expires_at
    )
    VALUES (
        p_target_type, p_target_id, v_uid, v_session, v_claimer_name, now(), now() + make_interval(secs => v_ttl)
    )
    ON CONFLICT (target_type, target_id) DO UPDATE SET
        user_id      = EXCLUDED.user_id,
        session_id   = EXCLUDED.session_id,
        claimer_name = EXCLUDED.claimer_name,
        claimed_at   = CASE
            WHEN public.outcome_call_claims.user_id = EXCLUDED.user_id
             AND public.outcome_call_claims.session_id = EXCLUDED.session_id
             AND public.outcome_call_claims.expires_at > now()
            THEN public.outcome_call_claims.claimed_at
            ELSE now()
        END,
        expires_at   = EXCLUDED.expires_at
    RETURNING * INTO v_claim;

    -- Keep the table clean using idx_outcome_call_claims_expires (target_type, expires_at)
    DELETE FROM public.outcome_call_claims
    WHERE target_type = p_target_type
      AND expires_at <= now() - interval '1 minute';

    RETURN jsonb_build_object(
        'status', 'claimed',
        'claim', to_jsonb(v_claim)
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_outcome_call(TEXT, UUID, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_outcome_call(TEXT, UUID, TEXT, BOOLEAN, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_next_outcome_call(
    p_target_type   TEXT,
    p_candidate_ids UUID[],
    p_session_id    TEXT,
    p_ttl_seconds   INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid          UUID := (SELECT auth.uid());
    v_session      TEXT := left(btrim(COALESCE(p_session_id, '')), 80);
    v_ttl          INTEGER := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 600), 1800));
    v_claimer_name TEXT;
    v_free_ids     UUID[];
    v_candidate_id UUID;
    v_is_responded BOOLEAN;
    v_has_other    BOOLEAN;
    v_claim        public.outcome_call_claims%ROWTYPE;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF p_target_type = 'graduate' THEN
        IF NOT public.is_app_admin() THEN
            RAISE EXCEPTION 'Only admins can claim graduate calls' USING ERRCODE = '42501';
        END IF;
    ELSIF p_target_type = 'outreach' THEN
        IF NOT public.can_manage_outreach() THEN
            RAISE EXCEPTION 'Insufficient permissions for outreach calls' USING ERRCODE = '42501';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid target_type: %', p_target_type USING ERRCODE = '22023';
    END IF;

    IF v_session = '' THEN
        RAISE EXCEPTION 'session_id is required' USING ERRCODE = '22023';
    END IF;

    SELECT left(COALESCE(
        NULLIF(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        NULLIF(btrim(u.raw_user_meta_data ->> 'name'), ''),
        NULLIF(btrim(u.email::text), ''),
        'Colleague'
    ), 120)
    INTO v_claimer_name
    FROM auth.users u
    WHERE u.id = v_uid;

    v_claimer_name := COALESCE(v_claimer_name, 'Colleague');

    IF p_candidate_ids IS NOT NULL AND COALESCE(array_length(p_candidate_ids, 1), 0) > 0 THEN
        -- Set-based pre-filter preserving caller order: eliminates already-claimed and
        -- already-responded candidates BEFORE acquiring any advisory locks.
        IF p_target_type = 'graduate' THEN
            SELECT COALESCE(array_agg(cand.candidate_id ORDER BY cand.first_ord), ARRAY[]::UUID[])
            INTO v_free_ids
            FROM (
                SELECT u.candidate_id, MIN(u.ord) AS first_ord
                FROM unnest(p_candidate_ids) WITH ORDINALITY AS u(candidate_id, ord)
                WHERE u.candidate_id IS NOT NULL
                GROUP BY u.candidate_id
            ) cand
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.outcome_call_claims c
                WHERE c.target_type = 'graduate'
                  AND c.target_id = cand.candidate_id
                  AND c.expires_at > now()
                  AND (c.user_id <> v_uid OR c.session_id <> v_session)
            )
              AND NOT EXISTS (
                SELECT 1
                FROM public.employment_status es
                WHERE es.student_id = cand.candidate_id
                  AND es.status = 'responded'
            );
        ELSE
            SELECT COALESCE(array_agg(cand.candidate_id ORDER BY cand.first_ord), ARRAY[]::UUID[])
            INTO v_free_ids
            FROM (
                SELECT u.candidate_id, MIN(u.ord) AS first_ord
                FROM unnest(p_candidate_ids) WITH ORDINALITY AS u(candidate_id, ord)
                WHERE u.candidate_id IS NOT NULL
                GROUP BY u.candidate_id
            ) cand
            WHERE NOT EXISTS (
                SELECT 1
                FROM public.outcome_call_claims c
                WHERE c.target_type = 'outreach'
                  AND c.target_id = cand.candidate_id
                  AND c.expires_at > now()
                  AND (c.user_id <> v_uid OR c.session_id <> v_session)
            )
              AND NOT EXISTS (
                SELECT 1
                FROM public.outreach_contacts oc
                WHERE oc.id = cand.candidate_id
                  AND oc.status = 'responded'
            );
        END IF;

        FOREACH v_candidate_id IN ARRAY v_free_ids
        LOOP
            -- Non-blocking advisory lock: if another caller is claiming this exact ID
            -- right now, immediately move on to the next free candidate.
            IF NOT pg_try_advisory_xact_lock(hashtextextended('outcome_call_claim:' || p_target_type || ':' || v_candidate_id::text, 0)) THEN
                CONTINUE;
            END IF;

            -- Re-verify under lock to close the tiny race window after set-based pre-filter
            SELECT EXISTS (
                SELECT 1
                FROM public.outcome_call_claims c
                WHERE c.target_type = p_target_type
                  AND c.target_id = v_candidate_id
                  AND c.expires_at > now()
                  AND (c.user_id <> v_uid OR c.session_id <> v_session)
            ) INTO v_has_other;

            IF v_has_other THEN
                CONTINUE;
            END IF;

            IF p_target_type = 'graduate' THEN
                SELECT EXISTS (
                    SELECT 1
                    FROM public.employment_status es
                    WHERE es.student_id = v_candidate_id
                      AND es.status = 'responded'
                ) INTO v_is_responded;
            ELSE
                SELECT EXISTS (
                    SELECT 1
                    FROM public.outreach_contacts oc
                    WHERE oc.id = v_candidate_id
                      AND oc.status = 'responded'
                ) INTO v_is_responded;
            END IF;

            IF v_is_responded THEN
                CONTINUE;
            END IF;

            DELETE FROM public.outcome_call_claims
            WHERE user_id = v_uid
              AND session_id = v_session
              AND NOT (target_type = p_target_type AND target_id = v_candidate_id);

            INSERT INTO public.outcome_call_claims (
                target_type, target_id, user_id, session_id, claimer_name, claimed_at, expires_at
            )
            VALUES (
                p_target_type, v_candidate_id, v_uid, v_session, v_claimer_name, now(), now() + make_interval(secs => v_ttl)
            )
            ON CONFLICT (target_type, target_id) DO UPDATE SET
                user_id      = EXCLUDED.user_id,
                session_id   = EXCLUDED.session_id,
                claimer_name = EXCLUDED.claimer_name,
                claimed_at   = CASE
                    WHEN public.outcome_call_claims.user_id = EXCLUDED.user_id
                     AND public.outcome_call_claims.session_id = EXCLUDED.session_id
                     AND public.outcome_call_claims.expires_at > now()
                    THEN public.outcome_call_claims.claimed_at
                    ELSE now()
                END,
                expires_at   = EXCLUDED.expires_at
            RETURNING * INTO v_claim;

            DELETE FROM public.outcome_call_claims
            WHERE target_type = p_target_type
              AND expires_at <= now() - interval '1 minute';

            RETURN jsonb_build_object(
                'status', 'claimed',
                'target_id', v_candidate_id,
                'claim', to_jsonb(v_claim)
            );
        END LOOP;
    END IF;

    -- No candidates left: release any existing claim held by this session for this target_type
    DELETE FROM public.outcome_call_claims
    WHERE user_id = v_uid
      AND session_id = v_session
      AND target_type = p_target_type;

    RETURN jsonb_build_object('status', 'empty');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_next_outcome_call(TEXT, UUID[], TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_next_outcome_call(TEXT, UUID[], TEXT, INTEGER) TO authenticated;

-- 2.6 merge_students_unchecked(): remove N+1 courses lookup (LEFT JOIN) and
--     redundant DELETE FROM student_non_duplicates (handled by ON DELETE CASCADE).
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

    -- 2. Consolidate Enrollments (LEFT JOIN courses removes N+1 course name lookup)
    FOR v_enrollment IN
        SELECT e.*, c.name AS course_name
        FROM public.enrollments e
        LEFT JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = p_duplicate_id
        ORDER BY
            CASE e.status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END,
            e.created_at ASC
    LOOP
        v_dup_variant_key := public.course_variant_key(v_enrollment.course_name, v_enrollment.course_variant);
        v_existing_id := NULL;
        v_existing_status := NULL;

        SELECT id, status INTO v_existing_id, v_existing_status
        FROM public.enrollments
        WHERE student_id = p_primary_id
          AND course_id = v_enrollment.course_id
          AND (
              v_enrollment.status IS DISTINCT FROM 'requested'
              OR status NOT IN ('requested', 'withdrawn', 'rejected')
              OR public.course_variant_key(v_enrollment.course_name, course_variant) = v_dup_variant_key
              OR COALESCE(course_variant, '') = COALESCE(v_enrollment.course_variant, '')
          )
        ORDER BY
            (CASE WHEN public.course_variant_key(v_enrollment.course_name, course_variant) = v_dup_variant_key THEN 0 ELSE 1 END),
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

    -- 6. Delete Duplicate Student Profile (cascades student_non_duplicates via ON DELETE CASCADE)
    DELETE FROM public.students WHERE id = p_duplicate_id;

    -- 7. Enrich Primary Student Info (ONLY fill missing / NULL fields; NEVER overwrite chosen values)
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

-- 2.7 public_confirm_enrollment(): per-(course_id, date) advisory lock instead of
--     locking the whole courses row, plus 1 bool_or diagnostic query instead of 4 EXISTS.
CREATE OR REPLACE FUNCTION public.public_confirm_enrollment(
    p_email       TEXT,
    p_course_id   UUID,
    p_student_id  UUID DEFAULT NULL,
    p_course_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email         TEXT;
    v_student_id    UUID;
    v_updated_count INT := 0;
    v_full_count    INT := 0;
    v_invalid_count INT := 0;
    v_no_date_count INT := 0;
    v_max           INT;
    v_date          DATE;
    v_expired       BOOLEAN;
    v_confirmed     BOOLEAN;
    v_completed     BOOLEAN;
    v_requested     BOOLEAN;
    r               RECORD;
BEGIN
    -- Validate email input
    v_email := lower(trim(COALESCE(p_email, '')));
    IF v_email = '' THEN
        RETURN jsonb_build_object('success', false, 'message', 'Please enter a valid email address.');
    END IF;

    -- Validate course input (read-only lookup: no row lock on courses)
    IF p_course_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Invalid course identifier.');
    END IF;

    SELECT max_capacity
    INTO v_max
    FROM public.courses
    WHERE id = p_course_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Invalid course identifier.');
    END IF;

    -- Locate student
    IF p_student_id IS NOT NULL THEN
        v_student_id := (
            SELECT id
            FROM public.students
            WHERE id = p_student_id
              AND lower(trim(email)) = v_email
        );
    ELSE
        v_student_id := (
            SELECT id
            FROM public.students
            WHERE lower(trim(email)) = v_email
            ORDER BY created_at DESC
            LIMIT 1
        );
    END IF;

    IF v_student_id IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.students WHERE lower(trim(email)) = v_email) THEN
            RETURN jsonb_build_object('success', false, 'message', 'No student found with this email address. Please check your email or contact the organizer.');
        ELSE
            RETURN jsonb_build_object('success', false, 'message', 'Student record not found. Please try again.');
        END IF;
    END IF;

    -- Confirm pending (invited, not expired) enrollments while places remain
    FOR r IN
        SELECT e.id, e.invited_date, e.invited_dates
        FROM public.enrollments e
        JOIN public.students s ON s.id = e.student_id
        WHERE e.course_id = p_course_id
          AND e.status = 'invited'
          AND (e.invited_at IS NULL OR e.invited_at + make_interval(days => COALESCE(e.response_days, 7)) >= now())
          AND (
                (p_student_id IS NOT NULL AND e.student_id = p_student_id)
             OR (p_student_id IS NULL AND lower(trim(s.email)) = v_email)
          )
        ORDER BY COALESCE(p_course_date, e.invited_date) ASC NULLS LAST, e.created_at ASC
    LOOP
        -- Multi-date invitation: the student must pick one of the offered dates.
        -- Single-date invitation: the date on the enrollment is used.
        IF r.invited_dates IS NOT NULL AND cardinality(r.invited_dates) > 0 THEN
            IF p_course_date IS NULL THEN
                v_no_date_count := v_no_date_count + 1;
                CONTINUE;
            END IF;
            IF NOT (p_course_date = ANY(r.invited_dates)) THEN
                v_invalid_count := v_invalid_count + 1;
                CONTINUE;
            END IF;
            v_date := p_course_date;
        ELSE
            v_date := r.invited_date;
        END IF;

        IF v_max IS NOT NULL AND v_date IS NOT NULL THEN
            -- Per-(course_id, date) advisory lock: two people confirming different dates
            -- of the same course never block each other or admin edits to courses.
            PERFORM pg_advisory_xact_lock(
                hashtextextended('confirm_cap:' || p_course_id::text || ':' || v_date::text, 0)
            );
            IF public.count_confirmed_for_date(p_course_id, v_date) >= v_max THEN
                v_full_count := v_full_count + 1;
                CONTINUE;
            END IF;
        END IF;

        UPDATE public.enrollments
        SET status         = 'confirmed',
            invited_date   = v_date,
            invited_dates  = NULL,
            confirmed_date = v_date,
            confirmed_at   = now()
        WHERE id = r.id;

        v_updated_count := v_updated_count + 1;
    END LOOP;

    IF v_updated_count > 0 THEN
        RETURN jsonb_build_object('success', true, 'message', 'Your attendance has been confirmed! We look forward to seeing you at the course.');
    END IF;

    -- Course date is fully booked
    IF v_full_count > 0 THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'course_full',
            'message', 'Sorry, all places for this course date have already been taken. Please contact the organizer to be prioritised for the next course.'
        );
    END IF;

    -- Chosen date is not one of the offered dates
    IF v_invalid_count > 0 THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'invalid_date',
            'message', 'Please choose one of the dates offered in your invitation.'
        );
    END IF;

    -- A multi-date invitation opened from an older single-date link
    IF v_no_date_count > 0 THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'invalid_date',
            'message', 'This link is from an earlier invitation. Please open the link in your latest invitation email to choose your date.'
        );
    END IF;

    -- Single diagnostic pass replacing 4 separate EXISTS scans
    SELECT
        COALESCE(bool_or(
            e.status = 'invited'
            AND e.invited_at IS NOT NULL
            AND e.invited_at + make_interval(days => COALESCE(e.response_days, 7)) < now()
        ), false),
        COALESCE(bool_or(e.status = 'confirmed'), false),
        COALESCE(bool_or(e.status = 'completed'), false),
        COALESCE(bool_or(e.status = 'requested'), false)
    INTO v_expired, v_confirmed, v_completed, v_requested
    FROM public.enrollments e
    JOIN public.students s ON s.id = e.student_id
    WHERE lower(trim(s.email)) = v_email
      AND e.course_id = p_course_id
      AND (p_student_id IS NULL OR e.student_id = p_student_id);

    -- 1. Invitation expired
    IF v_expired THEN
        IF v_confirmed OR v_completed THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'expired',
                'message', 'A place on this course is already confirmed for this email, but another invitation sent to it has expired. If you were confirming for someone else registered with this email, please contact the organizer for a new invitation.'
            );
        END IF;
        RETURN jsonb_build_object(
            'success', false,
            'code', 'expired',
            'message', 'Your invitation has expired. The confirmation window has passed. Please contact the organizer for a new invitation.'
        );
    END IF;

    -- 2. Already confirmed
    IF v_confirmed THEN
        RETURN jsonb_build_object('success', true, 'message', 'Your attendance has already been confirmed! We look forward to seeing you at the course.');
    END IF;

    -- 3. Already completed
    IF v_completed THEN
        RETURN jsonb_build_object('success', true, 'message', 'You have already completed this course.');
    END IF;

    -- 4. Requested (waiting list)
    IF v_requested THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', 'Your application is on the waiting list, but an invitation has not been sent yet. Please wait for your invitation email.'
        );
    END IF;

    -- 5. No enrollment for this course
    RETURN jsonb_build_object(
        'success', false,
        'message', 'No pending invitation found for this course. Please contact the organizer.'
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.public_confirm_enrollment(TEXT, UUID, UUID, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_confirm_enrollment(TEXT, UUID, UUID, DATE) TO anon, authenticated;

-- ------------------------------------------------------------
-- 3. Realtime WAL reduction
-- ------------------------------------------------------------

-- 3.1 Drop 8 rarely-changed template/settings tables from supabase_realtime
--     (frontend already dropped them from useGlobalRealtimeSync in Sprint 2).
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH v_tbl IN ARRAY ARRAY[
            'attendance_templates',
            'label_templates',
            'sicap_templates',
            'document_settings',
            'certificate_templates',
            'pdf_form_templates',
            'template_variables',
            'document_templates'
        ]
        LOOP
            IF EXISTS (
                SELECT 1
                FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime'
                  AND schemaname = 'public'
                  AND tablename = v_tbl
            ) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', v_tbl);
            END IF;
        END LOOP;
    END IF;
END $$;

-- 3.2 outcome_call_claims: PRIMARY KEY (target_type, target_id) already emits both
--     columns in DELETE old tuples under REPLICA IDENTITY DEFAULT, cutting WAL size
--     on every heartbeat update.
DO $$
BEGIN
    IF to_regclass('public.outcome_call_claims') IS NOT NULL THEN
        ALTER TABLE public.outcome_call_claims REPLICA IDENTITY DEFAULT;
    END IF;
END $$;

-- ------------------------------------------------------------
-- 4. Google Apps Script (Code.gs v2.7) service_role RPCs
-- ------------------------------------------------------------

-- 4.1 Fast 1-call change watermark across the 6 CRM Mirror tables.
CREATE OR REPLACE FUNCTION public.get_mirror_watermark()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH stats AS (
        SELECT
            (SELECT count(*)::bigint FROM public.students)                                                AS students_count,
            (SELECT max(updated_at) FROM public.students)                                                 AS students_max,
            (SELECT count(*)::bigint FROM public.courses)                                                 AS courses_count,
            (SELECT max(updated_at) FROM public.courses)                                                  AS courses_max,
            (SELECT count(*)::bigint FROM public.enrollments)                                             AS enrollments_count,
            (SELECT max(updated_at) FROM public.enrollments)                                              AS enrollments_max,
            (SELECT count(*)::bigint FROM public.student_flags)                                           AS flags_count,
            (SELECT COALESCE(bit_xor(hashtextextended(
                id::text || ':' || course_id::text || ':' || COALESCE(comment, ''), 0
            )), 0) FROM public.student_flags)                                                             AS flags_hash,
            (SELECT count(*)::bigint FROM public.email_opt_outs)                                          AS opt_outs_count,
            (SELECT max(opted_out_at) FROM public.email_opt_outs)                                         AS opt_outs_max,
            (SELECT COALESCE(bit_xor(hashtextextended(email, 0)), 0) FROM public.email_opt_outs)          AS opt_outs_hash,
            (SELECT count(*)::bigint FROM public.invite_dates)                                            AS sessions_count,
            (SELECT COALESCE(bit_xor(hashtextextended(
                id::text || ':' || invite_date::text || ':' ||
                COALESCE(start_time::text, '') || ':' ||
                COALESCE(end_time::text, '') || ':' ||
                COALESCE(location, '') || ':' ||
                COALESCE(days::text, ''), 0
            )), 0) FROM public.invite_dates)                                                              AS sessions_hash
    )
    SELECT jsonb_build_object(
        'watermark', md5(concat_ws('|',
            students_count,    COALESCE(students_max::text, ''),
            courses_count,     COALESCE(courses_max::text, ''),
            enrollments_count, COALESCE(enrollments_max::text, ''),
            flags_count,       flags_hash,
            opt_outs_count,    COALESCE(opt_outs_max::text, ''), opt_outs_hash,
            sessions_count,    sessions_hash
        )),
        'students_count',    students_count,
        'courses_count',     courses_count,
        'enrollments_count', enrollments_count,
        'flags_count',       flags_count,
        'opt_outs_count',    opt_outs_count,
        'sessions_count',    sessions_count
    )
    FROM stats;
$$;

REVOKE ALL ON FUNCTION public.get_mirror_watermark() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mirror_watermark() TO service_role;

-- 4.2 Single-call batch student patching for Google Apps Script (replaces 1-by-1 PATCH loops).
CREATE OR REPLACE FUNCTION public.bulk_patch_students(p_patches JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_updated           INT := 0;
    v_touches_identity  BOOLEAN := false;
BEGIN
    IF p_patches IS NULL OR jsonb_typeof(p_patches) <> 'array' OR jsonb_array_length(p_patches) = 0 THEN
        RETURN 0;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_patches) AS elem
        WHERE elem ?| ARRAY['first_name', 'last_name', 'email']
    ) INTO v_touches_identity;

    IF NOT v_touches_identity THEN
        -- Fast path (e.g. phone/address/eircode/dob sync): omits first_name/last_name/email from
        -- SET so trg_normalize_students and the (first_name, last_name, email) unique index stay idle.
        UPDATE public.students s
        SET
            phone          = CASE WHEN r.elem ? 'phone'   THEN NULLIF(btrim(r.elem ->> 'phone'), '')   ELSE s.phone END,
            address        = CASE WHEN r.elem ? 'address' THEN NULLIF(btrim(r.elem ->> 'address'), '') ELSE s.address END,
            eircode        = CASE WHEN r.elem ? 'eircode' THEN NULLIF(btrim(r.elem ->> 'eircode'), '') ELSE s.eircode END,
            dob            = CASE WHEN r.elem ? 'dob'     THEN NULLIF(btrim(r.elem ->> 'dob'), '')::DATE ELSE s.dob END,
            last_synced_at = COALESCE(NULLIF(btrim(r.elem ->> 'last_synced_at'), '')::TIMESTAMPTZ, now())
        FROM (
            SELECT DISTINCT ON ((t.elem ->> 'id')::UUID)
                (t.elem ->> 'id')::UUID AS id,
                t.elem
            FROM jsonb_array_elements(p_patches) WITH ORDINALITY AS t(elem, ord)
            WHERE NULLIF(btrim(t.elem ->> 'id'), '') IS NOT NULL
            ORDER BY (t.elem ->> 'id')::UUID, t.ord DESC
        ) r
        WHERE s.id = r.id;
    ELSE
        UPDATE public.students s
        SET
            first_name     = CASE WHEN r.elem ? 'first_name' THEN COALESCE(NULLIF(btrim(r.elem ->> 'first_name'), ''), s.first_name) ELSE s.first_name END,
            last_name      = CASE WHEN r.elem ? 'last_name'  THEN COALESCE(NULLIF(btrim(r.elem ->> 'last_name'), ''), s.last_name)   ELSE s.last_name END,
            email          = CASE WHEN r.elem ? 'email'      THEN COALESCE(NULLIF(btrim(r.elem ->> 'email'), ''), s.email)           ELSE s.email END,
            phone          = CASE WHEN r.elem ? 'phone'      THEN NULLIF(btrim(r.elem ->> 'phone'), '')   ELSE s.phone END,
            address        = CASE WHEN r.elem ? 'address'    THEN NULLIF(btrim(r.elem ->> 'address'), '') ELSE s.address END,
            eircode        = CASE WHEN r.elem ? 'eircode'    THEN NULLIF(btrim(r.elem ->> 'eircode'), '') ELSE s.eircode END,
            dob            = CASE WHEN r.elem ? 'dob'        THEN NULLIF(btrim(r.elem ->> 'dob'), '')::DATE ELSE s.dob END,
            last_synced_at = COALESCE(NULLIF(btrim(r.elem ->> 'last_synced_at'), '')::TIMESTAMPTZ, now())
        FROM (
            SELECT DISTINCT ON ((t.elem ->> 'id')::UUID)
                (t.elem ->> 'id')::UUID AS id,
                t.elem
            FROM jsonb_array_elements(p_patches) WITH ORDINALITY AS t(elem, ord)
            WHERE NULLIF(btrim(t.elem ->> 'id'), '') IS NOT NULL
            ORDER BY (t.elem ->> 'id')::UUID, t.ord DESC
        ) r
        WHERE s.id = r.id;
    END IF;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_patch_students(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_patch_students(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

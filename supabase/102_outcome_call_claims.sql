-- ============================================================
-- Migration 102: Outcomes Live Call Claims & Focus Call Queue
--
-- Lets two or more team members phone CRM Graduates or External
-- List contacts at the same time without overlapping:
--
--   * public.outcome_call_claims — lightweight, expiring leases
--       keyed by (target_type, target_id), attributed to both
--       user_id and browser tab session_id (works with separate
--       accounts AND if two tabs share one login).
--   * public.claim_outcome_call(...) — atomically claims a row
--       (1 active claim per session, soft-conflict detection,
--       optional force takeover, 10-minute default TTL so mobile
--       dialer backgrounding never drops a live call).
--   * public.claim_next_outcome_call(...) — atomically claims
--       the first free, un-responded candidate from the caller's
--       current filtered/sorted list, using non-blocking
--       advisory locks so concurrent callers never receive the
--       same person or deadlock.
--   * public.release_outcome_call(...) — releases the caller's
--       active claim when saving, skipping, or ending a session.
--   * Updates public.restrict_outreach_api_requests() so users
--       with the 'outreach' role can coordinate calls on
--       External Lists while staying blocked from graduate data.
--   * Publishes outcome_call_claims to supabase_realtime.
--
-- Safe to run more than once (idempotent).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Table: outcome_call_claims
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.outcome_call_claims (
    target_type  TEXT NOT NULL CHECK (target_type IN ('graduate', 'outreach')),
    target_id    UUID NOT NULL,
    user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    session_id   TEXT NOT NULL CHECK (char_length(btrim(session_id)) > 0 AND char_length(session_id) <= 80),
    claimer_name TEXT NOT NULL DEFAULT '' CHECK (char_length(claimer_name) <= 120),
    claimed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_outcome_call_claims_session
    ON public.outcome_call_claims (user_id, session_id);

CREATE INDEX IF NOT EXISTS idx_outcome_call_claims_expires
    ON public.outcome_call_claims (target_type, expires_at);

ALTER TABLE public.outcome_call_claims REPLICA IDENTITY FULL;
ALTER TABLE public.outcome_call_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "View active outcome call claims" ON public.outcome_call_claims;
CREATE POLICY "View active outcome call claims"
    ON public.outcome_call_claims
    FOR SELECT
    USING (
        (target_type = 'graduate' AND public.is_app_admin())
        OR (target_type = 'outreach' AND public.can_manage_outreach())
    );

REVOKE ALL ON public.outcome_call_claims FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.outcome_call_claims FROM authenticated;
GRANT SELECT ON public.outcome_call_claims TO authenticated;

-- ------------------------------------------------------------
-- 2. RPC: claim_outcome_call
--    Claims a single graduate or outreach contact for the caller's
--    browser session. Enforces at most 1 active claim per session.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_outcome_call(
    p_target_type TEXT,
    p_target_id   UUID,
    p_session_id  TEXT,
    p_force       BOOLEAN DEFAULT false,
    p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB AS $$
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

    -- Serialize concurrent claims for the same target row (even before the row exists)
    PERFORM pg_advisory_xact_lock(hashtext('outcome_call_claim:' || p_target_type || ':' || p_target_id::text));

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

    -- Keep the table clean without needing a background cron job
    DELETE FROM public.outcome_call_claims
    WHERE expires_at <= now() - interval '1 minute';

    RETURN jsonb_build_object(
        'status', 'claimed',
        'claim', to_jsonb(v_claim)
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

REVOKE EXECUTE ON FUNCTION public.claim_outcome_call(TEXT, UUID, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_outcome_call(TEXT, UUID, TEXT, BOOLEAN, INTEGER) TO authenticated;

-- ------------------------------------------------------------
-- 3. RPC: claim_next_outcome_call
--    Atomically claims the first free, un-responded candidate
--    from the caller's filtered/sorted list.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_next_outcome_call(
    p_target_type   TEXT,
    p_candidate_ids UUID[],
    p_session_id    TEXT,
    p_ttl_seconds   INTEGER DEFAULT 600
)
RETURNS JSONB AS $$
DECLARE
    v_uid          UUID := (SELECT auth.uid());
    v_session      TEXT := left(btrim(COALESCE(p_session_id, '')), 80);
    v_ttl          INTEGER := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 600), 1800));
    v_claimer_name TEXT;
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

    IF p_candidate_ids IS NOT NULL AND array_length(p_candidate_ids, 1) > 0 THEN
        FOREACH v_candidate_id IN ARRAY p_candidate_ids
        LOOP
            IF v_candidate_id IS NULL THEN
                CONTINUE;
            END IF;

            -- Non-blocking advisory lock: if another caller is claiming this exact ID
            -- right now, immediately move on to the next candidate (prevents deadlocks).
            IF NOT pg_try_advisory_xact_lock(hashtext('outcome_call_claim:' || p_target_type || ':' || v_candidate_id::text)) THEN
                CONTINUE;
            END IF;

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
            WHERE expires_at <= now() - interval '1 minute';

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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

REVOKE EXECUTE ON FUNCTION public.claim_next_outcome_call(TEXT, UUID[], TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_next_outcome_call(TEXT, UUID[], TEXT, INTEGER) TO authenticated;

-- ------------------------------------------------------------
-- 4. RPC: release_outcome_call
--    Releases active claim(s) owned by the caller's session.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_outcome_call(
    p_session_id  TEXT,
    p_target_type TEXT DEFAULT NULL,
    p_target_id   UUID DEFAULT NULL
)
RETURNS INTEGER AS $$
DECLARE
    v_uid     UUID := (SELECT auth.uid());
    v_session TEXT := left(btrim(COALESCE(p_session_id, '')), 80);
    v_count   INTEGER;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF v_session = '' THEN
        RETURN 0;
    END IF;

    DELETE FROM public.outcome_call_claims
    WHERE user_id = v_uid
      AND session_id = v_session
      AND (p_target_type IS NULL OR target_type = p_target_type)
      AND (p_target_id IS NULL OR target_id = p_target_id);

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

REVOKE EXECUTE ON FUNCTION public.release_outcome_call(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_outcome_call(TEXT, TEXT, UUID) TO authenticated;

-- ------------------------------------------------------------
-- 5. PostgREST pre-request hook: allow 'outreach' role to read
--    outcome_call_claims and call the claim RPCs (RLS + RPC
--    role guards restrict them strictly to target_type='outreach')
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restrict_outreach_api_requests()
RETURNS VOID AS $$
DECLARE
    v_role   TEXT;
    v_path   TEXT;
    v_method TEXT;
BEGIN
    v_role := COALESCE((SELECT auth.jwt()) -> 'app_metadata' ->> 'role', '');
    IF v_role NOT IN ('outreach', 'forms') THEN
        RETURN;
    END IF;

    v_path   := COALESCE(current_setting('request.path', true), '');
    v_method := upper(COALESCE(current_setting('request.method', true), ''));

    IF v_path ~ '^/(pdf_form_templates|user_settings)/?$'
       OR (v_path ~ '^/certificate_templates/?$' AND v_method IN ('GET', 'HEAD')) THEN
        RETURN;
    END IF;

    IF v_role = 'outreach' AND (
        v_path ~ '^/(outreach_lists|outreach_contacts|outreach_contacts_view)/?$'
        OR v_path ~ '^/rpc/(import_outreach_contacts|mark_outreach_contacts_pending|claim_outcome_call|claim_next_outcome_call|release_outcome_call)/?$'
        OR (v_path ~ '^/(email_opt_outs|outcome_call_claims)/?$' AND v_method IN ('GET', 'HEAD'))
    ) THEN
        RETURN;
    END IF;

    IF v_role = 'forms' THEN
        RAISE EXCEPTION 'Your account only has access to PDF Forms' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Your account only has access to External Lists and PDF Forms' USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql STABLE SET search_path = public;

GRANT EXECUTE ON FUNCTION public.restrict_outreach_api_requests() TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 6. Publish outcome_call_claims to supabase_realtime
-- ------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.outcome_call_claims;
        EXCEPTION
            WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';

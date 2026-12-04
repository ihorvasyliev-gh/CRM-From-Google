-- ============================================================
-- Migration 104: Outcomes Call Attempts, Call Notes, Phone-Only
--                Outreach Contacts, CRM Outcome Sync & Batch Undo
--
-- Supports Sprint 4 QOL (P2-7, P2-8, P2-9):
--   1. Adds call_attempts + notes to employment_status, and
--      call_attempts to outreach_contacts.
--   2. Allows phone-only contacts in outreach_contacts (email
--      nullable; requires email OR phone; partial unique indexes).
--   3. Updates get_outcome_graduates() to return call_attempts
--      and notes.
--   4. Updates outreach_contacts_view with SECURITY DEFINER
--      helpers for crm_outcome_status and crm_is_working so
--      outreach users see CRM response status without direct
--      access to students/employment_status.
--   5. Updates import_outreach_contacts() & mark_outreach_contacts_pending()
--      for phone-only contacts.
--   6. Adds single-request batch Undo RPCs:
--      restore_graduate_outcomes() and restore_outreach_contacts()
--      and allowlists restore_outreach_contacts in
--      restrict_outreach_api_requests().
--
-- Safe to run more than once (idempotent).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Columns on employment_status & outreach_contacts
-- ------------------------------------------------------------
ALTER TABLE public.employment_status
    ADD COLUMN IF NOT EXISTS call_attempts INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE public.outreach_contacts
    ADD COLUMN IF NOT EXISTS call_attempts INT NOT NULL DEFAULT 0;

-- ------------------------------------------------------------
-- 2. Phone-only support on outreach_contacts
-- ------------------------------------------------------------
ALTER TABLE public.outreach_contacts
    ALTER COLUMN email DROP NOT NULL;

-- Normalize blank emails to NULL so partial unique indexes stay clean
UPDATE public.outreach_contacts
SET email = NULL
WHERE email IS NOT NULL AND btrim(email) = '';

ALTER TABLE public.outreach_contacts
    DROP CONSTRAINT IF EXISTS outreach_contacts_email_or_phone;
ALTER TABLE public.outreach_contacts
    ADD CONSTRAINT outreach_contacts_email_or_phone CHECK (
        NULLIF(btrim(COALESCE(email, '')), '') IS NOT NULL
        OR NULLIF(btrim(COALESCE(phone, '')), '') IS NOT NULL
    );

DROP INDEX IF EXISTS public.uq_outreach_contacts_list_email;
CREATE UNIQUE INDEX IF NOT EXISTS uq_outreach_contacts_list_email
    ON public.outreach_contacts (list_id, lower(trim(email)))
    WHERE email IS NOT NULL AND btrim(email) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_outreach_contacts_list_phone_no_email
    ON public.outreach_contacts (list_id, regexp_replace(phone, '\D', '', 'g'))
    WHERE (email IS NULL OR btrim(email) = '')
      AND phone IS NOT NULL
      AND length(regexp_replace(phone, '\D', '', 'g')) >= 5;

-- ------------------------------------------------------------
-- 3. SECURITY DEFINER helpers for outreach_contacts_view
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.outreach_email_in_crm(p_email TEXT)
RETURNS BOOLEAN AS $$
    SELECT p_email IS NOT NULL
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
    WHERE p_email IS NOT NULL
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
    WHERE p_email IS NOT NULL
      AND btrim(p_email) <> ''
      AND lower(trim(s.email)) = lower(trim(p_email))
      AND es.status = 'responded'
    ORDER BY es.last_responded_at DESC NULLS LAST, es.last_invited_at DESC NULLS LAST, es.id DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.outreach_crm_is_working(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outreach_crm_is_working(TEXT) TO authenticated;

-- Recreate outreach_contacts_view with new columns & CRM outcome hints
DROP VIEW IF EXISTS public.outreach_contacts_view;

CREATE VIEW public.outreach_contacts_view
WITH (security_invoker = on) AS
SELECT
    c.*,
    public.outreach_email_in_crm(c.email) AS in_crm,
    public.outreach_crm_outcome_status(c.email) AS crm_outcome_status,
    public.outreach_crm_is_working(c.email) AS crm_is_working
FROM public.outreach_contacts c;

GRANT SELECT ON public.outreach_contacts_view TO authenticated;

-- ------------------------------------------------------------
-- 4. Update get_outcome_graduates() with call_attempts & notes
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_outcome_graduates();

CREATE FUNCTION public.get_outcome_graduates()
RETURNS TABLE (
    student_id UUID,
    first_name TEXT,
    last_name TEXT,
    email TEXT,
    phone TEXT,
    courses TEXT[],
    is_working BOOLEAN,
    started_month TEXT,
    field_of_work TEXT,
    employment_type TEXT,
    status_updated_at TIMESTAMPTZ,
    tracking_status TEXT,
    last_sent_at TIMESTAMPTZ,
    called_no_answer_at TIMESTAMPTZ,
    last_completed_date DATE,
    course_completed_dates JSONB,
    call_attempts INT,
    notes TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    WITH completed AS (
        SELECT
            e.student_id,
            COALESCE(c.name, 'Unknown') AS course_name,
            MAX(COALESCE(
                e.completed_date,
                e.confirmed_date,
                (e.completed_at AT TIME ZONE 'Europe/Dublin')::date,
                e.invited_date,
                (e.created_at AT TIME ZONE 'Europe/Dublin')::date
            )) AS completed_date
        FROM public.enrollments e
        LEFT JOIN public.courses c ON c.id = e.course_id
        WHERE e.status = 'completed'
        GROUP BY e.student_id, COALESCE(c.name, 'Unknown')
    )
    SELECT
        s.id,
        COALESCE(s.first_name, ''),
        COALESCE(s.last_name, ''),
        COALESCE(s.email, ''),
        NULLIF(TRIM(s.phone), ''),
        array_agg(comp.course_name ORDER BY comp.course_name),
        es.is_working,
        es.started_month,
        es.field_of_work,
        es.employment_type,
        es.last_responded_at,
        CASE WHEN es.id IS NULL THEN 'not_contacted' ELSE es.status END,
        es.last_invited_at,
        es.called_no_answer_at,
        MAX(comp.completed_date),
        jsonb_object_agg(comp.course_name, comp.completed_date),
        COALESCE(es.call_attempts, 0),
        es.notes
    FROM completed comp
    JOIN public.students s ON s.id = comp.student_id
    LEFT JOIN public.employment_status es ON es.student_id = s.id
    GROUP BY s.id, es.id;
$$;

REVOKE EXECUTE ON FUNCTION public.get_outcome_graduates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_outcome_graduates() TO authenticated;

-- ------------------------------------------------------------
-- 5. Update import_outreach_contacts() & mark_outreach_contacts_pending()
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.import_outreach_contacts(p_list_id UUID, p_rows JSONB)
RETURNS JSONB AS $$
DECLARE
    v_inserted_email INT := 0;
    v_updated_email  INT := 0;
    v_inserted_phone INT := 0;
    v_updated_phone  INT := 0;
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'You are not allowed to import contacts' USING ERRCODE = '42501';
    END IF;

    -- A. Rows with an email (deduplicated & upserted by list_id + lower(trim(email)))
    WITH incoming_email AS (
        SELECT DISTINCT ON (lower(trim(r ->> 'email')))
            trim(coalesce(r ->> 'first_name', ''))               AS first_name,
            trim(coalesce(r ->> 'last_name', ''))                AS last_name,
            lower(trim(r ->> 'email'))                           AS email,
            nullif(trim(coalesce(r ->> 'phone', '')), '')        AS phone,
            nullif(trim(coalesce(r ->> 'external_ref', '')), '') AS external_ref
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(r, n)
        WHERE coalesce(trim(r ->> 'email'), '') <> ''
        ORDER BY lower(trim(r ->> 'email')), n
    ),
    upserted_email AS (
        INSERT INTO public.outreach_contacts AS t (list_id, first_name, last_name, email, phone, external_ref)
        SELECT p_list_id, first_name, last_name, email, phone, external_ref FROM incoming_email
        ON CONFLICT (list_id, lower(trim(email))) WHERE (email IS NOT NULL AND btrim(email) <> '')
        DO UPDATE SET
            first_name   = coalesce(nullif(EXCLUDED.first_name, ''), t.first_name),
            last_name    = coalesce(nullif(EXCLUDED.last_name, ''), t.last_name),
            phone        = coalesce(EXCLUDED.phone, t.phone),
            external_ref = coalesce(EXCLUDED.external_ref, t.external_ref)
        RETURNING (xmax = 0) AS was_inserted
    )
    SELECT count(*) FILTER (WHERE was_inserted), count(*) FILTER (WHERE NOT was_inserted)
    INTO v_inserted_email, v_updated_email
    FROM upserted_email;

    -- B. Phone-only rows (email blank, phone has >= 5 digits)
    WITH incoming_phone AS (
        SELECT DISTINCT ON (regexp_replace(r ->> 'phone', '\D', '', 'g'))
            trim(coalesce(r ->> 'first_name', ''))               AS first_name,
            trim(coalesce(r ->> 'last_name', ''))                AS last_name,
            nullif(trim(coalesce(r ->> 'phone', '')), '')        AS phone,
            nullif(trim(coalesce(r ->> 'external_ref', '')), '') AS external_ref
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(r, n)
        WHERE coalesce(trim(r ->> 'email'), '') = ''
          AND length(regexp_replace(coalesce(r ->> 'phone', ''), '\D', '', 'g')) >= 5
        ORDER BY regexp_replace(r ->> 'phone', '\D', '', 'g'), n
    ),
    upserted_phone AS (
        INSERT INTO public.outreach_contacts AS t (list_id, first_name, last_name, email, phone, external_ref)
        SELECT p_list_id, first_name, last_name, NULL, phone, external_ref FROM incoming_phone
        ON CONFLICT (list_id, regexp_replace(phone, '\D', '', 'g'))
            WHERE ((email IS NULL OR btrim(email) = '') AND phone IS NOT NULL AND length(regexp_replace(phone, '\D', '', 'g')) >= 5)
        DO UPDATE SET
            first_name   = coalesce(nullif(EXCLUDED.first_name, ''), t.first_name),
            last_name    = coalesce(nullif(EXCLUDED.last_name, ''), t.last_name),
            phone        = coalesce(EXCLUDED.phone, t.phone),
            external_ref = coalesce(EXCLUDED.external_ref, t.external_ref)
        RETURNING (xmax = 0) AS was_inserted
    )
    SELECT count(*) FILTER (WHERE was_inserted), count(*) FILTER (WHERE NOT was_inserted)
    INTO v_inserted_phone, v_updated_phone
    FROM upserted_phone;

    RETURN jsonb_build_object(
        'inserted', v_inserted_email + v_inserted_phone,
        'updated',  v_updated_email + v_updated_phone
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.import_outreach_contacts(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_outreach_contacts(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_outreach_contacts_pending(p_ids UUID[])
RETURNS VOID AS $$
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'You are not allowed to update contacts' USING ERRCODE = '42501';
    END IF;

    UPDATE public.outreach_contacts
    SET status = 'pending',
        last_invited_at = now()
    WHERE id = ANY(p_ids)
      AND email IS NOT NULL
      AND btrim(email) <> '';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.mark_outreach_contacts_pending(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_outreach_contacts_pending(UUID[]) TO authenticated;

-- ------------------------------------------------------------
-- 6. Single-request batch Undo RPCs
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restore_graduate_outcomes(p_rows JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_item  JSONB;
    v_count INT := 0;
    v_sid   UUID;
    v_had   BOOLEAN;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can restore graduate outcomes' USING ERRCODE = '42501';
    END IF;

    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RETURN 0;
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
    LOOP
        v_sid := (v_item ->> 'student_id')::UUID;
        v_had := COALESCE((v_item ->> 'had_row')::BOOLEAN, TRUE);
        IF NOT v_had THEN
            DELETE FROM public.employment_status WHERE student_id = v_sid;
        ELSE
            UPDATE public.employment_status
            SET status              = COALESCE(v_item ->> 'status', status),
                last_invited_at     = CASE WHEN v_item ? 'last_invited_at' THEN (v_item ->> 'last_invited_at')::TIMESTAMPTZ ELSE last_invited_at END,
                called_no_answer_at = CASE WHEN v_item ? 'called_no_answer_at' THEN (v_item ->> 'called_no_answer_at')::TIMESTAMPTZ ELSE called_no_answer_at END,
                call_attempts       = CASE WHEN v_item ? 'call_attempts' THEN COALESCE((v_item ->> 'call_attempts')::INT, 0) ELSE call_attempts END,
                notes               = CASE WHEN v_item ? 'notes' THEN v_item ->> 'notes' ELSE notes END
            WHERE student_id = v_sid;
        END IF;
        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_graduate_outcomes(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_graduate_outcomes(JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_outreach_contacts(p_rows JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_item  JSONB;
    v_count INT := 0;
    v_id    UUID;
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'Insufficient permissions to restore outreach contacts' USING ERRCODE = '42501';
    END IF;

    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RETURN 0;
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
    LOOP
        v_id := (v_item ->> 'id')::UUID;
        UPDATE public.outreach_contacts
        SET status              = COALESCE(v_item ->> 'status', status),
            last_invited_at     = CASE WHEN v_item ? 'last_invited_at' THEN (v_item ->> 'last_invited_at')::TIMESTAMPTZ ELSE last_invited_at END,
            called_no_answer_at = CASE WHEN v_item ? 'called_no_answer_at' THEN (v_item ->> 'called_no_answer_at')::TIMESTAMPTZ ELSE called_no_answer_at END,
            call_attempts       = CASE WHEN v_item ? 'call_attempts' THEN COALESCE((v_item ->> 'call_attempts')::INT, 0) ELSE call_attempts END,
            notes               = CASE WHEN v_item ? 'notes' THEN v_item ->> 'notes' ELSE notes END
        WHERE id = v_id;
        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_outreach_contacts(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_outreach_contacts(JSONB) TO authenticated;

-- ------------------------------------------------------------
-- 7. Update PostgREST pre-request allowlist for outreach role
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
        OR v_path ~ '^/rpc/(import_outreach_contacts|mark_outreach_contacts_pending|restore_outreach_contacts|claim_outcome_call|claim_next_outcome_call|release_outcome_call)/?$'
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

NOTIFY pgrst, 'reload schema';

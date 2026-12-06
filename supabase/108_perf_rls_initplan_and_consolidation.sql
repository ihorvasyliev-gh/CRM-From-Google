-- ============================================================
-- Migration 108: RLS InitPlan Optimization & Policy Consolidation
--
-- Performance Plan Phase P0-6 (Sprint 2):
--   1. Wrap bare auth.role()/auth.jwt() in public.is_outreach_manager()
--      in (SELECT ...) so Postgres evaluates it once per statement.
--   2. Remove unnecessary (SELECT auth.jwt()) SPI subplan overhead in
--      public.restrict_outreach_api_requests() and allowlist the new
--      read-only outreach RPCs (get_outreach_contacts,
--      get_outreach_lists_summary) for the 'outreach' role.
--   3. Rewrite RLS policies on 13 public tables (and storage.objects)
--      so non-inlinable SECURITY DEFINER / SET search_path role helpers
--      (is_app_admin(), can_manage_outreach(), can_manage_pdf_forms())
--      are wrapped in (SELECT ...) (InitPlan — evaluated once per query
--      instead of per row and per Realtime WAL check).
--   4. Consolidate overlapping permissive SELECT policies on
--      public.email_opt_outs and public.certificate_templates (and
--      storage.objects bucket 'certificate-templates') while keeping
--      anon strictly isolated from admin-only helper functions.
--   5. Run an idempotent safety-net pass across pg_policies in public
--      to ensure zero bare auth.*() or role-helper calls remain.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. Fix bare auth.*() inside is_outreach_manager()
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_outreach_manager()
RETURNS BOOLEAN AS $$
    SELECT (SELECT auth.role()) = 'authenticated'
       AND COALESCE((SELECT auth.jwt()) -> 'app_metadata' ->> 'role', '') IN ('outreach', 'viewer');
$$ LANGUAGE sql STABLE SET search_path = public;

GRANT EXECUTE ON FUNCTION public.is_outreach_manager() TO anon, authenticated;

-- ------------------------------------------------------------
-- 2. Optimize restrict_outreach_api_requests() & allowlist
--    read-only outreach RPCs introduced in Migration 110
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restrict_outreach_api_requests()
RETURNS VOID AS $$
DECLARE
    v_role   TEXT;
    v_path   TEXT;
    v_method TEXT;
BEGIN
    -- Direct auth.jwt() inside PL/pgSQL avoids spinning up an SPI subplan per request
    v_role := COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '');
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
        OR v_path ~ '^/rpc/(get_outreach_contacts|get_outreach_lists_summary|import_outreach_contacts|mark_outreach_contacts_pending|restore_outreach_contacts|claim_outcome_call|claim_next_outcome_call|release_outcome_call)/?$'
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
-- 3. InitPlan RLS policies on the 13 public feature tables
--    + consolidation of duplicate permissive SELECT policies
-- ------------------------------------------------------------
DO $$
BEGIN
    -- 3.1 outreach_lists
    IF to_regclass('public.outreach_lists') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Authenticated access" ON public.outreach_lists;
        CREATE POLICY "Authenticated access" ON public.outreach_lists
            FOR ALL TO authenticated
            USING ((SELECT public.can_manage_outreach()))
            WITH CHECK ((SELECT public.can_manage_outreach()));
    END IF;

    -- 3.2 outreach_contacts
    IF to_regclass('public.outreach_contacts') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Authenticated access" ON public.outreach_contacts;
        CREATE POLICY "Authenticated access" ON public.outreach_contacts
            FOR ALL TO authenticated
            USING ((SELECT public.can_manage_outreach()))
            WITH CHECK ((SELECT public.can_manage_outreach()));
    END IF;

    -- 3.3 admin_todos
    IF to_regclass('public.admin_todos') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins manage admin todos" ON public.admin_todos;
        CREATE POLICY "Admins manage admin todos" ON public.admin_todos
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.4 admin_todo_comments
    IF to_regclass('public.admin_todo_comments') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins manage admin todo comments" ON public.admin_todo_comments;
        CREATE POLICY "Admins manage admin todo comments" ON public.admin_todo_comments
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.5 cheque_requisitions
    IF to_regclass('public.cheque_requisitions') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins manage cheque requisitions" ON public.cheque_requisitions;
        CREATE POLICY "Admins manage cheque requisitions" ON public.cheque_requisitions
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.6 outcome_call_claims
    IF to_regclass('public.outcome_call_claims') IS NOT NULL THEN
        DROP POLICY IF EXISTS "View active outcome call claims" ON public.outcome_call_claims;
        CREATE POLICY "View active outcome call claims" ON public.outcome_call_claims
            FOR SELECT TO authenticated
            USING (
                (target_type = 'graduate' AND (SELECT public.is_app_admin()))
                OR (target_type = 'outreach' AND (SELECT public.can_manage_outreach()))
            );
    END IF;

    -- 3.7 sync_runs
    IF to_regclass('public.sync_runs') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins can view sync runs" ON public.sync_runs;
        CREATE POLICY "Admins can view sync runs" ON public.sync_runs
            FOR SELECT TO authenticated
            USING ((SELECT public.is_app_admin()));
    END IF;

    -- 3.8 sicap_templates
    IF to_regclass('public.sicap_templates') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Authenticated access" ON public.sicap_templates;
        DROP POLICY IF EXISTS "Admins manage sicap templates" ON public.sicap_templates;
        CREATE POLICY "Admins manage sicap templates" ON public.sicap_templates
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.9 document_settings
    IF to_regclass('public.document_settings') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins manage document settings" ON public.document_settings;
        CREATE POLICY "Admins manage document settings" ON public.document_settings
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.10 document_generations
    IF to_regclass('public.document_generations') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Admins manage document generations" ON public.document_generations;
        CREATE POLICY "Admins manage document generations" ON public.document_generations
            FOR ALL TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));
    END IF;

    -- 3.11 pdf_form_templates
    IF to_regclass('public.pdf_form_templates') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Signed-in users read PDF form templates" ON public.pdf_form_templates;
        CREATE POLICY "Signed-in users read PDF form templates" ON public.pdf_form_templates
            FOR SELECT TO authenticated
            USING ((SELECT auth.role()) = 'authenticated');

        DROP POLICY IF EXISTS "Form managers insert PDF form templates" ON public.pdf_form_templates;
        CREATE POLICY "Form managers insert PDF form templates" ON public.pdf_form_templates
            FOR INSERT TO authenticated
            WITH CHECK ((SELECT public.can_manage_pdf_forms()));

        DROP POLICY IF EXISTS "Form managers update PDF form templates" ON public.pdf_form_templates;
        CREATE POLICY "Form managers update PDF form templates" ON public.pdf_form_templates
            FOR UPDATE TO authenticated
            USING ((SELECT public.can_manage_pdf_forms()))
            WITH CHECK ((SELECT public.can_manage_pdf_forms()));

        DROP POLICY IF EXISTS "Form managers delete PDF form templates" ON public.pdf_form_templates;
        CREATE POLICY "Form managers delete PDF form templates" ON public.pdf_form_templates
            FOR DELETE TO authenticated
            USING ((SELECT public.can_manage_pdf_forms()));
    END IF;

    -- 3.12 email_opt_outs: consolidate duplicate permissive SELECT policies
    --      (single SELECT for admin/viewer/outreach via can_manage_outreach(),
    --       admin-only INSERT/UPDATE/DELETE via is_app_admin()).
    IF to_regclass('public.email_opt_outs') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Authenticated access" ON public.email_opt_outs;
        DROP POLICY IF EXISTS "Outreach managers read" ON public.email_opt_outs;
        DROP POLICY IF EXISTS "Outreach readers view email opt outs" ON public.email_opt_outs;
        DROP POLICY IF EXISTS "Admins insert email opt outs" ON public.email_opt_outs;
        DROP POLICY IF EXISTS "Admins update email opt outs" ON public.email_opt_outs;
        DROP POLICY IF EXISTS "Admins delete email opt outs" ON public.email_opt_outs;

        CREATE POLICY "Outreach readers view email opt outs" ON public.email_opt_outs
            FOR SELECT TO authenticated
            USING ((SELECT public.can_manage_outreach()));

        CREATE POLICY "Admins insert email opt outs" ON public.email_opt_outs
            FOR INSERT TO authenticated
            WITH CHECK ((SELECT public.is_app_admin()));

        CREATE POLICY "Admins update email opt outs" ON public.email_opt_outs
            FOR UPDATE TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));

        CREATE POLICY "Admins delete email opt outs" ON public.email_opt_outs
            FOR DELETE TO authenticated
            USING ((SELECT public.is_app_admin()));
    END IF;

    -- 3.13 certificate_templates: consolidate duplicate permissive SELECT
    --      while keeping anon on its own policy (anon has no EXECUTE on is_app_admin()).
    IF to_regclass('public.certificate_templates') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Anyone reads certificate templates that are on" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Admins manage certificate templates" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Anon reads active certificate templates" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Authenticated reads certificate templates" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Admins insert certificate templates" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Admins update certificate templates" ON public.certificate_templates;
        DROP POLICY IF EXISTS "Admins delete certificate templates" ON public.certificate_templates;

        CREATE POLICY "Anon reads active certificate templates" ON public.certificate_templates
            FOR SELECT TO anon
            USING (is_active);

        CREATE POLICY "Authenticated reads certificate templates" ON public.certificate_templates
            FOR SELECT TO authenticated
            USING (is_active OR (SELECT public.is_app_admin()));

        CREATE POLICY "Admins insert certificate templates" ON public.certificate_templates
            FOR INSERT TO authenticated
            WITH CHECK ((SELECT public.is_app_admin()));

        CREATE POLICY "Admins update certificate templates" ON public.certificate_templates
            FOR UPDATE TO authenticated
            USING ((SELECT public.is_app_admin()))
            WITH CHECK ((SELECT public.is_app_admin()));

        CREATE POLICY "Admins delete certificate templates" ON public.certificate_templates
            FOR DELETE TO authenticated
            USING ((SELECT public.is_app_admin()));
    END IF;
END $$;

-- ------------------------------------------------------------
-- 4. InitPlan RLS policies on storage.objects (with safe fallback)
-- ------------------------------------------------------------
DO $$
BEGIN
    -- Bucket: templates (admins only)
    DROP POLICY IF EXISTS "Allow authenticated users to view templates" ON storage.objects;
    CREATE POLICY "Allow authenticated users to view templates" ON storage.objects
        FOR SELECT TO authenticated
        USING (bucket_id = 'templates' AND (SELECT public.is_app_admin()));

    DROP POLICY IF EXISTS "Allow authenticated users to upload templates" ON storage.objects;
    CREATE POLICY "Allow authenticated users to upload templates" ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (bucket_id = 'templates' AND (SELECT public.is_app_admin()));

    DROP POLICY IF EXISTS "Allow authenticated users to update templates" ON storage.objects;
    CREATE POLICY "Allow authenticated users to update templates" ON storage.objects
        FOR UPDATE TO authenticated
        USING (bucket_id = 'templates' AND (SELECT public.is_app_admin()))
        WITH CHECK (bucket_id = 'templates' AND (SELECT public.is_app_admin()));

    DROP POLICY IF EXISTS "Allow authenticated users to delete templates" ON storage.objects;
    CREATE POLICY "Allow authenticated users to delete templates" ON storage.objects
        FOR DELETE TO authenticated
        USING (bucket_id = 'templates' AND (SELECT public.is_app_admin()));

    -- Bucket: pdf-forms (signed-in read, managers write)
    DROP POLICY IF EXISTS "PDF forms: managers upload" ON storage.objects;
    CREATE POLICY "PDF forms: managers upload" ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (bucket_id = 'pdf-forms' AND (SELECT public.can_manage_pdf_forms()));

    DROP POLICY IF EXISTS "PDF forms: managers update" ON storage.objects;
    CREATE POLICY "PDF forms: managers update" ON storage.objects
        FOR UPDATE TO authenticated
        USING (bucket_id = 'pdf-forms' AND (SELECT public.can_manage_pdf_forms()))
        WITH CHECK (bucket_id = 'pdf-forms' AND (SELECT public.can_manage_pdf_forms()));

    DROP POLICY IF EXISTS "PDF forms: managers delete" ON storage.objects;
    CREATE POLICY "PDF forms: managers delete" ON storage.objects
        FOR DELETE TO authenticated
        USING (bucket_id = 'pdf-forms' AND (SELECT public.can_manage_pdf_forms()));

    -- Bucket: certificate-templates (separate anon vs authenticated SELECT to avoid duplicate permissive SELECT)
    DROP POLICY IF EXISTS "Certificate templates: anyone reads those that are on" ON storage.objects;
    DROP POLICY IF EXISTS "Certificate templates: admins read" ON storage.objects;
    DROP POLICY IF EXISTS "Certificate templates: anon reads active" ON storage.objects;
    DROP POLICY IF EXISTS "Certificate templates: authenticated reads" ON storage.objects;

    CREATE POLICY "Certificate templates: anon reads active" ON storage.objects
        FOR SELECT TO anon
        USING (
            bucket_id = 'certificate-templates'
            AND EXISTS (
                SELECT 1 FROM public.certificate_templates t
                WHERE t.storage_path = storage.objects.name AND t.is_active
            )
        );

    CREATE POLICY "Certificate templates: authenticated reads" ON storage.objects
        FOR SELECT TO authenticated
        USING (
            bucket_id = 'certificate-templates'
            AND (
                (SELECT public.is_app_admin())
                OR EXISTS (
                    SELECT 1 FROM public.certificate_templates t
                    WHERE t.storage_path = storage.objects.name AND t.is_active
                )
            )
        );

    DROP POLICY IF EXISTS "Certificate templates: admins upload" ON storage.objects;
    CREATE POLICY "Certificate templates: admins upload" ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (bucket_id = 'certificate-templates' AND (SELECT public.is_app_admin()));

    DROP POLICY IF EXISTS "Certificate templates: admins update" ON storage.objects;
    CREATE POLICY "Certificate templates: admins update" ON storage.objects
        FOR UPDATE TO authenticated
        USING (bucket_id = 'certificate-templates' AND (SELECT public.is_app_admin()))
        WITH CHECK (bucket_id = 'certificate-templates' AND (SELECT public.is_app_admin()));

    DROP POLICY IF EXISTS "Certificate templates: admins delete" ON storage.objects;
    CREATE POLICY "Certificate templates: admins delete" ON storage.objects
        FOR DELETE TO authenticated
        USING (bucket_id = 'certificate-templates' AND (SELECT public.is_app_admin()));
EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped storage.objects policy updates due to insufficient_privilege. Update Storage -> Policies in Supabase Dashboard to wrap is_app_admin() and can_manage_pdf_forms() in (SELECT ...).';
END $$;

-- ------------------------------------------------------------
-- 5. Safety-net sweep: wrap any remaining bare auth.*() or
--    role-helper calls in public schema RLS policies
--    (uses mask -> wrap -> unmask so no lookbehind regex is needed)
-- ------------------------------------------------------------
DO $$
DECLARE
    p         RECORD;
    new_qual  TEXT;
    new_check TEXT;
    stmt      TEXT;
BEGIN
    FOR p IN
        SELECT schemaname, tablename, policyname, qual, with_check
        FROM pg_policies
        WHERE schemaname = 'public'
    LOOP
        new_qual  := p.qual;
        new_check := p.with_check;

        IF new_qual IS NOT NULL THEN
            -- Temporarily mask calls already preceded by SELECT
            new_qual := regexp_replace(new_qual, '(\mSELECT\s+)auth\.(jwt|role|uid)\(\)', '\1__AUTH_WRAPPED_\2__', 'gi');
            new_qual := regexp_replace(new_qual, '(\mSELECT\s+)(public\.)?(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)\(\)', '\1\2__HELPER_WRAPPED_\3__', 'gi');
            -- Wrap any remaining bare calls in (SELECT ...)
            new_qual := regexp_replace(new_qual, '\mauth\.(jwt|role|uid)\(\)', '(SELECT auth.\1())', 'g');
            new_qual := regexp_replace(new_qual, '\m(public\.)?(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)\(\)', '(SELECT public.\2())', 'g');
            -- Restore masked calls
            new_qual := regexp_replace(new_qual, '__AUTH_WRAPPED_(jwt|role|uid)__', 'auth.\1()', 'g');
            new_qual := regexp_replace(new_qual, '__HELPER_WRAPPED_(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)__', '\1()', 'g');
        END IF;

        IF new_check IS NOT NULL THEN
            new_check := regexp_replace(new_check, '(\mSELECT\s+)auth\.(jwt|role|uid)\(\)', '\1__AUTH_WRAPPED_\2__', 'gi');
            new_check := regexp_replace(new_check, '(\mSELECT\s+)(public\.)?(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)\(\)', '\1\2__HELPER_WRAPPED_\3__', 'gi');
            new_check := regexp_replace(new_check, '\mauth\.(jwt|role|uid)\(\)', '(SELECT auth.\1())', 'g');
            new_check := regexp_replace(new_check, '\m(public\.)?(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)\(\)', '(SELECT public.\2())', 'g');
            new_check := regexp_replace(new_check, '__AUTH_WRAPPED_(jwt|role|uid)__', 'auth.\1()', 'g');
            new_check := regexp_replace(new_check, '__HELPER_WRAPPED_(is_app_admin|can_manage_outreach|can_manage_pdf_forms|is_outreach_manager)__', '\1()', 'g');
        END IF;

        IF new_qual IS DISTINCT FROM p.qual OR new_check IS DISTINCT FROM p.with_check THEN
            stmt := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
            IF new_qual IS NOT NULL THEN
                stmt := stmt || format(' USING (%s)', new_qual);
            END IF;
            IF new_check IS NOT NULL THEN
                stmt := stmt || format(' WITH CHECK (%s)', new_check);
            END IF;
            EXECUTE stmt;
            RAISE NOTICE 'Wrapped InitPlan in policy "%" on %.%', p.policyname, p.schemaname, p.tablename;
        END IF;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';

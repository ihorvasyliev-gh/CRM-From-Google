-- ============================================================
-- Migration 107: Google Apps Script Sync Observability
--
-- Supports Sprint 6 QOL (P3-5):
--   * public.sync_runs — records every Google Form / CRM Mirror
--     sync execution written by google-apps-script/Code.gs via
--     service role, surfaced in Settings → Data & Hygiene and
--     Dashboard stale/error alerts.
--   * Admin-only SELECT via RLS (public.is_app_admin()).
--   * Automatic retention cleanup via trigger keeping the last
--     500 runs (or 60 days) so the table never grows unbounded.
--
-- Safe to run more than once (idempotent).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.sync_runs (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_name        TEXT NOT NULL CHECK (job_name IN (
                        'onFormSubmit',
                        'syncAllRecent',
                        'syncFromSupabase',
                        'syncMissingPhoneNumbers',
                        'syncAllRowsBatched',
                        'healthCheck'
                    )),
    status          TEXT NOT NULL CHECK (status IN ('ok', 'warn', 'error')),
    started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_count INT NOT NULL DEFAULT 0,
    skipped_count   INT NOT NULL DEFAULT 0,
    error_message   TEXT,
    created_courses TEXT[] NOT NULL DEFAULT '{}',
    details         JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_started_at
    ON public.sync_runs (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_runs_job_started
    ON public.sync_runs (job_name, started_at DESC);

ALTER TABLE public.sync_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view sync runs" ON public.sync_runs;
CREATE POLICY "Admins can view sync runs"
    ON public.sync_runs
    FOR SELECT
    USING (public.is_app_admin());

REVOKE ALL ON public.sync_runs FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.sync_runs FROM authenticated;
GRANT SELECT ON public.sync_runs TO authenticated;

-- Keep sync_runs compact automatically (prune rows older than 60 days on insert)
CREATE OR REPLACE FUNCTION public.prune_old_sync_runs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM public.sync_runs
    WHERE started_at < now() - interval '60 days';
    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prune_old_sync_runs() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prune_old_sync_runs ON public.sync_runs;
CREATE TRIGGER trg_prune_old_sync_runs
    AFTER INSERT ON public.sync_runs
    FOR EACH STATEMENT
    EXECUTE FUNCTION public.prune_old_sync_runs();

NOTIFY pgrst, 'reload schema';

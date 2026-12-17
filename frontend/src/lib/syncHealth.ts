// ─── Google Apps Script Sync Health & Observability (Migration 107) ───

import { supabase } from './supabase';

export type SyncJobName =
    | 'onFormSubmit'
    | 'syncAllRecent'
    | 'syncFromSupabase'
    | 'syncMissingPhoneNumbers'
    | 'syncAllRowsBatched'
    | 'healthCheck'
    | 'checkStudentAreas';

export type SyncRunStatus = 'ok' | 'warn' | 'error';

export interface SyncRunRecord {
    id: string;
    job_name: SyncJobName;
    status: SyncRunStatus;
    started_at: string;
    finished_at: string;
    processed_count: number;
    skipped_count: number;
    error_message: string | null;
    created_courses: string[];
    details: Record<string, unknown>;
}

export interface SyncRunsResult {
    runs: SyncRunRecord[];
    available: boolean;
}

export interface SyncHealthEvaluation {
    state: 'ok' | 'warn' | 'stale' | 'error' | 'empty';
    latestRun: SyncRunRecord | null;
    latestMirrorRun: SyncRunRecord | null;
    latestUploadRun: SyncRunRecord | null;
    latestErrorRun: SyncRunRecord | null;
    staleHours: number | null;
    recentCreatedCourses: string[];
}

export const SYNC_STALE_THRESHOLD_MS = 3 * 60 * 60 * 1000; // 3 hours

export const SYNC_RUNS_QUERY_KEY = ['sync_runs'] as const;
export const SYNC_RUNS_DEFAULT_LIMIT = 40;

export const SYNC_JOB_LABELS: Record<SyncJobName, string> = {
    onFormSubmit: 'Google Form Submit',
    syncAllRecent: 'Recent Form Catch-up',
    syncFromSupabase: 'CRM Mirror Refresh',
    syncMissingPhoneNumbers: 'Missing Phones Sync',
    syncAllRowsBatched: 'Full Sheet Export',
    healthCheck: 'Health Check',
    checkStudentAreas: 'Cork City Check',
};

function isMissingSyncTable(error: { code?: string; message?: string } | null | undefined): boolean {
    return error?.code === 'PGRST205' || error?.code === '42P01' || /sync_runs.*does not exist/i.test(error?.message || '');
}

/**
 * Fetch the most recent sync_runs entries written by Google Apps Script.
 * Gracefully returns `{ runs: [], available: false }` when migration 107 is not yet applied
 * or when running under partial test mocks.
 */
export async function fetchRecentSyncRuns(limit = SYNC_RUNS_DEFAULT_LIMIT): Promise<SyncRunsResult> {
    try {
        const fromFn = (supabase as { from?: unknown })?.from;
        if (typeof fromFn !== 'function') return { runs: [], available: false };

        const table = supabase.from('sync_runs');
        if (!table || typeof table.select !== 'function') return { runs: [], available: false };

        const selected = table.select(
            'id, job_name, status, started_at, finished_at, processed_count, skipped_count, error_message, created_courses, details',
        ) as unknown as {
            order?: (col: string, opts: { ascending: boolean }) => {
                limit?: (n: number) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
            };
        };

        if (typeof selected?.order !== 'function') return { runs: [], available: false };
        const ordered = selected.order('started_at', { ascending: false });
        if (typeof ordered?.limit !== 'function') return { runs: [], available: false };

        const { data, error } = await ordered.limit(limit);
        if (error) {
            if (isMissingSyncTable(error)) return { runs: [], available: false };
            throw error;
        }
        return {
            runs: Array.isArray(data) ? (data as SyncRunRecord[]) : [],
            available: true,
        };
    } catch (err) {
        if (isMissingSyncTable(err as { code?: string; message?: string })) {
            return { runs: [], available: false };
        }
        throw err;
    }
}

/**
 * Evaluate overall Google Form & CRM Mirror sync health from recent `sync_runs` rows
 * (assumed sorted newest-first).
 */
export function evaluateSyncHealth(runs: readonly SyncRunRecord[], nowMs: number = Date.now()): SyncHealthEvaluation {
    if (runs.length === 0) {
        return {
            state: 'empty',
            latestRun: null,
            latestMirrorRun: null,
            latestUploadRun: null,
            latestErrorRun: null,
            staleHours: null,
            recentCreatedCourses: [],
        };
    }

    const latestRun = runs[0];
    const latestMirrorRun = runs.find(r => r.job_name === 'syncFromSupabase') ?? null;
    const latestUploadRun = runs.find(r => r.job_name === 'onFormSubmit' || r.job_name === 'syncAllRecent') ?? null;
    const latestErrorRun = runs.find(r => r.status === 'error') ?? null;

    // Collect newly auto-created courses from the last 24h
    const dayCutoff = nowMs - 24 * 60 * 60 * 1000;
    const createdSet = new Set<string>();
    for (const r of runs) {
        const ts = Date.parse(r.started_at);
        if (!Number.isFinite(ts) || ts < dayCutoff) continue;
        for (const c of r.created_courses ?? []) {
            if (c && c.trim()) createdSet.add(c.trim());
        }
    }

    // Check latest error on any core automated job
    const coreLatest = [latestMirrorRun, latestUploadRun].filter((r): r is SyncRunRecord => r !== null);
    const hasActiveError = latestRun.status === 'error' || coreLatest.some(r => r.status === 'error');

    const latestTs = Date.parse(latestRun.finished_at || latestRun.started_at);
    const ageMs = Number.isFinite(latestTs) ? Math.max(0, nowMs - latestTs) : 0;
    const isStale = ageMs > SYNC_STALE_THRESHOLD_MS;
    const staleHours = isStale ? Math.floor(ageMs / (60 * 60 * 1000)) : null;

    let state: SyncHealthEvaluation['state'] = 'ok';
    if (hasActiveError) state = 'error';
    else if (isStale) state = 'stale';
    else if (latestRun.status === 'warn' || createdSet.size > 0) state = 'warn';

    return {
        state,
        latestRun,
        latestMirrorRun,
        latestUploadRun,
        latestErrorRun,
        staleHours,
        recentCreatedCourses: [...createdSet],
    };
}

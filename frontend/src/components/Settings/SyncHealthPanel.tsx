import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertCircle, AlertTriangle, CheckCircle2, Clock, RefreshCw, Sparkles } from 'lucide-react';
import Card from '../ui/Card';
import Badge from '../ui/Badge';
import { Button } from '../ui/Button';
import { EmptyState, ErrorState, SkeletonRows } from '../ui/States';
import { calloutCls, panelCls, tableCls, tbodyCls, tdCls, thCls, theadCls, trCls } from '../ui/styles';
import {
    evaluateSyncHealth,
    fetchRecentSyncRuns,
    SYNC_JOB_LABELS,
    SYNC_RUNS_QUERY_KEY,
    type SyncJobName,
    type SyncRunRecord,
    type SyncRunStatus,
} from '../../lib/syncHealth';
import { formatDisplayDate } from '../../lib/dateUtils';

function formatRelative(iso: string | null | undefined, nowMs: number): string {
    if (!iso) return 'Never';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) return 'just now';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 48) return `${hours}h ago`;
    return formatDisplayDate(iso);
}

function statusBadge(status: SyncRunStatus) {
    if (status === 'error') {
        return <Badge tone="danger" shape="pill" icon={<AlertCircle size={11} />}>Error</Badge>;
    }
    if (status === 'warn') {
        return <Badge tone="warning" shape="pill" icon={<AlertTriangle size={11} />}>Warning</Badge>;
    }
    return <Badge tone="success" shape="pill" icon={<CheckCircle2 size={11} />}>OK</Badge>;
}

const CORE_JOBS: { job: SyncJobName; subtitle: string }[] = [
    { job: 'onFormSubmit', subtitle: 'Instant upload when a Google Form is submitted' },
    { job: 'syncAllRecent', subtitle: 'Hourly catch-up of the last 20 form responses' },
    { job: 'syncFromSupabase', subtitle: 'Hourly refresh of the read-only CRM Mirror sheet' },
];

/**
 * Settings → Data & Hygiene → Sync Health:
 * Live visibility into Google Apps Script sync runs (`public.sync_runs`, migration 107).
 */
export default function SyncHealthPanel() {
    const [nowMs, setNowMs] = useState(() => Date.now());
    const { data, isLoading, isFetching, error, refetch, dataUpdatedAt } = useQuery({
        queryKey: SYNC_RUNS_QUERY_KEY,
        queryFn: () => fetchRecentSyncRuns(40),
        staleTime: 30_000,
    });

    useEffect(() => {
        if (dataUpdatedAt) setNowMs(dataUpdatedAt);
    }, [dataUpdatedAt]);

    if (isLoading) {
        return (
            <Card title="Google Sheets & Form Sync Health" icon={Activity} tone="brand" divided>
                <SkeletonRows rows={4} />
            </Card>
        );
    }

    if (error) {
        return (
            <Card title="Google Sheets & Form Sync Health" icon={Activity} tone="brand" divided>
                <ErrorState title="Could not load sync history" error={error} onRetry={() => void refetch()} />
            </Card>
        );
    }

    if (!data?.available) {
        return (
            <Card title="Google Sheets & Form Sync Health" icon={Activity} tone="brand" divided>
                <EmptyState
                    bare
                    icon={<Activity size={22} />}
                    title="Sync observability is not enabled yet"
                    description="Apply supabase/107_sync_runs_observability.sql in Supabase and update google-apps-script/Code.gs (v2.6+) to monitor Google Form uploads, CRM Mirror refreshes, and auto-created courses here."
                />
            </Card>
        );
    }

    const runs = data.runs;
    const health = evaluateSyncHealth(runs, nowMs);

    const latestByJob = new Map<SyncJobName, SyncRunRecord>();
    for (const run of runs) {
        if (!latestByJob.has(run.job_name)) latestByJob.set(run.job_name, run);
    }

    const summaryTone =
        health.state === 'error'
            ? calloutCls.danger
            : health.state === 'stale' || health.state === 'warn'
                ? calloutCls.warning
                : calloutCls.success;

    const summaryIcon =
        health.state === 'error' ? (
            <AlertCircle size={18} className="text-status-rejected shrink-0 mt-0.5" />
        ) : health.state === 'stale' || health.state === 'warn' ? (
            <AlertTriangle size={18} className="text-status-requested shrink-0 mt-0.5" />
        ) : (
            <CheckCircle2 size={18} className="text-status-confirmed shrink-0 mt-0.5" />
        );

    const summaryTitle =
        health.state === 'empty'
            ? 'No sync runs recorded yet'
            : health.state === 'error'
                ? 'Sync error detected'
                : health.state === 'stale'
                    ? `Sync looks stale (${health.staleHours ?? 3}h+ since last run)`
                    : health.state === 'warn'
                        ? 'Sync completed with warnings'
                        : 'Google Sheets & Form sync is healthy';

    const summaryDesc =
        health.state === 'empty'
            ? 'Run “Refresh CRM Mirror now” or “Sync Health Check” from the Google Sheet menu to log the first run.'
            : health.state === 'error'
                ? health.latestErrorRun?.error_message || 'Check the latest error run below or SystemLogs in Google Sheets.'
                : health.state === 'stale'
                    ? 'Expected at least an hourly CRM Mirror or Form Catch-up trigger. Open Google Sheets → CRM Sync → Settings: Triggers to verify.'
                    : health.state === 'warn'
                        ? 'Recent runs succeeded with notices (e.g. an auto-created course or archived course match). Review below.'
                        : `Last activity ${formatRelative(health.latestRun?.finished_at || health.latestRun?.started_at, nowMs)}.`;

    return (
        <div className="space-y-4">
            <Card
                title="Google Sheets & Form Sync Health"
                subtitle="Live telemetry from Google Apps Script (Form submissions, hourly catch-up, CRM Mirror)"
                icon={Activity}
                tone="brand"
                divided
                action={
                    <Button size="sm" variant="secondary" onClick={() => void refetch()} disabled={isFetching}>
                        <RefreshCw size={13} className={isFetching ? 'animate-spin' : ''} />
                        Refresh
                    </Button>
                }
            >
                <div className="space-y-4">
                    {/* Overall status banner */}
                    <div className={`${health.state === 'empty' ? calloutCls.info : summaryTone} p-3.5 flex items-start gap-3`}>
                        {health.state === 'empty' ? (
                            <Clock size={18} className="text-status-invited shrink-0 mt-0.5" />
                        ) : (
                            summaryIcon
                        )}
                        <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-primary">{summaryTitle}</p>
                            <p className="text-xs text-muted mt-0.5">{summaryDesc}</p>
                        </div>
                    </div>

                    {/* Auto-created courses callout */}
                    {health.recentCreatedCourses.length > 0 && (
                        <div className={`${calloutCls.warning} p-3.5 flex items-start gap-2.5 text-xs`}>
                            <Sparkles size={15} className="text-status-requested shrink-0 mt-0.5" />
                            <div className="min-w-0">
                                <p className="font-semibold text-primary">
                                    New course{health.recentCreatedCourses.length === 1 ? '' : 's'} auto-created from Google Form headers (last 24h)
                                </p>
                                <p className="text-muted mt-0.5">
                                    Check whether a Google Form question title was edited:{' '}
                                    <strong className="text-primary">{health.recentCreatedCourses.join(', ')}</strong>
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Per-job latest cards */}
                    <div className="grid gap-3 md:grid-cols-3">
                        {CORE_JOBS.map(({ job, subtitle }) => {
                            const latest = latestByJob.get(job);
                            return (
                                <div key={job} className={`${panelCls} p-3.5 flex flex-col gap-2`}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-xs font-semibold text-primary truncate">{SYNC_JOB_LABELS[job]}</p>
                                            <p className="text-[11px] text-muted mt-0.5">{subtitle}</p>
                                        </div>
                                        {latest ? statusBadge(latest.status) : <Badge tone="neutral" shape="pill">No runs</Badge>}
                                    </div>
                                    <div className="mt-auto pt-1 flex items-center justify-between text-xs text-muted border-t border-border-subtle">
                                        <span>{latest ? formatRelative(latest.finished_at || latest.started_at, nowMs) : 'Never logged'}</span>
                                        {latest && (
                                            <span className="tabular-nums font-medium text-primary">
                                                {latest.processed_count} processed
                                                {latest.skipped_count > 0 ? ` · ${latest.skipped_count} skipped` : ''}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </Card>

            {/* Recent Runs History Table */}
            <Card
                title="Recent sync runs"
                subtitle={runs.length > 0 ? `Showing last ${runs.length} recorded run${runs.length === 1 ? '' : 's'} (auto-pruned after 60 days)` : undefined}
                icon={Clock}
                divided
                flush={runs.length > 0}
            >
                {runs.length === 0 ? (
                    <EmptyState
                        bare
                        icon={<Clock size={20} />}
                        title="No sync runs yet"
                        description="Once Google Apps Script v2.6+ runs a Form submission or CRM Mirror refresh, every execution will appear here."
                    />
                ) : (
                    <div className="overflow-x-auto">
                        <table className={tableCls}>
                            <thead className={theadCls}>
                                <tr>
                                    <th className={thCls}>Job</th>
                                    <th className={thCls}>Status</th>
                                    <th className={thCls}>Rows</th>
                                    <th className={`${thCls} hidden md:table-cell`}>New courses</th>
                                    <th className={`${thCls} hidden lg:table-cell`}>Notes / Error</th>
                                    <th className={`${thCls} text-right`}>When</th>
                                </tr>
                            </thead>
                            <tbody className={tbodyCls}>
                                {runs.map(run => (
                                    <tr key={run.id} className={trCls}>
                                        <td className={`${tdCls} font-medium text-primary text-xs whitespace-nowrap`}>
                                            {SYNC_JOB_LABELS[run.job_name] ?? run.job_name}
                                        </td>
                                        <td className={tdCls}>{statusBadge(run.status)}</td>
                                        <td className={`${tdCls} text-xs tabular-nums text-primary whitespace-nowrap`}>
                                            {run.processed_count}
                                            {run.skipped_count > 0 && (
                                                <span className="text-muted"> ({run.skipped_count} skipped)</span>
                                            )}
                                        </td>
                                        <td className={`${tdCls} text-xs hidden md:table-cell`}>
                                            {run.created_courses && run.created_courses.length > 0 ? (
                                                <span className="text-status-requested font-medium">{run.created_courses.join(', ')}</span>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                        <td className={`${tdCls} text-xs hidden lg:table-cell max-w-xs`}>
                                            {run.error_message ? (
                                                <span className="text-status-rejected line-clamp-2" title={run.error_message}>
                                                    {run.error_message}
                                                </span>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                        <td className={`${tdCls} text-xs text-muted text-right whitespace-nowrap`} title={run.started_at}>
                                            {formatRelative(run.finished_at || run.started_at, nowMs)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>
        </div>
    );
}

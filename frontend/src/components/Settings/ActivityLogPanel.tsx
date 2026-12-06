import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
    Archive,
    ChevronDown,
    ChevronRight,
    Database,
    Download,
    ExternalLink,
    GitMerge,
    History,
    MailX,
    RefreshCw,
    ShieldAlert,
    Trash2,
    UserCog,
    X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useDebounce } from '../../hooks/useDebounce';
import { downloadXlsx, styledTable } from '../../lib/excelExport';
import { toast } from '../../lib/toast';
import type { NavigateFn } from '../../lib/navigation';
import Card from '../ui/Card';
import Badge from '../ui/Badge';
import { Button } from '../ui/Button';
import SearchInput from '../ui/SearchInput';
import { EmptyState, SkeletonRows } from '../ui/States';
import { tableCls, theadCls, thCls, tbodyCls, tdCls } from '../ui/styles';

export interface AuditLogEntry {
    id: string;
    created_at: string;
    actor_id: string | null;
    actor_email: string | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    summary: string;
    details: Record<string, unknown> | null;
}

export interface ActivityLogPanelProps {
    onOpenStudentDetail?: (studentId: string) => void;
    onNavigate?: NavigateFn;
}

const PAGE_SIZE = 40;

const ACTION_FILTERS = [
    { value: 'all', label: 'All events' },
    { value: 'student.merge', label: 'Student merges' },
    { value: 'student.delete', label: 'Student deletions' },
    { value: 'user.role_changed', label: 'Role changes' },
    { value: 'email.opted_out', label: 'Unsubscribes' },
    { value: 'email.opted_in', label: 'Re-subscribes' },
    { value: 'course.archived', label: 'Courses archived' },
    { value: 'course.unarchived', label: 'Courses restored' },
    { value: 'course.deleted', label: 'Courses deleted' },
] as const;

function actionMeta(action: string): { label: string; tone: 'neutral' | 'info' | 'warning' | 'danger' | 'success'; icon: React.JSX.Element } {
    switch (action) {
        case 'student.merge':
            return { label: 'Merged', tone: 'info', icon: <GitMerge size={12} /> };
        case 'student.delete':
            return { label: 'Student deleted', tone: 'danger', icon: <Trash2 size={12} /> };
        case 'user.role_changed':
            return { label: 'Role changed', tone: 'warning', icon: <UserCog size={12} /> };
        case 'email.opted_out':
            return { label: 'Unsubscribed', tone: 'warning', icon: <MailX size={12} /> };
        case 'email.opted_in':
            return { label: 'Re-subscribed', tone: 'success', icon: <MailX size={12} /> };
        case 'course.archived':
            return { label: 'Course archived', tone: 'neutral', icon: <Archive size={12} /> };
        case 'course.unarchived':
            return { label: 'Course restored', tone: 'success', icon: <Archive size={12} /> };
        case 'course.deleted':
            return { label: 'Course deleted', tone: 'danger', icon: <Trash2 size={12} /> };
        default:
            return { label: action, tone: 'neutral', icon: <ShieldAlert size={12} /> };
    }
}

function isMissingTable(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    return code === 'PGRST205' || code === '42P01';
}

const TIMESTAMP_FMT = new Intl.DateTimeFormat('en-IE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
});

function formatTimestamp(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return TIMESTAMP_FMT.format(d);
}

function hasAnyDetails(details: Record<string, unknown> | null): boolean {
    if (!details || typeof details !== 'object') return false;
    for (const _ in details) return true;
    return false;
}

function humanizeDetailKey(key: string): string {
    return key
        .replace(/_/g, ' ')
        .replace(/\b\w/g, ch => ch.toUpperCase());
}

function formatDetailValue(val: unknown): string {
    if (val === null || val === undefined) return '—';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    if (typeof val === 'string' || typeof val === 'number') return String(val);
    if (Array.isArray(val)) {
        if (val.length === 0) return 'None';
        if (val.every(item => typeof item === 'string' || typeof item === 'number')) {
            return val.join(', ');
        }
        return JSON.stringify(val);
    }
    try {
        return JSON.stringify(val);
    } catch {
        return String(val);
    }
}

function formatDetailsPairs(details: Record<string, unknown> | null): Array<{ label: string; value: string }> {
    if (!details || typeof details !== 'object') return [];
    const pairs: Array<{ label: string; value: string }> = [];
    const skipped = new Set<string>();

    if ('old_role' in details && 'new_role' in details) {
        pairs.push({
            label: 'Role change',
            value: `${formatDetailValue(details.old_role)} → ${formatDetailValue(details.new_role)}`,
        });
        skipped.add('old_role');
        skipped.add('new_role');
    }

    for (const [k, v] of Object.entries(details)) {
        if (skipped.has(k) || v === null || v === undefined || v === '') continue;
        pairs.push({ label: humanizeDetailKey(k), value: formatDetailValue(v) });
    }
    return pairs;
}

async function fetchAuditLog(
    actionFilter: string,
    actorFilter: string,
    dateFrom: string,
    dateTo: string,
    search: string,
    limit: number,
): Promise<{ rows: AuditLogEntry[]; available: boolean; hasMore: boolean }> {
    let query = supabase
        .from('audit_log')
        .select('id, created_at, actor_id, actor_email, action, entity_type, entity_id, summary, details')
        .order('created_at', { ascending: false })
        .limit(limit + 1);

    if (actionFilter !== 'all') {
        query = query.eq('action', actionFilter);
    }
    if (actorFilter !== 'all') {
        query = query.eq('actor_email', actorFilter);
    }
    if (dateFrom) {
        query = query.gte('created_at', `${dateFrom}T00:00:00`);
    }
    if (dateTo) {
        query = query.lte('created_at', `${dateTo}T23:59:59.999`);
    }
    const cleanSearch = search.trim();
    if (cleanSearch) {
        const escaped = cleanSearch.replace(/[\\%_]/g, '\\$&').replace(/[,()]/g, ' ');
        query = query.or(`summary.ilike.%${escaped}%,actor_email.ilike.%${escaped}%,action.ilike.%${escaped}%`);
    }

    const { data, error } = await query;
    if (error) {
        if (isMissingTable(error)) return { rows: [], available: false, hasMore: false };
        throw error;
    }
    const list = (data || []) as AuditLogEntry[];
    return {
        rows: list.slice(0, limit),
        available: true,
        hasMore: list.length > limit,
    };
}

export default function ActivityLogPanel({ onOpenStudentDetail, onNavigate }: ActivityLogPanelProps) {
    const [actionFilter, setActionFilter] = useState<string>('all');
    const [actorFilter, setActorFilter] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 250);
    const [limit, setLimit] = useState(PAGE_SIZE);
    const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
    const [exporting, setExporting] = useState(false);
    const [knownActors, setKnownActors] = useState<string[]>([]);

    const { data, isLoading, isFetching, error, refetch } = useQuery({
        queryKey: ['audit_log', actionFilter, actorFilter, dateFrom, dateTo, debouncedSearch, limit],
        queryFn: () => fetchAuditLog(actionFilter, actorFilter, dateFrom, dateTo, debouncedSearch, limit),
        staleTime: 30_000,
    });

    const loadedActors = (data?.rows ?? [])
        .map(r => r.actor_email?.trim())
        .filter((e): e is string => Boolean(e));
    const missingFromKnown = loadedActors.some(e => !knownActors.includes(e));
    if (missingFromKnown) {
        setKnownActors(prev => [...new Set([...prev, ...loadedActors])].sort((a, b) => a.localeCompare(b)));
    }
    const actors = actorFilter !== 'all' && !knownActors.includes(actorFilter)
        ? [...knownActors, actorFilter].sort((a, b) => a.localeCompare(b))
        : knownActors;

    if (data && !data.available) {
        return (
            <Card className="p-6">
                <EmptyState
                    icon={<Database size={24} />}
                    title="Activity log not enabled yet"
                    description="Run migration 100 (supabase/100_audit_log_and_course_archive.sql) to start recording deletions, merges, role changes, and course archives."
                />
            </Card>
        );
    }

    const rows = data?.rows ?? [];
    const hasFilters = Boolean(search.trim() || actionFilter !== 'all' || actorFilter !== 'all' || dateFrom || dateTo);

    const toggleExpand = (id: string) => {
        setExpandedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const clearFilters = () => {
        setSearch('');
        setActionFilter('all');
        setActorFilter('all');
        setDateFrom('');
        setDateTo('');
        setLimit(PAGE_SIZE);
    };

    const handleExport = async () => {
        if (!rows.length || exporting) return;
        setExporting(true);
        try {
            const sheet = styledTable(
                'Activity Log',
                ['When', 'Event', 'Action', 'Entity Type', 'Entity ID', 'Summary', 'By', 'Details'],
                rows.map(entry => [
                    formatTimestamp(entry.created_at),
                    actionMeta(entry.action).label,
                    entry.action,
                    entry.entity_type,
                    entry.entity_id ?? '',
                    entry.summary,
                    entry.actor_email || 'System',
                    entry.details ? JSON.stringify(entry.details) : '',
                ]),
                { filter: true },
            );
            const today = new Date().toISOString().slice(0, 10);
            await downloadXlsx([sheet], `activity-log-${today}.xlsx`);
            toast.success(`Exported ${rows.length} audit ${rows.length === 1 ? 'event' : 'events'}`);
        } catch {
            toast.error('Could not export activity log');
        } finally {
            setExporting(false);
        }
    };

    const selectCls = 'h-9 text-xs sm:text-sm bg-surface border border-border-subtle rounded-xl pl-3 pr-7 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-400';

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <SearchInput
                    wrapperClassName="w-full sm:w-56"
                    placeholder="Search summary or admin…"
                    value={search}
                    onChange={v => { setSearch(v); setLimit(PAGE_SIZE); }}
                    aria-label="Search activity log"
                />
                <select
                    aria-label="Filter by event type"
                    value={actionFilter}
                    onChange={e => { setActionFilter(e.target.value); setLimit(PAGE_SIZE); }}
                    className={selectCls}
                >
                    {ACTION_FILTERS.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                </select>
                {actors.length > 0 && (
                    <select
                        aria-label="Filter by admin"
                        value={actorFilter}
                        onChange={e => { setActorFilter(e.target.value); setLimit(PAGE_SIZE); }}
                        className={selectCls}
                    >
                        <option value="all">All admins</option>
                        {actors.map(email => (
                            <option key={email} value={email}>By: {email}</option>
                        ))}
                    </select>
                )}
                <div className="flex items-center gap-1.5">
                    <input
                        type="date"
                        aria-label="From date"
                        value={dateFrom}
                        max={dateTo || undefined}
                        onChange={e => { setDateFrom(e.target.value); setLimit(PAGE_SIZE); }}
                        className="h-9 text-xs bg-surface border border-border-subtle rounded-xl px-2.5 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-400"
                    />
                    <span className="text-xs text-muted">–</span>
                    <input
                        type="date"
                        aria-label="To date"
                        value={dateTo}
                        min={dateFrom || undefined}
                        onChange={e => { setDateTo(e.target.value); setLimit(PAGE_SIZE); }}
                        className="h-9 text-xs bg-surface border border-border-subtle rounded-xl px-2.5 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-400"
                    />
                </div>
                {hasFilters && (
                    <Button variant="ghost" size="sm" onClick={clearFilters}>
                        <X size={13} /> Clear
                    </Button>
                )}
                <div className="flex items-center gap-1.5 sm:ml-auto">
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleExport()}
                        disabled={rows.length === 0 || exporting}
                        loading={exporting}
                    >
                        {!exporting && <Download size={14} />}
                        Export Excel
                    </Button>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void refetch()}
                        disabled={isFetching}
                    >
                        <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
                        Refresh
                    </Button>
                </div>
            </div>

            {error ? (
                <Card className="p-5 text-sm text-status-rejected">
                    Could not load activity log. Please try again.
                </Card>
            ) : isLoading ? (
                <Card className="p-4">
                    <SkeletonRows rows={5} />
                </Card>
            ) : rows.length === 0 ? (
                <Card className="p-6">
                    <EmptyState
                        icon={<History size={24} />}
                        title="No activity recorded yet"
                        description={hasFilters
                            ? 'No audit events match your current filters.'
                            : 'Critical admin changes (merges, deletions, role updates, unsubscribes, course archives) will appear here.'}
                    />
                </Card>
            ) : (
                <Card className="overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className={tableCls}>
                            <thead className={theadCls}>
                                <tr>
                                    <th className={`${thCls} w-8`} aria-label="Details" />
                                    <th className={thCls}>When</th>
                                    <th className={thCls}>Event</th>
                                    <th className={thCls}>Summary</th>
                                    <th className={thCls}>By</th>
                                </tr>
                            </thead>
                            <tbody className={tbodyCls}>
                                {rows.map(entry => {
                                    const meta = actionMeta(entry.action);
                                    const expanded = expandedIds.has(entry.id);
                                    const hasDetails = hasAnyDetails(entry.details) || Boolean(entry.entity_id);
                                    const detailPairs = expanded ? formatDetailsPairs(entry.details) : [];
                                    const canOpenStudent = Boolean(
                                        entry.entity_id
                                        && entry.entity_type === 'student'
                                        && entry.action !== 'student.delete'
                                        && onOpenStudentDetail,
                                    );
                                    const canOpenCourse = Boolean(
                                        entry.entity_id
                                        && entry.entity_type === 'course'
                                        && entry.action !== 'course.deleted'
                                        && onNavigate,
                                    );
                                    return (
                                        <Fragment key={entry.id}>
                                            <tr className="cv-auto-row hover:bg-surface-elevated/40 transition-colors">
                                                <td className={`${tdCls} w-8 pr-0!`}>
                                                    {hasDetails && (
                                                        <button
                                                            type="button"
                                                            aria-expanded={expanded}
                                                            aria-label={expanded ? 'Hide event details' : 'Show event details'}
                                                            onClick={() => toggleExpand(entry.id)}
                                                            className="p-1 rounded-md text-muted hover:text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                                                        >
                                                            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                                        </button>
                                                    )}
                                                </td>
                                                <td className={`${tdCls} whitespace-nowrap text-xs text-muted tabular-nums`}>
                                                    {formatTimestamp(entry.created_at)}
                                                </td>
                                                <td className={`${tdCls} whitespace-nowrap`}>
                                                    <Badge tone={meta.tone} shape="pill" className="inline-flex items-center gap-1">
                                                        {meta.icon}
                                                        {meta.label}
                                                    </Badge>
                                                </td>
                                                <td className={`${tdCls} text-sm text-primary max-w-md`}>
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span>{entry.summary}</span>
                                                        {canOpenStudent && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onOpenStudentDetail?.(entry.entity_id!)}
                                                                className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:underline cursor-pointer"
                                                            >
                                                                View student <ExternalLink size={11} />
                                                            </button>
                                                        )}
                                                        {canOpenCourse && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onNavigate?.('enrollments', { courseId: entry.entity_id! })}
                                                                className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:underline cursor-pointer"
                                                            >
                                                                Open course <ExternalLink size={11} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className={`${tdCls} whitespace-nowrap text-xs text-muted`}>
                                                    {entry.actor_email || 'System'}
                                                </td>
                                            </tr>
                                            {expanded && hasDetails && (
                                                <tr className="bg-surface-elevated/35">
                                                    <td colSpan={5} className="px-4 py-3 text-xs">
                                                        <div className="pl-6 space-y-2">
                                                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
                                                                <span>
                                                                    Entity: <strong className="text-primary font-medium">{entry.entity_type}</strong>
                                                                </span>
                                                                {entry.entity_id && (
                                                                    <span>
                                                                        ID: <code className="font-mono text-primary">{entry.entity_id}</code>
                                                                    </span>
                                                                )}
                                                                <span>
                                                                    Action: <code className="font-mono text-primary">{entry.action}</code>
                                                                </span>
                                                            </div>
                                                            {detailPairs.length > 0 && (
                                                                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                                                                    {detailPairs.map(pair => (
                                                                        <div key={pair.label} className="rounded-lg bg-surface border border-border-subtle px-2.5 py-1.5 min-w-0">
                                                                            <dt className="text-[11px] font-medium text-muted">{pair.label}</dt>
                                                                            <dd className="text-xs text-primary break-words mt-0.5">{pair.value}</dd>
                                                                        </div>
                                                                    ))}
                                                                </dl>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {data?.hasMore && (
                        <div className="p-3 border-t border-border-subtle flex justify-center">
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setLimit(prev => prev + PAGE_SIZE)}
                                disabled={isFetching}
                            >
                                Load more events
                            </Button>
                        </div>
                    )}
                </Card>
            )}
        </div>
    );
}

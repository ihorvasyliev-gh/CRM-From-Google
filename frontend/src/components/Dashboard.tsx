import { memo, useCallback, useMemo, useState, useEffect, useRef, useDeferredValue, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UserPlus, BookOpen, KanbanSquare, Clock, RefreshCw, ArrowRight, AlertCircle, AlertTriangle, type LucideIcon } from 'lucide-react';
import { fetchDashboardStats, type DashboardStats } from '../lib/queries';
import { evaluateSyncHealth, fetchRecentSyncRuns, SYNC_RUNS_QUERY_KEY } from '../lib/syncHealth';
import { useEnrollmentList, type EnrollmentRow } from '../hooks/useEnrollments';
import { ENROLLMENTS_KEY, syncCachedEnrollments } from '../lib/enrollmentCache';
import DashboardKPIs, { type KpiHint, type KpiKey } from './Dashboard/DashboardKPIs';
import PublicLinksCard from './Dashboard/PublicLinksCard';
import ExpiredInvitesCard from './Dashboard/ExpiredInvitesCard';
import UpcomingCohortsCard from './Dashboard/UpcomingCohortsCard';
import DashboardActivityFeed, { type ActivityFilter } from './Dashboard/DashboardActivityFeed';
import StatusBreakdownCard from './Dashboard/StatusBreakdownCard';
import SendRemindersBanner from './Dashboard/SendRemindersBanner';
import TodoSummaryCard from './Dashboard/TodoSummaryCard';
import { TODOS_KEY, useAdminTodos } from '../hooks/useTodos';
import { sendReminderEmail } from '../hooks/useInviteFlow';
import { useCourseSessions } from '../hooks/useCourseSessions';
import { courseDateKey } from '../lib/courseSessions';
import { SENT_REMINDER_QUERY_KEYS, setReminderSentStatus, useSentReminders } from '../lib/reminders';
import { todayISO } from '../lib/dateUtils';
import { toast } from '../lib/toast';
import {
    calculateExpiredInvites,
    countNewRequests,
    countRecentlyCompleted,
    daysBetween,
    dueReminders,
    groupUpcomingCohorts,
    hydrateActivityGroups,
    indexActivityGroups,
    localDateKey,
    type ReminderItem,
    type UpcomingCohortItem,
} from './Dashboard/dashboardUtils';
import { useIsMobile } from '../hooks/useScreenSize';
import type { NavigateFn } from '../lib/navigation';

export interface DashboardProps {
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
    pendingApprovalsCount?: number;
    onOpenApprovals?: () => void;
    /** Opens the global "Add Student" modal (falls back to navigating to Students). */
    onAddStudent?: () => void;
    /** Opens the global "New Enrollment" modal (falls back to navigating to Enrollments). */
    onAddEnrollment?: () => void;
    /** Opens the global Quick To-Do modal (optionally pre-linked to a course/date). */
    onQuickTodo?: (seed?: { courseId?: string; courseDate?: string }) => void;
}

const VALID_FILTERS: ActivityFilter[] = ['all', 'requested', 'invited', 'confirmed', 'completed'];
const ACTIVITY_PAGE_SIZE = 20;
const NO_STATS: DashboardStats = { students: 0, courses: 0, enrollments: 0, byStatus: null };
const NO_ENROLLMENTS: EnrollmentRow[] = [];

function greeting(hour: number): string {
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
}

function updatedLabel(updatedAt: number, now: number): string {
    if (!updatedAt) return '';
    const mins = Math.floor((now - updatedAt) / 60_000);
    if (mins < 1) return 'Updated just now';
    if (mins < 60) return `Updated ${mins}m ago`;
    return `Updated ${Math.floor(mins / 60)}h ago`;
}

/**
 * The greeting, today's date and "Updated x ago": the parts that follow the clock. The 30-second
 * tick re-renders just this, not every card and the activity feed of the page.
 */
function DashboardHeading({ updatedAt, refreshing, children }: { updatedAt: number; refreshing: boolean; children: ReactNode }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(id);
    }, []);
    const today = new Date(now);
    return (
        <div className="min-w-0">
            <h2 className="text-2xl sm:text-[28px] font-bold text-primary tracking-tight leading-tight">{greeting(today.getHours())}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                <span className="min-w-0">{today.toLocaleDateString('en-IE', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
                {updatedAt > 0 && (
                    <>
                        <span className="w-1 h-1 rounded-full bg-border-strong" aria-hidden />
                        <span>{refreshing ? 'Refreshing…' : updatedLabel(updatedAt, now)}</span>
                    </>
                )}
                {children}
            </div>
        </div>
    );
}

interface QuickAction {
    key: string;
    label: string;
    icon: LucideIcon;
    onClick: () => void;
    primary?: boolean;
}

function QuickActionButton({ action, compact = false }: { action: QuickAction; compact?: boolean }) {
    const Icon = action.icon;
    return (
        <button
            type="button"
            onClick={action.onClick}
            className={`flex items-center justify-center shrink-0 rounded-xl font-semibold transition-all active:scale-95 cursor-pointer ${
                compact ? 'flex-col gap-1.5 h-15 px-1 text-[11px] leading-none' : 'gap-1.5 h-9 px-3.5 text-xs'
            } ${
                action.primary
                    ? 'bg-brand-500 hover:bg-brand-600 text-white shadow-glow-sm'
                    : 'bg-surface hover:bg-surface-elevated text-primary border border-border-subtle hover:border-border-strong shadow-card'
            }`}
        >
            <Icon size={compact ? 17 : 14} className={action.primary ? '' : 'text-brand-500'} />
            <span>{action.label}</span>
        </button>
    );
}

/**
 * Owns activity feed filter, search, and pagination state so typing or clicking "Show more"
 * never re-renders the surrounding Dashboard KPIs/cohorts/cards or re-sorts all enrollments.
 */
const DashboardActivitySection = memo(function DashboardActivitySection({
    allEnrollments,
    filterCounts,
    onNavigate,
    onOpenStudentDetail,
    loading,
}: {
    allEnrollments: EnrollmentRow[];
    filterCounts: Record<ActivityFilter, number>;
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
    loading: boolean;
}) {
    const [activityFilter, setActivityFilter] = useState<ActivityFilter>(() => {
        try {
            const stored = localStorage.getItem('dashboardActivityFilter') as ActivityFilter;
            return stored && VALID_FILTERS.includes(stored) ? stored : 'all';
        } catch {
            return 'all';
        }
    });
    const [activitySearch, setActivitySearch] = useState('');
    const deferredSearch = useDeferredValue(activitySearch);
    const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE_SIZE);

    useEffect(() => {
        try {
            localStorage.setItem('dashboardActivityFilter', activityFilter);
        } catch {
            // ignore storage errors
        }
    }, [activityFilter]);

    const handleFilterChange = useCallback((next: ActivityFilter) => {
        setActivityFilter(next);
        setActivityLimit(ACTIVITY_PAGE_SIZE);
    }, []);

    const handleSearchChange = useCallback((next: string) => {
        setActivitySearch(next);
        setActivityLimit(ACTIVITY_PAGE_SIZE);
    }, []);

    const indexed = useMemo(
        () => indexActivityGroups(allEnrollments, { filter: activityFilter, search: deferredSearch }),
        [allEnrollments, activityFilter, deferredSearch],
    );

    const { groups: groupedActivity, total: totalActivityGroups } = useMemo(
        () => hydrateActivityGroups(indexed, activityLimit),
        [indexed, activityLimit],
    );

    const handleShowMore = useCallback(() => {
        setActivityLimit(l => l + ACTIVITY_PAGE_SIZE);
    }, []);

    return (
        <DashboardActivityFeed
            groupedActivity={groupedActivity}
            activityFilter={activityFilter}
            setActivityFilter={handleFilterChange}
            filterCounts={filterCounts}
            onNavigate={onNavigate}
            onOpenStudentDetail={onOpenStudentDetail}
            loading={loading}
            search={activitySearch}
            onSearchChange={handleSearchChange}
            totalGroups={totalActivityGroups}
            onShowMore={handleShowMore}
        />
    );
});

export default function Dashboard({
    onNavigate,
    onOpenStudentDetail,
    pendingApprovalsCount,
    onOpenApprovals,
    onAddStudent,
    onAddEnrollment,
    onQuickTodo,
}: DashboardProps) {
    const isMobile = useIsMobile();
    const queryClient = useQueryClient();

    const handleAddStudent = () => (onAddStudent ? onAddStudent() : onNavigate?.('students'));
    const handleAddEnrollment = () => (onAddEnrollment ? onAddEnrollment() : onNavigate?.('enrollments'));

    // Stats counts — kept fresh by realtime sync (inherits 5-minute default staleTime)
    const {
        data: stats = NO_STATS,
        isLoading: statsLoading,
        isFetching: statsFetching,
    } = useQuery({
        queryKey: ['dashboard_stats'],
        queryFn: () => fetchDashboardStats(queryClient),
    });

    // Reuse the global ['enrollments'] cache, kept live by realtime sync (so the default
    // staleTime). The dashboard stays mounted between visits and checks its data on every return:
    // with 30s, each return after half a minute downloaded every enrollment again. On a first load
    // the current enrollments arrive first, which is all the cards below need.
    const {
        data: allEnrollments = NO_ENROLLMENTS,
        isLoading: enrollmentsLoading,
        isFetching: enrollmentsFetching,
        dataUpdatedAt,
        complete,
    } = useEnrollmentList();

    // The numbers come from the counts query, so they don't wait for the enrollments
    const countsLoading = statsLoading || (enrollmentsLoading && !stats.byStatus);
    const loading = statsLoading || enrollmentsLoading;
    const refreshing = !loading && (statsFetching || enrollmentsFetching);

    const [syncNowMs, setSyncNowMs] = useState(() => Date.now());
    const { data: syncRunsData, dataUpdatedAt: syncRunsUpdatedAt } = useQuery({
        queryKey: SYNC_RUNS_QUERY_KEY,
        queryFn: () => fetchRecentSyncRuns(),
    });
    useEffect(() => {
        if (syncRunsUpdatedAt) setSyncNowMs(syncRunsUpdatedAt);
    }, [syncRunsUpdatedAt]);

    const syncHealth = useMemo(
        () => (syncRunsData?.available ? evaluateSyncHealth(syncRunsData.runs, syncNowMs) : null),
        [syncRunsData, syncNowMs],
    );

    const handleRefresh = () => {
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        queryClient.invalidateQueries({ queryKey: ['enrollments'] });
        queryClient.invalidateQueries({ queryKey: SENT_REMINDER_QUERY_KEYS.week });
        queryClient.invalidateQueries({ queryKey: SENT_REMINDER_QUERY_KEYS.dayBefore });
        queryClient.invalidateQueries({ queryKey: TODOS_KEY });
        queryClient.invalidateQueries({ queryKey: SYNC_RUNS_QUERY_KEY });
    };

    // From the loaded list once it is whole (it shows this tab's changes at once), else the counts
    const statusCounts = useMemo(() => {
        if (!complete && stats.byStatus) return stats.byStatus;
        const counts: Record<string, number> = {};
        for (const e of allEnrollments) {
            counts[e.status] = (counts[e.status] || 0) + 1;
        }
        return counts;
    }, [allEnrollments, complete, stats.byStatus]);

    // The loaded list holding fewer enrollments than the database counts (rows it missed, in a
    // tab left open): checked against the database once per gap, and reloaded if really short,
    // so the numbers above don't quietly drop by hundreds
    const checkedGapRef = useRef('');
    useEffect(() => {
        if (!complete || enrollmentsFetching || statsFetching || !stats.enrollments) return;
        if (allEnrollments.length >= stats.enrollments) return;
        const gap = `${allEnrollments.length}/${stats.enrollments}`;
        if (checkedGapRef.current === gap) return;
        checkedGapRef.current = gap;
        void syncCachedEnrollments(queryClient).then(synced => {
            if (!synced) queryClient.invalidateQueries({ queryKey: ENROLLMENTS_KEY, exact: true });
        });
    }, [complete, enrollmentsFetching, statsFetching, stats.enrollments, allEnrollments.length, queryClient]);

    const expiredInvites = useMemo(() => calculateExpiredInvites(allEnrollments), [allEnrollments]);
    const upcomingCohorts = useMemo(() => groupUpcomingCohorts(allEnrollments, todayISO(), undefined, 30), [allEnrollments]);
    const newRequests = useMemo(() => countNewRequests(allEnrollments), [allEnrollments]);
    const recentlyCompleted = useMemo(() => countRecentlyCompleted(allEnrollments), [allEnrollments]);
    const sessions = useCourseSessions();
    const { data: todosData } = useAdminTodos();
    const openTodosByCohort = useMemo(() => {
        const map = new Map<string, number>();
        for (const todo of todosData?.rows ?? []) {
            if (todo.status === 'done' || !todo.course_id || !todo.course_date) continue;
            const key = courseDateKey(todo.course_id, todo.course_date);
            map.set(key, (map.get(key) ?? 0) + 1);
        }
        return map;
    }, [todosData?.rows]);

    // Course dates whose attendance reminders were marked as sent ("I've sent it"): the
    // 7-day one and the day-before one are kept (and fail, if a migration is missing) apart.
    const { weekSet: sentReminderSet, dayBeforeSet: sentDayBeforeSet } = useSentReminders();
    const reminders = useMemo(
        () => dueReminders(allEnrollments, sentReminderSet, 7, todayISO(), sentDayBeforeSet),
        [allEnrollments, sentReminderSet, sentDayBeforeSet],
    );

    const sendReminder = (item: UpcomingCohortItem) => {
        const people = allEnrollments.filter(e =>
            e.status === 'confirmed' && e.course_id === item.courseId && e.confirmed_date?.split('T')[0] === item.date);
        void sendReminderEmail(people, (message, type, opts) => toast[type](message, opts));
    };

    const markReminderSent = async (item: ReminderItem) => {
        const res = await setReminderSentStatus(queryClient, item.courseId, item.date, item.dayBefore, true);
        if (!res.ok) {
            toast.error(`Could not save "sent". Is migration ${res.migration} applied?`);
            return;
        }
        toast.success(`Marked ${item.courseName} reminder as sent`, {
            duration: 8000,
            action: {
                label: 'Undo',
                kind: 'undo',
                onClick: () => {
                    void setReminderSentStatus(queryClient, item.courseId, item.date, item.dayBefore, false).then(r => {
                        if (r.ok) toast.info('Reminder restored to pending');
                        else toast.error('Could not undo reminder status');
                    });
                },
            },
        });
    };

    const filterCounts = useMemo((): Record<ActivityFilter, number> => ({
        all: complete ? allEnrollments.length : stats.enrollments,
        requested: statusCounts.requested || 0,
        invited: statusCounts.invited || 0,
        confirmed: statusCounts.confirmed || 0,
        completed: statusCounts.completed || 0,
    }), [allEnrollments.length, complete, stats.enrollments, statusCounts]);

    // Contextual one-liners under each KPI number
    const kpiHints = useMemo(() => {
        const hints: Partial<Record<KpiKey, KpiHint>> = {
            students: { text: `${stats.enrollments.toLocaleString('en-IE')} ${stats.enrollments === 1 ? 'enrollment' : 'enrollments'} in total` },
        };
        if (newRequests > 0) hints.requested = { text: `${newRequests} new in the last 7 days` };
        const overdue = expiredInvites.filter(i => i.isExpired).length;
        if (overdue > 0) hints.invited = { text: `${overdue} past response deadline`, tone: 'alert' };
        const todayKey = localDateKey(new Date());
        const startingSoon = upcomingCohorts
            .filter(c => daysBetween(todayKey, c.date) <= 7)
            .reduce((acc, c) => acc + c.confirmedCount, 0);
        if (startingSoon > 0) hints.confirmed = { text: `${startingSoon} starting within 7 days`, tone: 'positive' };
        if (recentlyCompleted > 0) hints.completed = { text: `${recentlyCompleted} in the last 30 days` };
        return hints;
    }, [stats, newRequests, recentlyCompleted, expiredInvites, upcomingCohorts]);

    const quickActions: QuickAction[] = [
        { key: 'student', label: 'Add student', icon: UserPlus, onClick: handleAddStudent, primary: true },
        { key: 'enroll', label: 'Enroll', icon: Plus, onClick: handleAddEnrollment },
        { key: 'course', label: 'New course', icon: BookOpen, onClick: () => onNavigate?.('courses', { openCreate: true }) },
        { key: 'board', label: 'Open board', icon: KanbanSquare, onClick: () => onNavigate?.('enrollments') },
    ];

    const header = (
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
            <DashboardHeading updatedAt={dataUpdatedAt} refreshing={refreshing}>
                <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={loading || refreshing}
                    aria-label="Refresh dashboard"
                    title="Refresh"
                    className="hit-area p-1 rounded-md text-muted hover:text-brand-500 hover:bg-brand-500/10 disabled:opacity-50 transition-colors cursor-pointer"
                >
                    <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
                </button>
            </DashboardHeading>
            <div className={isMobile ? 'grid grid-cols-4 gap-2' : 'flex items-center flex-wrap gap-2'}>
                {quickActions.map(a => (
                    <QuickActionButton key={a.key} action={a} compact={isMobile} />
                ))}
            </div>
        </div>
    );

    const approvalsBanner: ReactNode = pendingApprovalsCount && pendingApprovalsCount > 0 ? (
        <div className="flex items-center justify-between gap-3 p-3 pl-4 rounded-2xl bg-amber-500/10 border border-amber-500/30">
            <div className="flex items-center gap-3 min-w-0">
                <span className="flex items-center justify-center w-8 h-8 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 shrink-0">
                    <Clock size={16} />
                </span>
                <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-primary">
                        {pendingApprovalsCount} course completion request{pendingApprovalsCount > 1 ? 's' : ''} awaiting approval
                    </p>
                    <p className="text-xs text-muted">Review them to update student outcomes</p>
                </div>
            </div>
            <button
                type="button"
                onClick={onOpenApprovals}
                className="flex items-center gap-1 h-8 px-3 text-xs font-semibold bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition-colors cursor-pointer shrink-0"
            >
                Review <ArrowRight size={13} />
            </button>
        </div>
    ) : null;

    const syncAlertBanner: ReactNode =
        syncHealth && (syncHealth.state === 'error' || syncHealth.state === 'stale') ? (
            <div
                role="alert"
                className={`flex items-center justify-between gap-3 p-3 pl-4 rounded-2xl border ${
                    syncHealth.state === 'error'
                        ? 'bg-red-500/10 border-red-500/30'
                        : 'bg-amber-500/10 border-amber-500/30'
                }`}
            >
                <div className="flex items-center gap-3 min-w-0">
                    <span
                        className={`flex items-center justify-center w-8 h-8 rounded-xl shrink-0 ${
                            syncHealth.state === 'error'
                                ? 'bg-red-500/20 text-status-rejected'
                                : 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
                        }`}
                    >
                        {syncHealth.state === 'error' ? <AlertCircle size={16} /> : <AlertTriangle size={16} />}
                    </span>
                    <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-primary">
                            {syncHealth.state === 'error'
                                ? 'Google Sheets / Form sync reported an error'
                                : `Google Sheets sync has not run for ${syncHealth.staleHours ?? 3}+ hours`}
                        </p>
                        <p className="text-xs text-muted truncate">
                            {syncHealth.state === 'error'
                                ? syncHealth.latestErrorRun?.error_message || 'Check Sync Health for details.'
                                : 'Verify Google Apps Script triggers in the Form spreadsheet.'}
                        </p>
                    </div>
                </div>
                {onNavigate && (
                    <button
                        type="button"
                        onClick={() => onNavigate('settings?tab=data&sub=sync')}
                        className={`flex items-center gap-1 h-8 px-3 text-xs font-semibold text-white rounded-lg transition-colors cursor-pointer shrink-0 ${
                            syncHealth.state === 'error'
                                ? 'bg-red-600 hover:bg-red-700'
                                : 'bg-amber-500 hover:bg-amber-600'
                        }`}
                    >
                        View sync health <ArrowRight size={13} />
                    </button>
                )}
            </div>
        ) : null;

    const kpis = (
        <DashboardKPIs stats={stats} statusCounts={statusCounts} onNavigate={onNavigate} loading={countsLoading} hints={kpiHints} />
    );
    const cohorts = (
        <UpcomingCohortsCard
            cohorts={upcomingCohorts}
            onNavigate={onNavigate}
            sessions={sessions}
            openTodosByCohort={openTodosByCohort}
            onQuickTodo={onQuickTodo ? (c => onQuickTodo(c)) : undefined}
        />
    );
    const expired = (
        <ExpiredInvitesCard items={expiredInvites} onNavigate={onNavigate} onOpenStudentDetail={onOpenStudentDetail} />
    );
    const statusBreakdown = <StatusBreakdownCard statusBreakdown={statusCounts} loading={countsLoading} onNavigate={onNavigate} />;
    const activity = (
        <DashboardActivitySection
            allEnrollments={allEnrollments}
            filterCounts={filterCounts}
            onNavigate={onNavigate}
            onOpenStudentDetail={onOpenStudentDetail}
            loading={loading}
        />
    );

    const todoSummary = <TodoSummaryCard onNavigate={onNavigate} onQuickAdd={onQuickTodo ? () => onQuickTodo() : undefined} />;

    return (
        <div className="w-full space-y-4 sm:space-y-6">
            {header}
            {syncAlertBanner}
            {approvalsBanner}
            {kpis}
            {/* Under the numbers: it appears once the enrollments load, and above them it pushed
                the numbers down just as they could be clicked */}
            <SendRemindersBanner
                items={reminders}
                onSend={sendReminder}
                onMarkSent={markReminderSent}
                onOpenCohort={item => onNavigate?.('enrollments', { courseId: item.courseId, courseDate: item.date })}
            />

            {/* Only one layout is mounted to avoid rendering everything twice. */}
            {isMobile ? (
                <div className="space-y-4">
                    {/* Things to act on first, then the reference cards and the feed */}
                    {todoSummary}
                    {expired}
                    {cohorts}
                    {statusBreakdown}
                    <PublicLinksCard />
                    {activity}
                </div>
            ) : (
                <div className="grid grid-cols-12 gap-6 items-start">
                    <div className="col-span-7 min-[1400px]:col-span-8 space-y-6 min-w-0">
                        {cohorts}
                        {activity}
                    </div>
                    <div className="col-span-5 min-[1400px]:col-span-4 space-y-6 min-w-0">
                        {todoSummary}
                        {expired}
                        <PublicLinksCard />
                        {statusBreakdown}
                    </div>
                </div>
            )}
        </div>
    );
}

import { useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, CheckSquare, Plus } from 'lucide-react';
import { UpcomingCohortItem, daysBetween, localDateKey, untilLabel } from './dashboardUtils';
import DashboardCard from '../ui/Card';
import DayBlock from './DayBlock';
import type { NavigateFn } from '../../lib/navigation';
import { formatDisplayDate } from '../../lib/dateUtils';
import { courseDateKey, sessionShortNote, type CourseSession } from '../../lib/courseSessions';

/** Course days shown before the "Show more" toggle. */
const COLLAPSED_COUNT = 5;

export interface UpcomingCohortsCardProps {
    cohorts?: UpcomingCohortItem[];
    onNavigate?: NavigateFn;
    /** Optional scheduled course sessions keyed by courseDateKey */
    sessions?: ReadonlyMap<string, CourseSession>;
    /** Open To-Do count per courseDateKey */
    openTodosByCohort?: ReadonlyMap<string, number>;
    /** Opens the quick To-Do dialog pre-linked to this cohort */
    onQuickTodo?: (cohort: { courseId: string; courseDate: string }) => void;
    className?: string;
}

/** Places taken: confirmed people, then the ones who may still say yes to their invitation. */
function SeatsBar({ confirmed, pending, max }: { confirmed: number; pending: number; max: number }) {
    const taken = Math.min(confirmed / max, 1) * 100;
    const maybe = Math.min((confirmed + pending) / max, 1) * 100 - taken;
    return (
        <span aria-hidden className="mt-1.5 flex h-1.5 w-full rounded-full overflow-hidden bg-border-subtle">
            <span className={confirmed > max ? 'bg-danger' : 'bg-success'} style={{ width: `${taken}%` }} />
            <span className="bg-info/40" style={{ width: `${maybe}%` }} />
        </span>
    );
}

/** Courses running on the same day share one date, listed one under the other. */
function groupByDate(cohorts: UpcomingCohortItem[]) {
    const groups: { date: string; items: UpcomingCohortItem[] }[] = [];
    for (const c of cohorts) {
        const last = groups[groups.length - 1];
        if (last?.date === c.date) last.items.push(c);
        else groups.push({ date: c.date, items: [c] });
    }
    return groups;
}

export default function UpcomingCohortsCard({
    cohorts = [],
    onNavigate,
    sessions,
    openTodosByCohort,
    onQuickTodo,
    className = '',
}: UpcomingCohortsCardProps) {
    const [showAll, setShowAll] = useState(false);
    const todayKey = localDateKey(new Date());
    const groups = useMemo(() => groupByDate(cohorts), [cohorts]);
    const hiddenCount = Math.max(groups.length - COLLAPSED_COUNT, 0);

    const openBoard = (
        <button
            type="button"
            onClick={() => onNavigate?.('enrollments')}
            className="text-xs font-semibold text-brand-500 hover:text-brand-600 hover:underline cursor-pointer"
        >
            Open Board →
        </button>
    );

    return (
        <DashboardCard
            title="Upcoming Courses"
            subtitle={groups.length > 0 ? `Next ${groups.length} dates` : 'Confirmed and pending course dates'}
            icon={CalendarDays}
            action={openBoard}
            className={className}
        >
            {cohorts.length === 0 ? (
                <div className="flex items-center gap-3 p-4 rounded-xl border border-dashed border-border-strong/70 text-muted">
                    <CalendarDays size={18} className="shrink-0 opacity-60" />
                    <span className="text-xs">No upcoming courses scheduled</span>
                </div>
            ) : (
                <ol className="divide-y divide-border-subtle -my-3">
                    {(showAll ? groups : groups.slice(0, COLLAPSED_COUNT)).map(({ date, items }) => {
                        const soon = daysBetween(todayKey, date) <= 7;
                        return (
                            <li key={date} className="flex items-start gap-3 sm:gap-4 py-3">
                                <DayBlock date={date} soon={soon} />
                                <div className="flex-1 min-w-0 min-h-14 flex flex-col justify-center gap-1">
                                    {items.map(c => {
                                        const key = courseDateKey(c.courseId, c.date);
                                        const session = sessions?.get(key);
                                        const timeNote = sessionShortNote(session);
                                        const location = session?.location;
                                        const todoCount = openTodosByCohort?.get(key) ?? 0;
                                        const max = c.maxCapacity;
                                        const isFull = max != null && c.confirmedCount >= max;
                                        const isOverCap = max != null && c.confirmedCount > max;
                                        return (
                                            <div key={c.courseId} className="group/row flex items-center gap-1 -mx-2 px-2 rounded-xl hover:bg-surface-elevated transition-colors">
                                                <button
                                                    type="button"
                                                    onClick={() => onNavigate?.('enrollments', { courseId: c.courseId, courseDate: c.date })}
                                                    aria-label={`Course: ${c.courseName} on ${formatDisplayDate(c.date)}, ${c.confirmedCount}${max != null ? ` of ${max}` : ''} confirmed${c.pendingCount ? `, ${c.pendingCount} pending` : ''}`}
                                                    className="flex-1 min-w-0 min-h-12 py-1.5 grid sm:grid-cols-[minmax(0,1fr)_10rem] min-[1400px]:grid-cols-[minmax(0,1fr)_12rem] items-center gap-x-5 gap-y-1.5 text-left cursor-pointer"
                                                >
                                                    <span className="min-w-0">
                                                        <span className="flex items-center gap-1.5 min-w-0">
                                                            <span
                                                                className="text-sm font-semibold text-primary truncate group-hover/row:text-brand-600 dark:group-hover/row:text-brand-400 transition-colors"
                                                                title={c.courseName}
                                                            >
                                                                {c.courseName}
                                                            </span>
                                                            {isFull && (
                                                                <span className={`px-1.5 py-px rounded-full text-[10px] font-bold shrink-0 ${
                                                                    isOverCap
                                                                        ? 'bg-danger/15 text-status-rejected'
                                                                        : 'bg-amber-500/15 text-status-requested'
                                                                }`}>
                                                                    Full
                                                                </span>
                                                            )}
                                                        </span>
                                                        <span className="mt-0.5 flex items-center gap-1 text-xs text-muted min-w-0">
                                                            <span className={`shrink-0 ${soon ? 'font-semibold text-brand-600 dark:text-brand-400' : ''}`}>
                                                                {untilLabel(c.date, todayKey)}
                                                            </span>
                                                            {timeNote && <span className="shrink-0">· {timeNote}</span>}
                                                            {location && <span className="truncate" title={location}>· {location}</span>}
                                                        </span>
                                                    </span>
                                                    <span className="min-w-0 text-xs">
                                                        <span className="flex items-baseline justify-between gap-2 whitespace-nowrap">
                                                            {(c.confirmedCount > 0 || !c.pendingCount) && (
                                                                <span className="font-semibold text-status-confirmed">
                                                                    {c.confirmedCount}{max != null ? `/${max}` : ''} confirmed
                                                                </span>
                                                            )}
                                                            {!!c.pendingCount && (
                                                                <span className="font-medium text-status-invited" title="Invited, waiting for an answer">
                                                                    {c.pendingCount} pending
                                                                </span>
                                                            )}
                                                        </span>
                                                        {max != null && max > 0 && <SeatsBar confirmed={c.confirmedCount} pending={c.pendingCount} max={max} />}
                                                    </span>
                                                </button>
                                                {todoCount > 0 && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onNavigate?.('todos')}
                                                        title={`${todoCount} open To-Do item${todoCount === 1 ? '' : 's'} linked to this session`}
                                                        aria-label={`${todoCount} open to-dos for ${c.courseName}`}
                                                        className="hit-area inline-flex items-center gap-0.5 px-1.5 h-6 rounded-md bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20 text-[11px] font-bold tabular-nums transition-colors cursor-pointer shrink-0"
                                                    >
                                                        <CheckSquare size={11} />
                                                        {todoCount}
                                                    </button>
                                                )}
                                                {onQuickTodo && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onQuickTodo({ courseId: c.courseId, courseDate: c.date })}
                                                        title={`Add To-Do for ${c.courseName} (${formatDisplayDate(c.date)})`}
                                                        aria-label={`Add To-Do for ${c.courseName}`}
                                                        className="hit-area p-1.5 rounded-lg text-muted sm:opacity-0 sm:group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-brand-600 hover:bg-brand-500/10 transition-all cursor-pointer shrink-0"
                                                    >
                                                        <Plus size={14} />
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}

            {hiddenCount > 0 && (
                <button
                    type="button"
                    onClick={() => setShowAll(v => !v)}
                    aria-expanded={showAll}
                    className="flex mt-5 -mb-2 w-full items-center justify-center gap-1 h-8 rounded-lg text-xs font-semibold text-muted hover:text-brand-500 hover:bg-brand-500/5 transition-colors cursor-pointer"
                >
                    <ChevronDown size={14} className={`transition-transform ${showAll ? 'rotate-180' : ''}`} />
                    {showAll ? 'Show less' : `Show ${hiddenCount} more`}
                </button>
            )}
        </DashboardCard>
    );
}

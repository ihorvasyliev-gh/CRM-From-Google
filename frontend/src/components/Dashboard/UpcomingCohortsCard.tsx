import { useMemo, useState } from 'react';
import { CalendarDays, Users, Clock, ChevronRight, ChevronDown, MapPin, CheckSquare, Plus } from 'lucide-react';
import { UpcomingCohortItem, daysBetween, localDateKey, untilLabel } from './dashboardUtils';
import DashboardCard from '../ui/Card';
import type { NavigateFn } from '../../lib/navigation';
import { formatDisplayDate, formatLocalDate } from '../../lib/dateUtils';
import { courseDateKey, sessionShortNote, type CourseSession } from '../../lib/courseSessions';

/** Course days shown before the "Show more" toggle (desktop grid only; mobile scrolls horizontally). */
const COLLAPSED_COUNT = 6;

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

function dateParts(dateKey: string) {
    const d = new Date(`${dateKey}T12:00:00`);
    return {
        weekday: formatLocalDate(d, { weekday: 'short' }),
        day: d.getDate(),
        month: formatLocalDate(d, { month: 'short' }),
    };
}

/** Courses running on the same day share one card, stacked one above the other. */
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
                <div className="flex sm:grid sm:grid-cols-2 2xl:grid-cols-3 gap-2.5 overflow-x-auto sm:overflow-visible -mx-4 px-4 sm:mx-0 sm:px-0 pb-1 sm:pb-0 snap-x scrollbar-none">
                    {groups.map(({ date, items }, idx) => {
                        const { weekday, day, month } = dateParts(date);
                        const soon = daysBetween(todayKey, date) <= 7;
                        const single = items.length === 1;
                        return (
                            <div
                                key={date}
                                className={`relative snap-start shrink-0 w-72 sm:w-auto ${!showAll && idx >= COLLAPSED_COUNT ? 'sm:hidden' : 'sm:flex'} flex items-start gap-3 p-2.5 rounded-xl bg-surface-elevated border border-border-subtle hover:border-brand-500/40 hover:shadow-card-hover transition-all duration-200 ${single ? 'active:scale-[0.98]' : ''}`}
                            >
                                <span
                                    className={`flex flex-col items-center justify-center w-12 h-14 rounded-lg shrink-0 ${
                                        soon ? 'bg-brand-500 text-white shadow-glow-sm' : 'bg-brand-500/10 text-brand-600 dark:text-brand-400'
                                    }`}
                                >
                                    <span className="text-[11px] leading-3 font-semibold uppercase">{weekday}</span>
                                    <span className="text-lg leading-5 font-bold tabular-nums">{day}</span>
                                    <span className="text-[11px] leading-3 font-semibold uppercase">{month}</span>
                                </span>
                                {/* The date stays at the top; the courses under it keep their own height */}
                                <span className={`flex-1 min-w-0 self-stretch flex flex-col ${single ? 'justify-center' : 'justify-start'} divide-y divide-border-subtle`}>
                                    {items.map(c => {
                                        const key = courseDateKey(c.courseId, c.date);
                                        const session = sessions?.get(key);
                                        const timeNote = sessionShortNote(session);
                                        const location = session?.location;
                                        const todoCount = openTodosByCohort?.get(key) ?? 0;
                                        const isFull = c.maxCapacity != null && c.confirmedCount >= c.maxCapacity;
                                        const isOverCap = c.maxCapacity != null && c.confirmedCount > c.maxCapacity;
                                        return (
                                            <div key={c.courseId} className={`group/row flex items-center gap-1.5 ${single ? '' : 'py-1.5 first:pt-0 last:pb-0'}`}>
                                                <button
                                                    type="button"
                                                    onClick={() => onNavigate?.('enrollments', { courseId: c.courseId, courseDate: c.date })}
                                                    aria-label={`Course: ${c.courseName} on ${formatDisplayDate(c.date)}, ${c.confirmedCount}${c.maxCapacity != null ? ` of ${c.maxCapacity}` : ''} confirmed${c.pendingCount ? `, ${c.pendingCount} pending` : ''}`}
                                                    className={`group flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer ${
                                                        single && !onQuickTodo && todoCount === 0
                                                            ? "after:absolute after:inset-0 after:rounded-xl after:content-['']"
                                                            : ''
                                                    }`}
                                                >
                                                    <span className="flex-1 min-w-0">
                                                        <span className="flex items-center gap-1.5 min-w-0">
                                                            <span
                                                                className="block text-[13px] font-semibold text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors"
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
                                                        <span className={`${single ? 'mt-1' : 'mt-0.5'} flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs whitespace-nowrap`}>
                                                            <span className={soon ? 'font-semibold text-brand-600 dark:text-brand-400' : 'text-muted'}>
                                                                {untilLabel(c.date, todayKey)}
                                                            </span>
                                                            <span className="w-1 h-1 rounded-full bg-border-strong" aria-hidden />
                                                            {(c.confirmedCount > 0 || !c.pendingCount) && (
                                                                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-success">
                                                                    <Users size={11} />
                                                                    {c.confirmedCount}{c.maxCapacity != null ? `/${c.maxCapacity}` : ''} confirmed
                                                                </span>
                                                            )}
                                                            {!!c.pendingCount && (
                                                                <span className="inline-flex items-center gap-1 font-semibold text-status-invited" title="Invited — awaiting response">
                                                                    <Clock size={11} />
                                                                    {c.pendingCount} pending
                                                                </span>
                                                            )}
                                                        </span>
                                                        {(timeNote || location) && (
                                                            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted truncate">
                                                                {timeNote && <span className="shrink-0">{timeNote}</span>}
                                                                {timeNote && location && <span aria-hidden>·</span>}
                                                                {location && (
                                                                    <span className="inline-flex items-center gap-0.5 truncate" title={location}>
                                                                        <MapPin size={10} className="shrink-0" />
                                                                        <span className="truncate">{location}</span>
                                                                    </span>
                                                                )}
                                                            </span>
                                                        )}
                                                    </span>
                                                    <ChevronRight size={15} className="text-muted group-hover:text-brand-500 group-hover:translate-x-0.5 transition-all shrink-0" />
                                                </button>
                                                {(todoCount > 0 || onQuickTodo) && (
                                                    <div className="flex items-center gap-0.5 shrink-0">
                                                        {todoCount > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onNavigate?.('todos')}
                                                                title={`${todoCount} open To-Do item${todoCount === 1 ? '' : 's'} linked to this session`}
                                                                aria-label={`${todoCount} open to-dos for ${c.courseName}`}
                                                                className="inline-flex items-center gap-0.5 px-1.5 h-6 rounded-md bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20 text-[10px] font-bold tabular-nums transition-colors cursor-pointer"
                                                            >
                                                                <CheckSquare size={10} />
                                                                {todoCount}
                                                            </button>
                                                        )}
                                                        {onQuickTodo && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onQuickTodo({ courseId: c.courseId, courseDate: c.date })}
                                                                title={`Add To-Do for ${c.courseName} (${formatDisplayDate(c.date)})`}
                                                                aria-label={`Add To-Do for ${c.courseName}`}
                                                                className="p-1 rounded-md text-muted sm:opacity-0 sm:group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-brand-600 hover:bg-brand-500/10 transition-all cursor-pointer"
                                                            >
                                                                <Plus size={12} />
                                                            </button>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {hiddenCount > 0 && (
                <button
                    type="button"
                    onClick={() => setShowAll(v => !v)}
                    aria-expanded={showAll}
                    className="hidden sm:flex mt-2.5 w-full items-center justify-center gap-1 h-8 rounded-lg text-xs font-semibold text-muted hover:text-brand-500 hover:bg-brand-500/5 transition-colors cursor-pointer"
                >
                    <ChevronDown size={14} className={`transition-transform ${showAll ? 'rotate-180' : ''}`} />
                    {showAll ? 'Show less' : `Show ${hiddenCount} more`}
                </button>
            )}
        </DashboardCard>
    );
}

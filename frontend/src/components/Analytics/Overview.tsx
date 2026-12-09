import { memo, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip } from 'recharts';
import {
    ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, BookOpen, Briefcase, CalendarDays, ChevronDown, ChevronRight,
    Eye, EyeOff, GraduationCap, Hourglass, Layers, Loader2, Sparkles, UserPlus, Users,
} from 'lucide-react';
import Card from '../ui/Card';
import Badge from '../ui/Badge';
import StatTile from '../ui/StatTile';
import Pagination from '../ui/Pagination';
import SearchInput from '../ui/SearchInput';
import { EmptyState } from '../ui/States';
import { ChartTooltip, LegendItem } from '../ui/chart';
import { CHART, axisProps, gridProps, tooltipCursor, clickedRow } from '../ui/chartTheme';
import { tableWrapCls, tableCls, theadCls, thCls, tbodyCls, trCls, tdCls } from '../ui/styles';
import type { EnrollmentWithRelations } from '../../lib/documentUtils';
import { cleanVariant, type EmploymentStatusRow, type EnrollmentStatus } from '../../lib/types';
import { hasOutcomeAnswer } from '../../lib/employmentTypes';
import { fetchOutreachListsSummaryFn } from '../../hooks/useOutreach';
import { useIsSmallScreen } from '../../hooks/useScreenSize';
import { formatDisplayDate } from '../../lib/dateUtils';
import { normalizeCorkAddress } from './analyticsUtils';
import { ageGroup, ageOn, completedIn, normalizeFieldOfWork, registeredIn, selectQueueEnrollments, type Insights, type Share } from './insights';
import { count, formatPercent, percent, plural, type Narrative } from './narrative';
import { completionDay, formatPeriodLabel, registrationDay } from './summaryReport';
import type { CourseRun } from './courseRuns';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const REGISTERED = CHART.brand;
const COMPLETED = CHART.emerald;
const BAR_CHART_MARGIN = { top: 8, right: 4, left: -22, bottom: 0 };
const BAR_RADIUS: [number, number, number, number] = [3, 3, 0, 0];

const FATE_RANK: Record<EnrollmentStatus, number> = { withdrawn: 0, rejected: 0, requested: 1, invited: 2, confirmed: 3, completed: 4 };
const AREA_NAMES: Record<string, string> = {
    'Cork City (North)': 'Cork City North',
    'Cork City (South)': 'Cork City South',
    'Cork City (Centre)': 'Cork City Centre',
    'North Cork': 'County Cork',
    'East Cork': 'County Cork',
    'West Cork': 'County Cork',
    'Other Cork Area': 'Cork, area unclear',
    'Other / Unknown': 'Not known',
};

export type DrillDown = (title: string, data: EnrollmentWithRelations[], runKey?: string) => void;

interface OverviewProps {
    insights: Insights;
    narrative: Narrative;
    /** Counted enrollments in the chosen course(s): what the figures were worked out from */
    enrollments: EnrollmentWithRelations[];
    employmentStatuses?: EmploymentStatusRow[];
    runs: CourseRun[];
    /** The Outcomes page's totals (everyone who ever completed a course); null with a course chosen */
    everyGraduate: { graduates: number; working: number } | null;
    loading: boolean;
    onDrillDown: DrillDown;
    onSetRunIgnored: (runKey: string, ignore: boolean) => Promise<void>;
}

/** " · ▲ 18%" against the period before, or nothing when there is no earlier period to compare with. */
function trend(before: number | undefined, now: number): string {
    if (before === undefined || before === 0 || before === now) return '';
    const pct = Math.round((Math.abs(now - before) / before) * 100);
    return ` · ${now > before ? '▲' : '▼'} ${pct}%`;
}

function rateDelta(before: number | null | undefined, now: number | null): string {
    if (before === null || before === undefined || now === null || before === now) return '';
    const diff = now - before;
    return ` · ${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}pp`;
}

const Overview = memo(function Overview({
    insights, narrative, enrollments, employmentStatuses = [], runs, everyGraduate, loading, onDrillDown, onSetRunIgnored,
}: OverviewProps) {
    const { summary, previous, previousOutcomes, outcomes, period } = insights;
    const isEmpty = summary.registrations === 0 && summary.completions === 0;

    const statusByStudent = useMemo(() => {
        const map = new Map<string, EmploymentStatusRow>();
        for (const es of employmentStatuses) {
            if (!map.has(es.student_id)) map.set(es.student_id, es);
        }
        return map;
    }, [employmentStatuses]);

    const registered = () => enrollments.filter(e => registeredIn(e, period));
    const completed = () => enrollments.filter(e => completedIn(e, period));
    const countedRunGraduates = () => runs.filter(r => !r.ignored).flatMap(r => r.graduates);
    const workingGraduates = () => completed().filter(e => {
        const es = statusByStudent.get(e.student_id);
        return !!es && hasOutcomeAnswer({ tracking_status: es.status, is_working: es.is_working }) && es.is_working === true;
    });

    const empRate = outcomes.responded > 0 ? percent(outcomes.working, outcomes.responded) : null;

    return (
        <div className="flex flex-col gap-4 sm:gap-5">
            {/* The period in four figures */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
                <StatTile
                    label="People registered"
                    icon={UserPlus}
                    tone="brand"
                    value={count(summary.peopleRegistered)}
                    hint={`${plural(summary.registrations, 'course registration')}${trend(previous?.registrations, summary.registrations)}`}
                    title={previous ? `${count(previous.registrations)} course registrations in ${formatPeriodLabel(previous.period)}` : undefined}
                    loading={loading}
                    onClick={() => onDrillDown('Registered in the period', registered())}
                />
                <StatTile
                    label="People completed"
                    icon={GraduationCap}
                    tone="success"
                    value={count(summary.peopleCompleted)}
                    hint={`${plural(summary.completions, 'completion')}${trend(previous?.completions, summary.completions)}`}
                    title={previous ? `${count(previous.completions)} completions in ${formatPeriodLabel(previous.period)}` : undefined}
                    loading={loading}
                    onClick={() => onDrillDown('Completed a course in the period', completed())}
                />
                <StatTile
                    label="Course runs"
                    icon={CalendarDays}
                    tone="info"
                    value={count(summary.courseRuns)}
                    hint={`with graduates, across ${plural(summary.coursesDelivered, 'course')}`}
                    loading={loading}
                    onClick={summary.courseRuns > 0 ? () => onDrillDown('Graduates across course runs', countedRunGraduates()) : undefined}
                />
                <StatTile
                    label="Working after the course"
                    icon={Briefcase}
                    tone="completed"
                    value={empRate !== null ? `${empRate}%` : '—'}
                    hint={outcomes.responded > 0
                        ? `${count(outcomes.working)} of ${count(outcomes.responded)} answered (${percent(outcomes.working, outcomes.asked)}% of ${count(outcomes.asked)} surveyed)${rateDelta(previousOutcomes?.employmentRate, empRate)}`
                        : 'No survey answers for this period yet'}
                    title={previousOutcomes?.employmentRate !== null && previousOutcomes?.employmentRate !== undefined
                        ? `${previousOutcomes.employmentRate}% working (${count(previousOutcomes.working)} of ${count(previousOutcomes.responded)} answered) in ${formatPeriodLabel(previousOutcomes.period)}`
                        : undefined}
                    loading={loading}
                    onClick={outcomes.working > 0 ? () => onDrillDown('Working after the course', workingGraduates()) : undefined}
                />
            </div>

            {isEmpty && !loading ? (
                <EmptyState
                    icon={<CalendarDays size={22} />}
                    title="Nothing in this period"
                    description="No one registered or completed a course in these dates. Choose a longer period above."
                />
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
                    <MonthsCard insights={insights} enrollments={enrollments} onDrillDown={onDrillDown} />
                    <Card title="In short" icon={Sparkles} subtitle="Written from the figures on this page">
                        <ul className="space-y-2.5 text-sm leading-relaxed text-primary">
                            {[...narrative.summary, ...narrative.courses.slice(0, 1)].map(sentence => (
                                <li key={sentence} className="flex gap-2.5">
                                    <span aria-hidden className="mt-2 w-1.5 h-1.5 rounded-full bg-brand-500 shrink-0" />
                                    <span>{sentence}</span>
                                </li>
                            ))}
                        </ul>
                    </Card>
                </div>
            )}

            {!isEmpty && <CoursesCard insights={insights} enrollments={enrollments} onDrillDown={onDrillDown} />}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
                <QueueCard insights={insights} enrollments={enrollments} onDrillDown={onDrillDown} />
                <OutcomesCard
                    insights={insights}
                    note={narrative.outcomes[narrative.outcomes.length - 1]}
                    everyGraduate={everyGraduate}
                    enrollments={enrollments}
                    statusByStudent={statusByStudent}
                    onDrillDown={onDrillDown}
                />
            </div>

            {insights.people.total > 0 && (
                <PeopleCard insights={insights} enrollments={enrollments} onDrillDown={onDrillDown} />
            )}

            <CourseRunsCard runs={runs} onDrillDown={onDrillDown} onSetRunIgnored={onSetRunIgnored} />

            <ExternalListsSummaryCard />
        </div>
    );
});

export default Overview;

// ── By month ───────────────────────────────────────────────────────

function MonthsCard({ insights, enrollments, onDrillDown }: Pick<OverviewProps, 'insights' | 'enrollments' | 'onDrillDown'>) {
    const { months } = insights.summary;
    const multiYear = months.length > 0 && months[0].month.slice(0, 4) !== months[months.length - 1].month.slice(0, 4);
    const data = useMemo(() => months.map(m => {
        const [y, mm] = m.month.split('-');
        return {
            month: m.month,
            name: multiYear ? `${MONTH_SHORT[Number(mm) - 1]} ${y.slice(2)}` : MONTH_SHORT[Number(mm) - 1],
            title: `${MONTH_LONG[Number(mm) - 1]} ${y}`,
            Registered: m.registered,
            Completed: m.completed,
        };
    }), [months, multiYear]);

    const openMonth = (row: (typeof data)[number]) => {
        const inMonth = (day: string | null) => !!day && day.startsWith(row.month);
        onDrillDown(
            `Registered or completed in ${row.title}`,
            enrollments.filter(e =>
                (registeredIn(e, insights.period) && inMonth(registrationDay(e))) ||
                (completedIn(e, insights.period) && inMonth(completionDay(e)))),
        );
    };

    return (
        <Card
            className="lg:col-span-2"
            bodyClassName="flex flex-col"
            title="By month"
            icon={CalendarDays}
            subtitle="People who registered and who completed a course. Click a month to see them"
            action={
                <div className="hidden sm:flex items-center gap-3">
                    <LegendItem color={REGISTERED} label="Registered" />
                    <LegendItem color={COMPLETED} label="Completed" />
                </div>
            }
        >
            <div className="flex-1 min-h-[240px] sm:min-h-[280px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                        data={data}
                        margin={BAR_CHART_MARGIN}
                        barGap={2}
                        barCategoryGap="22%"
                        onClick={state => {
                            const row = clickedRow(data, state);
                            if (row) openMonth(row);
                        }}
                    >
                        <CartesianGrid {...gridProps} vertical={false} />
                        <XAxis dataKey="name" {...axisProps} dy={6} minTickGap={8} />
                        <YAxis {...axisProps} allowDecimals={false} />
                        <RechartsTooltip content={<ChartTooltip />} cursor={tooltipCursor} />
                        <Bar dataKey="Registered" fill={REGISTERED} radius={BAR_RADIUS} maxBarSize={18} className="cursor-pointer" />
                        <Bar dataKey="Completed" fill={COMPLETED} radius={BAR_RADIUS} maxBarSize={18} className="cursor-pointer" />
                    </BarChart>
                </ResponsiveContainer>
            </div>
            <div className="flex sm:hidden items-center justify-center gap-4 mt-2">
                <LegendItem color={REGISTERED} label="Registered" />
                <LegendItem color={COMPLETED} label="Completed" />
            </div>
        </Card>
    );
}

// ── Courses ────────────────────────────────────────────────────────

const COURSES_SHOWN = 8;
type CourseSortKey = 'name' | 'registered' | 'completed' | 'runs' | 'waiting';

function InlineBar({ value, max, color }: { value: number; max: number; color: string }) {
    return (
        <div className="flex items-center gap-2 min-w-[72px]">
            <div className="hidden sm:block flex-1 h-2 rounded-full bg-surface-elevated overflow-hidden">
                {value > 0 && <div className="h-full rounded-full" style={{ width: `${Math.max((value / max) * 100, 3)}%`, background: color }} />}
            </div>
            <span className="w-10 text-right tabular-nums font-semibold text-primary">{count(value)}</span>
        </div>
    );
}

function CoursesCard({ insights, enrollments, onDrillDown }: Pick<OverviewProps, 'insights' | 'enrollments' | 'onDrillDown'>) {
    const [showAll, setShowAll] = useState(false);
    const [sort, setSort] = useState<{ key: CourseSortKey; dir: 'asc' | 'desc' }>({ key: 'registered', dir: 'desc' });
    const { courses } = insights.summary;
    const waiting = useMemo(() => new Map(insights.queue.courses.map(c => [c.courseId, c.waiting])), [insights.queue.courses]);

    const sorted = useMemo(() => {
        const list = [...courses];
        list.sort((a, b) => {
            let cmp: number;
            if (sort.key === 'name') cmp = a.name.localeCompare(b.name);
            else if (sort.key === 'registered') cmp = a.registered - b.registered;
            else if (sort.key === 'completed') cmp = a.completed - b.completed;
            else if (sort.key === 'runs') cmp = a.runs - b.runs;
            else cmp = (waiting.get(a.courseId) ?? 0) - (waiting.get(b.courseId) ?? 0);
            if (cmp === 0) cmp = a.name.localeCompare(b.name);
            return sort.dir === 'asc' ? cmp : -cmp;
        });
        return list;
    }, [courses, sort, waiting]);

    const toggleSort = (key: CourseSortKey) => {
        setSort(prev => prev.key === key
            ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
            : { key, dir: key === 'name' ? 'asc' : 'desc' });
    };

    const sortIcon = (key: CourseSortKey) => {
        if (sort.key !== key) return <ArrowUpDown size={11} className="opacity-40" aria-hidden />;
        return sort.dir === 'asc' ? <ArrowUp size={11} className="text-brand-500" aria-hidden /> : <ArrowDown size={11} className="text-brand-500" aria-hidden />;
    };

    const rows = showAll ? sorted : sorted.slice(0, COURSES_SHOWN);
    const max = Math.max(1, ...courses.map(c => Math.max(c.registered, c.completed)));
    const openCourse = (c: (typeof courses)[number]) => onDrillDown(
        `${c.name}: registered or completed in the period`,
        enrollments.filter(e => e.course_id === c.courseId && (registeredIn(e, insights.period) || completedIn(e, insights.period))),
    );
    const openWaitingQueue = (e: React.MouseEvent, c: (typeof courses)[number]) => {
        e.stopPropagation();
        onDrillDown(
            `Waiting for ${c.name} (today's queue)`,
            selectQueueEnrollments(enrollments, 'requested', c.courseId),
        );
    };

    const isSmallScreen = useIsSmallScreen();

    return (
        <Card
            title="Courses"
            icon={BookOpen}
            tone="completed"
            subtitle="Demand and delivery in the period. Click a column header to sort, a course to see its people, or Waiting now for today's queue"
            divided
            flush
        >
            {isSmallScreen ? (
                /* Phone: a list, since five columns do not fit */
                <ul className="divide-y divide-border-subtle">
                    {rows.map(c => {
                        const waitCount = waiting.get(c.courseId) ?? 0;
                        return (
                            <li key={c.courseId} className="px-4 py-3">
                                <div className="flex items-start justify-between gap-3">
                                    <button type="button" onClick={() => openCourse(c)} className="font-semibold text-sm text-primary text-left hover:underline">
                                        {c.name}
                                    </button>
                                    {waitCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={e => openWaitingQueue(e, c)}
                                            className="shrink-0 cursor-pointer"
                                            title={`View ${waitCount} unique ${waitCount === 1 ? 'person' : 'people'} currently waiting for ${c.name}`}
                                        >
                                            <Badge tone="warning" shape="pill" className="tabular-nums">{count(waitCount)} waiting</Badge>
                                        </button>
                                    )}
                                </div>
                                <button type="button" onClick={() => openCourse(c)} className="w-full text-left">
                                    {([['Registered', c.registered, REGISTERED], ['Completed', c.completed, COMPLETED]] as const).map(([label, value, color]) => (
                                        <span key={label} className="mt-1.5 grid grid-cols-[4.75rem_minmax(0,1fr)_2.25rem] items-center gap-2 text-xs">
                                            <span className="text-muted">{label}</span>
                                            <span className="h-2 rounded-full bg-surface-elevated overflow-hidden">
                                                {value > 0 && <span className="block h-full rounded-full" style={{ width: `${Math.max((value / max) * 100, 3)}%`, background: color }} />}
                                            </span>
                                            <span className="text-right tabular-nums font-semibold text-primary">{count(value)}</span>
                                        </span>
                                    ))}
                                    <span className="mt-1.5 block text-xs text-muted">{plural(c.runs, 'course run')} with graduates</span>
                                </button>
                            </li>
                        );
                    })}
                    <li className="px-4 py-3 text-xs text-muted bg-surface-elevated/40">
                        Total: <span className="font-semibold text-primary tabular-nums">{count(insights.summary.registrations)}</span> registered ·{' '}
                        <span className="font-semibold text-primary tabular-nums">{count(insights.summary.completions)}</span> completed ·{' '}
                        <span className="font-semibold text-primary tabular-nums">{count(insights.queue.waiting)}</span> waiting now
                    </li>
                </ul>
            ) : (
                <div className={tableWrapCls}>
                    <table className={tableCls}>
                        <thead className={theadCls}>
                            <tr>
                                <th className={thCls}>
                                    <button type="button" onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 hover:text-primary cursor-pointer">
                                        Course {sortIcon('name')}
                                    </button>
                                </th>
                                <th className={`${thCls} sm:w-[24%]`}>
                                    <button type="button" onClick={() => toggleSort('registered')} className="inline-flex items-center gap-1 hover:text-primary cursor-pointer">
                                        Registered {sortIcon('registered')}
                                    </button>
                                </th>
                                <th className={`${thCls} sm:w-[24%]`}>
                                    <button type="button" onClick={() => toggleSort('completed')} className="inline-flex items-center gap-1 hover:text-primary cursor-pointer">
                                        Completed {sortIcon('completed')}
                                    </button>
                                </th>
                                <th className={`${thCls} text-right`}>
                                    <button type="button" onClick={() => toggleSort('runs')} className="inline-flex items-center gap-1 justify-end hover:text-primary cursor-pointer">
                                        Runs {sortIcon('runs')}
                                    </button>
                                </th>
                                <th className={`${thCls} text-right`} title="Unique people waiting for an invitation today (one per person per course), whatever the period">
                                    <button type="button" onClick={() => toggleSort('waiting')} className="inline-flex items-center gap-1 justify-end hover:text-primary cursor-pointer">
                                        Waiting now {sortIcon('waiting')}
                                    </button>
                                </th>
                            </tr>
                        </thead>
                        <tbody className={tbodyCls}>
                            {rows.map(c => {
                                const waitCount = waiting.get(c.courseId) ?? 0;
                                return (
                                    <tr
                                        key={c.courseId}
                                        className={`${trCls} cursor-pointer`}
                                        onClick={() => openCourse(c)}
                                    >
                                        <td className={`${tdCls} font-semibold text-primary`}>{c.name}</td>
                                        <td className={tdCls}><InlineBar value={c.registered} max={max} color={REGISTERED} /></td>
                                        <td className={tdCls}><InlineBar value={c.completed} max={max} color={COMPLETED} /></td>
                                        <td className={`${tdCls} text-right tabular-nums text-muted`}>{count(c.runs)}</td>
                                        <td className={`${tdCls} text-right tabular-nums`}>
                                            {waitCount > 0 ? (
                                                <button
                                                    type="button"
                                                    onClick={e => openWaitingQueue(e, c)}
                                                    title={`Open today's waiting list for ${c.name} (${waitCount} unique ${waitCount === 1 ? 'person' : 'people'})`}
                                                    className="cursor-pointer hover:scale-105 transition-transform"
                                                >
                                                    <Badge tone="warning" shape="pill" className="tabular-nums">{count(waitCount)}</Badge>
                                                </button>
                                            ) : (
                                                <span className="text-muted">0</span>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                        <tfoot>
                            <tr className="border-t border-border-subtle bg-surface-elevated/40 font-semibold text-primary">
                                <td className={tdCls}>Total</td>
                                <td className={`${tdCls} text-right sm:text-left tabular-nums`}>{count(insights.summary.registrations)}</td>
                                <td className={`${tdCls} text-right sm:text-left tabular-nums`}>{count(insights.summary.completions)}</td>
                                <td className={`${tdCls} text-right tabular-nums`}>{count(insights.summary.courseRuns)}</td>
                                <td className={`${tdCls} text-right tabular-nums`}>{count(insights.queue.waiting)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            )}
            {courses.length > COURSES_SHOWN && (
                <button
                    type="button"
                    onClick={() => setShowAll(v => !v)}
                    className="w-full px-4 py-2.5 border-t border-border-subtle text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-surface-elevated/50 transition-colors cursor-pointer"
                >
                    {showAll ? 'Show fewer' : `Show all ${courses.length} courses`}
                </button>
            )}
        </Card>
    );
}

// ── The queue today ────────────────────────────────────────────────

function QueueCard({ insights, enrollments, onDrillDown }: Pick<OverviewProps, 'insights' | 'enrollments' | 'onDrillDown'>) {
    const { queue, fates, period } = insights;
    const longest = queue.courses.filter(c => c.waiting > 0).slice(0, 5);
    const max = Math.max(1, ...longest.map(c => c.waiting));
    const stages = [
        { label: 'Waiting for an invitation', value: queue.waiting, status: 'requested', dot: CHART.requested },
        { label: 'Invited, no reply yet', value: queue.invited, status: 'invited', dot: CHART.invited },
        { label: 'Confirmed for a date', value: queue.confirmed, status: 'confirmed', dot: CHART.confirmed },
    ] as const;
    const segments = [
        { key: 'completed', rank: 4, label: 'Completed', value: fates.completed, color: CHART.completed },
        { key: 'confirmed', rank: 3, label: 'Confirmed', value: fates.confirmed, color: CHART.confirmed },
        { key: 'invited', rank: 2, label: 'Invited', value: fates.invited, color: CHART.invited },
        { key: 'waiting', rank: 1, label: 'Waiting', value: fates.waiting, color: CHART.requested },
        { key: 'left', rank: 0, label: 'Withdrew / not accepted', value: fates.left, color: CHART.neutral },
    ].filter(s => s.value > 0);

    const openFateSegment = (targetRank: number, label: string) => {
        const bestByPair = new Map<string, { rank: number; enrollment: EnrollmentWithRelations }>();
        for (const e of enrollments) {
            if (!registeredIn(e, period)) continue;
            const pair = `${e.student_id || e.students?.id || e.id}|${e.course_id || e.courses?.id || ''}`;
            const r = FATE_RANK[e.status] ?? 0;
            const existing = bestByPair.get(pair);
            if (!existing || r > existing.rank) {
                bestByPair.set(pair, { rank: r, enrollment: e });
            }
        }
        const matching = [...bestByPair.values()].filter(v => v.rank === targetRank).map(v => v.enrollment);
        onDrillDown(`Period registrations: ${label}`, matching);
    };

    return (
        <Card title="The queue today" icon={Hourglass} tone="warning" subtitle="Where registrations stand right now, whatever the period">
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {stages.map(s => (
                    <button
                        key={s.status}
                        type="button"
                        onClick={() => onDrillDown(s.label, selectQueueEnrollments(enrollments, s.status))}
                        className="text-left rounded-xl bg-surface-elevated/60 border border-border-subtle px-3 py-2.5 hover:border-border-strong transition-colors cursor-pointer"
                    >
                        <span className="block text-xl font-bold text-primary tabular-nums leading-none">{count(s.value)}</span>
                        <span className="mt-1.5 flex items-start gap-1.5 text-xs text-muted leading-snug">
                            <span className="mt-1 w-1.5 h-1.5 rounded-full shrink-0" style={{ background: s.dot }} />
                            {s.label}
                        </span>
                    </button>
                ))}
            </div>

            {longest.length > 0 && (
                <div className="mt-4">
                    <p className="text-xs font-semibold text-muted mb-2">Longest waiting lists</p>
                    <ul className="space-y-1.5">
                        {longest.map(c => (
                            <li key={c.courseId}>
                                <button
                                    type="button"
                                    onClick={() => onDrillDown(`Waiting for ${c.name}`, selectQueueEnrollments(enrollments, 'requested', c.courseId))}
                                    className="w-full grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-center gap-2.5 text-xs group cursor-pointer"
                                >
                                    <span className="truncate text-left text-primary font-medium group-hover:underline">{c.name}</span>
                                    <span className="h-2 rounded-full bg-surface-elevated overflow-hidden">
                                        <span className="block h-full rounded-full" style={{ width: `${Math.max((c.waiting / max) * 100, 3)}%`, background: CHART.requested }} />
                                    </span>
                                    <span className="text-right tabular-nums font-semibold text-primary">{count(c.waiting)}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {fates.total > 0 && (
                <div className="mt-4 pt-4 border-t border-border-subtle">
                    <p className="text-xs font-semibold text-muted mb-2">
                        What became of the {plural(fates.total, 'registration')} made in the period
                    </p>
                    <div className="flex h-2.5 rounded-full overflow-hidden gap-px bg-surface">
                        {segments.map(s => (
                            <button
                                key={s.key}
                                type="button"
                                onClick={() => openFateSegment(s.rank, s.label)}
                                title={`${s.label}: ${count(s.value)} (click to view)`}
                                aria-label={`${s.label}: ${count(s.value)}`}
                                className="h-full hover:opacity-80 transition-opacity cursor-pointer"
                                style={{ flexGrow: s.value, flexBasis: 0, minWidth: 3, background: s.color }}
                            />
                        ))}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1">
                        {segments.map(s => (
                            <button
                                key={s.key}
                                type="button"
                                onClick={() => openFateSegment(s.rank, s.label)}
                                className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-primary transition-colors cursor-pointer"
                            >
                                <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                                {s.label}
                                <span className="font-semibold text-primary tabular-nums">{count(s.value)}</span>
                                <span className="tabular-nums">({formatPercent(s.value, fates.total)})</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </Card>
    );
}

// ── Employment outcomes ────────────────────────────────────────────

function OutcomesCard({
    insights, note, everyGraduate, enrollments, statusByStudent, onDrillDown,
}: {
    insights: Insights;
    note?: string;
    everyGraduate: OverviewProps['everyGraduate'];
    enrollments: EnrollmentWithRelations[];
    statusByStudent: Map<string, EmploymentStatusRow>;
    onDrillDown: DrillDown;
}) {
    const o = insights.outcomes;
    const periodGradEnrollments = useMemo(() => {
        const byPerson = new Map<string, EnrollmentWithRelations>();
        for (const e of enrollments) {
            if (!completedIn(e, insights.period)) continue;
            const p = e.student_id || e.students?.id || e.id;
            if (!byPerson.has(p)) byPerson.set(p, e);
        }
        return [...byPerson.values()];
    }, [enrollments, insights.period]);

    const drillStep = (stepIdx: number, label: string) => {
        const list = periodGradEnrollments.filter(e => {
            if (stepIdx === 0) return true;
            const row = statusByStudent.get(e.student_id);
            if (!row || (row.status !== 'pending' && row.status !== 'responded')) return false;
            if (stepIdx === 1) return true;
            if (!hasOutcomeAnswer({ tracking_status: row.status, is_working: row.is_working })) return false;
            if (stepIdx === 2) return true;
            return row.is_working === true;
        });
        onDrillDown(`Employment outcomes: ${label}`, list);
    };

    const drillWorkType = (label: string) => {
        const typeKey = label === 'Full-time'
            ? 'full_time'
            : label === 'Part-time'
                ? 'part_time'
                : label === 'Self-employed'
                    ? 'self_employed'
                    : label === 'CE / TUS'
                        ? 'ce_tus'
                        : null;
        const list = periodGradEnrollments.filter(e => {
            const row = statusByStudent.get(e.student_id);
            if (!row || !hasOutcomeAnswer({ tracking_status: row.status, is_working: row.is_working }) || !row.is_working) return false;
            if (typeKey) return row.employment_type === typeKey;
            return !row.employment_type || !['full_time', 'part_time', 'self_employed', 'ce_tus'].includes(row.employment_type);
        });
        onDrillDown(`Working — ${label}`, list);
    };

    const drillSector = (sector: string) => {
        const list = periodGradEnrollments.filter(e => {
            const row = statusByStudent.get(e.student_id);
            if (!row || !hasOutcomeAnswer({ tracking_status: row.status, is_working: row.is_working }) || !row.is_working) return false;
            return normalizeFieldOfWork(row.field_of_work) === sector;
        });
        onDrillDown(`Sector: ${sector}`, list);
    };

    const steps = [
        { label: 'Completed a course', value: o.graduates, of: o.graduates },
        { label: 'Sent the survey', value: o.asked, of: o.graduates },
        { label: 'Answered', value: o.responded, of: o.asked },
        { label: 'Working', value: o.working, of: o.responded },
    ];
    const max = Math.max(1, o.graduates);
    const fields = o.fields.slice(0, 5);

    return (
        <Card title="Employment after the course" icon={Briefcase} tone="completed" subtitle="The outcome survey among people who completed a course in the period. Click any bar to view people">
            {o.graduates === 0 ? (
                <p className="text-sm text-muted py-6 text-center">Nobody completed a course in this period.</p>
            ) : (
                <>
                    <ul className="space-y-2">
                        {steps.map((s, i) => (
                            <li key={s.label}>
                                <button
                                    type="button"
                                    disabled={s.value === 0}
                                    onClick={() => drillStep(i, s.label)}
                                    className="w-full grid grid-cols-[8.5rem_minmax(0,1fr)_5.5rem] items-center gap-2.5 text-xs text-left group disabled:cursor-default cursor-pointer"
                                >
                                    <span className="text-muted group-hover:text-primary group-hover:underline transition-colors">{s.label}</span>
                                    <span className="h-2.5 rounded-full bg-surface-elevated overflow-hidden">
                                        {s.value > 0 && (
                                            <span
                                                className="block h-full rounded-full"
                                                style={{ width: `${Math.max((s.value / max) * 100, 2)}%`, background: i === 3 ? COMPLETED : CHART.violet, opacity: i === 3 ? 1 : 1 - i * 0.22 }}
                                            />
                                        )}
                                    </span>
                                    <span className="text-right tabular-nums" title={i === 3 && o.asked > 0 ? `${formatPercent(o.working, o.asked)} of all ${count(o.asked)} surveyed` : undefined}>
                                        <span className="font-semibold text-primary">{count(s.value)}</span>
                                        {i > 0 && s.of > 0 && <span className="text-muted"> · {formatPercent(s.value, s.of)}</span>}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {o.responded > 0 && o.asked > 0 && (
                        <p className="text-[11px] text-muted mt-2 tabular-nums">
                            {formatPercent(o.working, o.responded)} of respondents · {formatPercent(o.working, o.asked)} of all {count(o.asked)} surveyed
                        </p>
                    )}

                    {o.working > 0 && (
                        <div className="mt-4 pt-4 border-t border-border-subtle grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <p className="text-xs font-semibold text-muted mb-2">Type of work</p>
                                <ShareBars
                                    items={[
                                        { name: 'Full-time', count: o.fullTime },
                                        { name: 'Part-time', count: o.partTime },
                                        { name: 'Self-employed', count: o.selfEmployed },
                                        { name: 'CE / TUS', count: o.ceTus },
                                        { name: 'Not said', count: Math.max(0, o.working - o.fullTime - o.partTime - o.selfEmployed - o.ceTus) },
                                    ].filter(s => s.count > 0)}
                                    total={o.working}
                                    color={COMPLETED}
                                    onSelect={drillWorkType}
                                />
                            </div>
                            {fields.length > 0 && (
                                <div>
                                    <p className="text-xs font-semibold text-muted mb-2">Sector of work</p>
                                    <ShareBars items={fields} total={o.working} color={COMPLETED} onSelect={drillSector} />
                                </div>
                            )}
                        </div>
                    )}

                    {note && (o.responded < 10 || o.asked === 0) && <p className="mt-3 text-xs text-muted">{note}</p>}
                </>
            )}
            {everyGraduate && (everyGraduate.graduates !== o.graduates || everyGraduate.working !== o.working) && (
                <p className="mt-3 pt-3 border-t border-border-subtle text-xs text-muted">
                    These are the people who completed a course in the period. The Outcomes page counts everyone who ever completed one:{' '}
                    <span className="font-semibold text-primary tabular-nums">{count(everyGraduate.graduates)}</span> graduates,{' '}
                    <span className="font-semibold text-primary tabular-nums">{count(everyGraduate.working)}</span> working.
                </p>
            )}
        </Card>
    );
}

// ── Who registered ─────────────────────────────────────────────────

/** A ranked list of shares: name · bar · count and percent of `total`. */
export function ShareBars({ items, total, color, onSelect }: { items: Share[]; total: number; color: string; onSelect?: (name: string) => void }) {
    const max = Math.max(1, ...items.map(i => i.count));
    const isMuted = (name: string) => name === 'Not known' || name === 'Not said' || name === 'Other';
    return (
        <ul className="space-y-1.5">
            {items.map(item => {
                const content = (
                    <>
                        <span className={`truncate text-left ${isMuted(item.name) ? 'text-muted' : 'text-primary font-medium'} ${onSelect ? 'group-hover:underline' : ''}`} title={item.name}>{item.name}</span>
                        <span className="h-2 rounded-full bg-surface-elevated overflow-hidden">
                            <span
                                className="block h-full rounded-full"
                                style={{ width: `${Math.max((item.count / max) * 100, 3)}%`, background: isMuted(item.name) ? CHART.neutral : color }}
                            />
                        </span>
                        <span className="text-right tabular-nums">
                            <span className="font-semibold text-primary">{count(item.count)}</span>
                            <span className="text-muted"> · {formatPercent(item.count, total)}</span>
                        </span>
                    </>
                );
                return (
                    <li key={item.name}>
                        {onSelect ? (
                            <button
                                type="button"
                                onClick={() => onSelect(item.name)}
                                className="w-full grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.75rem] items-center gap-2.5 text-xs group cursor-pointer"
                            >
                                {content}
                            </button>
                        ) : (
                            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.75rem] items-center gap-2.5 text-xs">
                                {content}
                            </div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

function PeopleCard({ insights, enrollments, onDrillDown }: Pick<OverviewProps, 'insights' | 'enrollments' | 'onDrillDown'>) {
    const p = insights.people;
    const periodRegs = useMemo(
        () => enrollments.filter(e => registeredIn(e, insights.period)),
        [enrollments, insights.period],
    );
    const uniqueRegs = useMemo(() => {
        const map = new Map<string, EnrollmentWithRelations>();
        for (const e of periodRegs) {
            const pid = e.student_id || e.students?.id || e.id;
            if (!map.has(pid)) map.set(pid, e);
        }
        return [...map.values()];
    }, [periodRegs]);

    const drillLanguage = (lang: string) => {
        const seen = new Set<string>();
        const list: EnrollmentWithRelations[] = [];
        for (const e of periodRegs) {
            if (cleanVariant(e.courses?.name || '', e.course_variant) !== lang) continue;
            const pid = e.student_id || e.students?.id || e.id;
            if (seen.has(pid)) continue;
            seen.add(pid);
            list.push(e);
        }
        onDrillDown(`Registered — Language: ${lang}`, list);
    };

    const drillArea = (area: string) => {
        const list = uniqueRegs.filter(e => {
            const region = normalizeCorkAddress(e.students?.address || null, e.students?.eircode || null).macroRegion;
            return (AREA_NAMES[region] ?? region) === area;
        });
        onDrillDown(`Registered — Area: ${area}`, list);
    };

    const drillAge = (bracket: string) => {
        const now = new Date();
        const list = uniqueRegs.filter(e => ageGroup(ageOn(e.students?.dob, now)) === bracket);
        onDrillDown(`Registered — Age: ${bracket}`, list);
    };

    const blocks = [
        { title: 'Course language', items: p.languages.slice(0, 6), color: CHART.brand, onSelect: drillLanguage },
        { title: 'Where they live', items: p.areas.slice(0, 7), color: CHART.sky, onSelect: drillArea },
        { title: 'Age', items: p.ages, color: CHART.violet, onSelect: drillAge },
    ];
    return (
        <Card title="Who registered" icon={Users} tone="info" subtitle={`The ${plural(p.total, 'person', 'people')} who registered in the period. Click any bar to see the people`}>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-5">
                {blocks.map(b => (
                    <div key={b.title} className="min-w-0">
                        <p className="text-xs font-semibold text-muted mb-2">{b.title}</p>
                        <ShareBars items={b.items} total={p.total} color={b.color} onSelect={b.onSelect} />
                    </div>
                ))}
            </div>
        </Card>
    );
}

// ── Course runs ────────────────────────────────────────────────────

const RUNS_PER_PAGE = 8;

function CourseRunsCard({ runs, onDrillDown, onSetRunIgnored }: Pick<OverviewProps, 'runs' | 'onDrillDown' | 'onSetRunIgnored'>) {
    const [page, setPage] = useState(1);
    const [saving, setSaving] = useState<string | null>(null);
    const [ignoredOnly, setIgnoredOnly] = useState(false);
    const [runSearch, setRunSearch] = useState('');

    const ignoredCount = runs.filter(r => r.ignored).length;

    const filteredRuns = useMemo(() => {
        let list = ignoredOnly ? runs.filter(r => r.ignored) : runs;
        const q = runSearch.trim().toLowerCase();
        if (q) {
            list = list.filter(r =>
                r.courseName.toLowerCase().includes(q)
                || r.variant.toLowerCase().includes(q)
                || (r.date && (r.date.includes(q) || formatDisplayDate(r.date).toLowerCase().includes(q))),
            );
        }
        return list;
    }, [runs, ignoredOnly, runSearch]);

    const totalPages = Math.max(1, Math.ceil(filteredRuns.length / RUNS_PER_PAGE));
    const current = Math.min(page, totalPages);
    const shown = filteredRuns.slice((current - 1) * RUNS_PER_PAGE, current * RUNS_PER_PAGE);

    const setIgnored = async (run: CourseRun) => {
        if (saving) return;
        setSaving(run.key);
        try {
            await onSetRunIgnored(run.key, !run.ignored);
        } finally {
            setSaving(null);
        }
    };

    return (
        <Card
            title="Course runs in the period"
            icon={Layers}
            tone="success"
            subtitle={`${plural(runs.length - ignoredCount, 'run')} with graduates${ignoredCount > 0 ? ` · ${count(ignoredCount)} ignored in reports` : ''}. "Ignore" leaves a run out of every figure here and in the PDF`}
            divided
            flush
            action={runs.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                    {ignoredCount > 0 && (
                        <button
                            type="button"
                            aria-pressed={ignoredOnly}
                            onClick={() => { setIgnoredOnly(v => !v); setPage(1); }}
                            className={`text-xs font-semibold px-2.5 py-1 rounded-full border transition-colors cursor-pointer ${
                                ignoredOnly
                                    ? 'bg-warning/20 text-status-requested border-warning/40'
                                    : 'bg-surface-elevated text-muted hover:text-primary border-border-subtle'
                            }`}
                        >
                            Ignored only ({ignoredCount})
                        </button>
                    )}
                    <SearchInput
                        value={runSearch}
                        onChange={v => { setRunSearch(v); setPage(1); }}
                        placeholder="Filter runs…"
                        aria-label="Filter course runs"
                        wrapperClassName="w-40 sm:w-48"
                    />
                </div>
            ) : undefined}
        >
            {filteredRuns.length === 0 ? (
                <EmptyState
                    bare
                    icon={<GraduationCap size={22} />}
                    title={runs.length === 0 ? 'No course runs in this period' : 'No matching course runs'}
                    description={runs.length === 0 ? 'A run appears here once someone completes the course.' : 'Try clearing the search or filter above.'}
                />
            ) : (
                <div className={tableWrapCls}>
                    <table className={tableCls}>
                        <thead className={theadCls}>
                            <tr>
                                <th className={thCls}>Date</th>
                                <th className={thCls}>Course</th>
                                <th className={`${thCls} hidden sm:table-cell`}>Language</th>
                                <th className={`${thCls} text-right`}>Graduates</th>
                                <th className={thCls}><span className="sr-only">Actions</span></th>
                            </tr>
                        </thead>
                        <tbody className={tbodyCls}>
                            {shown.map(r => {
                                const title = `${r.courseName} · ${r.variant} · ${formatDisplayDate(r.date) || 'no date'}: graduates`;
                                return (
                                    <tr key={r.key} className={`${trCls} cursor-pointer group`} onClick={() => onDrillDown(title, r.graduates, r.key)}>
                                        <td className={`${tdCls} text-muted tabular-nums whitespace-nowrap`}>{formatDisplayDate(r.date) || 'No date'}</td>
                                        <td className={`${tdCls} font-semibold ${r.ignored ? 'text-muted' : 'text-primary'}`}>
                                            <span className="inline-flex items-center gap-2 flex-wrap">
                                                <span className={r.ignored ? 'line-through decoration-border-strong' : ''}>{r.courseName}</span>
                                                <span className="sm:hidden text-xs font-medium text-muted">{r.variant}</span>
                                                {r.ignored && <Badge tone="warning" title="Left out of Analytics and the PDF report">Ignored in reports</Badge>}
                                            </span>
                                        </td>
                                        <td className={`${tdCls} hidden sm:table-cell ${r.ignored ? 'opacity-60' : ''}`}><Badge tone="brand">{r.variant}</Badge></td>
                                        <td className={`${tdCls} text-right tabular-nums font-semibold ${r.ignored ? 'text-muted' : 'text-primary'}`}>{count(r.graduates.length)}</td>
                                        <td className={`${tdCls} text-right`}>
                                            <div className="inline-flex items-center gap-3 justify-end">
                                                <button
                                                    type="button"
                                                    disabled={!!saving}
                                                    title={r.ignored
                                                        ? 'Count this course run in Analytics and the PDF report again'
                                                        : 'Ignore in reports: leave this course run out of Analytics and the PDF report'}
                                                    className={`inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap transition-opacity disabled:opacity-40 cursor-pointer ${
                                                        r.ignored ? 'text-primary hover:text-brand-600 dark:hover:text-brand-400' : 'text-muted hover:text-primary'
                                                    }`}
                                                    onClick={e => {
                                                        e.stopPropagation();
                                                        void setIgnored(r);
                                                    }}
                                                >
                                                    {saving === r.key ? <Loader2 size={12} className="animate-spin" /> : r.ignored ? <Eye size={12} /> : <EyeOff size={12} />}
                                                    {r.ignored ? 'Count again' : 'Ignore'}
                                                </button>
                                                <ArrowRight size={13} aria-hidden className="hidden sm:block text-brand-600 dark:text-brand-400 opacity-50 group-hover:opacity-100 transition-opacity" />
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            <Pagination page={current} totalPages={totalPages} totalItems={filteredRuns.length} pageSize={RUNS_PER_PAGE} onPageChange={setPage} itemLabel="course runs" />
        </Card>
    );
}

// ── Optional External Lists summary (kept separate from core course figures) ──

function ExternalListsSummaryCard() {
    const [expanded, setExpanded] = useState(false);

    const { data: summaries = [], isLoading, error } = useQuery({
        queryKey: ['analytics_external_lists_summary_v1'],
        enabled: expanded,
        queryFn: fetchOutreachListsSummaryFn,
    });

    return (
        <div className="rounded-2xl bg-surface border border-border-subtle shadow-card overflow-hidden">
            <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(v => !v)}
                className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-surface-elevated/40 transition-colors cursor-pointer"
            >
                <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-brand-500/10 text-brand-600 dark:text-brand-400 flex items-center justify-center shrink-0">
                        <Users size={16} />
                    </div>
                    <div className="min-w-0">
                        <p className="text-sm font-bold text-primary">External Lists (Action 11…)</p>
                        <p className="text-xs text-muted">
                            Separate IRIS outreach tracking — not mixed into core course figures above
                        </p>
                    </div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-muted shrink-0">
                    {expanded ? 'Hide' : 'Show summary'}
                    {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </span>
            </button>

            {expanded && (
                <div className="border-t border-border-subtle">
                    {isLoading ? (
                        <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted">
                            <Loader2 size={16} className="animate-spin text-brand-500" />
                            Loading external lists…
                        </div>
                    ) : error ? (
                        <p className="px-5 py-4 text-xs text-muted">External lists could not be loaded.</p>
                    ) : summaries.length === 0 ? (
                        <p className="px-5 py-4 text-xs text-muted">No external lists created yet.</p>
                    ) : (
                        <div className={tableWrapCls}>
                            <table className={tableCls}>
                                <thead className={theadCls}>
                                    <tr>
                                        <th className={thCls}>List</th>
                                        <th className={`${thCls} text-right`}>Contacts</th>
                                        <th className={`${thCls} text-right`}>In CRM</th>
                                        <th className={`${thCls} text-right`}>Contacted</th>
                                        <th className={`${thCls} text-right`}>Answered</th>
                                        <th className={`${thCls} text-right`}>Working</th>
                                    </tr>
                                </thead>
                                <tbody className={tbodyCls}>
                                    {summaries.map(row => (
                                        <tr key={row.id} className={trCls}>
                                            <td className={`${tdCls} font-semibold text-primary`}>{row.name}</td>
                                            <td className={`${tdCls} text-right tabular-nums`}>{count(row.stats.total)}</td>
                                            <td className={`${tdCls} text-right tabular-nums text-muted`}>{count(row.inCrmCount)}</td>
                                            <td className={`${tdCls} text-right tabular-nums`}>{count(row.stats.asked)}</td>
                                            <td className={`${tdCls} text-right tabular-nums`}>
                                                {count(row.stats.answered)}
                                                {row.stats.responseRate !== null && (
                                                    <span className="text-muted"> ({row.stats.responseRate}%)</span>
                                                )}
                                            </td>
                                            <td className={`${tdCls} text-right tabular-nums font-semibold text-status-confirmed`}>
                                                {count(row.stats.working)}
                                                {row.stats.employmentRate !== null && (
                                                    <span className="font-normal text-muted"> ({row.stats.employmentRate}%)</span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

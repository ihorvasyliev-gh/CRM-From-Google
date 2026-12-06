import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Calendar, CalendarDays, CheckCircle2, Clock, MapPin, Pin, Search, Users } from 'lucide-react';
import type { ViewerUpcomingCourse } from '../lib/types';
import { formatTimeRange } from '../lib/courseSessions';
import { placeHref } from '../lib/maps';
import { formatLocalDate, todayISO, formatDisplayDate } from '../lib/dateUtils';
import { usePersistentState } from '../hooks/usePersistentState';
import { useViewerCourses, useViewerUpcoming } from './Viewer/useViewerData';
import { EmptyState, ErrorState, StatusDistributionBar } from './Viewer/ViewerUI';
import { daysFromToday, pluralize, relativeDay, weekdayDate } from './Viewer/viewerUtils';
import PublicLinksCard from './Dashboard/PublicLinksCard';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');

function greeting(): string {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
}

type Bucket = 'Today' | 'Tomorrow' | 'Next 7 days' | 'Next 2 weeks' | 'Later';
function bucketOf(date: string): Bucket {
    const diff = daysFromToday(date) ?? 0;
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff < 7) return 'Next 7 days';
    if (diff < 14) return 'Next 2 weeks';
    return 'Later';
}

export default function ViewerHome({ onOpenSearch }: { onOpenSearch?: () => void }) {
    const navigate = useNavigate();
    const { data: courses = [], isLoading: loadingCourses, error: coursesError, refetch: refetchCourses } = useViewerCourses();
    const { data: upcoming = [], isLoading: loadingUpcoming, error: upcomingError, refetch: refetchUpcoming } = useViewerUpcoming();
    const [pinned] = usePersistentState<string[]>('viewer_pinned_courses', [], { storage: 'local', validate: isStringArray });

    const openSession = (s: ViewerUpcomingCourse) => navigate(`/courses/${s.course_id}?date=${s.course_date}`);

    const activeCourses = useMemo(() => courses.filter(c => !c.archived_at), [courses]);

    const groups = useMemo(() => {
        const map = new Map<Bucket, ViewerUpcomingCourse[]>();
        for (const s of upcoming) {
            const b = bucketOf(s.course_date);
            const list = map.get(b);
            if (list) list.push(s);
            else map.set(b, [s]);
        }
        return (['Today', 'Tomorrow', 'Next 7 days', 'Next 2 weeks', 'Later'] as Bucket[])
            .filter(b => map.has(b))
            .map(b => ({ bucket: b, sessions: map.get(b)! }));
    }, [upcoming]);

    const stats = useMemo(() => {
        const next14 = upcoming.filter(s => (daysFromToday(s.course_date) ?? 99) < 14);
        return {
            sessions: next14.length,
            confirmed: next14.reduce((s, x) => s + x.confirmed_count, 0),
            pending: next14.reduce((s, x) => s + x.pending_count, 0),
            awaiting: activeCourses.reduce((s, c) => s + c.pending_approval_count, 0),
            queue: activeCourses.reduce((s, c) => s + c.requested_count, 0),
        };
    }, [upcoming, activeCourses]);

    const attention = activeCourses.filter(c => c.pending_approval_count > 0).sort((a, b) => b.pending_approval_count - a.pending_approval_count);
    // One course: straight to its "Awaiting approval" tab; several: the course list, those courses first
    const openAwaiting = () => navigate(attention.length === 1 ? `/courses/${attention[0].id}?status=awaiting` : '/courses?sort=pending');
    const pinnedCourses = courses.filter(c => pinned.includes(c.id));
    const quickCourses = pinnedCourses.length > 0
        ? pinnedCourses
        : [...activeCourses].sort((a, b) => (b.total_count - b.completed_count) - (a.total_count - a.completed_count)).slice(0, 5);

    return (
        <div className="max-w-7xl mx-auto w-full space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                    <p className="text-xs font-semibold text-muted">{formatDisplayDate(todayISO())}</p>
                    <h1 className="text-2xl sm:text-[28px] font-bold tracking-tight text-primary leading-tight">{greeting()}</h1>
                </div>
                <button
                    type="button"
                    onClick={onOpenSearch}
                    className="sm:hidden group flex items-center gap-2 h-10 px-3 w-full bg-surface border border-border-subtle hover:border-brand-500/40 rounded-xl text-sm text-muted shadow-card transition-colors"
                >
                    <Search size={16} className="group-hover:text-brand-500" />
                    <span className="flex-1 text-left">Find a student or course…</span>
                </button>
            </div>

            {/* KPI tiles */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatTile label="Sessions · next 14 days" value={upcomingError ? null : stats.sessions} icon={<CalendarDays size={16} />} tone="brand" loading={loadingUpcoming} hint="Course days coming up" onClick={() => document.getElementById('viewer-upcoming')?.scrollIntoView({ behavior: 'smooth' })} />
                <StatTile label="Confirmed attendees" value={upcomingError ? null : stats.confirmed} icon={<CheckCircle2 size={16} />} tone="emerald" loading={loadingUpcoming} hint={stats.pending ? `+${stats.pending} awaiting reply` : 'Next 14 days'} />
                <StatTile label="Waiting for a place" value={coursesError ? null : stats.queue} icon={<Users size={16} />} tone="amber" loading={loadingCourses} hint="In course queues" onClick={() => navigate('/students?status=requested')} />
                <StatTile label="Awaiting admin approval" value={coursesError ? null : stats.awaiting} icon={<Clock size={16} />} tone="violet" loading={loadingCourses} hint="Completion requests" onClick={stats.awaiting > 0 && !coursesError ? openAwaiting : undefined} />
            </div>

            <PublicLinksCard className="lg:hidden" />

            {(coursesError || upcomingError) && (
                <ErrorState title="Some data failed to load" error={coursesError || upcomingError} onRetry={() => { refetchCourses(); refetchUpcoming(); }} />
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Upcoming sessions */}
                <section id="viewer-upcoming" className="lg:col-span-2 space-y-3 scroll-mt-20">
                    <div className="flex items-center justify-between">
                        <h2 className="text-sm font-bold text-primary flex items-center gap-2"><Calendar size={15} className="text-brand-500" /> Upcoming sessions</h2>
                        <button type="button" onClick={() => navigate('/courses')} className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline">All courses</button>
                    </div>
                    {loadingUpcoming ? (
                        <div className="bg-surface rounded-2xl border border-border-subtle p-4 space-y-3">
                            {[0, 1, 2, 3].map(i => <div key={i} className="h-12 bg-muted/10 rounded-xl animate-pulse" />)}
                        </div>
                    ) : groups.length === 0 ? (
                        upcomingError ? null : (
                            <EmptyState icon={<Calendar size={22} />} title="No upcoming sessions" description="New course dates will show up here." />
                        )
                    ) : (
                        <div className="space-y-4">
                            {groups.map(({ bucket, sessions }) => (
                                <div key={bucket} className="space-y-1.5">
                                    <h3 className={`text-xs font-bold uppercase tracking-wider ${bucket === 'Today' ? 'text-status-confirmed' : 'text-muted'}`}>
                                        {bucket} <span className="text-muted font-semibold normal-case tracking-normal">· {pluralize(sessions.length, 'session')}</span>
                                    </h3>
                                    <div className="bg-surface rounded-2xl border border-border-subtle divide-y divide-border-subtle shadow-card overflow-hidden">
                                        {sessions.map(s => <SessionRow key={`${s.course_id}-${s.course_date}`} session={s} onOpen={() => openSession(s)} />)}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                {/* Side column */}
                <aside className="space-y-6">
                    <PublicLinksCard className="hidden lg:block" />

                    {attention.length > 0 && (
                        <section className="space-y-2">
                            <h2 className="text-sm font-bold text-primary flex items-center gap-2"><Clock size={15} className="text-amber-500" /> Awaiting admin approval</h2>
                            <div className="bg-surface rounded-2xl border border-border-subtle divide-y divide-border-subtle shadow-card overflow-hidden">
                                {attention.map(c => (
                                    <button key={c.id} type="button" onClick={() => navigate(`/courses/${c.id}?status=awaiting`)} className="w-full flex items-center gap-2 px-4 py-2.5 text-left hover:bg-surface-elevated/60 transition-colors group">
                                        <span className="flex-1 min-w-0 text-sm font-medium text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400">{c.name}</span>
                                        <span className="px-2 py-0.5 rounded-full text-xs font-bold status-pill-requested tabular-nums">{c.pending_approval_count}</span>
                                    </button>
                                ))}
                            </div>
                        </section>
                    )}

                    <section className="space-y-2">
                        <h2 className="text-sm font-bold text-primary flex items-center gap-2">
                            {pinnedCourses.length > 0 ? <><Pin size={15} className="text-brand-500" /> Pinned courses</> : <><BookOpen size={15} className="text-brand-500" /> Most active courses</>}
                        </h2>
                        {loadingCourses ? (
                            <div className="bg-surface rounded-2xl border border-border-subtle p-4 space-y-3">{[0, 1, 2].map(i => <div key={i} className="h-10 bg-muted/10 rounded-xl animate-pulse" />)}</div>
                        ) : coursesError ? null : quickCourses.length === 0 ? (
                            <EmptyState className="py-8!" icon={<BookOpen size={20} />} title="No courses yet" description="Courses will show up here once an admin adds them." />
                        ) : (
                            <div className="bg-surface rounded-2xl border border-border-subtle divide-y divide-border-subtle shadow-card overflow-hidden">
                                {quickCourses.map(c => (
                                    <button key={c.id} type="button" onClick={() => navigate(`/courses/${c.id}`)} className="w-full px-4 py-3 text-left hover:bg-surface-elevated/60 transition-colors group space-y-1.5">
                                        <div className="flex items-center gap-2">
                                            <span className="flex-1 min-w-0 text-sm font-semibold text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400">{c.name}</span>
                                            <span className="text-xs text-muted tabular-nums">{c.total_count}</span>
                                            <ArrowRight size={13} className="text-muted group-hover:translate-x-0.5 transition-transform" />
                                        </div>
                                        <StatusDistributionBar counts={{ confirmed: c.confirmed_count, invited: c.invited_count, requested: c.requested_count, completed: c.completed_count }} />
                                    </button>
                                ))}
                            </div>
                        )}
                        {pinnedCourses.length === 0 && activeCourses.length > 0 && (
                            <p className="text-xs text-muted">Tip: pin courses on the Courses page to keep them here.</p>
                        )}
                    </section>
                </aside>
            </div>
        </div>
    );
}

const TONES = {
    brand: 'text-brand-600 dark:text-brand-400 bg-brand-500/10',
    emerald: 'text-status-confirmed bg-emerald-500/10',
    amber: 'text-status-requested bg-amber-500/10',
    violet: 'text-status-completed bg-violet-500/10',
};

function StatTile({ label, value, icon, tone, loading, hint, onClick }: {
    label: string; value: number | null; icon: ReactNode; tone: keyof typeof TONES; loading: boolean; hint?: string; onClick?: () => void;
}) {
    const Tag = onClick ? 'button' : 'div';
    return (
        <Tag
            {...(onClick ? { type: 'button' as const, onClick } : {})}
            className={`text-left bg-surface rounded-2xl border border-border-subtle p-4 shadow-card ${onClick ? 'hover:border-brand-500/40 hover:shadow-card-hover transition-all' : ''}`}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted leading-tight">{label}</span>
                <span className={`p-1.5 rounded-lg shrink-0 ${TONES[tone]}`}>{icon}</span>
            </div>
            {loading ? (
                <div className="h-7 w-12 bg-muted/15 rounded-lg animate-pulse mt-2" />
            ) : (
                <div className="text-2xl font-bold text-primary tabular-nums mt-1">
                    {value ?? <span className="text-muted" aria-label="Not available">—</span>}
                </div>
            )}
            {!loading && (value === null
                ? <div className="text-xs text-status-rejected mt-0.5">Couldn't load</div>
                : hint && <div className="text-xs text-muted mt-0.5">{hint}</div>)}
        </Tag>
    );
}

function SessionRow({ session, onOpen }: { session: ViewerUpcomingCourse; onOpen: () => void }) {
    const diff = daysFromToday(session.course_date) ?? 0;
    const d = new Date(`${session.course_date}T12:00:00`);
    const total = session.confirmed_count + session.pending_count;
    const timeLabel = formatTimeRange(session.start_time, session.end_time);
    const mapHref = placeHref(session.location);
    const dayCount = session.days && session.days.length > 1 ? session.days.length : 0;

    return (
        <div
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpen();
                }
            }}
            className="w-full flex items-center gap-3 px-3 sm:px-4 py-3 text-left hover:bg-surface-elevated/60 focus-visible:outline-hidden focus-visible:bg-surface-elevated cursor-pointer transition-colors group"
        >
            <div className={`w-11 shrink-0 rounded-xl text-center py-1 border ${diff <= 1 ? 'bg-emerald-500/10 border-emerald-500/25 text-status-confirmed' : 'bg-surface-elevated border-border-subtle text-primary'}`}>
                <div className="text-[9px] font-bold uppercase leading-none mt-0.5">{formatLocalDate(d, { weekday: 'short' })}</div>
                <div className="text-base font-bold leading-tight tabular-nums">{d.getDate()}</div>
                <div className="text-[9px] font-semibold uppercase leading-none mb-0.5 opacity-80">{formatLocalDate(d, { month: 'short' })}</div>
            </div>
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3">
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-semibold text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400">{session.course_name}</span>
                        {dayCount > 1 && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[11px] font-semibold bg-brand-500/10 text-brand-700 dark:text-brand-300">
                                {dayCount} days
                            </span>
                        )}
                    </div>
                    <div className="text-xs text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{weekdayDate(session.course_date)} · {relativeDay(session.course_date)}</span>
                        {timeLabel && (
                            <span className="inline-flex items-center gap-1 text-primary/80 font-medium">
                                <Clock size={11} className="text-muted shrink-0" />
                                {timeLabel}
                            </span>
                        )}
                        {session.location && (
                            mapHref ? (
                                <a
                                    href={mapHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={e => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 text-brand-600 dark:text-brand-400 hover:underline truncate max-w-[220px]"
                                    title={session.location}
                                >
                                    <MapPin size={11} className="shrink-0" />
                                    <span className="truncate">{session.location}</span>
                                </a>
                            ) : (
                                <span className="inline-flex items-center gap-1 truncate max-w-[220px]" title={session.location}>
                                    <MapPin size={11} className="shrink-0" />
                                    <span className="truncate">{session.location}</span>
                                </span>
                            )
                        )}
                    </div>
                </div>
                <div className="flex items-center flex-wrap gap-1.5 shrink-0 text-xs font-bold tabular-nums">
                    {session.max_capacity != null ? (
                        <span
                            className={`px-2 py-0.5 rounded-full ${session.is_full ? 'status-pill-rejected' : 'status-pill-confirmed'}`}
                            title={session.is_full ? `Full — ${session.max_capacity} places` : `Confirmed of ${session.max_capacity} places`}
                        >
                            {session.confirmed_count}/{session.max_capacity}
                            <span className="font-semibold">{session.is_full ? ' full' : ' confirmed'}</span>
                        </span>
                    ) : (
                        <span className="px-2 py-0.5 rounded-full status-pill-confirmed" title="Confirmed">{session.confirmed_count}<span className="font-semibold"> confirmed</span></span>
                    )}
                    {session.pending_count > 0 && (
                        <span className="px-2 py-0.5 rounded-full status-pill-invited" title="Invited, waiting for a reply">{session.pending_count}<span className="font-semibold"> pending</span></span>
                    )}
                    {total === 0 && <span className="text-muted font-medium">No bookings</span>}
                </div>
            </div>
            <ArrowRight size={14} className="text-muted shrink-0 hidden sm:block group-hover:translate-x-0.5 transition-transform" />
        </div>
    );
}

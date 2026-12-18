import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CalendarDays, Clock, Hourglass, Mail, MapPin, Moon, RefreshCw, Sun, Users } from 'lucide-react';
import { IconButton } from './ui/Button';
import { TooltipProvider } from './ui/Tooltip';
import { useTheme } from '../hooks/useTheme';
import { useOrgContact } from '../lib/orgContact';
import { daysBetween, formatDayDateShort, formatLocalDate } from '../lib/dateUtils';
import { dayTime, formatTimeRange, hasDayOverrides, sessionDays, weeklySummary } from '../lib/courseSessions';
import { placeHref } from '../lib/maps';
import {
    fetchPublicSchedule, placesOf, ScheduleUnavailableError, whenLabel,
    type QueueLanguage, type ScheduleCourse, type ScheduleDate,
} from '../lib/publicSchedule';

/**
 * /schedule: every upcoming course date, open to anyone with the link. For each course, its
 * places, how many people are confirmed for each date, and how many are waiting (the queue).
 * Pending invitations are not shown. The numbers refresh by themselves every minute.
 */

const REFRESH_MS = 60_000;

const FMT_TIME = { hour: '2-digit', minute: '2-digit' } as const;

function DateBadge({ date }: { date: string }) {
    const d = new Date(`${date}T12:00:00`);
    const when = whenLabel(date);
    const soon = when === 'Today' || when === 'Tomorrow';
    return (
        <div
            aria-hidden="true"
            className={`w-12 shrink-0 rounded-xl text-center py-1 border ${
                soon ? 'bg-emerald-500/10 border-emerald-500/25 text-status-confirmed' : 'bg-surface-elevated border-border-subtle text-primary'
            }`}
        >
            <div className="text-[10px] font-bold uppercase leading-none mt-0.5">{formatLocalDate(d, { weekday: 'short' })}</div>
            <div className="text-lg font-bold leading-tight tabular-nums">{d.getDate()}</div>
            <div className="text-[10px] font-semibold uppercase leading-none mb-0.5 opacity-80">{formatLocalDate(d, { month: 'short' })}</div>
        </div>
    );
}

function Place({ place }: { place: string }) {
    const href = placeHref(place);
    const inner = (
        <>
            <MapPin size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{place}</span>
        </>
    );
    return href ? (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={place}
            className="inline-flex items-center gap-1 min-w-0 max-w-full text-brand-700 dark:text-brand-300 hover:underline underline-offset-2"
        >
            {inner}
        </a>
    ) : (
        <span className="inline-flex items-center gap-1 min-w-0 max-w-full" title={place}>{inner}</span>
    );
}

/** "4 of 12 confirmed", a bar, and "8 places left" (or "Full") */
function Places({ capacity, confirmed }: { capacity: number | null; confirmed: number }) {
    const { left, state, pct } = placesOf(capacity, confirmed);
    if (capacity == null || left == null) {
        return (
            <div className="text-sm">
                <span className="font-semibold text-primary tabular-nums">{confirmed}</span>
                <span className="text-muted"> confirmed</span>
            </div>
        );
    }
    const bar = state === 'full' ? 'bg-danger' : state === 'filling' ? 'bg-warning' : 'bg-success';
    const tone = state === 'full' ? 'text-status-rejected' : state === 'filling' ? 'text-status-requested' : 'text-status-confirmed';
    return (
        <div className="text-sm">
            <div className="flex items-baseline justify-between gap-3">
                <span className="text-muted whitespace-nowrap">
                    <strong className="text-primary tabular-nums">{confirmed}</strong> of <strong className="text-primary tabular-nums">{capacity}</strong> confirmed
                </span>
                <span className={`text-xs font-semibold whitespace-nowrap ${tone}`}>
                    {state === 'full' ? 'Full' : `${left} ${left === 1 ? 'place' : 'places'} left`}
                </span>
            </div>
            <div
                className="h-2 mt-1.5 w-full rounded-full bg-surface-elevated ring-1 ring-inset ring-border-subtle overflow-hidden"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={capacity}
                aria-valuenow={Math.min(confirmed, capacity)}
                aria-label={`${confirmed} of ${capacity} places confirmed`}
            >
                <div className={`h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

/** The days, the time and the place of one course date */
function DateDetails({ item }: { item: ScheduleDate }) {
    const { session, lastDay } = item;
    const days = sessionDays(session);
    const weekly = weeklySummary(session);
    const time = hasDayOverrides(session) && days.length > 1
        ? 'Times vary by day'
        : formatTimeRange(dayTime(session, days[0]).start, dayTime(session, days[0]).end);
    const when = whenLabel(session.date);
    // Every day in a row at the same time is already said by "Wed 6 Jan – Fri 8 Jan · 3 days"
    const inARow = daysBetween(session.date, lastDay) + 1 === days.length && !hasDayOverrides(session);
    const dayList = days.length > 1 && !weekly && !inARow
        ? days.map(d => {
            const own = hasDayOverrides(session) ? formatTimeRange(dayTime(session, d).start, dayTime(session, d).end) : '';
            return `${formatDayDateShort(d.date)}${own ? ` ${own}` : ''}`;
        }).join(' · ')
        : '';

    return (
        <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-semibold text-primary">
                    {formatDayDateShort(session.date)}
                    {lastDay !== session.date && <> – {formatDayDateShort(lastDay)}</>}
                </span>
                {days.length > 1 && (
                    <span className="px-1.5 py-0.5 rounded-md text-[11px] font-semibold bg-brand-500/10 text-brand-700 dark:text-brand-300">
                        {weekly ? `${weekly.weeks} weeks` : `${days.length} days`}
                    </span>
                )}
                {when && <span className="text-xs text-muted">{when}</span>}
            </div>
            <div className="mt-0.5 text-xs text-secondary flex flex-wrap items-center gap-x-3 gap-y-0.5 min-w-0">
                {weekly && <span>Every {weekly.weekday}</span>}
                {time && (
                    <span className="inline-flex items-center gap-1">
                        <Clock size={12} className="text-muted shrink-0" aria-hidden="true" />
                        {time}
                    </span>
                )}
                {session.location && <Place place={session.location} />}
            </div>
            {dayList && <p className="mt-0.5 text-xs text-muted">{dayList}</p>}
        </div>
    );
}

function Languages({ languages, className = '' }: { languages: QueueLanguage[]; className?: string }) {
    // One language, English: nothing to tell apart
    if (languages.length === 0 || (languages.length === 1 && languages[0].language === 'English')) return null;
    return (
        <ul className={`flex flex-wrap gap-1.5 ${className}`} aria-label="Waiting by language">
            {languages.map(l => (
                <li key={l.language} className="px-2 py-0.5 rounded-md text-xs bg-surface-elevated border border-border-subtle text-secondary">
                    {l.language} <span className="font-semibold text-primary tabular-nums">{l.count}</span>
                </li>
            ))}
        </ul>
    );
}

function QueuePill({ queue }: { queue: number }) {
    if (queue === 0) return <span className="text-xs text-muted whitespace-nowrap">Nobody waiting</span>;
    return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold status-pill-requested whitespace-nowrap">
            <Hourglass size={12} aria-hidden="true" />
            <span className="tabular-nums">{queue}</span> waiting
        </span>
    );
}

function CourseCard({ course }: { course: ScheduleCourse }) {
    return (
        <section aria-label={course.name} className="bg-surface rounded-2xl border border-border-subtle shadow-card overflow-hidden">
            <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-border-subtle">
                <div className="flex items-start justify-between gap-3">
                    <h2 className="text-base sm:text-lg font-bold text-primary tracking-tight leading-snug min-w-0 wrap-break-word">{course.name}</h2>
                    <div className="shrink-0 pt-0.5"><QueuePill queue={course.queue} /></div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
                    <span className="inline-flex items-center gap-1">
                        <Users size={13} aria-hidden="true" />
                        {course.capacity != null ? `${course.capacity} places on each date` : 'No limit on places'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <CalendarDays size={13} aria-hidden="true" />
                        {course.dates.length === 1 ? '1 date' : `${course.dates.length} dates`}
                    </span>
                    <Languages languages={course.languages} />
                </div>
            </div>
            <ul className="divide-y divide-border-subtle">
                {course.dates.map(item => (
                    <li key={item.session.date} className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                            <DateBadge date={item.session.date} />
                            <DateDetails item={item} />
                        </div>
                        <div className="sm:w-56 shrink-0 pl-15 sm:pl-0">
                            <Places capacity={course.capacity} confirmed={item.confirmed} />
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function WaitingList({ courses }: { courses: ScheduleCourse[] }) {
    return (
        <section aria-labelledby="schedule-waiting" className="bg-surface rounded-2xl border border-border-subtle shadow-card overflow-hidden">
            <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-border-subtle">
                <h2 id="schedule-waiting" className="text-base font-bold text-primary tracking-tight">Waiting for a date</h2>
                <p className="text-xs text-muted mt-0.5">People are waiting for these courses, and no date is set yet.</p>
            </div>
            <ul className="divide-y divide-border-subtle">
                {courses.map(c => (
                    <li key={c.name} className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-primary wrap-break-word">{c.name}</p>
                            {c.capacity != null && <p className="text-xs text-muted">{c.capacity} places on each date</p>}
                        </div>
                        <Languages languages={c.languages} />
                        <QueuePill queue={c.queue} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

function Stat({ label, value }: { label: string; value: number }) {
    return (
        <div className="bg-surface rounded-2xl border border-border-subtle shadow-card px-3 sm:px-4 py-2.5 sm:py-3">
            <div className="text-xl sm:text-2xl font-bold text-primary tabular-nums leading-tight">{value}</div>
            <div className="text-xs text-muted leading-tight mt-0.5">{label}</div>
        </div>
    );
}

function LoadingCards() {
    return (
        <div className="space-y-4" aria-busy="true" aria-label="Loading">
            {[0, 1, 2].map(i => (
                <div key={i} className="bg-surface rounded-2xl border border-border-subtle shadow-card p-5 animate-pulse">
                    <div className="h-5 w-1/3 bg-muted/15 rounded-sm" />
                    <div className="h-3 w-1/4 bg-muted/10 rounded-sm mt-2.5" />
                    <div className="mt-5 flex items-center gap-3">
                        <div className="w-12 h-14 rounded-xl bg-muted/15" />
                        <div className="flex-1 space-y-2">
                            <div className="h-3.5 bg-muted/15 rounded-sm w-1/3" />
                            <div className="h-3 bg-muted/10 rounded-sm w-1/2" />
                        </div>
                        <div className="hidden sm:block w-56 h-6 bg-muted/10 rounded-sm" />
                    </div>
                </div>
            ))}
        </div>
    );
}

function Notice({ icon: Icon, title, children, action }: {
    icon: typeof CalendarClock;
    title: string;
    children?: ReactNode;
    action?: ReactNode;
}) {
    return (
        <div className="bg-surface rounded-2xl border border-dashed border-border-strong/60 px-6 py-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-surface-elevated border border-border-subtle text-muted mx-auto flex items-center justify-center mb-3">
                <Icon size={22} aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-primary">{title}</h2>
            {children && <p className="text-sm text-muted mt-1 max-w-sm mx-auto">{children}</p>}
            {action && <div className="mt-4 flex justify-center">{action}</div>}
        </div>
    );
}

export default function PublicSchedule() {
    const { darkMode, toggleDarkMode } = useTheme();
    const org = useOrgContact();
    const query = useQuery({
        queryKey: ['public_course_schedule'],
        queryFn: fetchPublicSchedule,
        refetchInterval: REFRESH_MS,
        refetchOnWindowFocus: true,
        staleTime: 30_000,
    });

    useEffect(() => {
        document.title = 'Upcoming courses · Cork City Partnership';
    }, []);

    const schedule = query.data;
    const dateCount = schedule?.upcoming.reduce((n, c) => n + c.dates.length, 0) ?? 0;
    const confirmedCount = schedule?.upcoming.reduce((n, c) => n + c.dates.reduce((m, d) => m + d.confirmed, 0), 0) ?? 0;
    const waitingCount = schedule ? [...schedule.upcoming, ...schedule.waiting].reduce((n, c) => n + c.queue, 0) : 0;
    const updated = query.dataUpdatedAt ? formatLocalDate(new Date(query.dataUpdatedAt), FMT_TIME) : '';
    const empty = !!schedule && schedule.upcoming.length === 0 && schedule.waiting.length === 0;

    const refresh = (
        <IconButton
            label="Refresh"
            title="Refresh now"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
        >
            <RefreshCw size={16} className={query.isFetching ? 'animate-spin' : ''} />
        </IconButton>
    );

    return (
        <TooltipProvider delayDuration={100}>
            <div className="min-h-screen min-h-dvh w-full bg-background text-primary flex flex-col">
                <header className="sticky top-0 z-20 bg-background/85 backdrop-blur-md backdrop-saturate-150 border-b border-border-subtle">
                    <div className="max-w-4xl mx-auto h-14 px-3 sm:px-6 flex items-center gap-3 min-w-0">
                        <span className="rounded-lg bg-white px-2 py-1 shadow-xs ring-1 ring-black/5 shrink-0">
                            <img src="/logos-banner-sm.webp" alt="Cork City Partnership · SICAP" width={800} height={154} className="h-8 w-auto" />
                        </span>
                        <span className="hidden sm:block text-sm font-semibold text-primary tracking-tight truncate">Upcoming courses</span>
                        <div className="ml-auto flex items-center gap-1">
                            {refresh}
                            <IconButton label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleDarkMode}>
                                {darkMode ? <Sun size={17} /> : <Moon size={17} />}
                            </IconButton>
                        </div>
                    </div>
                </header>

                <main className="flex-1 w-full max-w-4xl mx-auto px-3 pt-5 pb-16 sm:px-6 sm:pt-8 space-y-5">
                    <div>
                        <h1 className="text-2xl sm:text-3xl font-bold text-primary tracking-tight">Upcoming courses</h1>
                        <p className="text-sm text-secondary mt-1.5 max-w-2xl leading-relaxed">
                            Every course date from today: how many places it has, how many people are confirmed,
                            and how many are waiting for the course.
                        </p>
                        {updated && (
                            <p className="text-xs text-muted mt-1.5" aria-live="polite">
                                {query.isError
                                    ? <span className="text-status-requested">Couldn't refresh: these are the numbers from {updated}</span>
                                    : <>Updated at {updated} · refreshes every minute</>}
                            </p>
                        )}
                    </div>

                    {query.isPending ? (
                        <LoadingCards />
                    ) : query.error instanceof ScheduleUnavailableError ? (
                        <Notice icon={CalendarClock} title="Not available yet">
                            The course list isn't switched on yet. Please check back later.
                        </Notice>
                    ) : query.isError && !schedule ? (
                        <Notice
                            icon={CalendarClock}
                            title="Couldn't load the courses"
                            action={
                                <button
                                    type="button"
                                    onClick={() => void query.refetch()}
                                    className="inline-flex items-center gap-2 h-9 px-4 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold transition-colors"
                                >
                                    <RefreshCw size={14} aria-hidden="true" /> Try again
                                </button>
                            }
                        >
                            Check your connection and try again.
                        </Notice>
                    ) : empty ? (
                        <Notice icon={CalendarDays} title="No upcoming courses right now">
                            New dates appear here as soon as they are set.
                        </Notice>
                    ) : schedule && (
                        <>
                            <div className="grid grid-cols-3 gap-2 sm:gap-3">
                                <Stat label={dateCount === 1 ? 'course date' : 'course dates'} value={dateCount} />
                                <Stat label="confirmed" value={confirmedCount} />
                                <Stat label="waiting" value={waitingCount} />
                            </div>
                            {schedule.upcoming.map(course => <CourseCard key={course.name} course={course} />)}
                            {schedule.waiting.length > 0 && <WaitingList courses={schedule.waiting} />}
                        </>
                    )}

                    <footer className="pt-2 text-center text-xs text-muted space-y-1">
                        <p>
                            Confirmed: people who have a place on that date. Waiting: people who asked for the course
                            and have not been offered a place yet, each counted once per course.
                        </p>
                        <a
                            href={`mailto:${org.organizerEmail}?subject=${encodeURIComponent('Upcoming courses')}`}
                            className="hit-area inline-flex items-center gap-1.5 text-brand-700 dark:text-brand-300 hover:underline underline-offset-2"
                        >
                            <Mail size={12} aria-hidden="true" /> {org.organizerEmail}
                        </a>
                    </footer>
                </main>
            </div>
        </TooltipProvider>
    );
}

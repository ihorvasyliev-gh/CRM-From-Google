// ─── The public page of upcoming courses (/schedule, migration 117) ───
// get_public_course_schedule() returns one row per upcoming course date (from today on), and one
// row with no date for a course that has people waiting but no date yet. Only counts come back:
// places, people confirmed for each date and the waiting queue. Pending invitations are never in it.
import { supabase } from './supabase';
import { COLLATOR, daysBetween, todayISO } from './dateUtils';
import { sessionFromRow, sessionLastDay, type CourseSession } from './courseSessions';

export interface ScheduleRow {
    course_name: string;
    max_capacity: number | null;
    queue_count: number | string | null;
    queue_languages: unknown;
    course_date: string | null;
    start_time: string | null;
    end_time: string | null;
    location: string | null;
    days: unknown;
    confirmed_count: number | string | null;
}

export interface QueueLanguage {
    language: string;
    count: number;
}

export interface ScheduleDate {
    session: CourseSession;
    /** Last day: the same as session.date for a one-day course */
    lastDay: string;
    confirmed: number;
}

export interface ScheduleCourse {
    name: string;
    /** null = no limit */
    capacity: number | null;
    /** People waiting, each once */
    queue: number;
    /** Waiting per language, largest first */
    languages: QueueLanguage[];
    /** Upcoming dates, soonest first (empty: waiting for a date) */
    dates: ScheduleDate[];
}

export interface Schedule {
    /** Courses with an upcoming date, the soonest first */
    upcoming: ScheduleCourse[];
    /** Courses with people waiting and no date yet, the longest queue first */
    waiting: ScheduleCourse[];
}

/** The database has no get_public_course_schedule() yet (migration 117 not run) */
export class ScheduleUnavailableError extends Error {
    /** Not worth retrying (see shouldRetryQuery) */
    readonly code = 'PGRST202';
    constructor() {
        super('The course schedule is not available yet.');
        this.name = 'ScheduleUnavailableError';
    }
}

const toCount = (value: unknown): number => {
    const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

function parseLanguages(raw: unknown): QueueLanguage[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .map(item => {
            const language = typeof item?.language === 'string' ? item.language.trim() : '';
            return { language, count: toCount(item?.count) };
        })
        .filter(l => l.language && l.count > 0)
        .sort((a, b) => b.count - a.count || COLLATOR.compare(a.language, b.language));
}

/** Rows of get_public_course_schedule() → courses with their dates. */
export function groupSchedule(rows: ScheduleRow[]): Schedule {
    const byName = new Map<string, ScheduleCourse>();
    for (const row of rows) {
        const name = typeof row.course_name === 'string' ? row.course_name.trim() : '';
        if (!name) continue;
        let course = byName.get(name);
        if (!course) {
            const capacity = row.max_capacity == null ? null : Number(row.max_capacity);
            course = {
                name,
                capacity: capacity != null && Number.isFinite(capacity) && capacity > 0 ? capacity : null,
                queue: toCount(row.queue_count),
                languages: parseLanguages(row.queue_languages),
                dates: [],
            };
            byName.set(name, course);
        }
        const session = row.course_date ? sessionFromRow(row) : null;
        if (session && !course.dates.some(d => d.session.date === session.date)) {
            course.dates.push({ session, lastDay: sessionLastDay(session) ?? session.date, confirmed: toCount(row.confirmed_count) });
        }
    }

    const courses = [...byName.values()];
    for (const c of courses) c.dates.sort((a, b) => a.session.date.localeCompare(b.session.date));
    const upcoming = courses
        .filter(c => c.dates.length > 0)
        .sort((a, b) => a.dates[0].session.date.localeCompare(b.dates[0].session.date) || COLLATOR.compare(a.name, b.name));
    const waiting = courses
        .filter(c => c.dates.length === 0 && c.queue > 0)
        .sort((a, b) => b.queue - a.queue || COLLATOR.compare(a.name, b.name));
    return { upcoming, waiting };
}

export async function fetchPublicSchedule(): Promise<Schedule> {
    const { data, error } = await supabase.rpc('get_public_course_schedule');
    if (error) {
        // PGRST202: no such function (the migration has not been run)
        if (error.code === 'PGRST202' || error.code === '42883') throw new ScheduleUnavailableError();
        throw error;
    }
    return groupSchedule(Array.isArray(data) ? (data as ScheduleRow[]) : []);
}

export type PlacesState = 'open' | 'filling' | 'full' | 'unlimited';

/** How full a course date is: places left, and whether to warn that it is filling up. */
export function placesOf(capacity: number | null, confirmed: number): { left: number | null; state: PlacesState; pct: number } {
    if (capacity == null) return { left: null, state: 'unlimited', pct: 0 };
    const left = Math.max(capacity - confirmed, 0);
    const pct = Math.min(100, Math.round((Math.min(confirmed, capacity) / capacity) * 100));
    if (left === 0) return { left, state: 'full', pct };
    return { left, state: left <= 3 || pct >= 75 ? 'filling' : 'open', pct };
}

/** "Today", "Tomorrow", "In 5 days", "In 3 weeks", "In 2 months" */
export function whenLabel(date: string, today = todayISO()): string {
    const diff = daysBetween(today, date);
    if (!Number.isFinite(diff) || diff < 0) return '';
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff < 14) return `In ${diff} days`;
    if (diff < 60) return `In ${Math.round(diff / 7)} weeks`;
    const months = Math.round(diff / 30);
    return `In ${months} month${months === 1 ? '' : 's'}`;
}

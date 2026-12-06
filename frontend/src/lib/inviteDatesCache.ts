import { supabase } from './supabase';
import { fetchAllPages } from './queries';
import { todayISO } from './dateUtils';
import {
    courseDateKey,
    SESSION_COLUMNS,
    sessionFromRow,
    sessionHasSchedule,
    type CourseSession,
} from './courseSessions';

export const INVITE_DATES_QUERY_KEY = ['invite_dates'] as const;

export interface InviteDateRecord {
    course_id: string;
    invite_date: string;
    start_time?: string | null;
    end_time?: string | null;
    location?: string | null;
    days?: unknown;
    reminder_sent_at?: string | null;
    reminder_tomorrow_sent_at?: string | null;
}

const UNIFIED_COLUMNS = `${SESSION_COLUMNS}, reminder_sent_at, reminder_tomorrow_sent_at`;
const UNIFIED_OR_FILTER =
    'start_time.not.is.null,end_time.not.is.null,location.not.is.null,days.not.is.null,reminder_sent_at.not.is.null,reminder_tomorrow_sent_at.not.is.null';

const EMPTY_SESSIONS: ReadonlyMap<string, CourseSession> = new Map();

function isMissingColumnOrTable(error: unknown): boolean {
    const err = error as { code?: string; message?: string } | null | undefined;
    if (!err) return false;
    if (err.code === '42703' || err.code === 'PGRST204' || err.code === '42P01' || err.code === 'PGRST205') return true;
    return /column .* does not exist|could not find the .* column/i.test(err.message ?? '');
}

async function fetchLegacyFallback(): Promise<InviteDateRecord[]> {
    const merged = new Map<string, InviteDateRecord>();
    const upsert = (courseId: string, date: string, patch: Partial<InviteDateRecord>) => {
        const key = courseDateKey(courseId, date);
        const existing = merged.get(key) ?? { course_id: courseId, invite_date: date };
        merged.set(key, { ...existing, ...patch });
    };

    const today = todayISO();
    const readSent = async (column: 'reminder_sent_at' | 'reminder_tomorrow_sent_at') => {
        try {
            const q = supabase.from('invite_dates').select('course_id, invite_date') as unknown as {
                not?: (col: string, op: string, val: unknown) => {
                    gte: (col: string, val: string) => PromiseLike<{ data: Array<{ course_id: string; invite_date: string }> | null; error: unknown }>;
                };
            };
            if (typeof q?.not !== 'function') return;
            const { data, error } = await q.not(column, 'is', null).gte('invite_date', today);
            if (error || !Array.isArray(data)) return;
            const stamp = new Date().toISOString();
            for (const row of data) {
                upsert(row.course_id, row.invite_date, { [column]: stamp });
            }
        } catch {
            // Column/table unavailable on older migrations
        }
    };

    const readSessions = async () => {
        try {
            const first = supabase.from('invite_dates').select(SESSION_COLUMNS) as unknown as {
                or?: (expr: string) => unknown;
            };
            if (typeof first?.or !== 'function') return;
            const rows = await fetchAllPages<InviteDateRecord>((from, to) =>
                supabase
                    .from('invite_dates')
                    .select(SESSION_COLUMNS)
                    .or('start_time.not.is.null,end_time.not.is.null,location.not.is.null,days.not.is.null')
                    .order('course_id')
                    .order('invite_date')
                    .range(from, to)
            );
            for (const row of rows) {
                if (typeof row.course_id === 'string' && typeof row.invite_date === 'string') {
                    upsert(row.course_id, row.invite_date, row);
                }
            }
        } catch {
            // Migration 79 not applied
        }
    };

    await Promise.all([
        readSent('reminder_sent_at'),
        readSent('reminder_tomorrow_sent_at'),
        readSessions(),
    ]);
    return Array.from(merged.values());
}

/**
 * Single shared query backing both course date schedules (`useCourseSessions`) and sent reminders
 * (`useSentReminders`), collapsing 3 simultaneous `invite_dates` requests on Dashboard / Board into 1.
 */
export async function fetchInviteDates(): Promise<InviteDateRecord[]> {
    try {
        const probe = supabase.from('invite_dates').select(UNIFIED_COLUMNS) as unknown as {
            or?: (expr: string) => unknown;
        };
        if (typeof probe?.or !== 'function') {
            return await fetchLegacyFallback();
        }
        return await fetchAllPages<InviteDateRecord>((from, to) =>
            supabase
                .from('invite_dates')
                .select(UNIFIED_COLUMNS, from === 0 ? { count: 'exact' } : undefined)
                .or(UNIFIED_OR_FILTER)
                .order('course_id')
                .order('invite_date')
                .range(from, to)
        );
    } catch (error) {
        if (isMissingColumnOrTable(error)) {
            return fetchLegacyFallback();
        }
        console.warn('invite_dates unavailable, attempting fallback:', error);
        return fetchLegacyFallback();
    }
}

export function projectCourseSessions(rows: InviteDateRecord[] | undefined): ReadonlyMap<string, CourseSession> {
    if (!rows || rows.length === 0) return EMPTY_SESSIONS;
    const map = new Map<string, CourseSession>();
    for (const row of rows) {
        const session = sessionFromRow(row as Parameters<typeof sessionFromRow>[0]);
        if (session && sessionHasSchedule(session) && typeof row.course_id === 'string') {
            map.set(courseDateKey(row.course_id, session.date), session);
        }
    }
    return map.size > 0 ? map : EMPTY_SESSIONS;
}

export function projectSentReminders(
    rows: InviteDateRecord[] | undefined,
    today = todayISO(),
): { weekKeys: string[]; dayBeforeKeys: string[] } {
    const weekKeys: string[] = [];
    const dayBeforeKeys: string[] = [];
    if (!rows || rows.length === 0) return { weekKeys, dayBeforeKeys };
    for (const row of rows) {
        if (!row.course_id || !row.invite_date) continue;
        const iso = row.invite_date.slice(0, 10);
        if (iso < today) continue;
        const key = courseDateKey(row.course_id, iso);
        if (row.reminder_sent_at) weekKeys.push(key);
        if (row.reminder_tomorrow_sent_at) dayBeforeKeys.push(key);
    }
    return { weekKeys, dayBeforeKeys };
}

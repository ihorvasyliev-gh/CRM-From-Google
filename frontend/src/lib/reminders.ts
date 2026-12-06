import { useMemo } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';
import { todayISO } from './dateUtils';
import { sessionKey } from '../components/Dashboard/dashboardUtils';
import {
    fetchInviteDates,
    INVITE_DATES_QUERY_KEY,
    projectSentReminders,
    type InviteDateRecord,
} from './inviteDatesCache';

export type ReminderKind = 'week' | 'dayBefore';

export const SENT_REMINDER_COLUMNS: Record<ReminderKind, 'reminder_sent_at' | 'reminder_tomorrow_sent_at'> = {
    week: 'reminder_sent_at',
    dayBefore: 'reminder_tomorrow_sent_at',
};

export const SENT_REMINDER_QUERY_KEYS = {
    week: ['reminders_sent'] as const,
    dayBefore: ['reminders_tomorrow_sent'] as const,
};

/** Keys (course + date) of upcoming dates whose reminder was marked as sent; none if the column is missing. */
export async function fetchSentReminderKeys(kind: ReminderKind): Promise<string[]> {
    const column = SENT_REMINDER_COLUMNS[kind];
    const migration = kind === 'dayBefore' ? 76 : 70;
    const { data, error } = await supabase
        .from('invite_dates')
        .select('course_id, invite_date')
        .not(column, 'is', null)
        .gte('invite_date', todayISO());
    if (error) {
        console.warn(`Sent reminders unavailable (is migration ${migration} applied?):`, error);
        return [];
    }
    return (data || []).map((d: { course_id: string; invite_date: string }) => sessionKey(d.course_id, d.invite_date));
}

/**
 * Marks or unmarks an attendance reminder as sent on `invite_dates` and optimistically updates the
 * unified `['invite_dates']` cache shared by Dashboard and EnrollmentBoard. Returns `{ ok, migration }`.
 */
export async function setReminderSentStatus(
    queryClient: QueryClient,
    courseId: string,
    date: string,
    dayBefore: boolean,
    sent: boolean,
): Promise<{ ok: boolean; migration: number }> {
    const kind: ReminderKind = dayBefore ? 'dayBefore' : 'week';
    const migration = dayBefore ? 76 : 70;
    const column = SENT_REMINDER_COLUMNS[kind];
    const value = sent ? new Date().toISOString() : null;
    const iso = date.slice(0, 10);

    const previousRows = queryClient.getQueryData<InviteDateRecord[]>(INVITE_DATES_QUERY_KEY);
    queryClient.setQueryData<InviteDateRecord[]>(INVITE_DATES_QUERY_KEY, (old = []) => {
        const idx = old.findIndex(r => r.course_id === courseId && r.invite_date.slice(0, 10) === iso);
        if (idx >= 0) {
            return old.map((r, i) => (i === idx ? { ...r, [column]: value } : r));
        }
        return [...old, { course_id: courseId, invite_date: iso, [column]: value }];
    });

    // Also update legacy per-kind cache keys if any caller populated them directly
    const legacyKey = SENT_REMINDER_QUERY_KEYS[kind];
    const previousLegacy = queryClient.getQueryData<string[]>(legacyKey);
    if (previousLegacy !== undefined) {
        const key = sessionKey(courseId, date);
        queryClient.setQueryData<string[]>(legacyKey, (old = []) =>
            sent ? (old.includes(key) ? old : [...old, key]) : old.filter(k => k !== key),
        );
    }

    const { error } = await supabase
        .from('invite_dates')
        .upsert({ course_id: courseId, invite_date: date, [column]: value }, { onConflict: 'course_id,invite_date' });

    if (error) {
        console.error(`Failed to ${sent ? 'mark' : 'unmark'} reminder as sent:`, error);
        if (previousRows !== undefined) {
            queryClient.setQueryData(INVITE_DATES_QUERY_KEY, previousRows);
        } else {
            void queryClient.invalidateQueries({ queryKey: INVITE_DATES_QUERY_KEY });
        }
        if (previousLegacy !== undefined) {
            queryClient.setQueryData(legacyKey, previousLegacy);
        }
        return { ok: false, migration };
    }
    return { ok: true, migration };
}

/** Shared hook reading upcoming dates marked as reminded (7-day and day-before) from the single `['invite_dates']` cache. */
export function useSentReminders(enabled = true) {
    const { data } = useQuery({
        queryKey: INVITE_DATES_QUERY_KEY,
        queryFn: fetchInviteDates,
        enabled,
    });

    const { weekKeys, dayBeforeKeys } = useMemo(() => projectSentReminders(data), [data]);
    const weekSet = useMemo(() => new Set(weekKeys), [weekKeys]);
    const dayBeforeSet = useMemo(() => new Set(dayBeforeKeys), [dayBeforeKeys]);

    return { weekKeys, dayBeforeKeys, weekSet, dayBeforeSet };
}

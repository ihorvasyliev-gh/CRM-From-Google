import { useMemo } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';
import { todayISO } from './dateUtils';
import { sessionKey } from '../components/Dashboard/dashboardUtils';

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
 * Marks or unmarks an attendance reminder as sent on `invite_dates` and updates the shared cache
 * used by both Dashboard and EnrollmentBoard. Returns `{ ok, migration }`.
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
    const key = sessionKey(courseId, date);
    const queryKey = SENT_REMINDER_QUERY_KEYS[kind];
    const previous = queryClient.getQueryData<string[]>(queryKey);

    queryClient.setQueryData<string[]>(queryKey, (old = []) => {
        if (sent) return old.includes(key) ? old : [...old, key];
        return old.filter(k => k !== key);
    });

    const column = SENT_REMINDER_COLUMNS[kind];
    const value = sent ? new Date().toISOString() : null;
    const { error } = await supabase
        .from('invite_dates')
        .upsert({ course_id: courseId, invite_date: date, [column]: value }, { onConflict: 'course_id,invite_date' });

    if (error) {
        console.error(`Failed to ${sent ? 'mark' : 'unmark'} reminder as sent:`, error);
        if (previous !== undefined) {
            queryClient.setQueryData(queryKey, previous);
        } else {
            queryClient.invalidateQueries({ queryKey });
        }
        return { ok: false, migration };
    }
    return { ok: true, migration };
}

/** Shared hook reading upcoming dates marked as reminded (7-day and day-before). */
export function useSentReminders(enabled = true) {
    const { data: weekKeys = [] } = useQuery({
        queryKey: SENT_REMINDER_QUERY_KEYS.week,
        queryFn: () => fetchSentReminderKeys('week'),
        staleTime: 30_000,
        enabled,
    });
    const { data: dayBeforeKeys = [] } = useQuery({
        queryKey: SENT_REMINDER_QUERY_KEYS.dayBefore,
        queryFn: () => fetchSentReminderKeys('dayBefore'),
        staleTime: 30_000,
        enabled,
    });

    const weekSet = useMemo(() => new Set(weekKeys), [weekKeys]);
    const dayBeforeSet = useMemo(() => new Set(dayBeforeKeys), [dayBeforeKeys]);

    return { weekKeys, dayBeforeKeys, weekSet, dayBeforeSet };
}

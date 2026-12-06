import { createElement, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { supabase } from './supabase';
import { INVITE_DATES_QUERY_KEY, type InviteDateRecord } from './inviteDatesCache';
import { useCourseSessions } from '../hooks/useCourseSessions';
import { setReminderSentStatus, useSentReminders } from './reminders';

vi.mock('./supabase', () => ({
    supabase: {
        from: vi.fn(),
    },
}));

function makeWrapper(client: QueryClient) {
    return ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children);
}

describe('unified invite_dates cache', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shares a single invite_dates query across useCourseSessions and useSentReminders', async () => {
        const range = vi.fn().mockResolvedValue({
            data: [
                {
                    course_id: 'c1',
                    invite_date: '2099-05-10',
                    start_time: '09:30',
                    end_time: '13:00',
                    location: 'Heron House',
                    days: null,
                    reminder_sent_at: '2099-05-03T10:00:00Z',
                    reminder_tomorrow_sent_at: null,
                },
                {
                    course_id: 'c2',
                    invite_date: '2099-05-11',
                    start_time: null,
                    end_time: null,
                    location: null,
                    days: null,
                    reminder_sent_at: null,
                    reminder_tomorrow_sent_at: '2099-05-10T09:00:00Z',
                },
            ],
            error: null,
        });
        const order2 = vi.fn().mockReturnValue({ range });
        const order1 = vi.fn().mockReturnValue({ order: order2 });
        const or = vi.fn().mockReturnValue({ order: order1 });
        const select = vi.fn().mockReturnValue({ or });
        vi.mocked(supabase.from).mockReturnValue({ select } as never);

        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
        });
        const { result } = renderHook(
            () => ({
                sessions: useCourseSessions(true),
                reminders: useSentReminders(true),
            }),
            { wrapper: makeWrapper(client) },
        );

        await waitFor(() => {
            expect(result.current.sessions.size).toBe(1);
            expect(result.current.reminders.weekSet.has('c1|2099-05-10')).toBe(true);
            expect(result.current.reminders.dayBeforeSet.has('c2|2099-05-11')).toBe(true);
        });

        // One single range() fetch instead of 3 separate queries
        expect(range).toHaveBeenCalledTimes(1);
    });

    it('optimistically updates invite_dates cache on setReminderSentStatus and rolls back on error', async () => {
        let resolveUpsert!: (val: { error: unknown }) => void;
        const upsert = vi.fn(() => new Promise<{ error: unknown }>(resolve => { resolveUpsert = resolve; }));
        vi.mocked(supabase.from).mockReturnValue({ upsert } as never);

        const client = new QueryClient();
        client.setQueryData<InviteDateRecord[]>(INVITE_DATES_QUERY_KEY, [
            { course_id: 'c1', invite_date: '2099-06-01', reminder_sent_at: null, reminder_tomorrow_sent_at: null },
        ]);

        const pending = setReminderSentStatus(client, 'c1', '2099-06-01', false, true);

        // Updated immediately before Supabase responds
        expect(client.getQueryData<InviteDateRecord[]>(INVITE_DATES_QUERY_KEY)?.[0].reminder_sent_at).toBeTruthy();

        // Simulate DB error → rolls back cleanly
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        resolveUpsert({ error: { message: 'network down' } });
        const res = await pending;
        errSpy.mockRestore();

        expect(res.ok).toBe(false);
        expect(client.getQueryData<InviteDateRecord[]>(INVITE_DATES_QUERY_KEY)?.[0].reminder_sent_at).toBeNull();
    });
});

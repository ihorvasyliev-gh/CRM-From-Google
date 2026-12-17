import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { useGlobalRealtimeSync } from './useGlobalRealtimeSync';
import {
    getGlobalRealtimeStatus,
    isGlobalRealtimeActive,
    subscribeGlobalRealtimeTable,
    type RealtimeTablePayload,
} from '../lib/realtimeBus';
import { supabase } from '../lib/supabase';

type Handler = (payload: unknown) => void;
const handlers: Record<string, Handler> = {};
// The channel's subscribe callback (status changes) and its phoenix state
const channelStatus: { cb?: (status: string, err?: unknown) => void; state?: string } = {};
// The sleep/wake listener's callback
const wake: { cb?: (reason: string) => void } = {};

vi.mock('../lib/supabase', () => {
    const channel = {
        on: vi.fn((_type: string, filter: { table: string }, cb: Handler) => {
            handlers[filter.table] = cb;
            return channel;
        }),
        subscribe: vi.fn((cb: (status: string, err?: unknown) => void) => {
            channelStatus.cb = cb;
            return channel;
        }),
        get state() {
            return channelStatus.state;
        },
    };
    return {
        supabase: {
            channel: vi.fn(() => channel),
            // Like a channel that hasn't joined yet: phoenix reports "CLOSED" before removal returns
            removeChannel: vi.fn(() => channelStatus.cb?.('CLOSED')),
        },
    };
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ user: { id: 'u-1' } }),
}));

vi.mock('../lib/realtimeSync', () => ({
    setupSleepAndWakeListener: (cb: (reason: string) => void) => {
        wake.cb = cb;
        return () => {};
    },
}));

const patchCachedEnrollments = vi.fn<(client: unknown, ids: string[]) => Promise<boolean>>();
const syncCachedEnrollments = vi.fn<(client: unknown) => Promise<boolean>>();
const updateCachedRelations = vi.fn();
vi.mock('../lib/enrollmentCache', () => ({
    ENROLLMENTS_KEY: ['enrollments'],
    patchCachedEnrollments: (client: unknown, ids: string[]) => patchCachedEnrollments(client, ids),
    syncCachedEnrollments: (client: unknown) => syncCachedEnrollments(client),
    updateCachedRelations: (...args: unknown[]) => updateCachedRelations(...args),
}));

function setup() {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { unmount } = renderHook(() => useGlobalRealtimeSync(), { wrapper });
    const invalidatedKeys = () => invalidate.mock.calls
        .filter(([filters]) => filters?.queryKey)
        .map(([filters]) => (filters as { queryKey: string[] }).queryKey[0]);
    // Every query reloads (all but the enrollment list, which catches up on what changed)
    const fullReloads = () => invalidate.mock.calls.filter(([filters]) => filters?.predicate).length;
    return { queryClient, invalidate, invalidatedKeys, fullReloads, unmount };
}

describe('useGlobalRealtimeSync', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        for (const k of Object.keys(handlers)) delete handlers[k];
        patchCachedEnrollments.mockReset().mockResolvedValue(true);
        syncCachedEnrollments.mockReset().mockResolvedValue(true);
        updateCachedRelations.mockReset();
        channelStatus.state = 'joined';
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('coalesces a burst of realtime events into one invalidation per query key', () => {
        const { invalidate, invalidatedKeys } = setup();

        act(() => {
            for (let i = 0; i < 30; i++) handlers.enrollments({ eventType: 'UPDATE' });
            handlers.students({ eventType: 'UPDATE' });
        });
        expect(invalidate).not.toHaveBeenCalled();

        act(() => { vi.advanceTimersByTime(250); });

        expect(invalidatedKeys().sort()).toEqual(
            [
                'course_enrollment_counts', 'dashboard_stats', 'enrollments', 'outcomes_graduates', 'pending_completions', 'students',
                'viewer_courses', 'viewer_course_roster', 'viewer_upcoming_courses', 'viewer_students_directory', 'restricted_student_detail',
                // Every other list showing students' details
                'palette_students', 'enrollment_modal_students', 'analytics_enrollments_v2',
                // Cork City and eligibility badges on the Enrollment Board
                'student_areas', 'student_eligibility',
            ].sort()
        );
    });

    it('subscribes to active CRM tables and drops rarely-changed template tables from global_sync', () => {
        const { invalidatedKeys } = setup();

        // 8 rarely-changed template/settings tables are intentionally excluded from global_sync
        for (const dropped of [
            'document_templates',
            'attendance_templates',
            'label_templates',
            'sicap_templates',
            'template_variables',
            'document_settings',
            'certificate_templates',
            'pdf_form_templates',
        ]) {
            expect(handlers[dropped]).toBeUndefined();
        }

        act(() => {
            handlers.invite_dates({ eventType: 'UPDATE' });
            handlers.email_opt_outs({ eventType: 'INSERT' });
            handlers.cheque_requisitions({ eventType: 'UPDATE' });
        });
        act(() => { vi.advanceTimersByTime(250); });

        expect(invalidatedKeys()).toEqual(expect.arrayContaining([
            'course_sessions', 'reminders_sent', 'reminders_tomorrow_sent',
            'email_opt_outs', 'cheque_requisitions', 'cheque_suppliers_summary',
        ]));
    });

    it('does not hold updates back for more than ~1s during a continuous burst', () => {
        const { invalidatedKeys } = setup();

        // An event every 200ms keeps resetting the 250ms debounce
        for (let t = 0; t <= 1000; t += 200) {
            act(() => {
                handlers.enrollments({ eventType: 'UPDATE' });
                vi.advanceTimersByTime(200);
            });
        }

        expect(invalidatedKeys()).toContain('enrollments');
    });

    it('re-reads only the changed enrollments instead of reloading the list', async () => {
        const { invalidate, invalidatedKeys } = setup();

        act(() => {
            handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-1' }, old: { id: 'e-1' } });
            handlers.enrollments({ eventType: 'INSERT', new: { id: 'e-2' }, old: {} });
            handlers.enrollments({ eventType: 'DELETE', new: {}, old: { id: 'e-3' } });
            handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-1' }, old: { id: 'e-1' } });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(patchCachedEnrollments).toHaveBeenCalledTimes(1);
        expect(patchCachedEnrollments.mock.calls[0][1].sort()).toEqual(['e-1', 'e-2', 'e-3']);
        expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['enrollments'] });
        // An open student card's own enrollments reload
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['enrollments', 'by_student'] });
        // The counts that depend on enrollments are still refreshed
        expect(invalidatedKeys()).toContain('dashboard_stats');
    });

    it('reloads the whole list when the changes could not be patched in', async () => {
        patchCachedEnrollments.mockResolvedValue(false);
        const { invalidatedKeys } = setup();

        act(() => { handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-1' } }); });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(patchCachedEnrollments).toHaveBeenCalledTimes(1);
        expect(invalidatedKeys()).toContain('enrollments');
    });

    it('reloads the whole list when an event in the burst has no row id', async () => {
        const { invalidatedKeys } = setup();

        act(() => {
            handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-1' } });
            handlers.enrollments({ eventType: 'UPDATE' });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(patchCachedEnrollments).not.toHaveBeenCalled();
        expect(invalidatedKeys()).toContain('enrollments');

        // The next burst starts over with patching
        act(() => { handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-2' } }); });
        await act(async () => { vi.advanceTimersByTime(250); });
        expect(patchCachedEnrollments).toHaveBeenCalledWith(expect.anything(), ['e-2']);
    });

    it("writes edited students and courses into the cached enrollments from the event", async () => {
        setup();

        act(() => {
            handlers.students({ eventType: 'UPDATE', new: { id: 's-1', first_name: 'Ann' } });
            handlers.students({ eventType: 'UPDATE', new: { id: 's-1', first_name: 'Anna' } });
            handlers.courses({ eventType: 'UPDATE', new: { id: 'c-1', name: 'Python 2' } });
            handlers.students({ eventType: 'DELETE', new: {}, old: { id: 's-2' } });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(updateCachedRelations).toHaveBeenCalledTimes(1);
        expect(updateCachedRelations).toHaveBeenCalledWith(expect.anything(), {
            students: [{ id: 's-1', first_name: 'Anna' }],
            courses: [{ id: 'c-1', name: 'Python 2' }],
        });
    });

    it('reloads everything but the enrollment list on a resync, which catches up instead', async () => {
        const { queryClient, invalidate, fullReloads } = setup();
        act(() => { vi.advanceTimersByTime(11 * 60_000); });
        queryClient.setQueryData(['enrollments'], []);
        queryClient.setQueryData(['enrollments', 'by_student', 's-1'], []);
        queryClient.setQueryData(['students', ''], []);

        await act(async () => {
            wake.cb?.('visibility');
            vi.advanceTimersByTime(300);
        });

        expect(fullReloads()).toBe(1);
        const { predicate } = invalidate.mock.calls.find(([filters]) => filters?.predicate)![0]!;
        const reloaded = queryClient.getQueryCache().getAll().filter(q => predicate!(q)).map(q => q.queryKey);
        expect(reloaded).toEqual([['enrollments', 'by_student', 's-1'], ['students', '']]);
        expect(syncCachedEnrollments).toHaveBeenCalledTimes(1);
        expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['enrollments'], exact: true });
    });

    it('reloads the enrollment list when it cannot catch up', async () => {
        syncCachedEnrollments.mockResolvedValue(false);
        const { invalidate } = setup();

        await act(async () => {
            vi.advanceTimersByTime(11 * 60_000);
            wake.cb?.('visibility');
            vi.advanceTimersByTime(300);
        });

        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['enrollments'], exact: true });
    });

    it('does not take its own removal of the channel for a dropped connection', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { unmount } = setup();
        vi.mocked(supabase.channel).mockClear();

        unmount();
        act(() => { vi.advanceTimersByTime(10_000); });

        expect(supabase.removeChannel).toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
        expect(supabase.channel).not.toHaveBeenCalled(); // no resubscribe
        error.mockRestore();
    });
    it('does not reload everything on each return to the tab while the channel is live', () => {
        const { fullReloads } = setup();
        vi.mocked(supabase.channel).mockClear();

        act(() => {
            vi.advanceTimersByTime(2 * 60_000);
            wake.cb?.('visibility');
            wake.cb?.('focus');
            vi.advanceTimersByTime(1000);
        });

        expect(fullReloads()).toBe(0);
        expect(supabase.channel).not.toHaveBeenCalled(); // the channel is kept

        // A long time away: the safety-net reload, once
        act(() => {
            vi.advanceTimersByTime(10 * 60_000);
            wake.cb?.('visibility');
            wake.cb?.('focus');
            vi.advanceTimersByTime(1000);
        });
        expect(fullReloads()).toBe(1);
    });

    it('reloads everything once the channel is back after a drop', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fullReloads } = setup();

        act(() => { channelStatus.cb?.('CHANNEL_ERROR'); });
        act(() => { vi.advanceTimersByTime(5000); }); // the retry rebuilds the channel
        expect(fullReloads()).toBe(0);

        act(() => { channelStatus.cb?.('SUBSCRIBED'); });
        expect(fullReloads()).toBe(1);

        // Further joins (nothing missed) don't reload again
        act(() => { channelStatus.cb?.('SUBSCRIBED'); });
        expect(fullReloads()).toBe(1);
        error.mockRestore();
    });

    it('leaves the reload of a hidden tab for when it is shown again', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fullReloads } = setup();
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

        act(() => { channelStatus.cb?.('CHANNEL_ERROR'); });
        act(() => { vi.advanceTimersByTime(5000); });
        act(() => { channelStatus.cb?.('SUBSCRIBED'); });
        expect(fullReloads()).toBe(0);

        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        act(() => {
            wake.cb?.('visibility');
            vi.advanceTimersByTime(300);
        });
        expect(fullReloads()).toBe(1);
        error.mockRestore();
    });

    it('rebuilds the channel after a sleep and reloads once it is live', () => {
        const { fullReloads } = setup();
        vi.mocked(supabase.channel).mockClear();

        act(() => {
            wake.cb?.('sleep_gap');
            vi.advanceTimersByTime(300);
        });
        expect(supabase.channel).toHaveBeenCalledTimes(1);
        expect(fullReloads()).toBe(0);

        act(() => { channelStatus.cb?.('SUBSCRIBED'); });
        expect(fullReloads()).toBe(1);

        // No second reload from the fallback
        act(() => { vi.advanceTimersByTime(10_000); });
        expect(fullReloads()).toBe(1);
    });

    it('reloads anyway when the rebuilt channel does not come back', () => {
        const { fullReloads } = setup();

        act(() => {
            wake.cb?.('online');
            vi.advanceTimersByTime(300);
        });
        expect(fullReloads()).toBe(0);

        act(() => { vi.advanceTimersByTime(5000); });
        expect(fullReloads()).toBe(1);
    });

    it('invalidates admin_todos, admin_todo_badge_counts, and admin_todo_comments caches on realtime events', () => {
        const { invalidatedKeys } = setup();

        act(() => {
            handlers.admin_todos({ eventType: 'INSERT' });
            handlers.admin_todo_comments({ eventType: 'INSERT' });
            vi.advanceTimersByTime(250);
        });

        expect(invalidatedKeys().sort()).toEqual(['admin_todo_badge_counts', 'admin_todo_comments', 'admin_todos']);
    });

    it('skips outcomes_graduates and pending_completions invalidation on routine enrollment edits', async () => {
        const { invalidatedKeys } = setup();

        act(() => {
            handlers.enrollments({
                eventType: 'UPDATE',
                new: { id: 'e-1', status: 'requested', notes: 'Updated note', completion_request_status: 'none' },
                old: { id: 'e-1' },
            });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        const keys = invalidatedKeys();
        expect(keys).toContain('dashboard_stats');
        expect(keys).not.toContain('outcomes_graduates');
        expect(keys).not.toContain('pending_completions');
    });

    it('invalidates outcomes_graduates and pending_completions on completion and approval request updates', async () => {
        const { invalidate, invalidatedKeys } = setup();

        act(() => {
            handlers.enrollments({
                eventType: 'UPDATE',
                new: { id: 'e-1', status: 'confirmed', completion_request_status: 'pending' },
                old: { id: 'e-1' },
            });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(invalidatedKeys()).toContain('pending_completions');
        expect(invalidatedKeys()).not.toContain('outcomes_graduates');

        invalidate.mockClear();

        act(() => {
            handlers.enrollments({
                eventType: 'UPDATE',
                new: { id: 'e-2', status: 'completed', completion_request_status: 'none' },
                old: { id: 'e-2' },
            });
        });
        await act(async () => { vi.advanceTimersByTime(250); });

        expect(invalidatedKeys()).toContain('outcomes_graduates');
        expect(invalidatedKeys()).toContain('pending_completions');
    });

    it('preserves immutable doc_tpl_bytes binary caches during resyncAll', async () => {
        const { queryClient, invalidate } = setup();
        act(() => { vi.advanceTimersByTime(11 * 60_000); });
        queryClient.setQueryData(['doc_tpl_bytes', 'welcome.docx'], new ArrayBuffer(8));
        queryClient.setQueryData(['students', ''], []);

        await act(async () => {
            wake.cb?.('visibility');
            vi.advanceTimersByTime(300);
        });

        const { predicate } = invalidate.mock.calls.find(([filters]) => filters?.predicate)![0]!;
        const reloaded = queryClient.getQueryCache().getAll().filter(q => predicate!(q)).map(q => q.queryKey);
        expect(reloaded).toEqual([['students', '']]);
    });

    it('publishes owner state, channel status, and table payloads onto realtimeBus', () => {
        expect(isGlobalRealtimeActive()).toBe(false);
        const received: RealtimeTablePayload[] = [];
        const unsub = subscribeGlobalRealtimeTable('enrollments', p => received.push(p));

        const { unmount } = setup();
        expect(isGlobalRealtimeActive()).toBe(true);

        act(() => { channelStatus.cb?.('SUBSCRIBED'); });
        expect(getGlobalRealtimeStatus()).toBe('SUBSCRIBED');

        act(() => {
            handlers.enrollments({ eventType: 'UPDATE', new: { id: 'e-9', status: 'confirmed' } });
        });
        expect(received).toHaveLength(1);
        expect(received[0].new?.id).toBe('e-9');

        unsub();
        unmount();
        expect(isGlobalRealtimeActive()).toBe(false);
        expect(getGlobalRealtimeStatus()).toBe('IDLE');
    });
});

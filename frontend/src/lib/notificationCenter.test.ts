import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
    clearNotificationEvents,
    isRecentLocalConfirmation,
    markAllNotificationsRead,
    markLocalConfirmations,
    markNotificationRead,
    pushNotificationEvent,
    useNotificationEvents,
} from './notificationCenter';

describe('notificationCenter', () => {
    beforeEach(() => {
        localStorage.clear();
        clearNotificationEvents();
    });

    it('suppresses recently confirmed local enrollment IDs', () => {
        expect(isRecentLocalConfirmation('enr-1')).toBe(false);
        markLocalConfirmations(['enr-1', 'enr-2']);
        expect(isRecentLocalConfirmation('enr-1')).toBe(true);
        expect(isRecentLocalConfirmation('enr-2')).toBe(true);
        expect(isRecentLocalConfirmation('enr-3')).toBe(false);
    });

    it('stores events newest-first, deduplicates by id, tracks read state, and caps at 30 events', () => {
        const { result } = renderHook(() => useNotificationEvents());

        act(() => {
            pushNotificationEvent({
                id: 'evt-1',
                kind: 'confirmation',
                title: 'Place Confirmed',
                body: 'Alice confirmed SafePass',
            });
            pushNotificationEvent({
                id: 'evt-2',
                kind: 'cohort_full',
                title: 'Cohort Full',
                body: 'SafePass reached capacity',
            });
            // Duplicate id is ignored
            pushNotificationEvent({
                id: 'evt-2',
                kind: 'cohort_full',
                title: 'Duplicate',
                body: 'Ignored',
            });
        });

        expect(result.current).toHaveLength(2);
        expect(result.current[0].id).toBe('evt-2');
        expect(result.current[0].read).toBe(false);
        expect(result.current[1].id).toBe('evt-1');

        act(() => markNotificationRead('evt-2'));
        expect(result.current[0].read).toBe(true);
        expect(result.current[1].read).toBe(false);

        act(() => markAllNotificationsRead());
        expect(result.current.every(e => e.read)).toBe(true);

        act(() => {
            for (let i = 0; i < 35; i++) {
                pushNotificationEvent({ id: `bulk-${i}`, kind: 'todo_assigned', title: `T${i}`, body: `Body ${i}` });
            }
        });
        expect(result.current).toHaveLength(30);
    });
});

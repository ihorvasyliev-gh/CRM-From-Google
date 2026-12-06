import { describe, it, expect } from 'vitest';
import {
    EMPTY_KEPT_PAGES,
    MAX_HEAVY_KEPT,
    mountedKeptPagesInStableOrder,
    nextKeptPages,
} from './appShellStore';

describe('appShellStore — Hybrid <Activity> LRU policy', () => {
    it('keeps all 5 core tabs mounted once visited without evicting them', () => {
        let state = EMPTY_KEPT_PAGES;
        for (const tab of ['dashboard', 'enrollments', 'students', 'outcomes', 'todos']) {
            state = nextKeptPages(state, 'user-1', tab, true);
        }
        expect(state.core).toEqual(['dashboard', 'enrollments', 'students', 'outcomes', 'todos']);
        expect(state.heavyLru).toEqual([]);

        // Revisiting an already-kept core tab returns the exact same state object (no extra render)
        expect(nextKeptPages(state, 'user-1', 'enrollments', true)).toBe(state);
    });

    it('keeps at most MAX_HEAVY_KEPT (2) heavy tool tabs in LRU order and evicts the oldest', () => {
        let state = nextKeptPages(EMPTY_KEPT_PAGES, 'user-1', 'dashboard', true);
        state = nextKeptPages(state, 'user-1', 'analytics', true);
        state = nextKeptPages(state, 'user-1', 'documents', true);
        expect(state.heavyLru).toEqual(['analytics', 'documents']);
        expect(state.heavyLru.length).toBe(MAX_HEAVY_KEPT);

        // Visiting a 3rd heavy tool evicts 'analytics' (least recently used)
        state = nextKeptPages(state, 'user-1', 'pdf-forms', true);
        expect(state.heavyLru).toEqual(['documents', 'pdf-forms']);

        // Touching 'documents' promotes it to MRU so visiting 'cheque-reqs' evicts 'pdf-forms'
        state = nextKeptPages(state, 'user-1', 'documents', true);
        expect(state.heavyLru).toEqual(['pdf-forms', 'documents']);
        state = nextKeptPages(state, 'user-1', 'cheque-reqs', true);
        expect(state.heavyLru).toEqual(['documents', 'cheque-reqs']);

        // Core pages remain untouched through heavy evictions
        expect(state.core).toEqual(['dashboard']);
    });

    it('preserves stable DOM order when promoting heavy tools so sibling Activity nodes do not reorder', () => {
        let state = nextKeptPages(EMPTY_KEPT_PAGES, 'user-1', 'dashboard', true);
        state = nextKeptPages(state, 'user-1', 'pdf-forms', true);
        state = nextKeptPages(state, 'user-1', 'analytics', true);
        const orderA = mountedKeptPagesInStableOrder(state);

        state = nextKeptPages(state, 'user-1', 'pdf-forms', true);
        const orderB = mountedKeptPagesInStableOrder(state);
        expect(orderA).toEqual(['dashboard', 'analytics', 'pdf-forms']);
        expect(orderB).toEqual(orderA);
    });

    it('resets all kept pages on sign-out or user account switch', () => {
        let state = nextKeptPages(EMPTY_KEPT_PAGES, 'user-1', 'dashboard', true);
        state = nextKeptPages(state, 'user-1', 'pdf-forms', true);

        const signedOut = nextKeptPages(state, undefined, 'dashboard', true);
        expect(signedOut).toBe(EMPTY_KEPT_PAGES);

        const switched = nextKeptPages(state, 'user-2', 'students', true);
        expect(switched.userId).toBe('user-2');
        expect(switched.core).toEqual(['students']);
        expect(switched.heavyLru).toEqual([]);
    });
});

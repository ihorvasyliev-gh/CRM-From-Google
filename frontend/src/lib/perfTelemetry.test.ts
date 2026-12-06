import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { installPerfTelemetry, isPerfTelemetryEnabled } from './perfTelemetry';

describe('perfTelemetry', () => {
    beforeEach(() => {
        localStorage.clear();
        window.history.replaceState({}, '', '/');
    });

    afterEach(() => {
        delete window.__CRM_PERF__;
        localStorage.clear();
        window.history.replaceState({}, '', '/');
    });

    it('is disabled by default and enables via ?perf=1 or localStorage', () => {
        expect(isPerfTelemetryEnabled()).toBe(false);

        localStorage.setItem('crm_perf', '1');
        expect(isPerfTelemetryEnabled()).toBe(true);

        // Explicit ?perf=0 overrides localStorage
        window.history.replaceState({}, '', '/?perf=0');
        expect(isPerfTelemetryEnabled()).toBe(false);

        localStorage.clear();
        window.history.replaceState({}, '', '/?perf=1');
        expect(isPerfTelemetryEnabled()).toBe(true);
    });

    it('tracks TanStack Query fetches, marks, and cleans up window.__CRM_PERF__', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const uninstall = installPerfTelemetry(queryClient);

        expect(window.__CRM_PERF__).toBeDefined();
        window.__CRM_PERF__?.mark('boot');

        await queryClient.fetchQuery({
            queryKey: ['courses'],
            queryFn: async () => [{ id: 'c1' }],
        });

        const snap = window.__CRM_PERF__!.snapshot();
        expect(snap.totalQueryFetches).toBe(1);
        expect(snap.queriesByKey[0]?.key).toBe('courses');
        expect(snap.queriesByKey[0]?.fetches).toBe(1);
        expect(snap.marks).toHaveLength(1);
        expect(snap.marks[0].label).toBe('boot');

        window.__CRM_PERF__?.reset();
        expect(window.__CRM_PERF__!.snapshot().totalQueryFetches).toBe(0);

        uninstall();
        expect(window.__CRM_PERF__).toBeUndefined();
    });
});

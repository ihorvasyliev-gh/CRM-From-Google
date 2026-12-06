import type { QueryClient } from '@tanstack/react-query';

export interface PerfQueryStat {
    key: string;
    fetches: number;
    totalMs: number;
    maxMs: number;
}

export interface PerfSnapshot {
    uptimeMs: number;
    lcpMs: number | null;
    inpMaxMs: number;
    interactionCount: number;
    longTaskCount: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    totalQueryFetches: number;
    queriesByKey: PerfQueryStat[];
    marks: Array<{ label: string; atMs: number }>;
}

export interface CrmPerfHandle {
    snapshot: () => PerfSnapshot;
    report: () => PerfSnapshot;
    reset: () => void;
    mark: (label: string) => void;
}

declare global {
    interface Window {
        __CRM_PERF__?: CrmPerfHandle;
    }
}

/**
 * True only when explicitly opted in via `?perf=1` in the URL or `localStorage.crm_perf = '1'`.
 * Kept separate so normal sessions pay zero runtime cost.
 */
export function isPerfTelemetryEnabled(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('perf') === '1') return true;
        if (params.get('perf') === '0') return false;
        return window.localStorage.getItem('crm_perf') === '1';
    } catch {
        return false;
    }
}

/**
 * Installs lightweight browser PerformanceObservers (LCP, Long Tasks, Event/INP)
 * and TanStack Query fetch counters under `window.__CRM_PERF__`.
 */
export function installPerfTelemetry(queryClient: QueryClient): () => void {
    const startedAt = performance.now();
    let lcpMs: number | null = null;
    let inpMaxMs = 0;
    let interactionCount = 0;
    let longTaskCount = 0;
    let longTaskTotalMs = 0;
    let longTaskMaxMs = 0;
    let totalQueryFetches = 0;

    const queryStats = new Map<string, PerfQueryStat>();
    const activeFetches = new Map<string, number>();
    const marks: Array<{ label: string; atMs: number }> = [];
    const observers: PerformanceObserver[] = [];

    const observe = (type: string, cb: (entries: PerformanceEntryList) => void, extra?: Record<string, unknown>) => {
        if (typeof PerformanceObserver === 'undefined') return;
        try {
            const supported = PerformanceObserver.supportedEntryTypes;
            if (Array.isArray(supported) && !supported.includes(type)) return;
            const obs = new PerformanceObserver(list => cb(list.getEntries()));
            obs.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
            observers.push(obs);
        } catch {
            // Browser does not support this entry type
        }
    };

    observe('largest-contentful-paint', entries => {
        const last = entries[entries.length - 1];
        if (last) lcpMs = Math.round(last.startTime);
    });

    observe('longtask', entries => {
        for (const entry of entries) {
            longTaskCount += 1;
            longTaskTotalMs += entry.duration;
            if (entry.duration > longTaskMaxMs) longTaskMaxMs = entry.duration;
        }
    });

    observe(
        'event',
        entries => {
            for (const entry of entries) {
                const evt = entry as PerformanceEntry & { interactionId?: number };
                if (!evt.interactionId) continue;
                interactionCount += 1;
                if (entry.duration > inpMaxMs) inpMaxMs = entry.duration;
            }
        },
        { durationThreshold: 16 },
    );

    const unsubscribeCache = queryClient.getQueryCache().subscribe(event => {
        const hash = event.query.queryHash;
        const keyLabel = Array.isArray(event.query.queryKey)
            ? String(event.query.queryKey[0] ?? hash)
            : hash;

        if (event.type === 'updated' && event.action.type === 'fetch') {
            if (!activeFetches.has(hash)) {
                activeFetches.set(hash, performance.now());
            }
            return;
        }

        if (
            event.type === 'updated'
            && (event.action.type === 'success' || event.action.type === 'error')
            && activeFetches.has(hash)
        ) {
            const elapsed = Math.max(0, performance.now() - (activeFetches.get(hash) ?? performance.now()));
            activeFetches.delete(hash);
            totalQueryFetches += 1;
            const prev = queryStats.get(keyLabel) ?? { key: keyLabel, fetches: 0, totalMs: 0, maxMs: 0 };
            prev.fetches += 1;
            prev.totalMs += elapsed;
            if (elapsed > prev.maxMs) prev.maxMs = elapsed;
            queryStats.set(keyLabel, prev);
        }
    });

    const snapshot = (): PerfSnapshot => ({
        uptimeMs: Math.round(performance.now() - startedAt),
        lcpMs,
        inpMaxMs: Math.round(inpMaxMs),
        interactionCount,
        longTaskCount,
        longTaskTotalMs: Math.round(longTaskTotalMs),
        longTaskMaxMs: Math.round(longTaskMaxMs),
        totalQueryFetches,
        queriesByKey: [...queryStats.values()]
            .map(s => ({
                key: s.key,
                fetches: s.fetches,
                totalMs: Math.round(s.totalMs),
                maxMs: Math.round(s.maxMs),
            }))
            .sort((a, b) => b.fetches - a.fetches || b.totalMs - a.totalMs),
        marks: [...marks],
    });

    const report = (): PerfSnapshot => {
        const snap = snapshot();
        console.warn('[CRM Perf Summary]', {
            uptimeMs: snap.uptimeMs,
            lcpMs: snap.lcpMs,
            inpMaxMs: snap.inpMaxMs,
            longTasks: `${snap.longTaskCount} (total ${snap.longTaskTotalMs}ms, max ${snap.longTaskMaxMs}ms)`,
            totalQueryFetches: snap.totalQueryFetches,
        });
        if (snap.queriesByKey.length > 0 && typeof console.table === 'function') {
            console.table(snap.queriesByKey);
        }
        return snap;
    };

    const reset = () => {
        inpMaxMs = 0;
        interactionCount = 0;
        longTaskCount = 0;
        longTaskTotalMs = 0;
        longTaskMaxMs = 0;
        totalQueryFetches = 0;
        queryStats.clear();
        activeFetches.clear();
        marks.length = 0;
    };

    const mark = (label: string) => {
        marks.push({ label, atMs: Math.round(performance.now() - startedAt) });
        try {
            performance.mark(`crm:${label}`);
        } catch {
            // Ignore environments without performance.mark
        }
    };

    window.__CRM_PERF__ = { snapshot, report, reset, mark };

    return () => {
        unsubscribeCache();
        for (const obs of observers) obs.disconnect();
        delete window.__CRM_PERF__;
    };
}

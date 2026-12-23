/**
 * Tests for useEnrollments.ts
 *
 * Tests the fetchAllEnrollments function which handles paginated fetching from Supabase.
 * The Supabase client is mocked via vitest-setup.ts (and extended here as needed).
 *
 * Note: The useEnrollments hook itself (which uses useMutation and React context)
 * is not tested here — those require a full React wrapper and are out of scope for unit tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

// We mock the supabase module so fetchAllEnrollments doesn't hit the network
vi.mock('../lib/supabase', () => ({
    supabase: {
        from: vi.fn(),
    },
}));

import { fetchAllEnrollments } from './useEnrollments';
import { supabase } from '../lib/supabase';
import { isPartialList } from '../lib/enrollmentCache';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeEnrollmentRecord(id: string) {
    return {
        id,
        student_id: 'stu-1',
        course_id: 'crs-1',
        status: 'requested',
        course_variant: 'English',
        notes: null,
        is_priority: false,
        invited_date: null,
        confirmed_date: null,
        completed_date: null,
        invited_at: null,
        confirmed_at: null,
        completed_at: null,
        response_days: 7,
        created_at: '2024-01-01T00:00:00Z',
        updated_at: '2024-01-01T00:00:00Z',
        students: { id: 'stu-1', first_name: 'Test', last_name: 'User', email: 'test@example.com', phone: null, address: null, eircode: null, dob: null, last_synced_at: null, created_at: '2024-01-01T00:00:00Z' },
        courses: { id: 'crs-1', name: 'Test Course', created_at: '2024-01-01T00:00:00Z' },
    };
}

/** Creates a chainable Supabase query mock that resolves with the given data. */
function mockFromChain(data: unknown[], error: unknown = null) {
    const chain = {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: vi.fn().mockResolvedValue({ data, error }),
    };
    return chain;
}

// ─── fetchAllEnrollments ─────────────────────────────────────────────────────

describe('fetchAllEnrollments', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns an empty array when there are no enrollments', async () => {
        (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue(mockFromChain([]));
        const result = await fetchAllEnrollments();
        expect(result).toEqual([]);
    });

    it('returns all enrollments when data fits in one page', async () => {
        const records = [makeEnrollmentRecord('enr-1'), makeEnrollmentRecord('enr-2')];
        (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue(mockFromChain(records));
        const result = await fetchAllEnrollments();
        expect(result).toHaveLength(2);
        expect(result[0].id).toBe('enr-1');
        expect(result[1].id).toBe('enr-2');
    });

    it('paginates when the first page is full (1000 records)', async () => {
        // First page: 1000 records with exact count 1005 (triggers only page 1 — 0 empty tail pages)
        const firstPage = Array.from({ length: 1000 }, (_, i) => makeEnrollmentRecord(`enr-${i}`));
        const secondPage = Array.from({ length: 5 }, (_, i) => makeEnrollmentRecord(`enr-extra-${i}`));

        const chain1 = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            range: vi.fn().mockResolvedValue({ data: firstPage, count: 1005, error: null }),
        };
        const chain2 = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            range: vi.fn().mockResolvedValue({ data: secondPage, count: null, error: null }),
        };

        let callCount = 0;
        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            callCount++;
            return callCount === 1 ? chain1 : chain2;
        });

        const result = await fetchAllEnrollments();
        expect(result).toHaveLength(1005);
        // Page 0 with count: exact (1) + exact remaining page 1 (1) = 2 requests, 0 empty tail pages, 0 separate HEAD count
        expect(supabase.from).toHaveBeenCalledTimes(2);
    });

    it('throws when Supabase returns an error', async () => {
        const chain = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            range: vi.fn().mockResolvedValue({ data: null, error: { message: 'Database error' } }),
        };
        (supabase.from as ReturnType<typeof vi.fn>).mockReturnValue(chain);
        await expect(fetchAllEnrollments()).rejects.toMatchObject({ message: 'Database error' });
    });
});

describe('fetchAllEnrollments, first load', () => {
    // The counts of the last load are kept on the device
    beforeEach(() => { localStorage.clear(); });

    /** One query's filters and the rows it returns: the current part, or the rest */
    function mockParts(current: unknown[], history: unknown[]) {
        const calls: { or?: string; not?: unknown[] }[] = [];
        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            const call: { or?: string; not?: unknown[] } = {};
            calls.push(call);
            const chain = {
                select: vi.fn().mockReturnThis(),
                or: vi.fn((filter: string) => { call.or = filter; return chain; }),
                not: vi.fn((...args: unknown[]) => { call.not = args; return chain; }),
                order: vi.fn().mockReturnThis(),
                range: vi.fn(() => Promise.resolve({
                    data: call.not ? history : current,
                    count: call.not ? history.length : current.length,
                    error: null,
                })),
            };
            return chain;
        });
        return calls;
    }

    it('shows the current enrollments first, then adds the rest without competing during Phase 1', async () => {
        const client = new QueryClient();
        const events: string[] = [];
        let resolveCurrent!: () => void;
        const currentGate = new Promise<void>(resolve => { resolveCurrent = resolve; });
        const calls: { or?: string; not?: unknown[] }[] = [];

        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            const call: { or?: string; not?: unknown[] } = {};
            calls.push(call);
            const chain = {
                select: vi.fn().mockReturnThis(),
                or: vi.fn((filter: string) => { call.or = filter; return chain; }),
                not: vi.fn((...args: unknown[]) => { call.not = args; return chain; }),
                order: vi.fn().mockReturnThis(),
                range: vi.fn(async () => {
                    if (call.not) {
                        events.push('history:start');
                        return { data: [makeEnrollmentRecord('enr-old')], count: 1, error: null };
                    }
                    events.push('current:start');
                    await currentGate;
                    events.push('current:done');
                    return { data: [makeEnrollmentRecord('enr-current')], count: 1, error: null };
                }),
            };
            return chain;
        });

        const seen: string[][] = [];
        client.getQueryCache().subscribe(() => {
            const data = client.getQueryData<{ id: string }[]>(['enrollments']);
            if (data && seen[seen.length - 1]?.length !== data.length) seen.push(data.map(e => e.id));
        });

        const promise = client.fetchQuery({ queryKey: ['enrollments'], queryFn: fetchAllEnrollments });
        await Promise.resolve();

        // While Phase 1 (current) is in flight, Phase 2 (history) must NOT have started yet
        expect(events).toEqual(['current:start']);
        expect(calls).toHaveLength(1);

        resolveCurrent();
        const rows = await promise;

        expect(events).toEqual(['current:start', 'current:done', 'history:start']);
        expect(seen[0]).toEqual(['enr-current']);
        expect(rows.map(e => e.id)).toEqual(['enr-current', 'enr-old']);
        expect(isPartialList()).toBe(false);
        // Inline page-0 counts verify both partitions with 0 separate HEAD count query
        expect(calls).toHaveLength(2);
        const current = calls.find(call => call.or && !call.not)!;
        expect(current.or).toMatch(/^status\.in\.\(requested,invited,confirmed\),updated_at\.gte\.\d{4}-\d{2}-\d{2}$/);
        const rest = calls.find(call => call.not)!;
        expect(rest.not).toEqual(['status', 'in', '(requested,invited,confirmed)']);
        expect(rest.or).toMatch(/^updated_at\.lt\.\d{4}-\d{2}-\d{2},updated_at\.is\.null$/);
    });

    it('retries only the truncated partition and throws IncompleteEnrollmentListError if persistent', async () => {
        const client = new QueryClient();
        const historyRows = Array.from({ length: 1200 }, (_, i) => makeEnrollmentRecord(`hist-${i}`));
        let historyAttempts = 0;

        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            let isHistory = false;
            const chain = {
                select: vi.fn().mockReturnThis(),
                or: vi.fn(() => chain),
                not: vi.fn(() => { isHistory = true; return chain; }),
                order: vi.fn().mockReturnThis(),
                range: vi.fn((from: number, to: number) => {
                    if (!isHistory) {
                        return Promise.resolve({ data: [makeEnrollmentRecord('cur-1')], count: 1, error: null });
                    }
                    if (from === 0) historyAttempts++;
                    // Simulate JWT renewal dropping page 1 on attempt 1, recovering on attempt 2
                    if (from > 0 && historyAttempts === 1) {
                        return Promise.resolve({ data: [], count: null, error: null });
                    }
                    return Promise.resolve({
                        data: historyRows.slice(from, to + 1),
                        count: from === 0 ? historyRows.length : null,
                        error: null,
                    });
                }),
            };
            return chain;
        });

        const rows = await client.fetchQuery({ queryKey: ['enrollments'], queryFn: fetchAllEnrollments });
        expect(historyAttempts).toBe(2);
        expect(rows).toHaveLength(1201);
    });

    /** Serves `rows` by page; `starts` lists the pages asked for before any was answered, and after */
    function mockPages(rows: ReturnType<typeof makeEnrollmentRecord>[]) {
        const starts: string[] = [];
        let gate!: () => void;
        const answered = new Promise<void>(resolve => { gate = resolve; });
        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            let part: 'all' | 'current' | 'history' = 'all';
            const chain = {
                select: vi.fn().mockReturnThis(),
                or: vi.fn(() => { if (part === 'all') part = 'current'; return chain; }),
                not: vi.fn(() => { part = 'history'; return chain; }),
                order: vi.fn().mockReturnThis(),
                range: vi.fn(async (from: number, to: number) => {
                    starts.push(`${part}:${from}`);
                    await answered;
                    const isCurrent = (r: { status: string }) => r.status === 'requested';
                    const list = part === 'all' ? rows : rows.filter(r => isCurrent(r) === (part === 'current'));
                    return { data: list.slice(from, to + 1), count: from === 0 ? list.length : null, error: null };
                }),
            };
            return chain;
        });
        return { starts, answer: gate };
    }
    const records = (n: number, status = 'requested') =>
        Array.from({ length: n }, (_, i) => ({ ...makeEnrollmentRecord(`${status}-${i}`), status }));

    it('asks for all pages at once when the last load found a list that fits in one round', async () => {
        localStorage.setItem('crm_enrollment_counts', JSON.stringify({ total: 2082, current: 1545 }));
        // One page more than expected: enrollments kept coming in since
        const { starts, answer } = mockPages(records(3100));
        const client = new QueryClient();
        const promise = client.fetchQuery({ queryKey: ['enrollments'], queryFn: fetchAllEnrollments });
        await Promise.resolve();
        expect(starts).toEqual(['all:0', 'all:1000', 'all:2000']);

        answer();
        expect(await promise).toHaveLength(3100);
        expect(starts.slice(3)).toEqual(['all:3000']);
        expect(isPartialList()).toBe(false);
        expect(JSON.parse(localStorage.getItem('crm_enrollment_counts')!)).toEqual({ total: 3100, current: 3100 });
    });

    it('keeps the two phases for a longer list, with the pages of each asked for together', async () => {
        localStorage.setItem('crm_enrollment_counts', JSON.stringify({ total: 5000, current: 1500 }));
        const { starts, answer } = mockPages([...records(1500), ...records(3500, 'completed')]);
        const client = new QueryClient();
        const promise = client.fetchQuery({ queryKey: ['enrollments'], queryFn: fetchAllEnrollments });
        await Promise.resolve();
        expect(starts).toEqual(['current:0', 'current:1000']);

        answer();
        expect(await promise).toHaveLength(5000);
        expect(starts.slice(2)).toEqual(['history:0', 'history:1000', 'history:2000', 'history:3000']);
    });

    it('reads everything at once when the list is already cached (a reload)', async () => {
        const client = new QueryClient();
        client.setQueryData(['enrollments'], []);
        const calls = mockParts([makeEnrollmentRecord('enr-1')], []);

        await client.fetchQuery({ queryKey: ['enrollments'], queryFn: fetchAllEnrollments, staleTime: 0 });

        expect(calls.every(call => !call.or && !call.not)).toBe(true);
    });
});

describe('fetchAllEnrollments, checked against the count', () => {
    /**
     * A table of `total` rows whose pages are read by offset; `emptyReads` reads of a page after
     * the first come back empty without an error (as a request sent while the sign-in is renewed).
     */
    function mockTable(total: number, emptyReads: number) {
        const all = Array.from({ length: total }, (_, i) => makeEnrollmentRecord(`enr-${i}`));
        let empty = emptyReads;
        (supabase.from as ReturnType<typeof vi.fn>).mockImplementation(() => {
            let head = false;
            const chain = {
                select: vi.fn((_cols: string, opts?: { head?: boolean }) => { head = !!opts?.head; return chain; }),
                or: vi.fn(() => chain),
                not: vi.fn(() => chain),
                order: vi.fn(() => chain),
                range: vi.fn((from: number, to: number) => {
                    if (from > 0 && empty > 0) { empty--; return Promise.resolve({ data: [], error: null }); }
                    return Promise.resolve({ data: all.slice(from, to + 1), error: null });
                }),
                then: (resolve: (v: unknown) => unknown) => resolve(head ? { count: total, error: null } : { data: all, error: null }),
            };
            return chain;
        });
    }

    it('reads again when a page came back empty, instead of keeping too few', async () => {
        mockTable(1593, 1);
        const rows = await fetchAllEnrollments();
        expect(rows).toHaveLength(1593);
    });

    it('fails rather than return too few when the second read is short too', async () => {
        mockTable(1593, 99);
        await expect(fetchAllEnrollments()).rejects.toMatchObject({ name: 'IncompleteEnrollmentListError', loaded: 1000, total: 1593 });
    });

    it('keeps a whole read as it is', async () => {
        mockTable(1200, 0);
        expect(await fetchAllEnrollments()).toHaveLength(1200);
    });
});

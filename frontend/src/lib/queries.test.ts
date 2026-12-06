import { describe, it, expect, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
    COURSE_ENROLLMENT_COUNTS_KEY,
    COURSE_LIST_SELECT,
    ENROLLMENT_COURSE_FIELDS,
    ENROLLMENT_SELECT,
    ENROLLMENT_STUDENT_FIELDS,
    fetchAllPages,
    fetchCourses,
    fetchDashboardStats,
    fetchStudentsPage,
} from './queries';
import { supabase } from './supabase';

vi.mock('./supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));

/** A students query that records its select() options and answers with `rows`. */
function studentsQuery(rows: unknown[], count: number | null) {
    const query: Record<string, unknown> = {};
    for (const method of ['order', 'or']) query[method] = vi.fn(() => query);
    query.select = vi.fn(() => query);
    query.range = vi.fn(() => Promise.resolve({ data: rows, count, error: null }));
    vi.mocked(supabase.from).mockReturnValue(query as never);
    return query as { select: ReturnType<typeof vi.fn> };
}

const rows = (n: number, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i }));

describe('fetchAllPages', () => {
    it('reads pages of 1000 until a short page and returns every row in order', async () => {
        const page = vi.fn()
            .mockResolvedValueOnce({ data: rows(1000), error: null })
            .mockResolvedValueOnce({ data: rows(1000, 1000), error: null })
            .mockResolvedValueOnce({ data: rows(5, 2000), error: null })
            .mockResolvedValue({ data: [], error: null });

        const all = await fetchAllPages(page);

        expect(all).toHaveLength(2005);
        expect(all[2004]).toEqual({ id: 2004 });
        // The first page alone, then the next three at once
        expect(page.mock.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999], [3000, 3999]]);
    });

    it('reads a single page when the table fits in it', async () => {
        const page = vi.fn().mockResolvedValueOnce({ data: rows(40), error: null });
        expect(await fetchAllPages(page)).toHaveLength(40);
        expect(page).toHaveBeenCalledTimes(1);
    });

    it('requests zero empty tail pages when page 0 includes exact count', async () => {
        // Exactly 1,000 rows → stops after page 0
        const exactThousand = vi.fn().mockResolvedValueOnce({ data: rows(1000), count: 1000, error: null });
        expect(await fetchAllPages(exactThousand)).toHaveLength(1000);
        expect(exactThousand).toHaveBeenCalledTimes(1);

        // 1,050 rows → only page 0 and page 1 (no pages 2 or 3!)
        const page = vi.fn()
            .mockResolvedValueOnce({ data: rows(1000), count: 1050, error: null })
            .mockResolvedValueOnce({ data: rows(50, 1000), count: null, error: null });
        const all = await fetchAllPages(page);
        expect(all).toHaveLength(1050);
        expect(page.mock.calls).toEqual([[0, 999], [1000, 1999]]);
    });

    it('respects custom concurrency when paginating with exact count', async () => {
        const inFlight: number[] = [];
        let active = 0;
        const page = vi.fn(async (from: number) => {
            active++;
            inFlight.push(active);
            await Promise.resolve();
            const len = from < 4000 ? 1000 : 12;
            active--;
            return { data: rows(len, from), count: from === 0 ? 4012 : null, error: null };
        });
        const all = await fetchAllPages(page, { concurrency: 2 });
        expect(all).toHaveLength(4012);
        expect(page).toHaveBeenCalledTimes(5);
        expect(Math.max(...inFlight)).toBeLessThanOrEqual(2);
    });

    it('keeps requesting batches while every page is full', async () => {
        const page = vi.fn((from: number) => Promise.resolve({ data: from < 5000 ? rows(1000, from) : rows(7, from), error: null }));
        const all = await fetchAllPages(page);
        expect(all).toHaveLength(5007);
        expect(all.map(r => r.id)).toEqual(Array.from({ length: 5007 }, (_, i) => i));
        // 1 + 3 + 3 pages: three round trips instead of six
        expect(page).toHaveBeenCalledTimes(7);
    });

    it('stops on an empty page after a full one', async () => {
        const page = vi.fn()
            .mockResolvedValueOnce({ data: rows(1000), error: null })
            .mockResolvedValue({ data: [], error: null });
        expect(await fetchAllPages(page)).toHaveLength(1000);
    });

    it('ignores pages after the end even if they return rows', async () => {
        const page = vi.fn()
            .mockResolvedValueOnce({ data: rows(1000), error: null })
            .mockResolvedValueOnce({ data: rows(3, 1000), error: null })
            .mockResolvedValueOnce({ data: rows(1, 9999), error: null })
            .mockResolvedValue({ data: [], error: null });
        expect(await fetchAllPages(page)).toHaveLength(1003);
    });

    it('throws the first error instead of returning the rows read so far', async () => {
        const page = vi.fn()
            .mockResolvedValueOnce({ data: rows(1000), error: null })
            .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } })
            .mockResolvedValue({ data: [], error: null });
        await expect(fetchAllPages(page)).rejects.toEqual({ message: 'timeout' });
    });
});

describe('fetchCourses', () => {
    it('selects explicit lean columns without email_templates JSONB', async () => {
        const order = vi.fn().mockResolvedValue({ data: [{ id: 'c1', name: 'Safe Pass', created_at: '2026-01-01' }], error: null });
        const select = vi.fn(() => ({ order }));
        vi.mocked(supabase.from).mockReturnValue({ select } as never);

        const list = await fetchCourses();
        expect(select).toHaveBeenCalledWith(COURSE_LIST_SELECT);
        expect(COURSE_LIST_SELECT).not.toContain('email_templates');
        expect(list).toHaveLength(1);
    });
});

describe('fetchStudentsPage', () => {
    it('counts the matching students on the first page only', async () => {
        const first = studentsQuery(rows(30), 95);
        const page0 = await fetchStudentsPage({ pageParam: 0, queryKey: ['students', 'ann'] });
        expect(first.select).toHaveBeenCalledWith('*', { count: 'exact' });
        expect(page0).toMatchObject({ count: 95, nextPage: 1 });

        const next = studentsQuery(rows(30, 30), null);
        const page1 = await fetchStudentsPage({ pageParam: 1, queryKey: ['students', 'ann'] });
        expect(next.select).toHaveBeenCalledWith('*', undefined);
        expect(page1).toMatchObject({ count: 0, nextPage: 2 });
    });

    it('orders by the chosen column, newest first unless told otherwise', async () => {
        const byDefault = studentsQuery(rows(3), 3) as unknown as { order: ReturnType<typeof vi.fn> };
        await fetchStudentsPage({ pageParam: 0, queryKey: ['students', ''] });
        expect(byDefault.order.mock.calls).toEqual([['created_at', { ascending: false }], ['id']]);

        const byName = studentsQuery(rows(3), 3) as unknown as { order: ReturnType<typeof vi.fn> };
        await fetchStudentsPage({ pageParam: 0, queryKey: ['students', '', 'name', 'asc'] });
        expect(byName.order.mock.calls).toEqual([['first_name', { ascending: true }], ['last_name', { ascending: true }], ['id']]);

        const byEircode = studentsQuery(rows(3), 3) as unknown as { order: ReturnType<typeof vi.fn> };
        await fetchStudentsPage({ pageParam: 0, queryKey: ['students', '', 'eircode', 'desc'] });
        expect(byEircode.order.mock.calls).toEqual([['eircode', { ascending: false, nullsFirst: false }], ['id']]);
    });
});

describe('ENROLLMENT_SELECT', () => {
    it('reads the student and course fields the cache keeps up to date', () => {
        expect(ENROLLMENT_SELECT).toContain(`students(${ENROLLMENT_STUDENT_FIELDS.join(', ')})`);
        expect(ENROLLMENT_SELECT).toContain(`courses(${ENROLLMENT_COURSE_FIELDS.join(', ')})`);
    });
});

describe('fetchDashboardStats', () => {
    const counted = (count: number) => ({ select: () => Promise.resolve({ count, error: null }) });

    it('adds up the enrollments in each status from the per-course counts and shares cache', async () => {
        vi.mocked(supabase.from).mockImplementation(((table: string) => counted(table === 'students' ? 40 : table === 'courses' ? 2 : 7)) as never);
        vi.mocked(supabase.rpc).mockReset();
        vi.mocked(supabase.rpc).mockResolvedValue({
            data: [
                { course_id: 'c1', total: 4, requested: 2, invited: 1, confirmed: 0, completed: 1, withdrawn: 0, rejected: 0 },
                { course_id: 'c2', total: 3, requested: 1, invited: 0, confirmed: 1, completed: 0, withdrawn: 1, rejected: 0 },
            ],
            error: null,
        } as never);

        const queryClient = new QueryClient();
        const first = await fetchDashboardStats(queryClient);
        expect(first).toEqual({
            students: 40,
            courses: 2,
            enrollments: 7,
            byStatus: { requested: 3, invited: 1, confirmed: 1, completed: 1, withdrawn: 1, rejected: 0 },
        });
        expect(queryClient.getQueryData(COURSE_ENROLLMENT_COUNTS_KEY)).toBeDefined();
        expect(supabase.rpc).toHaveBeenCalledTimes(1);

        // Second call with fresh ['course_enrollment_counts'] reuses cache without calling the RPC again
        const second = await fetchDashboardStats(queryClient);
        expect(second.byStatus).toEqual(first.byStatus);
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
    });

    it('leaves them out when the per-course counts cannot be read', async () => {
        vi.mocked(supabase.from).mockImplementation((() => counted(1)) as never);
        vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { message: 'denied' } } as never);
        expect((await fetchDashboardStats()).byStatus).toBeNull();
    });
});

import { describe, it, expect, vi } from 'vitest';
import {
    deleteStudentMessage, fetchAdminStudentsRpcPage, fetchAllStudents, formatEircode, looksLikeEircode, looksLikePhone, matchesFilters, needsAllStudents,
    NO_FILTERS, sortStudents, DEFAULT_LIST_SORT,
} from './studentListData';
import { supabase } from '../../lib/supabase';
import { studentExportRows } from './studentExport';
import type { Student } from '../../lib/types';
import type { EnrollmentRow } from '../../hooks/useEnrollments';

vi.mock('../../lib/supabase', () => ({ supabase: { from: vi.fn() } }));

const en = (course_id: string, status: string, name = course_id): EnrollmentRow =>
    ({ id: `${course_id}-${status}`, course_id, status, course_variant: null, courses: { name } }) as unknown as EnrollmentRow;

const student = (id: string, extra: Partial<Student> = {}): Student => ({
    id, first_name: id, last_name: 'Murphy', email: `${id}@example.ie`, phone: '', address: null, eircode: null, dob: null,
    created_at: '2026-01-01T00:00:00Z', ...extra,
});

describe('matchesFilters', () => {
    const list = [en('ecdl', 'confirmed'), en('barista', 'requested')];

    it('lets everyone through with no filters', () => {
        expect(matchesFilters(undefined, NO_FILTERS)).toBe(true);
    });
    it('matches a course with any status, or a status on any course', () => {
        expect(matchesFilters(list, { ...NO_FILTERS, courseId: 'ecdl' })).toBe(true);
        expect(matchesFilters(list, { ...NO_FILTERS, courseId: 'first-aid' })).toBe(false);
        expect(matchesFilters(list, { ...NO_FILTERS, status: 'requested' })).toBe(true);
        expect(matchesFilters(list, { ...NO_FILTERS, status: 'completed' })).toBe(false);
    });
    it('needs the status on the chosen course when both are set', () => {
        expect(matchesFilters(list, { courseId: 'ecdl', status: 'confirmed', noCourses: false })).toBe(true);
        expect(matchesFilters(list, { courseId: 'ecdl', status: 'requested', noCourses: false })).toBe(false);
    });
    it('"Not on any course" keeps only students without enrollments', () => {
        const f = { ...NO_FILTERS, noCourses: true };
        expect(matchesFilters([], f)).toBe(true);
        expect(matchesFilters(undefined, f)).toBe(true);
        expect(matchesFilters(list, f)).toBe(false);
    });
    it('filters by IRIS status (in_iris / not_in_iris)', () => {
        const linked = student('linked', { iris_id: '26/17-1/00987' });
        const unlinked = student('unlinked', { iris_id: null });
        expect(matchesFilters(list, { ...NO_FILTERS, irisStatus: 'in_iris' }, linked)).toBe(true);
        expect(matchesFilters(list, { ...NO_FILTERS, irisStatus: 'in_iris' }, unlinked)).toBe(false);
        expect(matchesFilters(list, { ...NO_FILTERS, irisStatus: 'not_in_iris' }, unlinked)).toBe(true);
        expect(matchesFilters(list, { ...NO_FILTERS, irisStatus: 'not_in_iris' }, linked)).toBe(false);
    });
    it('filters by where the student lives (Cork City)', () => {
        const out = student('out', { area: 'outside' });
        const ok = student('ok', { area: 'approved' });
        const unknown = student('unknown', { area: 'unknown' });
        const inside = student('inside', { area: 'inside' });
        const pick = (area: 'outside' | 'hide_outside' | 'unknown') =>
            [out, ok, unknown, inside].filter(s => matchesFilters(list, { ...NO_FILTERS, area }, s)).map(s => s.id);
        expect(pick('outside')).toEqual(['out']);
        expect(pick('hide_outside')).toEqual(['ok', 'unknown', 'inside']);
        expect(pick('unknown')).toEqual(['unknown']);
    });
    it('filters by eligibility, and hides everyone not ours at once', () => {
        const out = student('out', { area: 'outside', eligibility: null });
        const marked = student('marked', { area: 'inside', eligibility: 'not_eligible', not_eligible: 'student' });
        const maybe = student('maybe', { area: 'inside', eligibility: 'maybe', eligibility_hint: 'working' });
        const fine = student('fine', { area: 'approved', eligibility: null });
        const pick = (area: 'not_eligible' | 'maybe' | 'hide_not_ours') =>
            [out, marked, maybe, fine].filter(s => matchesFilters(list, { ...NO_FILTERS, area }, s)).map(s => s.id);
        expect(pick('not_eligible')).toEqual(['marked']);
        expect(pick('maybe')).toEqual(['maybe']);
        expect(pick('hide_not_ours')).toEqual(['maybe', 'fine']);
    });
});

describe('fetchAdminStudentsRpcPage', () => {
    it('asks the server for the area filter only when one is set', async () => {
        const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
        (supabase as unknown as { rpc: typeof rpc }).rpc = rpc;
        try {
            const sort = DEFAULT_LIST_SORT;
            await fetchAdminStudentsRpcPage({ search: '', filters: NO_FILTERS, sort });
            expect(rpc.mock.calls[0][1]).not.toHaveProperty('p_area');

            await fetchAdminStudentsRpcPage({ search: '', filters: { ...NO_FILTERS, area: 'outside' }, sort });
            expect(rpc.mock.calls[1][1]).toMatchObject({ p_area: 'outside' });
        } finally {
            delete (supabase as unknown as { rpc?: unknown }).rpc;
        }
    });
});

describe('needsAllStudents', () => {
    it('loads page by page unless filtering or sorting by courses', () => {
        expect(needsAllStudents(NO_FILTERS, DEFAULT_LIST_SORT)).toBe(false);
        expect(needsAllStudents({ ...NO_FILTERS, status: 'invited' }, DEFAULT_LIST_SORT)).toBe(true);
        expect(needsAllStudents({ ...NO_FILTERS, irisStatus: 'in_iris' }, DEFAULT_LIST_SORT)).toBe(true);
        expect(needsAllStudents({ ...NO_FILTERS, area: 'outside' }, DEFAULT_LIST_SORT)).toBe(true);
        expect(needsAllStudents(NO_FILTERS, { key: 'courses', dir: 'desc' })).toBe(true);
    });
});

describe('sortStudents', () => {
    const a = student('a', { first_name: 'Aoife', phone: '+353871000000', iris_id: '26/17-1/00200', created_at: '2026-03-01T00:00:00Z' });
    const b = student('b', { first_name: 'Brian', phone: '', iris_id: null, created_at: '2026-02-01T00:00:00Z' });
    const c = student('c', { first_name: 'Cian', phone: '+353851000000', iris_id: '26/17-1/00100', created_at: '2026-01-01T00:00:00Z' });
    const counts: Record<string, number> = { a: 1, b: 3, c: 0 };
    const ids = (list: Student[]) => list.map(s => s.id);

    it('sorts by name, date and number of courses', () => {
        expect(ids(sortStudents([c, a, b], { key: 'name', dir: 'asc' }, id => counts[id]))).toEqual(['a', 'b', 'c']);
        expect(ids(sortStudents([c, a, b], { key: 'created_at', dir: 'desc' }, id => counts[id]))).toEqual(['a', 'b', 'c']);
        expect(ids(sortStudents([c, a, b], { key: 'courses', dir: 'desc' }, id => counts[id]))).toEqual(['b', 'a', 'c']);
    });
    it('puts students without a phone or IRIS ID last either way', () => {
        expect(ids(sortStudents([a, b, c], { key: 'phone', dir: 'asc' }, () => 0))).toEqual(['c', 'a', 'b']);
        expect(ids(sortStudents([a, b, c], { key: 'phone', dir: 'desc' }, () => 0))).toEqual(['a', 'c', 'b']);
        expect(ids(sortStudents([a, b, c], { key: 'iris_id', dir: 'asc' }, () => 0))).toEqual(['c', 'a', 'b']);
        expect(ids(sortStudents([a, b, c], { key: 'iris_id', dir: 'desc' }, () => 0))).toEqual(['a', 'c', 'b']);
    });
});

describe('form hints', () => {
    it('formats an Eircode as T12 AB34', () => {
        expect(formatEircode('t12ab34')).toBe('T12 AB34');
        expect(formatEircode('T12 ab34')).toBe('T12 AB34');
        expect(formatEircode('cork')).toBe('CORK');
    });
    it('knows what an Eircode looks like', () => {
        expect(looksLikeEircode('T12 AB34')).toBe(true);
        expect(looksLikeEircode('D6W XY12')).toBe(true);
        expect(looksLikeEircode('T12')).toBe(false);
    });
    it('knows what a phone number looks like', () => {
        expect(looksLikePhone('087 123 4567')).toBe(true);
        expect(looksLikePhone('021 456 7890')).toBe(true);
        expect(looksLikePhone('+380 67 123 4567')).toBe(true);
        expect(looksLikePhone('12345')).toBe(false);
    });
});

describe('deleteStudentMessage', () => {
    it('says how many enrollments go too, and on which courses', () => {
        expect(deleteStudentMessage(student('a'), [en('x', 'confirmed', 'ECDL'), en('y', 'requested', 'Barista')]))
            .toBe("Their 2 course enrollments (ECDL, Barista) will be deleted too. This can't be undone.");
        expect(deleteStudentMessage(student('a', { first_name: 'Aoife' }), []))
            .toBe("Aoife Murphy isn't on any course. This can't be undone.");
    });
});

describe('studentExportRows', () => {
    it('writes one row per student with their IRIS ID, courses and statuses', () => {
        const rows = studentExportRows(
            [student('a', { first_name: 'Aoife', phone: '+353871234567', dob: '1990-05-04', iris_id: '26/17-1/00987' })],
            () => [en('x', 'confirmed', 'ECDL')],
        );
        expect(rows[0]).toEqual(['Aoife', 'Murphy', 'a@example.ie', '087 123 4567', '', '', '', '', '', '', '04/05/1990', '26/17-1/00987', '01/01/2026', 'ECDL – Confirmed']);
    });

    it('says whether each student is eligible, their situation and how they heard about us', () => {
        const rows = studentExportRows(
            [
                student('a', { eligibility: 'not_eligible', not_eligible: 'working', situation: 'full_time', situation_at: '2026-12-01T10:00:00Z', heard_about: 'Facebook' }),
                student('b', { eligibility: 'maybe', eligibility_hint: 'student', eligibility_hint_source: 'email' }),
                student('c', { eligibility: null, eligibility_hint: 'working', eligibility_ok: true, situation: 'unemployed' }),
                student('d', { eligibility: null }),
            ],
            () => [],
        );
        expect(rows.map(r => r.slice(7, 10))).toEqual([
            ['No (working)', 'Working full-time', 'Facebook'],
            ['Check (may be a student)', '', ''],
            ['Yes (checked: may work full-time)', 'Unemployed or looking for work', ''],
            ['', '', ''],
        ]);
    });

    it('says whether each student lives in Cork City', () => {
        const rows = studentExportRows(
            [
                student('a', { area: 'inside' }),
                student('b', { area: 'outside' }),
                student('c', { area: 'approved' }),
                student('d', { area: 'unknown' }),
                student('e', { area: null }),
            ],
            () => [],
        );
        expect(rows.map(r => r[6])).toEqual(['Yes', 'No', 'No (approved)', 'Unknown', '']);
    });
});

describe('fetchAllStudents', () => {
    it('performs a single bounded range(0, 499) query when maxRows=500 is passed', async () => {
        const rangeCalls: Array<[number, number]> = [];
        const batch = Array.from({ length: 500 }, (_, i) => student(`s-${i}`));
        const chain = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            or: vi.fn().mockReturnThis(),
            range: vi.fn(async (from: number, to: number) => {
                rangeCalls.push([from, to]);
                return { data: batch.slice(0, to - from + 1), error: null };
            }),
        };
        vi.mocked(supabase.from).mockReturnValue(chain as never);

        const result = await fetchAllStudents('', 500);

        expect(result).toHaveLength(500);
        expect(rangeCalls).toEqual([[0, 499]]);
    });
});

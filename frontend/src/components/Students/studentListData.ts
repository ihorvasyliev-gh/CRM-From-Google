// ─── The Students page's filters, sorting and the loads behind them ──────
import { supabase } from '../../lib/supabase';
import { COLLATOR } from '../../lib/dateUtils';
import { buildStudentSearchFilters } from '../../lib/searchUtils';
import { DEFAULT_STUDENT_SORT, fetchStudentsPage, type StudentSort, type StudentsPage } from '../../lib/queries';
import { fullName, type EnrollmentStatus, type Student } from '../../lib/types';
import type { EnrollmentRow } from '../../hooks/useEnrollments';

/** What the list can be sorted by. Phone sorts on the server; Courses needs every student loaded. */
export interface ListSort {
    key: StudentSort['key'] | 'phone' | 'courses';
    dir: 'asc' | 'desc';
}

/** Same page size as the shared loader */
const STUDENTS_PAGE_SIZE = 30;

export const DEFAULT_LIST_SORT: ListSort = DEFAULT_STUDENT_SORT;

/** Names, phones and Eircodes start A→Z; dates newest first; courses most first */
export function firstDirection(key: ListSort['key']): ListSort['dir'] {
    return key === 'created_at' || key === 'courses' ? 'desc' : 'asc';
}

export type MissingFieldFilter = 'email' | 'phone' | 'eircode' | 'dob';
export type IrisStatusFilter = 'in_iris' | 'not_in_iris';
/**
 * Who is ours: Cork City (migration 115) — outside only, everyone but them, or couldn't be placed —
 * and eligibility (migration 116) — marked not eligible, a hint to check, or everyone but those not ours.
 */
export type AreaListFilter = 'outside' | 'hide_outside' | 'unknown' | 'not_eligible' | 'maybe' | 'hide_not_ours';

export interface StudentFilters {
    /** On this course (any status unless `status` is set too) */
    courseId: string | null;
    /** Has an enrollment in this status (on the chosen course, if one is chosen) */
    status: EnrollmentStatus | null;
    /** Not on any course at all; can't be combined with the two above */
    noCourses: boolean;
    /** Hygiene filter: students missing this contact/profile field */
    missingField?: MissingFieldFilter | null;
    /** Hygiene filter: students with at least one flag */
    hasFlags?: boolean;
    /** IRIS sync filter: students already linked in IRIS vs not yet in IRIS */
    irisStatus?: IrisStatusFilter | null;
    /** Cork City: who lives outside our area (migration 115) */
    area?: AreaListFilter | null;
}

export const NO_FILTERS: StudentFilters = { courseId: null, status: null, noCourses: false, missingField: null, hasFlags: false, irisStatus: null, area: null };

export function hasFilters(f: StudentFilters): boolean {
    return !!f.courseId || !!f.status || f.noCourses || !!f.missingField || !!f.hasFlags || !!f.irisStatus || !!f.area;
}

/** Does a student with these enrollments pass the filters? */
export function matchesFilters(
    enrollments: EnrollmentRow[] | undefined,
    f: StudentFilters,
    student?: Student,
    flaggedStudentIds?: ReadonlySet<string>,
): boolean {
    if (f.missingField && student) {
        const val = student[f.missingField];
        if (val && String(val).trim() !== '') return false;
    }
    if (f.hasFlags && student && flaggedStudentIds) {
        if (!flaggedStudentIds.has(student.id)) return false;
    }
    if (f.irisStatus && student) {
        const inIris = Boolean(student.iris_id && student.iris_id.trim() !== '');
        if (f.irisStatus === 'in_iris' && !inIris) return false;
        if (f.irisStatus === 'not_in_iris' && inIris) return false;
    }
    if (f.area && student) {
        if (f.area === 'outside' && student.area !== 'outside') return false;
        if (f.area === 'hide_outside' && student.area === 'outside') return false;
        if (f.area === 'unknown' && student.area !== 'unknown') return false;
        if (f.area === 'not_eligible' && student.eligibility !== 'not_eligible') return false;
        if (f.area === 'maybe' && student.eligibility !== 'maybe') return false;
        if (f.area === 'hide_not_ours' && (student.area === 'outside' || student.eligibility === 'not_eligible')) return false;
    }
    const list = enrollments ?? [];
    if (f.noCourses) return list.length === 0;
    if (!f.courseId && !f.status) return true;
    return list.some(e => (!f.courseId || e.course_id === f.courseId) && (!f.status || e.status === f.status));
}

/** The whole list must be loaded (not page by page) for the filters and the Courses sort */
export function needsAllStudents(filters: StudentFilters, sort: ListSort): boolean {
    return hasFilters(filters) || sort.key === 'courses';
}

const text = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Sorts loaded students the way the server would; empty phones / Eircodes / IRIS IDs always go last. */
export function sortStudents(students: Student[], sort: ListSort, courseCount: (id: string) => number): Student[] {
    const len = students.length;
    if (len <= 1) return [...students];

    const sign = sort.dir === 'asc' ? 1 : -1;
    const key = sort.key;

    if (key === 'courses') {
        const keyed = new Array<{ s: Student; count: number; createdAt: string }>(len);
        for (let i = 0; i < len; i++) {
            const s = students[i];
            keyed[i] = { s, count: courseCount(s.id), createdAt: s.created_at ?? '' };
        }
        keyed.sort((a, b) => sign * (a.count - b.count) || cmpText(b.createdAt, a.createdAt) || cmpText(a.s.id, b.s.id));
        return keyed.map(k => k.s);
    }

    if (key === 'name') {
        const keyed = new Array<{ s: Student; name: string; createdAt: string }>(len);
        for (let i = 0; i < len; i++) {
            const s = students[i];
            keyed[i] = { s, name: fullName(s).toLowerCase(), createdAt: s.created_at ?? '' };
        }
        keyed.sort((a, b) => sign * COLLATOR.compare(a.name, b.name) || cmpText(b.createdAt, a.createdAt) || cmpText(a.s.id, b.s.id));
        return keyed.map(k => k.s);
    }

    if (key === 'phone' || key === 'eircode' || key === 'iris_id') {
        const keyed = new Array<{ s: Student; val: string; createdAt: string }>(len);
        for (let i = 0; i < len; i++) {
            const s = students[i];
            keyed[i] = { s, val: text(s[key]), createdAt: s.created_at ?? '' };
        }
        keyed.sort((a, b) => {
            if (!a.val || !b.val) {
                const emptyCmp = a.val ? -1 : b.val ? 1 : 0;
                if (emptyCmp !== 0) return emptyCmp;
            } else {
                const c = sign * COLLATOR.compare(a.val, b.val);
                if (c !== 0) return c;
            }
            return cmpText(b.createdAt, a.createdAt) || cmpText(a.s.id, b.s.id);
        });
        return keyed.map(k => k.s);
    }

    const keyed = new Array<{ s: Student; createdAt: string }>(len);
    for (let i = 0; i < len; i++) {
        const s = students[i];
        keyed[i] = { s, createdAt: s.created_at ?? '' };
    }
    keyed.sort((a, b) => sign * cmpText(a.createdAt, b.createdAt) || cmpText(a.s.id, b.s.id));
    return keyed.map(k => k.s);
}

function isMissingColumnErr(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return error.code === '42703' || error.code === 'PGRST204';
}

/**
 * One page of the list for ['students', search] or ['students', search, sortKey, sortDir].
 * The sorts the shared loader knows go through it (so the sidebar's prefetch is reused);
 * Phone is ordered here, with students without a phone last.
 */
export async function fetchStudentsListPage(context: { pageParam?: number; queryKey: readonly unknown[] }): Promise<StudentsPage> {
    if (context.queryKey[2] !== 'phone') return fetchStudentsPage(context);
    const { pageParam = 0, queryKey } = context;
    const search = queryKey[1] as string;
    const ascending = queryKey[3] === 'asc';
    const from = pageParam * STUDENTS_PAGE_SIZE;
    const run = async (includeIris: boolean) => {
        let query = supabase.from('students').select('*', pageParam === 0 ? { count: 'exact' } : undefined)
            .order('phone', { ascending, nullsFirst: false })
            .order('id');
        if (search) buildStudentSearchFilters(search, { includeIrisId: includeIris }).forEach(filter => { query = query.or(filter); });
        return query.range(from, from + STUDENTS_PAGE_SIZE - 1);
    };
    let { data, count, error } = await run(true);
    if (error && search && isMissingColumnErr(error)) {
        ({ data, count, error } = await run(false));
    }
    if (error) throw error;
    return {
        data: (data || []) as Student[],
        count: count || 0,
        nextPage: data && data.length === STUDENTS_PAGE_SIZE ? pageParam + 1 : undefined,
    };
}

/**
 * Server-paginated filtered/sorted student list via get_admin_students_page (migrations 101, 106, 110, 112 & 115).
 * Returns null if the RPC is not yet installed (PGRST202 / 42883), letting StudentList fall back
 * to client-side filtering without breaking pre-migration environments.
 */
export async function fetchAdminStudentsRpcPage({
    pageParam = 0,
    search,
    filters,
    sort,
    pageSize = STUDENTS_PAGE_SIZE,
}: {
    pageParam?: number;
    search: string;
    filters: StudentFilters;
    sort: ListSort;
    pageSize?: number;
}): Promise<StudentsPage | null> {
    if (typeof supabase.rpc !== 'function') return null;
    const baseArgs = {
        p_search: search.trim(),
        p_course_id: filters.courseId,
        p_status: filters.status,
        p_no_courses: filters.noCourses,
        p_sort_key: sort.key,
        p_sort_dir: sort.dir,
        p_limit: pageSize,
        p_offset: pageParam * pageSize,
    };
    const needsHygiene = !!filters.missingField || !!filters.hasFlags;
    const needsIris = !!filters.irisStatus;
    const needsArea = !!filters.area;
    const rpcArgs = {
        ...baseArgs,
        ...(needsHygiene ? { p_missing_field: filters.missingField ?? null, p_has_flags: filters.hasFlags ? true : null } : {}),
        ...(needsIris ? { p_iris_status: filters.irisStatus } : {}),
        ...(needsArea ? { p_area: filters.area } : {}),
    };
    const { data, error } = await supabase.rpc('get_admin_students_page', rpcArgs);
    if (error) {
        if (error.code === 'PGRST202' || error.code === '42883') return null;
        throw error;
    }
    const rows = (data || []) as Array<Student & { total_count?: number | string | null }>;
    const count = rows.length > 0 ? Number(rows[0].total_count ?? 0) : 0;
    const students: Student[] = rows.map(({ total_count: _total, ...student }) => student);
    return {
        data: students,
        count,
        nextPage: students.length === pageSize ? pageParam + 1 : undefined,
    };
}

const ALL_CHUNK = 1000;


/** Every student matching the search, optionally capped at `maxRows` (read up to 1000 at a time). */
export async function fetchAllStudents(search: string, maxRows?: number): Promise<Student[]> {
    const limit = maxRows && maxRows > 0 ? maxRows : Infinity;
    const all: Student[] = [];
    let includeIris = true;
    for (let from = 0; all.length < limit; from += ALL_CHUNK) {
        const remaining = limit - all.length;
        const pageSize = Number.isFinite(remaining) ? Math.min(ALL_CHUNK, remaining) : ALL_CHUNK;
        const run = async (withIris: boolean) => {
            let query = supabase.from('students').select('*').order('created_at', { ascending: false }).order('id');
            if (search) buildStudentSearchFilters(search, { includeIrisId: withIris }).forEach(filter => { query = query.or(filter); });
            return query.range(from, from + pageSize - 1);
        };
        let { data, error } = await run(includeIris);
        if (error && search && includeIris && isMissingColumnErr(error)) {
            includeIris = false;
            ({ data, error } = await run(false));
        }
        if (error) throw error;
        const batch = (data || []) as Student[];
        all.push(...batch);
        if (batch.length < pageSize) return all;
    }
    return all;
}

// ─── Eircode and phone hints for the student form ──────────────────────

export { formatEircode } from '../../lib/contactUtils';

/** An Eircode is a routing key (letter + 2 digits, or D6W) and 4 more letters/digits */
export function looksLikeEircode(value: string): boolean {
    return /^([A-Z]\d{2}|D6W)[0-9A-Z]{4}$/.test(value.replace(/\s+/g, '').toUpperCase());
}

/** A phone we can read: an Irish number (08x… / 0xx…) or one with a country code */
export function looksLikePhone(value: string): boolean {
    const digits = value.replace(/[^\d+]/g, '');
    if (!digits) return false;
    if (digits.startsWith('+') || digits.startsWith('00')) return digits.replace(/\D/g, '').length >= 9;
    if (/^08\d{8}$/.test(digits)) return true;
    return /^0\d{8,9}$/.test(digits);
}

/** What else goes when a student is deleted: "Their 2 course enrollments (ECDL, Barista) will be deleted too." */
export function deleteStudentMessage(student: Pick<Student, 'first_name' | 'last_name'> | null, enrollments: EnrollmentRow[] | undefined): string {
    const list = enrollments ?? [];
    if (list.length === 0) return `${fullName(student) || 'This student'} isn't on any course. This can't be undone.`;
    const courses = [...new Set(list.map(e => e.courses?.name ?? 'Course'))];
    const shown = courses.slice(0, 3).join(', ') + (courses.length > 3 ? ` and ${courses.length - 3} more` : '');
    return `Their ${list.length} course enrollment${list.length === 1 ? '' : 's'} (${shown}) will be deleted too. This can't be undone.`;
}

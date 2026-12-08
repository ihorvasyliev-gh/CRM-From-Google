// Query functions shared by the pages and App's hover prefetch (App can't import the lazy pages).
import { supabase } from './supabase';
import { buildStudentSearchFilters } from './searchUtils';
import type { Course, CourseEmailInfo, EmploymentStatusRow, Student } from './types';
import type { EnrollmentWithRelations } from './documentRender';

const STUDENTS_PAGE_SIZE = 30;

/** Rows per request when reading a whole table; PostgREST's default limit (max-rows). */
const FETCH_ALL_PAGE_SIZE = 1000;
/** Pages requested at once after a full first page. */
const FETCH_ALL_PARALLEL_PAGES = 3;

export interface PageResult<T> {
    data: T[] | null;
    error: unknown;
    /** Optional exact row count from PostgREST `{ count: 'exact' }` on page 0. */
    count?: number | null;
}

export interface FetchAllPagesOptions {
    /** Maximum parallel page requests after page 0 (default 3). */
    concurrency?: number;
}

/**
 * Every row of a query, read page by page; the first failed page throws (never a partial list).
 * `page(from, to)` must order by a unique key (e.g. created_at, then id): with ties, rows can move
 * between pages from one request to the next and be skipped or read twice.
 *
 * Page 0 is always read alone. When page 0 returns an exact `count` (via `{ count: 'exact' }`),
 * only the exact remaining pages are requested (zero empty tail queries) in batches of `concurrency`.
 * Without `count`, batches are requested until the first short page.
 */
export async function fetchAllPagesWithCount<T>(
    page: (from: number, to: number) => PromiseLike<PageResult<T>>,
    options?: FetchAllPagesOptions,
): Promise<{ rows: T[]; count: number | null }> {
    const concurrency = Math.max(1, options?.concurrency ?? FETCH_ALL_PARALLEL_PAGES);
    const read = (index: number) => page(index * FETCH_ALL_PAGE_SIZE, (index + 1) * FETCH_ALL_PAGE_SIZE - 1);
    const rows: T[] = [];

    const first = await read(0);
    if (first.error) throw first.error;
    if (first.data) rows.push(...first.data);
    const exactCount = typeof first.count === 'number' ? first.count : null;
    if (!first.data || first.data.length < FETCH_ALL_PAGE_SIZE) {
        return { rows, count: exactCount };
    }

    if (exactCount !== null) {
        const totalPages = Math.ceil(exactCount / FETCH_ALL_PAGE_SIZE);
        if (totalPages <= 1) return { rows, count: exactCount };
        for (let next = 1; next < totalPages; next += concurrency) {
            const batchSize = Math.min(concurrency, totalPages - next);
            const results = await Promise.all(Array.from({ length: batchSize }, (_, i) => read(next + i)));
            for (const { data, error } of results) {
                if (error) throw error;
                if (data) rows.push(...data);
                if (!data || data.length < FETCH_ALL_PAGE_SIZE) return { rows, count: exactCount };
            }
        }
        return { rows, count: exactCount };
    }

    for (let next = 1; ;) {
        const results = await Promise.all(Array.from({ length: concurrency }, (_, i) => read(next + i)));
        next += concurrency;
        // In order: the first error throws, and the first short page is the end
        for (const { data, error } of results) {
            if (error) throw error;
            if (data) rows.push(...data);
            if (!data || data.length < FETCH_ALL_PAGE_SIZE) return { rows, count: null };
        }
    }
}

export async function fetchAllPages<T>(
    page: (from: number, to: number) => PromiseLike<PageResult<T>>,
    options?: FetchAllPagesOptions,
): Promise<T[]> {
    const { rows } = await fetchAllPagesWithCount(page, options);
    return rows;
}

/** Enrollment columns plus the student and course fields the board and documents use. */
export const ENROLLMENT_SELECT = '*, students(id, first_name, last_name, email, phone, address, eircode, dob), courses(id, name, requires_english, max_capacity)';
/** The student fields each enrollment row carries (`students` in ENROLLMENT_SELECT). */
export const ENROLLMENT_STUDENT_FIELDS = ['id', 'first_name', 'last_name', 'email', 'phone', 'address', 'eircode', 'dob'] as const;
/** The course fields each enrollment row carries (`courses` in ENROLLMENT_SELECT). */
export const ENROLLMENT_COURSE_FIELDS = ['id', 'name', 'requires_english', 'max_capacity'] as const;

/**
 * Fresh copies of these enrollments, in the order of `ids`. Deleted ones (and ones this user may
 * no longer see) are left out.
 */
export async function fetchEnrollmentsByIds(ids: string[]): Promise<EnrollmentWithRelations[]> {
    const CHUNK = 150; // keeps the id=in.(…) URL well under server limits
    const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK));
    const results = await Promise.all(chunks.map(async chunk => {
        const { data, error } = await supabase.from('enrollments').select(ENROLLMENT_SELECT).in('id', chunk);
        if (error) throw error;
        return (data || []) as EnrollmentWithRelations[];
    }));
    const byId = new Map(results.flat().map(e => [e.id, e]));
    return ids.map(id => byId.get(id)).filter((e): e is EnrollmentWithRelations => !!e);
}

/** Every enrollment of these students, with the same fields as the cached list. */
export async function fetchEnrollmentsByStudentIds(studentIds: string[]): Promise<EnrollmentWithRelations[]> {
    if (studentIds.length === 0) return [];
    const CHUNK = 150;
    const chunks = Array.from({ length: Math.ceil(studentIds.length / CHUNK) }, (_, i) => studentIds.slice(i * CHUNK, (i + 1) * CHUNK));
    const results = await Promise.all(chunks.map(chunk =>
        fetchAllPages<EnrollmentWithRelations>((from, to) => {
            const q = supabase
                .from('enrollments')
                .select(ENROLLMENT_SELECT)
                .in('student_id', chunk)
                .order('id') as unknown as {
                    range?: (f: number, t: number) => PromiseLike<{ data: EnrollmentWithRelations[] | null; error: unknown }>;
                } & PromiseLike<{ data: EnrollmentWithRelations[] | null; error: unknown }>;
            return typeof q?.range === 'function' ? q.range(from, to) : q;
        })
    ));
    return results.flat();
}

type EnrollmentStudent = NonNullable<EnrollmentWithRelations['students']>;
type EnrollmentCourse = NonNullable<EnrollmentWithRelations['courses']>;
type Changed = { updated_at: string };

export interface ChangesSince {
    /** Enrollments changed or added */
    enrollments: EnrollmentWithRelations[];
    /** How many enrollments there are in all (fewer than the cached list: some were deleted) */
    total: number;
    /** Students and courses changed, with the fields the enrollment rows carry and updated_at */
    students: (EnrollmentStudent & Changed)[];
    courses: (EnrollmentCourse & Changed)[];
}

/**
 * What changed since `since` (an ISO time) for the cached enrollment list: at most `limit + 1`
 * rows of each kind (more than `limit`: too many to catch up on). Students and courses need
 * migration 84 (their updated_at); without it this throws.
 */
export async function fetchChangesSince(since: string, limit: number): Promise<ChangesSince> {
    const [enrollments, all, students, courses] = await Promise.all([
        supabase.from('enrollments').select(ENROLLMENT_SELECT).gte('updated_at', since).order('updated_at').order('id').limit(limit + 1),
        supabase.from('enrollments').select('id', { count: 'exact', head: true }),
        supabase.from('students').select([...ENROLLMENT_STUDENT_FIELDS, 'updated_at'].join(', ')).gte('updated_at', since).limit(limit + 1),
        supabase.from('courses').select([...ENROLLMENT_COURSE_FIELDS, 'updated_at'].join(', ')).gte('updated_at', since).limit(limit + 1),
    ]);
    const failed = [enrollments, all, students, courses].find(r => r.error);
    if (failed) throw failed.error;
    return {
        enrollments: (enrollments.data || []) as EnrollmentWithRelations[],
        total: all.count ?? 0,
        students: (students.data || []) as unknown as ChangesSince['students'],
        courses: (courses.data || []) as unknown as ChangesSince['courses'],
    };
}

export interface StudentsPage {
    data: Student[];
    /** Every student matching the search; counted on the first page only (0 on the others) */
    count: number;
    nextPage: number | undefined;
}

/** The Students list's order: a column, up or down */
export interface StudentSort {
    key: 'name' | 'eircode' | 'iris_id' | 'created_at';
    dir: 'asc' | 'desc';
}
/** Newest first; the list's key leaves it out, so ['students', search] stays the usual key */
export const DEFAULT_STUDENT_SORT: StudentSort = { key: 'created_at', dir: 'desc' };

// queryKey: ['students', search] or ['students', search, sortKey, sortDir]
export async function fetchStudentsPage({ pageParam = 0, queryKey }: { pageParam?: number; queryKey: readonly unknown[] }): Promise<StudentsPage> {
    const search = queryKey[1] as string;
    const sortKey = (queryKey[2] as StudentSort['key'] | undefined) ?? DEFAULT_STUDENT_SORT.key;
    const ascending = (queryKey[3] ?? DEFAULT_STUDENT_SORT.dir) === 'asc';
    const from = pageParam * STUDENTS_PAGE_SIZE;

    const run = async (includeIris: boolean) => {
        // id breaks ties, so infinite scroll never repeats or skips a student between pages.
        // Only the first page is counted (the total shown comes from it): an exact count runs the whole
        // search again, and did so for every page scrolled in.
        let query = supabase.from('students').select('*', pageParam === 0 ? { count: 'exact' } : undefined);
        if (sortKey === 'name') query = query.order('first_name', { ascending }).order('last_name', { ascending });
        // Students without an Eircode or IRIS ID go last either way
        else if (sortKey === 'eircode') query = query.order('eircode', { ascending, nullsFirst: false });
        else if (sortKey === 'iris_id' && includeIris) query = query.order('iris_id', { ascending, nullsFirst: false });
        else query = query.order('created_at', { ascending });
        query = query.order('id');
        if (search) {
            buildStudentSearchFilters(search, { includeIrisId: includeIris }).forEach(filter => {
                query = query.or(filter);
            });
        }
        return query.range(from, from + STUDENTS_PAGE_SIZE - 1);
    };

    let { data, count, error } = await run(true);
    if (error && (search || sortKey === 'iris_id') && isMissingColumnError(error)) {
        ({ data, count, error } = await run(false));
    }
    if (error) throw error;

    return {
        data: (data || []) as Student[],
        count: count || 0,
        nextPage: (data && data.length === STUDENTS_PAGE_SIZE) ? pageParam + 1 : undefined
    };
}

/** Lean course columns for lists, pickers, and filters (omits rich HTML email_templates JSONB). */
export const COURSE_LIST_SELECT = 'id, name, requires_english, max_capacity, template_ids, archived_at, created_at';
const COURSE_LIST_SELECT_LEGACY = 'id, name, requires_english, max_capacity, template_ids, created_at';

function isMissingColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    if (error.code === '42703' || error.code === 'PGRST204') return true;
    const msg = (error.message ?? '').toLowerCase();
    return msg.includes('schema cache') || msg.includes('column');
}

export async function fetchCourses(): Promise<Course[]> {
    const primary = await supabase.from('courses').select(COURSE_LIST_SELECT).order('name');
    if (!primary.error) return (primary.data || []) as Course[];
    if (!isMissingColumnError(primary.error)) throw primary.error;
    const legacy = await supabase.from('courses').select(COURSE_LIST_SELECT_LEGACY).order('name');
    if (legacy.error) throw legacy.error;
    return (legacy.data || []) as Course[];
}

export const courseEmailTemplatesKey = (courseId: string) => ['course_email_templates', courseId] as const;

/** Fetches a single course's rich HTML email_templates JSONB on demand (CourseModal / Invite flow). */
export async function fetchCourseEmailTemplates(courseId: string): Promise<CourseEmailInfo | null> {
    const { data, error } = await supabase
        .from('courses')
        .select('email_templates')
        .eq('id', courseId)
        .maybeSingle();
    if (error) {
        if (isMissingColumnError(error)) return null;
        throw error;
    }
    return (data as { email_templates?: CourseEmailInfo | null } | null)?.email_templates ?? null;
}

const STATUS_COUNT_KEYS = ['requested', 'invited', 'confirmed', 'completed', 'withdrawn', 'rejected'] as const;

export const COURSE_ENROLLMENT_COUNTS_KEY = ['course_enrollment_counts'] as const;

export interface CourseEnrollmentCount {
    course_id: string;
    total: number;
    requested: number;
    invited: number;
    confirmed: number;
    completed: number;
    withdrawn: number;
    rejected: number;
}

function mapCourseEnrollmentCountRows(rows: Array<Record<string, unknown>>): Record<string, CourseEnrollmentCount> {
    const map: Record<string, CourseEnrollmentCount> = {};
    for (const row of rows) {
        const courseId = String(row.course_id);
        map[courseId] = {
            course_id: courseId,
            total: Number(row.total || 0),
            requested: Number(row.requested || 0),
            invited: Number(row.invited || 0),
            confirmed: Number(row.confirmed || 0),
            completed: Number(row.completed || 0),
            withdrawn: Number(row.withdrawn || 0),
            rejected: Number(row.rejected || 0),
        };
    }
    return map;
}

function summarizeByStatus(counts: Record<string, CourseEnrollmentCount>): Record<string, number> {
    const byStatus = Object.fromEntries(STATUS_COUNT_KEYS.map(key => [key, 0]));
    for (const row of Object.values(counts)) {
        for (const key of STATUS_COUNT_KEYS) byStatus[key] += Number(row[key] || 0);
    }
    return byStatus;
}

/**
 * Fetches per-course status counts via `get_course_enrollment_counts` RPC (migration 44).
 * Optional `fallback` lets callers (e.g. CourseList) compute counts client-side when the RPC is unavailable.
 */
export async function fetchCourseEnrollmentCounts(
    fallback?: () => Promise<Array<{ course_id: string; status: string }>>,
): Promise<Record<string, CourseEnrollmentCount>> {
    const { data, error } = await supabase.rpc('get_course_enrollment_counts');
    if (!error && Array.isArray(data)) {
        return mapCourseEnrollmentCountRows(data as Array<Record<string, unknown>>);
    }
    if (!fallback) {
        if (error) throw error;
        return {};
    }
    if (error) console.warn('get_course_enrollment_counts unavailable, counting on the client:', error.message);
    const enrollments = await fallback();
    const counts: Record<string, CourseEnrollmentCount> = {};
    for (const e of enrollments) {
        if (!counts[e.course_id]) {
            counts[e.course_id] = {
                course_id: e.course_id,
                total: 0,
                requested: 0,
                invited: 0,
                confirmed: 0,
                completed: 0,
                withdrawn: 0,
                rejected: 0,
            };
        }
        const bucket = counts[e.course_id];
        bucket.total += 1;
        if (e.status in bucket) {
            (bucket as unknown as Record<string, number>)[e.status] += 1;
        }
    }
    return counts;
}

export interface DashboardStats {
    students: number;
    courses: number;
    enrollments: number;
    /** Enrollments in each status, from the per-course counts (null if those can't be read) */
    byStatus: Record<string, number> | null;
}

interface DashboardStatsCache {
    getQueryData<T>(queryKey: readonly unknown[]): T | undefined;
    getQueryState(queryKey: readonly unknown[]): { isInvalidated?: boolean; dataUpdatedAt?: number } | undefined;
    setQueryData<T>(queryKey: readonly unknown[], updater: T): unknown;
}

const COURSE_COUNTS_CACHE_FRESH_MS = 5 * 60 * 1000;

export async function fetchDashboardStats(queryClient?: DashboardStatsCache): Promise<DashboardStats> {
    const cachedCounts = queryClient?.getQueryData<Record<string, CourseEnrollmentCount>>(COURSE_ENROLLMENT_COUNTS_KEY);
    const countsState = queryClient?.getQueryState(COURSE_ENROLLMENT_COUNTS_KEY);
    const hasFreshCounts = Boolean(
        cachedCounts
        && !countsState?.isInvalidated
        && countsState?.dataUpdatedAt
        && (Date.now() - countsState.dataUpdatedAt) < COURSE_COUNTS_CACHE_FRESH_MS,
    );

    const [studRes, courseRes, enrollRes, perCourse] = await Promise.all([
        supabase.from('students').select('*', { count: 'exact', head: true }),
        supabase.from('courses').select('*', { count: 'exact', head: true }),
        supabase.from('enrollments').select('*', { count: 'exact', head: true }),
        hasFreshCounts ? Promise.resolve(null) : supabase.rpc('get_course_enrollment_counts'),
    ]);
    // A failed count would otherwise show as 0
    const failed = [studRes, courseRes, enrollRes].find(r => r.error);
    if (failed) throw failed.error;
    // The dashboard's numbers then don't wait for every enrollment to load
    let byStatus: Record<string, number> | null = null;
    if (hasFreshCounts && cachedCounts) {
        byStatus = summarizeByStatus(cachedCounts);
    } else if (perCourse && !perCourse.error && Array.isArray(perCourse.data)) {
        const mapped = mapCourseEnrollmentCountRows(perCourse.data as Array<Record<string, unknown>>);
        queryClient?.setQueryData(COURSE_ENROLLMENT_COUNTS_KEY, mapped);
        byStatus = summarizeByStatus(mapped);
    }
    return {
        students: studRes.count || 0,
        courses: courseRes.count || 0,
        enrollments: enrollRes.count || 0,
        byStatus,
    };
}

export async function fetchEmploymentStatuses(): Promise<EmploymentStatusRow[]> {
    return fetchAllPages((from, to) =>
        supabase
            .from('employment_status')
            .select('*', from === 0 ? { count: 'exact' } : undefined)
            .order('id')
            .range(from, to)
    ) as Promise<EmploymentStatusRow[]>;
}

/**
 * Leaves enrollments out of (or counts them again in) Analytics and the one-page report
 * (a course run marked "Ignore in reports", migration 82).
 */
export async function setExcludedFromReports(ids: string[], exclude: boolean): Promise<void> {
    const CHUNK = 150; // keeps the id=in.(…) URL well under server limits
    for (let i = 0; i < ids.length; i += CHUNK) {
        const { error } = await supabase
            .from('enrollments')
            .update({ exclude_from_reports: exclude })
            .in('id', ids.slice(i, i + CHUNK));
        if (error) throw error;
    }
}

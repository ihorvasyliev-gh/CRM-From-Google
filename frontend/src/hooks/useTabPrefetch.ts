import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { fetchAllEnrollments, readAllEnrollments } from './useEnrollments';
import { fetchGraduatesFn } from './useOutcomes';
import { fetchOutreachListsFn } from './useOutreach';
import { CHEQUE_REQ_KEY, fetchChequeReqHistory } from './useChequeRequisitions';
import { PDF_FORMS_KEY, fetchPdfFormTemplates } from './usePdfForms';
import { ADMIN_PROFILES_KEY, TODOS_KEY, fetchAdminProfiles, fetchAdminTodos } from './useTodos';
import {
    COURSE_ENROLLMENT_COUNTS_KEY,
    fetchCourseEnrollmentCounts,
    fetchCourses,
    fetchDashboardStats,
    fetchEmploymentStatuses,
    fetchStudentsPage,
} from '../lib/queries';
import {
    SINGLE_TEMPLATES,
    fetchDocumentTemplates,
    fetchExcelColumns,
    fetchSingleTemplate,
    fetchTemplateVariables,
} from '../lib/documentTemplates';

interface PrefetchQuerySpec {
    queryKey: readonly unknown[];
    queryFn: (queryClient: QueryClient) => Promise<unknown>;
}

const enrollmentsQuery: PrefetchQuerySpec = {
    queryKey: ['enrollments'],
    queryFn: () => fetchAllEnrollments(),
};
const coursesQuery: PrefetchQuerySpec = {
    queryKey: ['courses'],
    queryFn: () => fetchCourses(),
};
const courseCountsQuery: PrefetchQuerySpec = {
    queryKey: COURSE_ENROLLMENT_COUNTS_KEY,
    queryFn: () => fetchCourseEnrollmentCounts(readAllEnrollments),
};
const docTemplatesQuery: PrefetchQuerySpec = {
    queryKey: ['doc_templates'],
    queryFn: () => fetchDocumentTemplates(),
};

// Hover prefetch per tab: exact queries the tab blocks on, plus its lazy route chunk.
const TAB_PREFETCH: Record<string, { queries?: PrefetchQuerySpec[]; chunk?: () => Promise<unknown> }> = {
    dashboard: {
        queries: [
            { queryKey: ['dashboard_stats'], queryFn: qc => fetchDashboardStats(qc) },
            enrollmentsQuery,
        ],
    },
    courses: {
        queries: [coursesQuery, courseCountsQuery, docTemplatesQuery],
        chunk: () => import('../components/CourseList'),
    },
    enrollments: {
        queries: [enrollmentsQuery],
    },
    todos: {
        queries: [
            { queryKey: [...TODOS_KEY], queryFn: () => fetchAdminTodos() },
            { queryKey: [...ADMIN_PROFILES_KEY], queryFn: () => fetchAdminProfiles() },
            coursesQuery,
        ],
        chunk: () => import('../components/Todos'),
    },
    outcomes: {
        // Actual query (graduates vs external lists) is chosen dynamically in prefetchTabData
        // based on the user's saved `outcomes.view`.
        chunk: () => import('../components/OutcomesList'),
    },
    documents: {
        queries: [
            enrollmentsQuery,
            coursesQuery,
            docTemplatesQuery,
            { queryKey: [SINGLE_TEMPLATES.attendance.queryKey], queryFn: () => fetchSingleTemplate('attendance') },
            { queryKey: [SINGLE_TEMPLATES.labels.queryKey], queryFn: () => fetchSingleTemplate('labels') },
            { queryKey: [SINGLE_TEMPLATES.sicap.queryKey], queryFn: () => fetchSingleTemplate('sicap') },
            { queryKey: ['doc_custom_vars'], queryFn: () => fetchTemplateVariables() },
            { queryKey: ['doc_excel_columns'], queryFn: () => fetchExcelColumns() },
        ],
        chunk: () => import('../components/DocumentGenerator'),
    },
    analytics: {
        queries: [
            enrollmentsQuery,
            { queryKey: ['analytics_employment_statuses_v1'], queryFn: () => fetchEmploymentStatuses() },
        ],
        chunk: () => import('../components/Analytics'),
    },
    settings: {
        chunk: () => import('../components/Settings'),
    },
    'pdf-forms': {
        queries: [{ queryKey: [...PDF_FORMS_KEY], queryFn: () => fetchPdfFormTemplates() }],
        chunk: () => import('../components/PdfForms'),
    },
    'cheque-reqs': {
        queries: [{ queryKey: [...CHEQUE_REQ_KEY], queryFn: () => fetchChequeReqHistory() }],
        chunk: () => import('../components/ChequeRequisitions'),
    },
};

type IdleWindow = Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
};

type NetworkConnection = { saveData?: boolean; effectiveType?: string };

function readNetworkProfile(): { skipIdle: boolean; slow: boolean } {
    const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;
    if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? '')) {
        return { skipIdle: true, slow: true };
    }
    return { skipIdle: false, slow: conn?.effectiveType === '3g' };
}

function readSavedOutcomesView(): 'graduates' | 'lists' {
    try {
        const raw = window.sessionStorage.getItem('outcomes.view');
        if (raw && JSON.parse(raw) === 'lists') return 'lists';
    } catch {
        // storage unavailable
    }
    return 'graduates';
}

function hasSavedStudentFilters(): boolean {
    try {
        const raw = window.sessionStorage.getItem('students.filters');
        if (!raw) return false;
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== 'object') return false;
        return Object.values(parsed).some(v => v !== null && v !== undefined && v !== '' && v !== 'all' && v !== false);
    } catch {
        return false;
    }
}

/** Schedules lazy chunk imports one per browser idle slot so prewarming never competes with user interaction. */
function runIdleChunkQueue(loaders: Array<() => Promise<unknown>>, initialDelayMs: number): () => void {
    const queue = [...loaders];
    const w = window as IdleWindow;
    let cancelled = false;
    let handle: number | undefined;
    const schedule = (cb: () => void) => {
        handle = w.requestIdleCallback ? w.requestIdleCallback(cb, { timeout: 4000 }) : window.setTimeout(cb, 1500);
    };
    const next = () => {
        const load = queue.shift();
        if (cancelled || !load) return;
        load().catch(() => { /* real navigation retries via lazyWithRetry */ }).finally(() => {
            if (!cancelled) schedule(next);
        });
    };
    const start = window.setTimeout(() => schedule(next), initialDelayMs);
    return () => {
        cancelled = true;
        window.clearTimeout(start);
        if (handle !== undefined) {
            if (w.cancelIdleCallback) w.cancelIdleCallback(handle);
            else window.clearTimeout(handle);
        }
    };
}

/**
 * Loads tabs ahead of the first visit: a tab's data and code on hover (debounced, so a cursor
 * sweeping past the sidebar doesn't fetch everything), and the code of core tabs while the
 * browser is idle (touch devices never hover). Heavy tool chunks (Analytics, DocumentGenerator,
 * PdfForms, ChequeRequisitions, Settings) stay on hover-prefetch so slow/Safari/Firefox clients
 * never eagerly pull charts, pdf-lib, docx-preview or OCR bundles in the background.
 */
export function useTabPrefetch(shell: 'admin' | 'viewer' | null, initialTab?: string) {
    const queryClient = useQueryClient();
    const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const prefetchTabData = useCallback((tab: string) => {
        const { queries = [] } = TAB_PREFETCH[tab] ?? {};
        // With the default staleTime: these caches are kept live by realtime sync, and with 30s a
        // cursor passing over the sidebar downloaded every enrollment again twice a minute
        queries.forEach(q => {
            void queryClient.prefetchQuery({
                queryKey: q.queryKey,
                queryFn: () => q.queryFn(queryClient),
            });
        });
        if (tab === 'outcomes') {
            if (readSavedOutcomesView() === 'lists') {
                void queryClient.prefetchQuery({
                    queryKey: ['outreach_lists'],
                    queryFn: fetchOutreachListsFn,
                });
            } else {
                void queryClient.prefetchQuery({
                    queryKey: ['outcomes_graduates'],
                    queryFn: fetchGraduatesFn,
                });
            }
        }
        if (tab === 'students' && !hasSavedStudentFilters()) {
            void queryClient.prefetchInfiniteQuery({
                queryKey: ['students', ''],
                queryFn: fetchStudentsPage,
                initialPageParam: 0,
                getNextPageParam: (lastPage) => lastPage.nextPage,
            });
        }
    }, [queryClient]);

    const handleTabMouseEnter = useCallback((tab: string) => {
        if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = setTimeout(() => {
            prefetchTabData(tab);
            TAB_PREFETCH[tab]?.chunk?.();
        }, 150);
    }, [prefetchTabData]);

    // The page open after sign-in / reload: its data starts loading now, alongside its code,
    // instead of after the page's chunk has downloaded and rendered
    const initialTabRef = useRef(initialTab);
    useEffect(() => {
        if (shell === 'admin' && initialTabRef.current) prefetchTabData(initialTabRef.current);
    }, [shell, prefetchTabData]);

    const handleTabMouseLeave = useCallback(() => {
        if (hoverTimerRef.current) {
            clearTimeout(hoverTimerRef.current);
            hoverTimerRef.current = null;
        }
    }, []);

    useEffect(() => () => {
        if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    }, []);

    // Viewers: sequentially prewarm core route chunks during idle time (skipping on save-data / 2g,
    // and leaving heavy PdfForms on hover/demand)
    useEffect(() => {
        if (shell !== 'viewer') return;
        const { skipIdle, slow } = readNetworkProfile();
        if (skipIdle) return;
        const loaders: Array<() => Promise<unknown>> = [
            () => import('../components/ViewerHome'),
            () => import('../components/ViewerCourses'),
            () => import('../components/ViewerStudentsDirectory'),
            () => import('../components/StudentDetailDrawer'),
            () => import('../components/CommandPalette'),
            ...(slow ? [] : [
                () => import('../components/OutreachLists'),
                () => import('../components/KeyboardShortcutsModal'),
            ]),
        ];
        return runIdleChunkQueue(loaders, 1500);
    }, [shell]);

    // Admins: warm the core working tabs and global dialogs one chunk per idle slot.
    // Heavy tools (Analytics/Recharts, DocumentGenerator, PdfForms, ChequeRequisitions/OCR, Settings)
    // remain hover-prefetched so they never eagerly consume bandwidth on Safari/Firefox/mobile.
    useEffect(() => {
        if (shell !== 'admin') return;
        const { skipIdle, slow } = readNetworkProfile();
        if (skipIdle) return;
        const loaders: Array<() => Promise<unknown>> = [
            // The dialogs App opens from anywhere (search, add student, enroll, student card)
            () => import('../components/CommandPalette'),
            () => import('../components/StudentDetail'),
            () => import('../components/EnrollmentModal'),
            () => import('../components/StudentModal'),
            () => import('../components/KeyboardShortcutsModal'),
            () => import('../components/Dashboard'),
            () => import('../components/EnrollmentBoard'),
            () => import('../components/StudentList'),
            () => import('../components/Todos'),
            ...(slow ? [] : [
                () => import('../components/CourseList'),
                () => import('../components/OutcomesList'),
            ]),
        ];
        return runIdleChunkQueue(loaders, 2500);
    }, [shell]);

    return { handleTabMouseEnter, handleTabMouseLeave };
}

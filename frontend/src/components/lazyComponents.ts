// Pages and dialogs that load on demand and are shown from more than one place, or downloaded
// ahead (useTabPrefetch, the start page). One declaration each: `preload()` here is what lets the
// component appear without a spinner wherever it is shown.
import { lazyWithRetry } from '../lib/lazyWithRetry';

// ─── Admin pages ───────────────────────────────────────────────
export const Dashboard = lazyWithRetry(() => import('./Dashboard'));
export const StudentList = lazyWithRetry(() => import('./StudentList'));
export const CourseList = lazyWithRetry(() => import('./CourseList'));
export const EnrollmentBoard = lazyWithRetry(() => import('./EnrollmentBoard'));
export const Todos = lazyWithRetry(() => import('./Todos'));
export const DocumentGenerator = lazyWithRetry(() => import('./DocumentGenerator'));
export const OutcomesList = lazyWithRetry(() => import('./OutcomesList'));
export const Settings = lazyWithRetry(() => import('./Settings'));
export const Analytics = lazyWithRetry(() => import('./Analytics'));
export const PdfForms = lazyWithRetry(() => import('./PdfForms'));
export const ChequeRequisitions = lazyWithRetry(() => import('./ChequeRequisitions'));

// ─── Viewer and External Lists pages ───────────────────────────
export const ViewerHome = lazyWithRetry(() => import('./ViewerHome'));
export const ViewerStudentsDirectory = lazyWithRetry(() => import('./ViewerStudentsDirectory'));
export const ViewerCourses = lazyWithRetry(() => import('./ViewerCourses'));
export const OutreachLists = lazyWithRetry(() => import('./OutreachLists'));
export const OutreachShell = lazyWithRetry(() => import('./OutreachShell'));

// ─── Dialogs ───────────────────────────────────────────────────
export const CommandPalette = lazyWithRetry(() => import('./CommandPalette'));
export const KeyboardShortcutsModal = lazyWithRetry(() => import('./KeyboardShortcutsModal'));
export const StudentDetail = lazyWithRetry(() => import('./StudentDetail'));
export const StudentDetailDrawer = lazyWithRetry(() => import('./StudentDetailDrawer'));
export const StudentModal = lazyWithRetry(() => import('./StudentModal'));
export const EnrollmentModal = lazyWithRetry(() => import('./EnrollmentModal'));

/** The page behind each address: the first part of the path, per shell. */
export const ADMIN_PAGES: Readonly<Record<string, { preload: () => Promise<unknown> }>> = {
    dashboard: Dashboard,
    students: StudentList,
    courses: CourseList,
    enrollments: EnrollmentBoard,
    todos: Todos,
    documents: DocumentGenerator,
    outcomes: OutcomesList,
    settings: Settings,
    analytics: Analytics,
    'pdf-forms': PdfForms,
    'cheque-reqs': ChequeRequisitions,
};
export const VIEWER_PAGES: Readonly<Record<string, { preload: () => Promise<unknown> }>> = {
    home: ViewerHome,
    students: ViewerStudentsDirectory,
    courses: ViewerCourses,
    'external-lists': OutreachLists,
    'pdf-forms': PdfForms,
};

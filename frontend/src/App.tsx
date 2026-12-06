import { useState, useEffect, useLayoutEffect, useCallback, useRef, Suspense, useTransition, Activity, ViewTransition, type ReactNode } from 'react';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { Routes, Route, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { LayoutDashboard, Users, BookOpen, GraduationCap, FileText, FileInput, LogOut, Menu, X, Sun, Moon, Settings as SettingsIcon, Bell, Briefcase, PieChart, Clock, Rows3, Search, HelpCircle, Receipt, CheckSquare, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useAuth } from './contexts/AuthContext';
import LoginPage from './components/LoginPage';
import BulkEmailModal from './components/BulkEmailModal';
import NotificationBell from './components/NotificationBell';
import { useConfirmationNotifier } from './hooks/useConfirmationNotifier';
import { useGlobalRealtimeSync } from './hooks/useGlobalRealtimeSync';
import { fullName, Student, StudentFormData, StudentPayload } from './lib/types';
import { createStudent, deleteStudent, fetchStudent, fetchStudentByEmail, updateStudent } from './lib/students';
import { applyStudentChange } from './lib/studentCache';
import ConfirmDialog from './components/ConfirmDialog';
import { deleteStudentMessage } from './components/Students/studentListData';
import MobileBottomNav from './components/MobileBottomNav';
import MobileFloatingActions from './components/MobileFloatingActions';
import { canManagePdfForms, getUserRole } from './lib/roles';

import { TooltipProvider, CustomTooltip } from './components/ui/Tooltip';
import { AppFallback } from './components/ui/PageFallbacks';
import ErrorBoundary from './components/ErrorBoundary';
import { IconButton } from './components/ui/Button';
import NetworkStatusIndicator from './components/ui/NetworkStatusIndicator';
import { NetworkStatusProvider } from './contexts/NetworkStatusContext';
import { GlobalToaster } from './components/Toast';
import { toast } from './lib/toast';
import { useModalBehavior } from './hooks/useModalBehavior';
import { useDialogMount, useLastPresent, usePresence } from './hooks/usePresence';
import { useTheme } from './hooks/useTheme';
import { useDensity } from './hooks/useDensity';
import { useTabPrefetch } from './hooks/useTabPrefetch';
import { useGlobalHotkeys } from './hooks/useGlobalHotkeys';
import { useNotificationBanner } from './hooks/useNotificationBanner';
import type { NavigateFn, NavState } from './lib/navigation';
import { kbdLabel, shortcutLabel } from './lib/platform';
import { staffNameOf } from './lib/documentUtils';
import { ENROLLMENTS_KEY, removeCachedEnrollments } from './lib/enrollmentCache';
import type { EnrollmentWithRelations } from './lib/documentRender';
import type { EnrollmentRow } from './hooks/useEnrollments';
import type { TodoDraftSeed } from './components/Todos/TodoQuickAdd';

// Lazy load heavy route components with retry logic to prevent "Failed to fetch dynamically imported module" errors
const Dashboard = lazyWithRetry(() => import('./components/Dashboard'));
const StudentList = lazyWithRetry(() => import('./components/StudentList'));
const CourseList = lazyWithRetry(() => import('./components/CourseList'));
const EnrollmentBoard = lazyWithRetry(() => import('./components/EnrollmentBoard'));
const Todos = lazyWithRetry(() => import('./components/Todos'));
const DocumentGenerator = lazyWithRetry(() => import('./components/DocumentGenerator'));
const OutcomesList = lazyWithRetry(() => import('./components/OutcomesList'));
const Settings = lazyWithRetry(() => import('./components/Settings'));
const Analytics = lazyWithRetry(() => import('./components/Analytics'));
const ViewerStudentsDirectory = lazyWithRetry(() => import('./components/ViewerStudentsDirectory'));
const ViewerCourses = lazyWithRetry(() => import('./components/ViewerCourses'));
const ViewerHome = lazyWithRetry(() => import('./components/ViewerHome'));
const OutreachLists = lazyWithRetry(() => import('./components/OutreachLists'));
const PdfForms = lazyWithRetry(() => import('./components/PdfForms'));
const ChequeRequisitions = lazyWithRetry(() => import('./components/ChequeRequisitions'));
const StudentDetailDrawer = lazyWithRetry(() => import('./components/StudentDetailDrawer'));
const PendingApprovalsModal = lazyWithRetry(() => import('./components/PendingApprovalsModal'));
// Dialogs opened on demand, and the External Lists / PDF Forms shell: not part of the first load
// (useTabPrefetch warms them while the browser is idle)
const CommandPalette = lazyWithRetry(() => import('./components/CommandPalette'));
const KeyboardShortcutsModal = lazyWithRetry(() => import('./components/KeyboardShortcutsModal'));
const StudentModal = lazyWithRetry(() => import('./components/StudentModal'));
const StudentDetail = lazyWithRetry(() => import('./components/StudentDetail'));
const EnrollmentModal = lazyWithRetry(() => import('./components/EnrollmentModal'));
const QuickTodoModal = lazyWithRetry(() => import('./components/Todos/QuickTodoModal'));
const OutreachShell = lazyWithRetry(() => import('./components/OutreachShell'));
import ViewerHeader from './components/Viewer/ViewerHeader';
import { VIEWER_TABS, type ViewerTab } from './components/Viewer/viewerMeta';
import { useStudentDrawer, useVisibleStudentIds } from './components/Viewer/studentDrawer';
import { usePendingApprovalsCount } from './hooks/useApprovals';
import { useAdminTodoStats, useTodoRealtimeNotifier } from './hooks/useTodos';

const RECENT_STUDENTS_KEY = 'crm_recent_students';
const SIDEBAR_COLLAPSED_KEY = 'sidebarCollapsed';

interface RecentStudentEntry {
    id: string;
    name: string;
    subtitle?: string;
}

function readRecentStudents(): RecentStudentEntry[] {
    try {
        const raw = localStorage.getItem(RECENT_STUDENTS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (e): e is RecentStudentEntry =>
                !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.name === 'string',
        ).slice(0, 5);
    } catch {
        return [];
    }
}

function readSidebarCollapsed(): boolean {
    try {
        return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch {
        return false;
    }
}

// `title` (page header) defaults to `label` (sidebar)
const NAV_ITEMS: { key: string; label: string; title?: string; icon: typeof Users; subtitle: string; group: string }[] = [
    // No subtitle: the page greets you itself ("Good morning")
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, subtitle: '', group: 'Workspace' },
    { key: 'students', label: 'Students', icon: Users, subtitle: 'Manage your student database', group: 'Workspace' },
    { key: 'courses', label: 'Courses', icon: BookOpen, subtitle: 'View and manage the course catalog', group: 'Workspace' },
    { key: 'enrollments', label: 'Enrollments', icon: GraduationCap, subtitle: 'Track and manage enrollments', group: 'Workspace' },
    { key: 'outcomes', label: 'Outcomes', icon: Briefcase, subtitle: 'Track graduate employment status', group: 'Insights' },
    { key: 'documents', label: 'Documents', icon: FileText, subtitle: 'Generate personalised documents from templates', group: 'Tools' },
    { key: 'analytics', label: 'Analytics', title: 'Analytics & Insights', icon: PieChart, subtitle: 'Course, enrollment and outcome statistics', group: 'Insights' },
    { key: 'settings', label: 'Settings', icon: SettingsIcon, subtitle: 'Preferences, email studio, certificates, data hygiene and users', group: 'System' },
    // Last in the list so the 1–8 shortcuts above keep their keys; shown under their group (number keys stop at 9)
    { key: 'pdf-forms', label: 'PDF Forms', icon: FileInput, subtitle: 'Fill PDF forms from a spreadsheet', group: 'Tools' },
    { key: 'cheque-reqs', label: 'Cheque Reqs', title: 'Cheque Requisitions', icon: Receipt, subtitle: 'SICAP cheque requisitions from supplier invoices', group: 'Tools' },
    { key: 'todos', label: 'To-Do', title: 'Team To-Do', icon: CheckSquare, subtitle: 'Shared admin tasks, bookings and notes', group: 'Workspace' },
];
// The sidebar shows the pages by group (the number keys follow NAV_ITEMS, so they stay put)
const NAV_GROUPS = ['Workspace', 'Tools', 'Insights', 'System'] as const;

/**
 * Admin pages kept alive once visited (React <Activity>): coming back shows them at once, with
 * their filters, search, drafts and scroll position. Pages that take their start from the
 * navigation (the board's course filter, todos…) react to `navKey` while staying mounted.
 */
const KEPT_PAGES = new Set(['dashboard', 'students', 'enrollments', 'todos', 'outcomes', 'analytics', 'documents', 'pdf-forms', 'settings', 'cheque-reqs']);

const PAGE_SPINNER = (
    <div className="w-full flex-1 flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 rounded-full border-2 border-brand-500/20 border-t-brand-500 animate-spin" />
    </div>
);

/**
 * One page of the shell. A tab switch runs as a view transition: the old page fades out and the
 * new one fades in, rising a little (index.css, .page-exit / .page-enter). A page that crashes
 * shows its error here; the sidebar and other tabs keep working.
 */
function PageView({ children }: { children: ReactNode }) {
    return (
        <ViewTransition default="none" enter="page-enter" exit="page-exit">
            <div className="flex-1 w-full min-h-0 flex flex-col">
                <ErrorBoundary inline>
                    <Suspense fallback={PAGE_SPINNER}>{children}</Suspense>
                </ErrorBoundary>
            </div>
        </ViewTransition>
    );
}

function App() {
    const { user, loading, signOut } = useAuth();
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
    const toggleSidebarCollapsed = useCallback(() => {
        setSidebarCollapsed(prev => {
            const next = !prev;
            try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next)); } catch { /* ignore */ }
            return next;
        });
    }, []);

    useGlobalRealtimeSync();

    const location = useLocation();
    const navState = location.state as NavState | null;
    const navigateFn = useNavigate();
    const [, startTransition] = useTransition();
    const role = getUserRole(user);
    const isViewer = role === 'viewer';
    // External Lists (migration 65) and PDF Forms (migration 75) users get their own minimal shell below
    const isOutreach = role === 'outreach' || role === 'forms';
    const viewerTab: ViewerTab = VIEWER_TABS.find(t => location.pathname.startsWith(`/${t.key}`))?.key ?? 'home';
    const activeTab = isViewer ? viewerTab : (location.pathname.split('/')[1] || 'dashboard');
    const activeNav = NAV_ITEMS.find(n => n.key === activeTab);
    const pageTitle = activeNav?.title ?? activeNav?.label;
    const [approvalsModalOpen, setApprovalsModalOpen] = useState(false);
    const { count: pendingApprovalsCount } = usePendingApprovalsCount(!!user && role === 'admin');
    const todoStats = useAdminTodoStats(!!user && role === 'admin');

    // Browser tab title follows the current page (and shows pending approvals)
    useEffect(() => {
        if (!user) {
            document.title = 'CCP CRM';
            return;
        }
        const page = isOutreach
            ? (role === 'forms' ? 'PDF Forms' : 'External Lists')
            : isViewer
                ? (VIEWER_TABS.find(t => t.key === activeTab)?.label || 'Home')
                : (pageTitle || 'Dashboard');
        const prefix = !isViewer && pendingApprovalsCount > 0 ? `(${pendingApprovalsCount}) ` : '';
        document.title = `${prefix}${page} · CCP CRM`;
    }, [user, role, isViewer, isOutreach, activeTab, pageTitle, pendingApprovalsCount]);

    // Escape closes the mobile sidebar drawer
    useModalBehavior(sidebarOpen, () => setSidebarOpen(false));

    // Global Modal & Palette States
    const [searchParams, setSearchParams] = useSearchParams();
    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
    const [quickTodoOpen, setQuickTodoOpen] = useState(false);
    const [quickTodoSeed, setQuickTodoSeed] = useState<TodoDraftSeed | null>(null);
    const [recentStudents, setRecentStudents] = useState<RecentStudentEntry[]>(readRecentStudents);
    const [globalAddStudentOpen, setGlobalAddStudentOpen] = useState(false);
    const [globalEditStudent, setGlobalEditStudent] = useState<StudentFormData | null>(null);
    const [globalDeleteStudent, setGlobalDeleteStudent] = useState<Student | null>(null);
    const [globalEnrollModalOpen, setGlobalEnrollModalOpen] = useState(false);
    const [globalEnrollStudentId, setGlobalEnrollStudentId] = useState<string | undefined>();
    const [globalStudentDetail, setGlobalStudentDetail] = useState<Student | null>(null);
    const [studentDetailActions, setStudentDetailActions] = useState<{
        onEdit?: (student: Student) => void;
        onDelete?: (student: Student) => void;
        studentList?: Student[];
    } | null>(null);
    const viewerDrawer = useStudentDrawer();
    const viewerListIds = useVisibleStudentIds();

    const openQuickTodo = useCallback((seed?: Omit<TodoDraftSeed, 'key'>) => {
        setQuickTodoSeed(seed ? { ...seed, key: Date.now() } : { key: Date.now(), focus: true });
        setQuickTodoOpen(true);
    }, []);

    // Dialogs (lazy chunks) mount on their first opening and stay while they animate out;
    // the key gives each opening a fresh dialog
    const approvalsMount = useDialogMount(approvalsModalOpen);
    const paletteMount = useDialogMount(commandPaletteOpen);
    const shortcutsMount = useDialogMount(shortcutsModalOpen);
    const quickTodoMount = useDialogMount(quickTodoOpen);
    const addStudentMount = useDialogMount(globalAddStudentOpen);
    const enrollMount = useDialogMount(globalEnrollModalOpen);
    const viewerDrawerMount = useDialogMount(!!viewerDrawer.currentId);
    const shownStudentDetail = useLastPresent(globalStudentDetail);
    const { mounted: overlayMounted, closing: overlayClosing, ref: overlayRef } = usePresence(sidebarOpen && !isViewer);

    const showFab = !isViewer && activeTab === 'dashboard';

    // Kept pages: mounted on the first visit, then hidden and shown.
    // Reset kept pages, scroll offsets, and global modals whenever the signed-in account changes
    // (including sign-out) so a shared browser tab never exposes the previous user's DOM state.
    const keptPage = !isViewer && !isOutreach && KEPT_PAGES.has(activeTab);
    const [visitedState, setVisitedState] = useState<{ userId: string | undefined; pages: string[] }>({
        userId: user?.id,
        pages: [],
    });
    const visitedPages = visitedState.userId === user?.id ? visitedState.pages : [];
    if (user && keptPage && !visitedPages.includes(activeTab)) {
        setVisitedState({ userId: user.id, pages: [...visitedPages, activeTab] });
    }

    // Every page scrolls in the same column: a kept page comes back where it was left, any
    // other page starts at the top
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollPositions = useRef(new Map<string, number>());
    const scrolledTab = useRef(activeTab);

    useEffect(() => {
        // Clear scroll memory and any open global modals when signing out or switching accounts
        scrollPositions.current.clear();
        setApprovalsModalOpen(false);
        setCommandPaletteOpen(false);
        setShortcutsModalOpen(false);
        setQuickTodoOpen(false);
        setQuickTodoSeed(null);
        setGlobalAddStudentOpen(false);
        setGlobalEditStudent(null);
        setGlobalDeleteStudent(null);
        setGlobalEnrollModalOpen(false);
        setGlobalEnrollStudentId(undefined);
        setGlobalStudentDetail(null);
        setStudentDetailActions(null);
        setSidebarOpen(false);
    }, [user?.id]);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (!el || scrolledTab.current === activeTab) return;
        scrolledTab.current = activeTab;
        el.scrollTop = keptPage ? scrollPositions.current.get(activeTab) ?? 0 : 0;
    }, [activeTab, keptPage]);
    const rememberScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        scrollPositions.current.set(scrolledTab.current, e.currentTarget.scrollTop);
    }, []);

    const { darkMode, setDarkMode, toggleDarkMode } = useTheme();
    // Owned here; Settings gets it as props
    const { density, setDensity, toggleDensity } = useDensity();

    const queryClient = useQueryClient();
    const { handleTabMouseEnter, handleTabMouseLeave } = useTabPrefetch(!user || isOutreach ? null : isViewer ? 'viewer' : 'admin', activeTab);
    const notifBanner = useNotificationBanner(role === 'admin' ? user?.id : undefined);

    const navigate: NavigateFn = useCallback((tab: string, state?: NavState) => {
        setSidebarOpen(false);
        startTransition(() => {
            navigateFn(`/${tab}`, state ? { state } : undefined);
        });
    }, [navigateFn]);

    useTodoRealtimeNotifier(!!user && role === 'admin', (todoId) => {
        navigate('todos', { todoId });
    });

    const syncStudentUrl = useCallback((studentId: string | null) => {
        setSearchParams(prev => {
            const current = prev.get('student');
            if ((studentId ?? null) === current) return prev;
            const next = new URLSearchParams(prev);
            if (studentId) next.set('student', studentId);
            else next.delete('student');
            return next;
        }, { replace: !studentId });
    }, [setSearchParams]);

    const recordRecentStudent = useCallback((student: Student) => {
        const name = fullName(student) || student.email || 'Student';
        const subtitle = student.email || student.phone || undefined;
        setRecentStudents(prev => {
            const next = [{ id: student.id, name, subtitle }, ...prev.filter(s => s.id !== student.id)].slice(0, 5);
            try { localStorage.setItem(RECENT_STUDENTS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
        });
    }, []);

    const openStudentRecord = useCallback((
        student: Student,
        actions?: { onEdit?: (s: Student) => void; onDelete?: (s: Student) => void; studentList?: Student[] },
    ) => {
        setGlobalStudentDetail(student);
        setStudentDetailActions(actions ?? null);
        recordRecentStudent(student);
        syncStudentUrl(student.id);
    }, [recordRecentStudent, syncStudentUrl]);

    const closeStudentDetail = useCallback(() => {
        setGlobalStudentDetail(null);
        setStudentDetailActions(null);
        syncStudentUrl(null);
    }, [syncStudentUrl]);

    const handleOpenStudentDetail = useCallback(async (studentId: string) => {
        // Usually already loaded with the enrollments: the panel opens at once, without a request
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.student_id === studentId && e.students)?.students;
        if (known) {
            openStudentRecord(known);
            return;
        }
        try {
            openStudentRecord(await fetchStudent(studentId));
        } catch (e) {
            console.error('Failed to load student details', e);
            toast.error('Could not open student details');
        }
    }, [queryClient, openStudentRecord]);

    // Fire notifications and feed the header NotificationBell for online enrollment confirmations
    useConfirmationNotifier({
        onNavigate: navigate,
        onOpenStudentDetail: handleOpenStudentDetail,
    });

    const handleOpenStudentByEmail = useCallback(async (email: string) => {
        const normalized = email.trim().toLowerCase();
        if (!normalized) return;
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.students?.email?.trim().toLowerCase() === normalized)?.students;
        if (known) {
            openStudentRecord(known);
            return;
        }
        try {
            const found = await fetchStudentByEmail(normalized);
            if (found) openStudentRecord(found);
            else toast.error('Student record not found in CRM');
        } catch (e) {
            console.error('Failed to load student details by email', e);
            toast.error('Could not open student details');
        }
    }, [queryClient, openStudentRecord]);

    // Sync admin ?student=<id> URL deep-links (direct links, browser Back/Forward)
    const adminUrlStudentId = user && !isViewer && !isOutreach ? searchParams.get('student') : null;
    const globalStudentIdRef = useRef<string | null>(null);
    useEffect(() => {
        globalStudentIdRef.current = globalStudentDetail?.id ?? null;
    }, [globalStudentDetail?.id]);
    useEffect(() => {
        if (!user || isViewer || isOutreach) return;
        if (!adminUrlStudentId) {
            if (globalStudentIdRef.current) {
                setGlobalStudentDetail(null);
                setStudentDetailActions(null);
            }
            return;
        }
        if (globalStudentIdRef.current === adminUrlStudentId) return;
        let cancelled = false;
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.student_id === adminUrlStudentId && e.students)?.students;
        if (known) {
            setGlobalStudentDetail(known);
            setStudentDetailActions(null);
            return;
        }
        fetchStudent(adminUrlStudentId)
            .then(found => {
                if (!cancelled) {
                    setGlobalStudentDetail(found);
                    setStudentDetailActions(null);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    toast.error('Student record not found');
                    syncStudentUrl(null);
                }
            });
        return () => { cancelled = true; };
    }, [adminUrlStudentId, user, isViewer, isOutreach, queryClient, syncStudentUrl]);

    useGlobalHotkeys(!!user && !isOutreach, {
        tabKeys: isViewer ? VIEWER_TABS.map(t => t.key) : NAV_ITEMS.map(n => n.key),
        canAddStudent: !isViewer,
        navigate,
        toggleCommandPalette: () => setCommandPaletteOpen(prev => !prev),
        toggleShortcuts: () => setShortcutsModalOpen(prev => !prev),
        openAddStudent: () => openGlobalAddStudent(),
        openAddEnrollment: () => setGlobalEnrollModalOpen(true),
        openQuickTodo: () => openQuickTodo(),
        openApprovals: () => setApprovalsModalOpen(true),
        toggleDarkMode,
        toggleDensity,
    });

    const openApprovals = useCallback(() => setApprovalsModalOpen(true), []);
    const openGlobalEnrollModal = useCallback(() => setGlobalEnrollModalOpen(true), []);
    const openGlobalAddStudent = useCallback(() => {
        setGlobalEditStudent(null);
        setGlobalAddStudentOpen(true);
    }, []);

    const openGlobalEditStudent = (student: Student) => {
        setGlobalEditStudent({
            id: student.id,
            first_name: student.first_name || '',
            last_name: student.last_name || '',
            email: student.email || '',
            phone: student.phone || '',
            address: student.address || '',
            eircode: student.eircode || '',
            dob: student.dob || '',
        });
        setGlobalAddStudentOpen(true);
    };

    const handleSaveGlobalStudent = async (formData: StudentPayload): Promise<Student | null> => {
        const { id, ...fields } = formData;
        if (id) {
            const saved = await updateStudent(id, fields);
            const normalizedFields = {
                id,
                first_name: fields.first_name,
                last_name: fields.last_name,
                email: fields.email ?? '',
                phone: fields.phone ?? '',
                address: fields.address ?? null,
                eircode: fields.eircode ?? null,
                dob: fields.dob ?? null,
            };
            const fallback: Student = {
                ...(globalStudentDetail ?? {
                    created_at: new Date().toISOString(),
                }),
                ...normalizedFields,
            };
            const updated = applyStudentChange(queryClient, saved ?? normalizedFields)
                ?? saved
                ?? fallback;
            if (globalStudentDetail?.id === id) {
                setGlobalStudentDetail(updated);
            }
            queryClient.invalidateQueries({ queryKey: ['students'] });
            toast.success(`Saved changes to ${fullName(formData)}`);
            setGlobalAddStudentOpen(false);
            setGlobalEditStudent(null);
            return updated;
        }
        const created = await createStudent(formData);
        queryClient.invalidateQueries({ queryKey: ['students'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        toast.success(`${fullName(formData)} added`);
        setGlobalAddStudentOpen(false);
        return created;
    };

    const handleConfirmGlobalDeleteStudent = async () => {
        if (!globalDeleteStudent) return;
        const target = globalDeleteStudent;
        setGlobalDeleteStudent(null);
        try {
            await deleteStudent(target.id);
        } catch (err) {
            console.error('Failed to delete student:', err);
            toast.error(`Could not delete ${fullName(target)}. Please try again.`);
            return;
        }
        removeCachedEnrollments(queryClient, e => e.student_id === target.id);
        queryClient.invalidateQueries({ queryKey: ['students'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
        queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
        if (globalStudentDetail?.id === target.id) {
            closeStudentDetail();
        }
        toast.success(`Deleted ${fullName(target)}`);
    };

    // "Save and enroll": the new student, already chosen, in the enrollment dialog
    const enrollNewStudent = (student: Student) => {
        setGlobalEnrollStudentId(student.id);
        setGlobalEnrollModalOpen(true);
    };

    if (loading) {
        return <AppFallback />;
    }

    if (!user) {
        return <LoginPage />;
    }

    if (isOutreach) {
        return (
            <NetworkStatusProvider>
                <TooltipProvider delayDuration={100}>
                    <Suspense fallback={<AppFallback />}>
                        <OutreachShell role={role === 'forms' ? 'forms' : 'outreach'} darkMode={darkMode} toggleDarkMode={toggleDarkMode} userEmail={user.email} onSignOut={signOut} />
                    </Suspense>
                </TooltipProvider>
            </NetworkStatusProvider>
        );
    }

    // Routes of the pages mounted per visit, and the redirects ("/", unknown paths). Kept pages
    // render above (KEPT_PAGES), so their routes are empty here.
    const routes = (
        <Routes>
            {isViewer ? (
                <>
                    <Route path="/home" element={<ViewerHome onOpenSearch={() => setCommandPaletteOpen(true)} />} />
                    <Route path="/students" element={<ViewerStudentsDirectory />} />
                    <Route path="/courses" element={<ViewerCourses />} />
                    <Route path="/courses/:courseId" element={<ViewerCourses />} />
                    <Route path="/external-lists" element={<OutreachLists />} />
                    <Route path="/pdf-forms" element={<PdfForms canManage={canManagePdfForms(role)} crmRole="viewer" />} />
                    <Route path="/lookup" element={<Navigate to="/students" replace />} />
                    <Route path="*" element={<Navigate to="/home" replace />} />
                </>
            ) : (
                <>
                    <Route path="/" element={<Navigate to="/dashboard" replace />} />
                    <Route path="/dashboard" element={null} />
                    <Route path="/students" element={null} />
                    <Route path="/courses" element={<CourseList />} />
                    <Route path="/enrollments" element={null} />
                    <Route path="/todos" element={null} />
                    <Route path="/outcomes" element={null} />
                    <Route path="/documents" element={null} />
                    <Route path="/analytics" element={null} />
                    <Route path="/pdf-forms" element={null} />
                    <Route path="/cheque-reqs" element={null} />
                    <Route path="/settings" element={null} />
                    <Route path="*" element={<Navigate to="/dashboard" replace />} />
                </>
            )}
        </Routes>
    );

    return (
        <NetworkStatusProvider>
        <TooltipProvider delayDuration={100}>
            <div className="h-screen w-full bg-background text-primary flex relative overflow-hidden">
                {/* First stop for Tab: past the sidebar and the top bar, straight to the page */}
                <a
                    href="#main-content"
                    onClick={e => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}
                    className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-100 focus:px-4 focus:py-2.5 focus:rounded-xl focus:bg-surface focus:text-primary focus:text-sm focus:font-semibold focus:shadow-float"
                >
                    Skip to content
                </a>
                {/* Subtle radial glow in Dark Mode */}
                {darkMode && (
                    <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden">
                        <div className="orb absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[1100px] h-[1100px] max-w-[160vw] max-h-[160vw] text-brand-500/5" />
                    </div>
                )}

                {/* Mobile overlay: above the bottom tab bar (z-40) and action bars (z-50), so the open menu covers them */}
                {overlayMounted && (
                    <div
                        ref={overlayRef}
                        aria-hidden="true"
                        className={`fixed inset-0 bg-black/40 dark:bg-black/60 z-55 lg:hidden ${overlayClosing ? 'animate-fadeOut pointer-events-none' : 'animate-fadeIn'}`}
                        onClick={() => setSidebarOpen(false)}
                    />
                )}

                {/* Sidebar */}
                {!isViewer && (() => {
                    const displayName = staffNameOf(user) || user.email || 'Administrator';
                    const showEmailSubtitle = Boolean(user.email && displayName.toLowerCase() !== user.email.toLowerCase());
                    const initials = displayName.trim()[0]?.toUpperCase() || 'A';
                    return (
                        <aside aria-label="Sidebar" className={`
                        fixed lg:sticky top-0 left-0 h-screen z-60 lg:z-40
                        flex flex-col transition-[transform,width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]
                        bg-surface border-r border-border-subtle shrink-0
                        ${sidebarCollapsed ? 'w-[224px] lg:w-[68px]' : 'w-[224px]'}
                        ${sidebarOpen ? 'translate-x-0 shadow-float' : '-translate-x-full lg:translate-x-0'}
                    `}>
                        {/* Logo */}
                        <div className={`h-14 flex items-center shrink-0 border-b border-border-subtle ${
                            sidebarCollapsed ? 'px-4 lg:px-2 lg:justify-center justify-between' : 'px-4 justify-between'
                        }`}>
                            <div className="flex items-center gap-2.5 min-w-0">
                                <div className="w-8 h-8 bg-linear-to-br from-brand-500 via-brand-600 to-violet-500 rounded-xl flex items-center justify-center text-white font-bold text-xs shadow-xs shadow-brand-500/25 ring-1 ring-inset ring-white/15 shrink-0">
                                    C
                                </div>
                                <div className={`min-w-0 leading-tight ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                                    <h1 className="text-sm font-bold text-primary tracking-tight truncate">CCP CRM</h1>
                                    <p className="text-xs text-muted font-medium truncate">Management system</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSidebarOpen(false)}
                                aria-label="Close menu"
                                className="lg:hidden text-muted hover:text-primary p-1.5 rounded-lg hover:bg-surface-elevated transition-colors"
                            >
                                <X size={18} />
                            </button>
                            {!sidebarCollapsed && (
                                <button
                                    type="button"
                                    onClick={toggleSidebarCollapsed}
                                    aria-label="Collapse sidebar"
                                    title="Collapse sidebar"
                                    className="hidden lg:inline-flex items-center justify-center w-7 h-7 text-muted hover:text-primary rounded-lg hover:bg-surface-elevated transition-colors cursor-pointer shrink-0"
                                >
                                    <PanelLeftClose size={16} />
                                </button>
                            )}
                        </div>

                        {/* Nav */}
                        <nav className={`flex-1 py-3 overflow-y-auto ${sidebarCollapsed ? 'px-3 lg:px-2' : 'px-3'}`} aria-label="Main">
                            {sidebarCollapsed && (
                                <div className="hidden lg:flex justify-center mb-2">
                                    <CustomTooltip content="Expand sidebar" side="right">
                                        <button
                                            type="button"
                                            onClick={toggleSidebarCollapsed}
                                            aria-label="Expand sidebar"
                                            className="inline-flex items-center justify-center w-9 h-8 rounded-xl text-muted hover:text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                                        >
                                            <PanelLeftOpen size={16} />
                                        </button>
                                    </CustomTooltip>
                                </div>
                            )}
                            {NAV_GROUPS.map((group, groupIdx) => (
                                <div key={group} className="mb-4 last:mb-0">
                                    <p className={`px-2.5 mb-1.5 text-xs font-semibold text-muted uppercase tracking-wider ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{group}</p>
                                    {sidebarCollapsed && groupIdx > 0 && (
                                        <div className="hidden lg:block mx-2 my-2 border-t border-border-subtle/70" aria-hidden="true" />
                                    )}
                                    <div className="space-y-0.5">
                                        {NAV_ITEMS.filter(item => item.group === group).map(item => {
                                            const Icon = item.icon;
                                            const isActive = activeTab === item.key;
                                            const shortcut = NAV_ITEMS.indexOf(item) + 1;
                                            const showTodoCount = item.key === 'todos' && todoStats.available && todoStats.openCount > 0;
                                            const btn = (
                                                <button
                                                    key={item.key}
                                                    onClick={() => navigate(item.key)}
                                                    onMouseEnter={() => handleTabMouseEnter(item.key)}
                                                    onMouseLeave={handleTabMouseLeave}
                                                    aria-current={isActive ? 'page' : undefined}
                                                    aria-label={sidebarCollapsed ? item.label : undefined}
                                                    className={`w-full flex items-center gap-2.5 h-9 rounded-xl text-[13px] transition-colors group relative ${
                                                        sidebarCollapsed ? 'px-2.5 lg:px-0 lg:justify-center' : 'px-2.5'
                                                    } ${
                                                        isActive
                                                            ? 'bg-brand-500/10 text-brand-600 dark:text-brand-400 font-semibold'
                                                            : 'text-muted font-medium hover:text-primary hover:bg-surface-elevated'
                                                    }`}
                                                >
                                                    {isActive && (
                                                        <span aria-hidden className={`absolute top-1/2 -translate-y-1/2 w-[3px] h-5 bg-brand-500 rounded-r-full ${sidebarCollapsed ? '-left-3 lg:-left-2' : '-left-3'}`} />
                                                    )}
                                                    <Icon size={17} className="shrink-0" />
                                                    <span className={`flex-1 text-left truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                                                    {showTodoCount && sidebarCollapsed && (
                                                        <span
                                                            aria-hidden="true"
                                                            className={`hidden lg:block absolute top-1.5 right-2 w-2 h-2 rounded-full ${
                                                                todoStats.overdueCount > 0 ? 'bg-danger' : 'bg-brand-500'
                                                            }`}
                                                        />
                                                    )}
                                                    {showTodoCount ? (
                                                        <span
                                                            title={
                                                                todoStats.overdueCount > 0
                                                                    ? `${todoStats.openCount} open (${todoStats.overdueCount} overdue)`
                                                                    : `${todoStats.openCount} open`
                                                            }
                                                            className={`px-1.5 min-w-[20px] h-5 inline-flex items-center justify-center rounded-full text-[11px] font-bold tabular-nums shrink-0 ${
                                                                sidebarCollapsed ? 'lg:hidden' : ''
                                                            } ${
                                                                todoStats.overdueCount > 0
                                                                    ? 'bg-danger/15 text-status-rejected border border-danger/25'
                                                                    : isActive
                                                                        ? 'bg-brand-500/20 text-brand-600 dark:text-brand-400'
                                                                        : 'bg-surface-elevated text-muted border border-border-subtle'
                                                            }`}
                                                        >
                                                            {todoStats.openCount > 99 ? '99+' : todoStats.openCount}
                                                        </span>
                                                    ) : (
                                                        shortcut <= 9 && (
                                                            <span aria-hidden className={`hidden lg:inline text-xs font-mono text-muted/70 opacity-0 group-hover:opacity-100 transition-opacity ${sidebarCollapsed ? 'lg:hidden!' : ''}`}>
                                                                {shortcut}
                                                            </span>
                                                        )
                                                    )}
                                                </button>
                                            );
                                            if (sidebarCollapsed) {
                                                const tip = shortcut <= 9 ? `${item.label} (${shortcut})` : item.label;
                                                return (
                                                    <CustomTooltip key={item.key} content={tip} side="right">
                                                        {btn}
                                                    </CustomTooltip>
                                                );
                                            }
                                            return btn;
                                        })}
                                    </div>
                                </div>
                            ))}
                        </nav>

                        {/* Account, and on phones the preferences (the desktop top bar has them) */}
                        <div className={`border-t border-border-subtle shrink-0 space-y-2 ${sidebarCollapsed ? 'p-3 lg:p-2' : 'p-3'}`}>
                            <div className="flex items-center gap-1 lg:hidden">
                                <IconButton size="sm" label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleDarkMode}>
                                    {darkMode ? <Sun size={15} /> : <Moon size={15} />}
                                </IconButton>
                                <IconButton
                                    size="sm"
                                    label={density === 'compact' ? 'Switch to comfortable view' : 'Switch to compact view'}
                                    onClick={toggleDensity}
                                    active={density === 'compact'}
                                >
                                    <Rows3 size={15} />
                                </IconButton>
                            </div>
                            <div className={`flex items-center bg-surface-elevated/60 rounded-xl border border-border-subtle ${
                                sidebarCollapsed ? 'gap-2.5 pl-2 pr-1 py-2 lg:flex-col lg:gap-1.5 lg:px-1 lg:py-2' : 'gap-2.5 pl-2 pr-1 py-2'
                            }`}>
                                <CustomTooltip content={`${displayName} — Profile & settings`} side="right">
                                    <button
                                        type="button"
                                        onClick={() => navigate('settings?tab=general')}
                                        className={`flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-lg hover:bg-surface-elevated/80 transition-colors cursor-pointer ${
                                            sidebarCollapsed ? 'lg:flex-none lg:p-0' : 'py-0.5 -my-0.5'
                                        }`}
                                    >
                                        <div className="w-8 h-8 bg-linear-to-br from-brand-500 to-violet-500 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0">
                                            {initials}
                                        </div>
                                        <div className={`flex-1 min-w-0 ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                                            <p className="text-xs font-semibold text-primary truncate" title={displayName}>{displayName}</p>
                                            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                                <span className="w-1.5 h-1.5 rounded-full bg-success shrink-0" />
                                                <span className="text-[11px] text-muted font-medium truncate" title={user.email ?? undefined}>
                                                    {showEmailSubtitle ? user.email : 'Administrator'}
                                                </span>
                                            </div>
                                        </div>
                                    </button>
                                </CustomTooltip>
                                <IconButton size="sm" tone="danger" label="Sign out" onClick={signOut}>
                                    <LogOut size={15} />
                                </IconButton>
                            </div>
                        </div>
                    </aside>
                    );
                })()}

                {/* Main Content */}
                {/* Only the board manages its own (per-column) scrolling; every other page scrolls here.
                    (The dashboard used to be overflow-hidden on desktop, cutting off everything below the fold.) */}
                {/* No z-index on this column: page-level dialogs and drawers must layer above the sidebar */}
                <div ref={scrollRef} onScroll={rememberScroll} className={`flex-1 flex flex-col h-screen relative min-w-0 ${
                    activeTab === 'enrollments' ? 'overflow-hidden' : 'overflow-y-auto'
                }`}>
                    {/* Notification Permission Banner */}
                    {notifBanner.visible && (
                        <div className="bg-brand-500/[0.07] border-b border-brand-500/20 px-4 lg:px-8 py-2 flex items-center justify-between gap-3 animate-fadeIn">
                            <div className="flex items-center gap-2 text-sm">
                                <Bell size={16} className="text-brand-500 shrink-0" />
                                <span className="text-primary">Enable notifications to be alerted when students confirm courses</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    onClick={notifBanner.enable}
                                    className="h-7 px-3 text-xs font-semibold bg-brand-500 text-white rounded-lg hover:bg-brand-600 transition-colors"
                                >
                                    Enable
                                </button>
                                <button
                                    onClick={notifBanner.dismiss}
                                    aria-label="Dismiss"
                                    title="Remind me later"
                                    className="text-muted hover:text-primary transition-colors p-1 rounded-md"
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        </div>
                    )}
                    {isViewer && (
                        <ViewerHeader
                            activeTab={viewerTab}
                            onNavigate={tab => navigate(tab)}
                            onOpenSearch={() => setCommandPaletteOpen(true)}
                            onOpenShortcuts={() => setShortcutsModalOpen(true)}
                            darkMode={darkMode}
                            toggleDarkMode={toggleDarkMode}
                            density={density}
                            toggleDensity={toggleDensity}
                            userEmail={user.email}
                            onSignOut={signOut}
                        />
                    )}

                    {/* Mobile Header */}
                    {!isViewer && (
                        <header className="lg:hidden h-14 bg-background/90 backdrop-blur-md backdrop-saturate-150 border-b border-border-subtle px-2 flex items-center justify-between gap-2 sticky top-0 z-30">
                            <IconButton label="Open menu" onClick={() => setSidebarOpen(true)}>
                                <Menu size={20} />
                            </IconButton>
                            <div className="flex items-center gap-2 min-w-0">
                                <div className="w-7 h-7 bg-linear-to-br from-brand-500 via-brand-600 to-violet-500 rounded-lg flex items-center justify-center text-white font-bold text-[11px] shadow-xs shadow-brand-500/20 shrink-0">
                                    C
                                </div>
                                {/* The page's heading on a phone, like the desktop top bar's */}
                                <h2 className="font-semibold text-sm text-primary tracking-tight truncate">{pageTitle}</h2>
                            </div>
                            <div className="flex items-center gap-0.5">
                                <IconButton label="Search" onClick={() => setCommandPaletteOpen(true)}>
                                    <Search size={18} />
                                </IconButton>
                                <NotificationBell onNavigate={navigate} onOpenStudentDetail={handleOpenStudentDetail} />
                                <NetworkStatusIndicator />
                                {pendingApprovalsCount > 0 ? (
                                    <button
                                        onClick={() => setApprovalsModalOpen(true)}
                                        className="h-8 px-2 bg-warning/15 border border-warning/30 text-status-requested rounded-lg text-xs font-bold flex items-center gap-1"
                                        title="Pending Approvals"
                                    >
                                        <Clock size={13} />
                                        <span>{pendingApprovalsCount}</span>
                                    </button>
                                ) : null}
                            </div>
                        </header>
                    )}

                    {/* Desktop Header */}
                    {!isViewer && (
                        <header className="hidden lg:flex sticky top-0 z-20 h-14 bg-background/85 backdrop-blur-md backdrop-saturate-150 border-b border-border-subtle px-8 items-center justify-between gap-4">
                            <div className="flex items-baseline gap-3 min-w-0">
                                <h2 className="text-lg font-semibold text-primary tracking-tight">{pageTitle}</h2>
                                {activeNav?.subtitle && (
                                    <p className="text-[13px] text-muted truncate">{activeNav.subtitle}</p>
                                )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                                {pendingApprovalsCount > 0 && (
                                    <button
                                        onClick={() => setApprovalsModalOpen(true)}
                                        className="flex items-center gap-2 h-8 px-3 mr-1 bg-warning/10 hover:bg-warning/20 border border-warning/30 text-status-requested rounded-xl text-xs font-semibold transition-colors"
                                        title="Review pending course completion requests (A)"
                                    >
                                        <span className="relative flex w-2 h-2">
                                            <span className="absolute inline-flex h-full w-full rounded-full bg-warning opacity-75 animate-ping-few" />
                                            <span className="relative inline-flex w-2 h-2 rounded-full bg-warning" />
                                        </span>
                                        {pendingApprovalsCount} pending approval{pendingApprovalsCount > 1 ? 's' : ''}
                                    </button>
                                )}

                                <button
                                    onClick={() => setCommandPaletteOpen(true)}
                                    className="flex items-center gap-2 h-8 pl-2.5 pr-1.5 w-56 bg-surface hover:bg-surface-elevated border border-border-subtle hover:border-border-strong text-muted hover:text-primary rounded-xl text-xs font-medium transition-colors group"
                                    title={`Search students, courses and pages (${shortcutLabel('Mod', 'K')})`}
                                >
                                    <Search size={14} className="group-hover:text-brand-500 transition-colors" />
                                    <span className="flex-1 text-left">Search…</span>
                                    <kbd className="px-1.5 h-5 inline-flex items-center text-[10px] font-mono font-semibold text-muted bg-surface-elevated border border-border-subtle rounded-md">
                                        {kbdLabel('Mod', 'K')}
                                    </kbd>
                                </button>

                                <NotificationBell onNavigate={navigate} onOpenStudentDetail={handleOpenStudentDetail} />

                                <NetworkStatusIndicator showLabel />

                                <IconButton label="Keyboard shortcuts (?)" onClick={() => setShortcutsModalOpen(true)}>
                                    <HelpCircle size={17} />
                                </IconButton>
                                <IconButton
                                    label={density === 'compact' ? 'Switch to comfortable view' : 'Switch to compact view'}
                                    onClick={toggleDensity}
                                    active={density === 'compact'}
                                >
                                    <Rows3 size={17} />
                                </IconButton>
                                <IconButton label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleDarkMode}>
                                    {darkMode ? <Sun size={17} /> : <Moon size={17} />}
                                </IconButton>
                            </div>
                        </header>
                    )}

                    {/* Page Content */}
                    <main id="main-content" tabIndex={-1} className={`flex-1 w-full flex flex-col min-h-0 outline-hidden ${
                        activeTab === 'enrollments'
                            ? 'px-2 py-2 sm:px-6 lg:px-8 sm:py-4 pb-[max(calc(env(safe-area-inset-bottom)+4.25rem),4.25rem)] lg:pb-4 overflow-hidden'
                            : `px-3 pt-3 sm:px-6 sm:pt-5 lg:px-8 lg:pt-6 lg:pb-8 ${showFab
                                // Room for the bottom bar, and for the add button above it, so the last rows scroll clear of it
                                ? 'pb-[calc(env(safe-area-inset-bottom)+8.5rem)]'
                                : 'pb-[max(calc(env(safe-area-inset-bottom)+5rem),5rem)]'}`
                    }`}>
                        {!isViewer && visitedPages.map(tab => (
                            <Activity key={tab} mode={tab === activeTab ? 'visible' : 'hidden'}>
                                <PageView>
                                    {tab === 'dashboard' && (
                                        <Dashboard
                                            onNavigate={navigate}
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            pendingApprovalsCount={pendingApprovalsCount}
                                            onOpenApprovals={openApprovals}
                                            onAddStudent={openGlobalAddStudent}
                                            onAddEnrollment={openGlobalEnrollModal}
                                            onQuickTodo={openQuickTodo}
                                        />
                                    )}
                                    {tab === 'students' && (
                                        <StudentList
                                            onNavigate={navigate}
                                            onOpenStudentDetail={openStudentRecord}
                                            navState={activeTab === 'students' ? navState : null}
                                            navKey={activeTab === 'students' ? location.key : undefined}
                                        />
                                    )}
                                    {tab === 'enrollments' && (
                                        <EnrollmentBoard
                                            initialCourseFilter={activeTab === 'enrollments' ? navState?.courseId : undefined}
                                            initialCourseDate={activeTab === 'enrollments' ? navState?.courseDate : undefined}
                                            initialInviteFilter={activeTab === 'enrollments' ? navState?.inviteFilter : undefined}
                                            initialStatus={activeTab === 'enrollments' ? navState?.status : undefined}
                                            navKey={activeTab === 'enrollments' ? location.key : undefined}
                                            onOpenApprovals={openApprovals}
                                            onNavigate={navigate}
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            onQuickTodo={openQuickTodo}
                                        />
                                    )}
                                    {tab === 'todos' && (
                                        <Todos
                                            onNavigate={navigate}
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            navState={activeTab === 'todos' ? navState : null}
                                            navKey={activeTab === 'todos' ? location.key : undefined}
                                        />
                                    )}
                                    {tab === 'outcomes' && (
                                        <OutcomesList
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            onOpenStudentByEmail={handleOpenStudentByEmail}
                                        />
                                    )}
                                    {tab === 'analytics' && <Analytics onOpenStudentDetail={handleOpenStudentDetail} />}
                                    {tab === 'documents' && (
                                        <DocumentGenerator
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            navState={activeTab === 'documents' ? navState : null}
                                            navKey={activeTab === 'documents' ? location.key : undefined}
                                        />
                                    )}
                                    {tab === 'pdf-forms' && (
                                        <PdfForms
                                            canManage={canManagePdfForms(role)}
                                            admin={role === 'admin'}
                                            crmRole={role === 'admin' ? 'admin' : undefined}
                                            onNavigate={navigate}
                                        />
                                    )}
                                    {tab === 'cheque-reqs' && (
                                        <ChequeRequisitions
                                            navState={activeTab === 'cheque-reqs' ? navState : null}
                                            navKey={activeTab === 'cheque-reqs' ? location.key : undefined}
                                        />
                                    )}
                                    {tab === 'settings' && (
                                        <Settings
                                            darkMode={darkMode}
                                            onDarkModeChange={setDarkMode}
                                            density={density}
                                            onDensityChange={setDensity}
                                            onOpenStudentDetail={handleOpenStudentDetail}
                                            onNavigate={navigate}
                                        />
                                    )}
                                </PageView>
                            </Activity>
                        ))}
                        {keptPage ? routes : <PageView key={activeTab}>{routes}</PageView>}
                    </main>
                </div>
            </div>

            {/* Mobile Bottom Navigation Dock */}
            <MobileBottomNav
                activeTab={activeTab}
                onNavigate={navigate}
                isViewer={isViewer}
                darkMode={darkMode}
                toggleDarkMode={toggleDarkMode}
                density={density}
                toggleDensity={toggleDensity}
                onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                onSignOut={signOut}
                userEmail={user.email}
                pendingApprovalsCount={isViewer ? 0 : pendingApprovalsCount}
                todoOpenCount={!isViewer && todoStats.available ? todoStats.openCount : 0}
                todoOverdueCount={!isViewer && todoStats.available ? todoStats.overdueCount : 0}
            />

            {/* Mobile Floating Actions (FAB): the dashboard only; the board, Students and Courses
                have their own add button, and the other pages are not about adding */}
            {showFab && (
                <MobileFloatingActions
                    onOpenAddStudent={() => openGlobalAddStudent()}
                    onOpenEnrollment={() => setGlobalEnrollModalOpen(true)}
                    isViewer={isViewer}
                />
            )}

            {/* Admin Approvals Modal (lazy chunk — only mounted when opened so it never suspends the whole app) */}
            {approvalsMount.mounted && (
                <Suspense fallback={null}>
                    <PendingApprovalsModal
                        key={approvalsMount.key}
                        open={approvalsModalOpen}
                        onClose={() => setApprovalsModalOpen(false)}
                        onOpenStudentDetail={studentId => {
                            setApprovalsModalOpen(false);
                            void handleOpenStudentDetail(studentId);
                        }}
                        onNavigate={navigate}
                    />
                </Suspense>
            )}

            <BulkEmailModal />
            <GlobalToaster />

            {/* Global Command Palette */}
            {paletteMount.mounted && (
                <Suspense fallback={null}>
                    <CommandPalette
                        key={paletteMount.key}
                        open={commandPaletteOpen}
                        onClose={() => setCommandPaletteOpen(false)}
                        onNavigate={navigate}
                        onOpenStudentDetail={student => {
                            if (isViewer) {
                                viewerDrawer.open(student.id);
                            } else {
                                openStudentRecord(student);
                            }
                        }}
                        onOpenStudentById={studentId => {
                            if (isViewer) {
                                viewerDrawer.open(studentId);
                            } else {
                                void handleOpenStudentDetail(studentId);
                            }
                        }}
                        onOpenAddStudent={() => openGlobalAddStudent()}
                        onOpenAddEnrollment={() => setGlobalEnrollModalOpen(true)}
                        onOpenQuickTodo={() => openQuickTodo()}
                        onOpenApprovals={() => setApprovalsModalOpen(true)}
                        onOpenShortcuts={() => setShortcutsModalOpen(true)}
                        recentStudents={isViewer ? [] : recentStudents}
                        darkMode={darkMode}
                        toggleDarkMode={toggleDarkMode}
                        density={density}
                        toggleDensity={toggleDensity}
                        isViewer={isViewer}
                        pendingApprovalsCount={pendingApprovalsCount}
                    />
                </Suspense>
            )}

            {/* Global Quick To-Do Modal (hotkey T, + To-Do buttons) */}
            {!isViewer && quickTodoMount.mounted && (
                <Suspense fallback={null}>
                    <QuickTodoModal
                        key={quickTodoMount.key}
                        open={quickTodoOpen}
                        seed={quickTodoSeed}
                        onClose={() => setQuickTodoOpen(false)}
                        onNavigate={navigate}
                    />
                </Suspense>
            )}

            {/* Global Keyboard Shortcuts Modal */}
            {shortcutsMount.mounted && (
                <Suspense fallback={null}>
                    <KeyboardShortcutsModal
                        key={shortcutsMount.key}
                        open={shortcutsModalOpen}
                        onClose={() => setShortcutsModalOpen(false)}
                        isViewer={isViewer}
                    />
                </Suspense>
            )}

            {/* Global Add / Edit Student Modal */}
            {addStudentMount.mounted && (
                <Suspense fallback={null}>
                    <StudentModal
                        key={addStudentMount.key}
                        open={globalAddStudentOpen}
                        student={globalEditStudent}
                        onSave={handleSaveGlobalStudent}
                        onSaveAndEnroll={globalEditStudent ? undefined : enrollNewStudent}
                        onOpenExisting={studentId => {
                            setGlobalAddStudentOpen(false);
                            setGlobalEditStudent(null);
                            void handleOpenStudentDetail(studentId);
                        }}
                        onClose={() => {
                            setGlobalAddStudentOpen(false);
                            setGlobalEditStudent(null);
                        }}
                    />
                </Suspense>
            )}

            {/* Global New Enrollment Modal */}
            {enrollMount.mounted && (
                <Suspense fallback={null}>
                    <EnrollmentModal
                        key={enrollMount.key}
                        open={globalEnrollModalOpen}
                        onSave={() => {
                            // The modal itself reads the new enrollment into the cached list
                            queryClient.invalidateQueries({ queryKey: ['courses'] });
                            toast.success('Enrollment created');
                        }}
                        preselectedStudentId={globalEnrollStudentId}
                        onClose={() => {
                            setGlobalEnrollModalOpen(false);
                            setGlobalEnrollStudentId(undefined);
                        }}
                    />
                </Suspense>
            )}

            {/* Viewer Student Detail Drawer (URL driven: ?student=<id>) */}
            {isViewer && viewerDrawerMount.mounted && (() => {
                const idx = viewerDrawer.currentId ? viewerListIds.indexOf(viewerDrawer.currentId) : -1;
                const prevId = idx > 0 ? viewerListIds[idx - 1] : undefined;
                const nextId = idx >= 0 && idx < viewerListIds.length - 1 ? viewerListIds[idx + 1] : undefined;
                return (
                    <Suspense fallback={null}>
                        <StudentDetailDrawer
                            key={viewerDrawerMount.key}
                            studentId={viewerDrawer.currentId}
                            onClose={viewerDrawer.close}
                            onPrev={prevId ? () => viewerDrawer.open(prevId) : undefined}
                            onNext={nextId ? () => viewerDrawer.open(nextId) : undefined}
                            position={idx >= 0 ? { index: idx, total: viewerListIds.length } : undefined}
                            onOpenCourse={(courseId: string, opts?: { date?: string | null; status?: string | null }) => {
                                const params = new URLSearchParams();
                                if (opts?.status && ['confirmed', 'invited', 'requested', 'completed'].includes(opts.status)) {
                                    params.set('status', opts.status);
                                }
                                if (opts?.date) params.set('date', opts.date);
                                const qs = params.toString();
                                navigateFn(qs ? `/courses/${courseId}?${qs}` : `/courses/${courseId}`);
                            }}
                        />
                    </Suspense>
                );
            })()}

            {/* Global Student Detail Modal (URL driven: ?student=<id>) */}
            {!isViewer && shownStudentDetail && (() => {
                const navList = studentDetailActions?.studentList;
                const navIdx = navList ? navList.findIndex(s => s.id === shownStudentDetail.id) : -1;
                const prevStudent = navList && navIdx > 0 ? navList[navIdx - 1] : undefined;
                const nextStudent = navList && navIdx >= 0 && navIdx < navList.length - 1 ? navList[navIdx + 1] : undefined;
                return (
                    <Suspense fallback={null}>
                        <StudentDetail
                            open={!!globalStudentDetail}
                            student={shownStudentDetail}
                            onClose={closeStudentDetail}
                            onEdit={studentDetailActions?.onEdit ?? openGlobalEditStudent}
                            onDelete={() => {
                                const target = shownStudentDetail;
                                if (studentDetailActions?.onDelete) {
                                    closeStudentDetail();
                                    studentDetailActions.onDelete(target);
                                } else {
                                    setGlobalDeleteStudent(target);
                                }
                            }}
                            onNavigate={navigate}
                            onStudentUpdated={setGlobalStudentDetail}
                            onQuickTodo={seed => openQuickTodo(seed)}
                            onPrev={prevStudent ? () => openStudentRecord(prevStudent, studentDetailActions ?? undefined) : undefined}
                            onNext={nextStudent ? () => openStudentRecord(nextStudent, studentDetailActions ?? undefined) : undefined}
                            navLabel={navList && navIdx >= 0 ? `${navIdx + 1} / ${navList.length}` : undefined}
                            onEnroll={() => {
                                setGlobalEnrollStudentId(shownStudentDetail.id);
                                setGlobalEnrollModalOpen(true);
                            }}
                        />
                    </Suspense>
                );
            })()}

            <ConfirmDialog
                open={!!globalDeleteStudent}
                title={`Delete ${fullName(globalDeleteStudent) || 'student'}?`}
                message={deleteStudentMessage(
                    globalDeleteStudent,
                    globalDeleteStudent
                        ? (queryClient.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY)?.filter(e => e.student_id === globalDeleteStudent.id))
                        : undefined,
                )}
                confirmLabel="Delete student"
                onConfirm={handleConfirmGlobalDeleteStudent}
                onCancel={() => setGlobalDeleteStudent(null)}
            />
        </TooltipProvider>
        </NetworkStatusProvider>
    );
}

export default App;

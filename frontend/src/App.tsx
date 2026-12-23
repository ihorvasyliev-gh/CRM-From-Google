import '@fontsource-variable/jetbrains-mono';
import { memo, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, Suspense, useTransition, Activity, ViewTransition, type ReactNode } from 'react';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Users, BookOpen, GraduationCap, FileText, FileInput, X, Settings as SettingsIcon, Bell, Briefcase, PieChart, Receipt, CheckSquare } from 'lucide-react';
import { useAuth } from './contexts/AuthContext';
import LoginPage from './components/LoginPage';
import { useGlobalRealtimeSync } from './hooks/useGlobalRealtimeSync';
import MobileFloatingActions from './components/MobileFloatingActions';
import { canManagePdfForms, getUserRole } from './lib/roles';

import { TooltipProvider } from './components/ui/Tooltip';
import { AppFallback } from './components/ui/PageFallbacks';
import ErrorBoundary from './components/ErrorBoundary';
import { NetworkStatusProvider } from './contexts/NetworkStatusContext';
import { TabVisibilityContext } from './contexts/TabVisibilityContext';
import { useModalBehavior } from './hooks/useModalBehavior';
import { usePresence } from './hooks/usePresence';
import { useTheme } from './hooks/useTheme';
import { useDensity, type Density } from './hooks/useDensity';
import { useTabPrefetch } from './hooks/useTabPrefetch';
import { useNotificationBanner } from './hooks/useNotificationBanner';
import { usePendingApprovalsCount } from './hooks/useApprovals';
import type { NavigateFn, NavState } from './lib/navigation';
import { staffNameOf } from './lib/authIdentity';
import {
    AdminHeader,
    AdminSidebar,
    DocumentTitleSync,
    MobileBottomNavHost,
    type ShellNavItem,
} from './components/AppShellChrome';
import GlobalModalsHost from './components/GlobalModalsHost';
import {
    appModalActions,
    EMPTY_KEPT_PAGES,
    isKeptAdminPage,
    mountedKeptPagesInStableOrder,
    nextKeptPages,
    type KeptPagesState,
} from './lib/appShellStore';
import ViewerHeader from './components/Viewer/ViewerHeader';
import { VIEWER_TABS, type ViewerTab } from './components/Viewer/viewerMeta';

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
const OutreachShell = lazyWithRetry(() => import('./components/OutreachShell'));

// `title` (page header) defaults to `label` (sidebar)
const NAV_ITEMS: ShellNavItem[] = [
    // No subtitle: the page greets you itself ("Good morning")
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, subtitle: '', group: 'Workspace' },
    { key: 'students', label: 'Students', icon: Users, subtitle: 'Manage your student database', group: 'Workspace' },
    { key: 'courses', label: 'Courses', icon: BookOpen, subtitle: 'View and manage the course catalog', group: 'Workspace' },
    { key: 'enrollments', label: 'Enrollments', icon: GraduationCap, subtitle: 'Track and manage enrollments', group: 'Workspace' },
    { key: 'outcomes', label: 'Outcomes', icon: Briefcase, subtitle: 'Track graduate employment status', group: 'Insights' },
    { key: 'documents', label: 'Documents', icon: FileText, subtitle: 'Generate personalised documents from templates', group: 'Tools' },
    { key: 'analytics', label: 'Analytics', title: 'Analytics & Insights', icon: PieChart, subtitle: 'Course, enrollment and outcome statistics', group: 'Insights' },
    { key: 'settings', label: 'Settings', icon: SettingsIcon, subtitle: 'Preferences, email studio, certificates, data hygiene and users', group: 'System' },
    // Last in the list so the 1–8 shortcuts above keep their keys; shown under their group (9 and 0; the last one has no key)
    { key: 'pdf-forms', label: 'PDF Forms', title: 'PDF & Word Forms', icon: FileInput, subtitle: 'Fill PDF and Word forms from a spreadsheet', group: 'Tools' },
    { key: 'cheque-reqs', label: 'Cheque Reqs', title: 'Cheque Requisitions', icon: Receipt, subtitle: 'SICAP cheque requisitions from supplier invoices', group: 'Tools' },
    { key: 'todos', label: 'To-Do', title: 'Team To-Do', icon: CheckSquare, subtitle: 'Shared admin tasks, bookings and notes', group: 'Workspace' },
];
const NAV_GROUPS = ['Workspace', 'Tools', 'Insights', 'System'] as const;
const ADMIN_TAB_KEYS = NAV_ITEMS.map(n => n.key);
const VIEWER_TAB_KEYS = VIEWER_TABS.map(t => t.key);

const PAGE_SPINNER = (
    <div className="w-full flex-1 flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 rounded-full border-2 border-brand-500/20 border-t-brand-500 animate-spin" />
    </div>
);

/**
 * One page of the shell. A tab switch runs as a view transition: the old page fades out and the
 * new one fades in, rising a little (animations.css, .page-exit / .page-enter). A page that crashes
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

const openEnrollModalNoArg = () => appModalActions.openEnrollModal();

/** Subscribes to pending approvals count locally so Dashboard updates never re-render App. */
const DashboardWithApprovals = memo(function DashboardWithApprovals({
    navigate,
}: {
    navigate: NavigateFn;
}) {
    const { count: pendingApprovalsCount } = usePendingApprovalsCount(true);
    return (
        <Dashboard
            onNavigate={navigate}
            onOpenStudentDetail={appModalActions.openStudentById}
            pendingApprovalsCount={pendingApprovalsCount}
            onOpenApprovals={appModalActions.openApprovals}
            onAddStudent={appModalActions.openAddStudent}
            onAddEnrollment={openEnrollModalNoArg}
            onQuickTodo={appModalActions.openQuickTodo}
        />
    );
});

interface KeptTabSlotProps {
    tab: string;
    isVisible: boolean;
    navState: NavState | null;
    navKey: string | undefined;
    role: ReturnType<typeof getUserRole>;
    navigate: NavigateFn;
    darkMode: boolean;
    setDarkMode: (dark: boolean) => void;
    density: Density;
    setDensity: (density: Density) => void;
}

/**
 * Memoized `<Activity>` page slot.
 * - While a tab remains hidden (`!prev.isVisible && !next.isVisible`), it skips re-rendering
 *   completely (even in background priority) regardless of sibling navigation or shell updates.
 * - Provides `TabVisibilityContext` so list animations and observers detach cleanly when hidden.
 */
const KeptTabSlot = memo(function KeptTabSlot({
    tab,
    isVisible,
    navState,
    navKey,
    role,
    navigate,
    darkMode,
    setDarkMode,
    density,
    setDensity,
}: KeptTabSlotProps) {
    return (
        <Activity mode={isVisible ? 'visible' : 'hidden'}>
            <TabVisibilityContext.Provider value={isVisible}>
                <PageView>
                    {tab === 'dashboard' && <DashboardWithApprovals navigate={navigate} />}
                    {tab === 'students' && (
                        <StudentList
                            onNavigate={navigate}
                            onOpenStudentDetail={appModalActions.openStudentRecord}
                            navState={isVisible ? navState : null}
                            navKey={isVisible ? navKey : undefined}
                        />
                    )}
                    {tab === 'enrollments' && (
                        <EnrollmentBoard
                            initialCourseFilter={isVisible ? navState?.courseId : undefined}
                            initialCourseDate={isVisible ? navState?.courseDate : undefined}
                            initialInviteFilter={isVisible ? navState?.inviteFilter : undefined}
                            initialStatus={isVisible ? navState?.status : undefined}
                            navKey={isVisible ? navKey : undefined}
                            onOpenApprovals={appModalActions.openApprovals}
                            onNavigate={navigate}
                            onOpenStudentDetail={appModalActions.openStudentById}
                            onQuickTodo={appModalActions.openQuickTodo}
                        />
                    )}
                    {tab === 'todos' && (
                        <Todos
                            onNavigate={navigate}
                            onOpenStudentDetail={appModalActions.openStudentById}
                            navState={isVisible ? navState : null}
                            navKey={isVisible ? navKey : undefined}
                        />
                    )}
                    {tab === 'outcomes' && (
                        <OutcomesList
                            onOpenStudentDetail={appModalActions.openStudentById}
                            onOpenStudentByEmail={appModalActions.openStudentByEmail}
                        />
                    )}
                    {tab === 'analytics' && <Analytics onOpenStudentDetail={appModalActions.openStudentById} />}
                    {tab === 'documents' && (
                        <DocumentGenerator
                            onOpenStudentDetail={appModalActions.openStudentById}
                            navState={isVisible ? navState : null}
                            navKey={isVisible ? navKey : undefined}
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
                            navState={isVisible ? navState : null}
                            navKey={isVisible ? navKey : undefined}
                        />
                    )}
                    {tab === 'settings' && (
                        <Settings
                            darkMode={darkMode}
                            onDarkModeChange={setDarkMode}
                            density={density}
                            onDensityChange={setDensity}
                            onOpenStudentDetail={appModalActions.openStudentById}
                            onNavigate={navigate}
                        />
                    )}
                </PageView>
            </TabVisibilityContext.Provider>
        </Activity>
    );
}, (prev, next) => {
    if (!prev.isVisible && !next.isVisible) return true;
    return (
        prev.tab === next.tab &&
        prev.isVisible === next.isVisible &&
        prev.navState === next.navState &&
        prev.navKey === next.navKey &&
        prev.role === next.role &&
        prev.navigate === next.navigate &&
        prev.darkMode === next.darkMode &&
        prev.density === next.density
    );
});

function App() {
    const { user, loading, signOut } = useAuth();
    const [sidebarOpen, setSidebarOpen] = useState(false);

    useGlobalRealtimeSync();

    const location = useLocation();
    const navState = location.state as NavState | null;
    const navigateFn = useNavigate();
    const [, startTransition] = useTransition();
    const role = getUserRole(user);
    const isAdmin = !!user && role === 'admin';
    const isViewer = role === 'viewer';
    // External Lists (migration 65) and PDF Forms (migration 75) users get their own minimal shell below
    const isOutreach = role === 'outreach' || role === 'forms';
    const viewerTab: ViewerTab = VIEWER_TABS.find(t => location.pathname.startsWith(`/${t.key}`))?.key ?? 'home';
    const activeTab = isViewer ? viewerTab : (location.pathname.split('/')[1] || 'dashboard');
    const activeNav = NAV_ITEMS.find(n => n.key === activeTab);
    const pageTitle = activeNav?.title ?? activeNav?.label;
    const documentPageLabel = isViewer
        ? (VIEWER_TABS.find(t => t.key === activeTab)?.label || 'Home')
        : (pageTitle || 'Dashboard');

    // Escape closes the mobile sidebar drawer
    const closeMobileSidebar = useCallback(() => setSidebarOpen(false), []);
    const openMobileSidebar = useCallback(() => setSidebarOpen(true), []);
    useModalBehavior(sidebarOpen, closeMobileSidebar);

    const { mounted: overlayMounted, closing: overlayClosing, ref: overlayRef } = usePresence(sidebarOpen && !isViewer);
    const showFab = !isViewer && activeTab === 'dashboard';

    // Hybrid <Activity> LRU: 5 core pages stay mounted once visited; heavy tools stay in LRU(2).
    // Computed cleanly without render-time setState: `effectiveKept` renders on frame 0 and syncs
    // state via `navigate` (and microtask fallback for browser Back/Forward or direct deep-links).
    const keptEligible = !isViewer && !isOutreach;
    const keptPage = keptEligible && isKeptAdminPage(activeTab);
    const [keptState, setKeptState] = useState<KeptPagesState>(() =>
        nextKeptPages(EMPTY_KEPT_PAGES, user?.id, activeTab, keptEligible),
    );
    const effectiveKept = useMemo(
        () => nextKeptPages(keptState, user?.id, activeTab, keptEligible),
        [keptState, user?.id, activeTab, keptEligible],
    );
    const mountedKeptTabs = useMemo(
        () => mountedKeptPagesInStableOrder(effectiveKept),
        [effectiveKept],
    );

    useEffect(() => {
        if (effectiveKept === keptState) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) setKeptState(effectiveKept);
        });
        return () => { cancelled = true; };
    }, [effectiveKept, keptState]);

    // Every page scrolls in the same column: a kept page comes back where it was left, any
    // other page starts at the top
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollPositions = useRef(new Map<string, number>());
    const scrolledTab = useRef(activeTab);

    useEffect(() => {
        scrollPositions.current.clear();
        queueMicrotask(() => setSidebarOpen(false));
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
    const { density, setDensity, toggleDensity } = useDensity();

    const { handleTabMouseEnter, handleTabMouseLeave } = useTabPrefetch(!user || isOutreach ? null : isViewer ? 'viewer' : 'admin', activeTab);
    const notifBanner = useNotificationBanner(role === 'admin' ? user?.id : undefined);

    const navigate: NavigateFn = useCallback((tab: string, state?: NavState) => {
        setSidebarOpen(false);
        const targetTab = tab.split('?')[0].split('/')[0] || 'dashboard';
        startTransition(() => {
            setKeptState(prev => nextKeptPages(prev, user?.id, targetTab, keptEligible));
            navigateFn(`/${tab}`, state ? { state } : undefined);
        });
    }, [navigateFn, user?.id, keptEligible]);

    const handleViewerNavigate = useCallback((tab: ViewerTab) => navigate(tab), [navigate]);
    const handleOpenEnrollFab = useCallback(() => appModalActions.openEnrollModal(), []);

    if (loading) {
        return <AppFallback />;
    }

    if (!user) {
        return (
            <>
                <DocumentTitleSync signedIn={false} userRole="viewer" isViewer={false} isOutreach={false} pageLabel="Dashboard" />
                <LoginPage />
            </>
        );
    }

    if (isOutreach) {
        return (
            <NetworkStatusProvider>
                <TooltipProvider delayDuration={150}>
                    <DocumentTitleSync signedIn userRole={role} isViewer={false} isOutreach pageLabel="External Lists" />
                    <Suspense fallback={<AppFallback />}>
                        <OutreachShell role={role === 'forms' ? 'forms' : 'outreach'} darkMode={darkMode} toggleDarkMode={toggleDarkMode} userEmail={user.email} onSignOut={signOut} />
                    </Suspense>
                </TooltipProvider>
            </NetworkStatusProvider>
        );
    }

    const displayName = staffNameOf(user) || user.email || 'Administrator';

    // Routes of the pages mounted per visit, and the redirects ("/", unknown paths). Kept pages
    // render above (KeptTabSlot), so their routes are empty here.
    const routes = (
        <Routes>
            {isViewer ? (
                <>
                    <Route path="/home" element={<ViewerHome onOpenSearch={appModalActions.openCommandPalette} />} />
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
            <TooltipProvider delayDuration={150}>
                <DocumentTitleSync
                    signedIn
                    userRole={role}
                    isViewer={isViewer}
                    isOutreach={false}
                    pageLabel={documentPageLabel}
                />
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
                            onClick={closeMobileSidebar}
                        />
                    )}

                    {/* Sidebar (owns its own collapse state & To-Do badge subscription) */}
                    {!isViewer && (
                        <AdminSidebar
                            navItems={NAV_ITEMS}
                            navGroups={NAV_GROUPS}
                            activeTab={activeTab}
                            sidebarOpen={sidebarOpen}
                            onCloseMobileSidebar={closeMobileSidebar}
                            onNavigate={navigate}
                            onTabMouseEnter={handleTabMouseEnter}
                            onTabMouseLeave={handleTabMouseLeave}
                            darkMode={darkMode}
                            toggleDarkMode={toggleDarkMode}
                            density={density}
                            toggleDensity={toggleDensity}
                            displayName={displayName}
                            userEmail={user.email}
                            onSignOut={signOut}
                            isAdmin={isAdmin}
                        />
                    )}

                    {/* Main Content */}
                    {/* Only the board manages its own (per-column) scrolling; every other page scrolls here. */}
                    {/* No z-index on this column: page-level dialogs and drawers must layer above the sidebar */}
                    <div ref={scrollRef} data-scroll-container="main" onScroll={rememberScroll} className={`flex-1 flex flex-col h-screen relative min-w-0 ${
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
                        {isViewer ? (
                            <ViewerHeader
                                activeTab={viewerTab}
                                onNavigate={handleViewerNavigate}
                                onOpenSearch={appModalActions.openCommandPalette}
                                onOpenShortcuts={appModalActions.openShortcuts}
                                darkMode={darkMode}
                                toggleDarkMode={toggleDarkMode}
                                density={density}
                                toggleDensity={toggleDensity}
                                userEmail={user.email}
                                onSignOut={signOut}
                            />
                        ) : (
                            <AdminHeader
                                pageTitle={pageTitle}
                                subtitle={activeNav?.subtitle}
                                onOpenMobileMenu={openMobileSidebar}
                                onNavigate={navigate}
                                darkMode={darkMode}
                                toggleDarkMode={toggleDarkMode}
                                density={density}
                                toggleDensity={toggleDensity}
                                isAdmin={isAdmin}
                            />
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
                            {!isViewer && mountedKeptTabs.map(tab => (
                                <KeptTabSlot
                                    key={tab}
                                    tab={tab}
                                    isVisible={tab === activeTab}
                                    navState={tab === activeTab ? navState : null}
                                    navKey={tab === activeTab ? location.key : undefined}
                                    role={role}
                                    navigate={navigate}
                                    darkMode={darkMode}
                                    setDarkMode={setDarkMode}
                                    density={density}
                                    setDensity={setDensity}
                                />
                            ))}
                            {keptPage ? routes : <PageView key={activeTab}>{routes}</PageView>}
                        </main>
                    </div>
                </div>

                {/* Mobile Bottom Navigation Dock (only mounted on mobile viewports) */}
                <MobileBottomNavHost
                    activeTab={activeTab}
                    onNavigate={navigate}
                    isViewer={isViewer}
                    isAdmin={isAdmin}
                    darkMode={darkMode}
                    toggleDarkMode={toggleDarkMode}
                    density={density}
                    toggleDensity={toggleDensity}
                    onSignOut={signOut}
                    userEmail={user.email}
                />

                {/* Mobile Floating Actions (FAB): the dashboard only */}
                {showFab && (
                    <MobileFloatingActions
                        onOpenAddStudent={appModalActions.openAddStudent}
                        onOpenEnrollment={handleOpenEnrollFab}
                        isViewer={isViewer}
                    />
                )}

                {/* Isolated Global Modals Host (keyed by user.id so account switch resets cleanly) */}
                <GlobalModalsHost
                    key={user.id}
                    isAdmin={isAdmin}
                    isViewer={isViewer}
                    tabKeys={isViewer ? VIEWER_TAB_KEYS : ADMIN_TAB_KEYS}
                    navigate={navigate}
                    darkMode={darkMode}
                    toggleDarkMode={toggleDarkMode}
                    density={density}
                    toggleDensity={toggleDensity}
                />
            </TooltipProvider>
        </NetworkStatusProvider>
    );
}

export default App;

import { memo, useCallback, useEffect, useState } from 'react';
import {
    LogOut, Menu, X, Sun, Moon, Clock, Rows3, Search, HelpCircle,
    PanelLeftClose, PanelLeftOpen, type LucideIcon,
} from 'lucide-react';
import { CustomTooltip } from './ui/Tooltip';
import { IconButton } from './ui/Button';
import NotificationBell from './NotificationBell';
import NetworkStatusIndicator from './ui/NetworkStatusIndicator';
import MobileBottomNav from './MobileBottomNav';
import { usePendingApprovalsCount } from '../hooks/useApprovals';
import { useAdminTodoStats } from '../hooks/useTodos';
import { useIsMobile } from '../hooks/useScreenSize';
import { appModalActions } from '../lib/appShellStore';
import { kbdLabel, shortcutLabel } from '../lib/platform';
import type { NavigateFn } from '../lib/navigation';
import type { Density } from '../hooks/useDensity';

const SIDEBAR_COLLAPSED_KEY = 'sidebarCollapsed';

function readSidebarCollapsed(): boolean {
    try {
        return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch {
        return false;
    }
}

export interface ShellNavItem {
    key: string;
    label: string;
    title?: string;
    icon: LucideIcon;
    subtitle: string;
    group: string;
}

/** Keeps browser tab title synced with active page and pending approvals without re-rendering App. */
export const DocumentTitleSync = memo(function DocumentTitleSync({
    signedIn,
    userRole,
    isViewer,
    isOutreach,
    pageLabel,
}: {
    signedIn: boolean;
    userRole: string;
    isViewer: boolean;
    isOutreach: boolean;
    pageLabel: string;
}) {
    const { count: pendingApprovalsCount } = usePendingApprovalsCount(signedIn && userRole === 'admin');

    useEffect(() => {
        if (!signedIn) {
            document.title = 'CCP CRM';
            return;
        }
        const page = isOutreach
            ? (userRole === 'forms' ? 'PDF Forms' : 'External Lists')
            : pageLabel;
        const prefix = !isViewer && !isOutreach && pendingApprovalsCount > 0 ? `(${pendingApprovalsCount}) ` : '';
        document.title = `${prefix}${page} · CCP CRM`;
    }, [signedIn, userRole, isViewer, isOutreach, pageLabel, pendingApprovalsCount]);

    return null;
});

/** Number key of the nth tab: 1–9, then 0 for the tenth. */
const tabShortcut = (index: number): string | null => (index < 9 ? String(index + 1) : index === 9 ? '0' : null);

/** Isolated To-Do counter in the sidebar so To-Do updates never re-render App or mounted tabs. */
const SidebarTodoBadge = memo(function SidebarTodoBadge({
    enabled,
    isActive,
    sidebarCollapsed,
    shortcut,
}: {
    enabled: boolean;
    isActive: boolean;
    sidebarCollapsed: boolean;
    shortcut: string | null;
}) {
    const todoStats = useAdminTodoStats(enabled);
    const showTodoCount = todoStats.available && todoStats.openCount > 0;

    if (!showTodoCount) {
        return shortcut ? (
            <span aria-hidden className={`hidden lg:inline text-xs font-mono text-muted/70 opacity-0 group-hover:opacity-100 transition-opacity ${sidebarCollapsed ? 'lg:hidden!' : ''}`}>
                {shortcut}
            </span>
        ) : null;
    }

    return (
        <>
            {sidebarCollapsed && (
                <span
                    aria-hidden="true"
                    className={`hidden lg:block absolute top-1.5 right-2 w-2 h-2 rounded-full ${
                        todoStats.overdueCount > 0 ? 'bg-danger' : 'bg-brand-500'
                    }`}
                />
            )}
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
        </>
    );
});

/** Isolated Pending Approvals button in the header so approval badge changes never re-render App. */
const HeaderApprovalsButton = memo(function HeaderApprovalsButton({
    enabled,
    compact,
}: {
    enabled: boolean;
    compact: boolean;
}) {
    const { count } = usePendingApprovalsCount(enabled);
    if (count <= 0) return null;

    if (compact) {
        return (
            <button
                onClick={appModalActions.openApprovals}
                className="h-8 px-2 bg-warning/15 border border-warning/30 text-status-requested rounded-lg text-xs font-bold flex items-center gap-1"
                title="Pending Approvals"
            >
                <Clock size={13} />
                <span>{count}</span>
            </button>
        );
    }

    return (
        <button
            onClick={appModalActions.openApprovals}
            className="flex items-center gap-2 h-8 px-3 mr-1 bg-warning/10 hover:bg-warning/20 border border-warning/30 text-status-requested rounded-xl text-xs font-semibold transition-colors"
            title="Review pending course completion requests (A)"
        >
            <span className="relative flex w-2 h-2">
                <span className="absolute inline-flex h-full w-full rounded-full bg-warning opacity-75 animate-ping-few" />
                <span className="relative inline-flex w-2 h-2 rounded-full bg-warning" />
            </span>
            {count} pending approval{count > 1 ? 's' : ''}
        </button>
    );
});

/**
 * Owns desktop sidebar collapse state locally so collapsing/expanding never re-renders App or
 * `<main>`, and snaps width instantaneously on desktop (no 200ms layout-thrashing width transition).
 */
export const AdminSidebar = memo(function AdminSidebar({
    navItems,
    navGroups,
    activeTab,
    sidebarOpen,
    onCloseMobileSidebar,
    onNavigate,
    onTabMouseEnter,
    onTabMouseLeave,
    darkMode,
    toggleDarkMode,
    density,
    toggleDensity,
    displayName,
    userEmail,
    onSignOut,
    isAdmin,
}: {
    navItems: readonly ShellNavItem[];
    navGroups: readonly string[];
    activeTab: string;
    sidebarOpen: boolean;
    onCloseMobileSidebar: () => void;
    onNavigate: NavigateFn;
    onTabMouseEnter: (tab: string) => void;
    onTabMouseLeave: () => void;
    darkMode: boolean;
    toggleDarkMode: () => void;
    density: Density;
    toggleDensity: () => void;
    displayName: string;
    userEmail: string | undefined;
    onSignOut: () => void;
    isAdmin: boolean;
}) {
    const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
    const toggleSidebarCollapsed = useCallback(() => {
        setSidebarCollapsed(prev => {
            const next = !prev;
            try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next)); } catch { /* ignore */ }
            return next;
        });
    }, []);

    const showEmailSubtitle = Boolean(userEmail && displayName.toLowerCase() !== userEmail.toLowerCase());
    const initials = displayName.trim()[0]?.toUpperCase() || 'A';

    return (
        <aside aria-label="Sidebar" className={`
            fixed lg:sticky top-0 left-0 h-screen z-60 lg:z-40
            flex flex-col transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] lg:transition-none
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
                    onClick={onCloseMobileSidebar}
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
                {navGroups.map((group, groupIdx) => (
                    <div key={group} className="mb-4 last:mb-0">
                        <p className={`px-2.5 mb-1.5 text-xs font-semibold text-muted uppercase tracking-wider ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{group}</p>
                        {sidebarCollapsed && groupIdx > 0 && (
                            <div className="hidden lg:block mx-2 my-2 border-t border-border-subtle/70" aria-hidden="true" />
                        )}
                        <div className="space-y-0.5">
                            {navItems.filter(item => item.group === group).map(item => {
                                const Icon = item.icon;
                                const isActive = activeTab === item.key;
                                const shortcut = tabShortcut(navItems.indexOf(item));
                                const btn = (
                                    <button
                                        key={item.key}
                                        onClick={() => onNavigate(item.key)}
                                        onMouseEnter={() => onTabMouseEnter(item.key)}
                                        onMouseLeave={onTabMouseLeave}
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
                                        {item.key === 'todos' ? (
                                            <SidebarTodoBadge
                                                enabled={isAdmin}
                                                isActive={isActive}
                                                sidebarCollapsed={sidebarCollapsed}
                                                shortcut={shortcut}
                                            />
                                        ) : (
                                            shortcut && (
                                                <span aria-hidden className={`hidden lg:inline text-xs font-mono text-muted/70 opacity-0 group-hover:opacity-100 transition-opacity ${sidebarCollapsed ? 'lg:hidden!' : ''}`}>
                                                    {shortcut}
                                                </span>
                                            )
                                        )}
                                    </button>
                                );
                                if (sidebarCollapsed) {
                                    const tip = shortcut ? `${item.label} (${shortcut})` : item.label;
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
                            onClick={() => onNavigate('settings?tab=general')}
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
                                    <span className="text-[11px] text-muted font-medium truncate" title={userEmail ?? undefined}>
                                        {showEmailSubtitle ? userEmail : 'Administrator'}
                                    </span>
                                </div>
                            </div>
                        </button>
                    </CustomTooltip>
                    <IconButton size="sm" tone="danger" label="Sign out" onClick={onSignOut}>
                        <LogOut size={15} />
                    </IconButton>
                </div>
            </div>
        </aside>
    );
});

/**
 * Mounts ONLY the active mobile OR desktop header so there is always exactly one
 * `<NotificationBell>` and one `<NetworkStatusIndicator>` in the DOM.
 * Keeps the subtle frosted desktop top bar while avoiding backdrop-blur on mobile.
 */
export const AdminHeader = memo(function AdminHeader({
    pageTitle,
    subtitle,
    onOpenMobileMenu,
    onNavigate,
    darkMode,
    toggleDarkMode,
    density,
    toggleDensity,
    isAdmin,
}: {
    pageTitle: string | undefined;
    subtitle: string | undefined;
    onOpenMobileMenu: () => void;
    onNavigate: NavigateFn;
    darkMode: boolean;
    toggleDarkMode: () => void;
    density: Density;
    toggleDensity: () => void;
    isAdmin: boolean;
}) {
    const isMobile = useIsMobile();

    if (isMobile) {
        return (
            <header className="h-14 bg-background/95 border-b border-border-subtle px-2 flex items-center justify-between gap-2 sticky top-0 z-30">
                <IconButton label="Open menu" onClick={onOpenMobileMenu}>
                    <Menu size={20} />
                </IconButton>
                <div className="flex items-center gap-2 min-w-0">
                    <div className="w-7 h-7 bg-linear-to-br from-brand-500 via-brand-600 to-violet-500 rounded-lg flex items-center justify-center text-white font-bold text-[11px] shadow-xs shadow-brand-500/20 shrink-0">
                        C
                    </div>
                    <h2 className="font-semibold text-sm text-primary tracking-tight truncate">{pageTitle}</h2>
                </div>
                <div className="flex items-center gap-0.5">
                    <IconButton label="Search" onClick={appModalActions.openCommandPalette}>
                        <Search size={18} />
                    </IconButton>
                    <NotificationBell onNavigate={onNavigate} onOpenStudentDetail={appModalActions.openStudentById} />
                    <NetworkStatusIndicator />
                    <HeaderApprovalsButton enabled={isAdmin} compact />
                </div>
            </header>
        );
    }

    return (
        <header className="flex sticky top-0 z-20 h-14 bg-background/85 backdrop-blur-md backdrop-saturate-150 border-b border-border-subtle px-8 items-center justify-between gap-4">
            <div className="flex items-baseline gap-3 min-w-0">
                <h2 className="text-lg font-semibold text-primary tracking-tight whitespace-nowrap shrink-0">{pageTitle}</h2>
                {subtitle && (
                    <p className="text-[13px] text-muted truncate">{subtitle}</p>
                )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
                <HeaderApprovalsButton enabled={isAdmin} compact={false} />

                <button
                    onClick={appModalActions.openCommandPalette}
                    className="flex items-center gap-2 h-8 pl-2.5 pr-1.5 w-56 bg-surface hover:bg-surface-elevated border border-border-subtle hover:border-border-strong text-muted hover:text-primary rounded-xl text-xs font-medium transition-colors group"
                    title={`Search students, courses and pages (${shortcutLabel('Mod', 'K')})`}
                >
                    <Search size={14} className="group-hover:text-brand-500 transition-colors" />
                    <span className="flex-1 text-left">Search…</span>
                    <kbd className="px-1.5 h-5 inline-flex items-center text-[10px] font-mono font-semibold text-muted bg-surface-elevated border border-border-subtle rounded-md">
                        {kbdLabel('Mod', 'K')}
                    </kbd>
                </button>

                <NotificationBell onNavigate={onNavigate} onOpenStudentDetail={appModalActions.openStudentById} />

                <NetworkStatusIndicator showLabel />

                <IconButton label="Keyboard shortcuts (?)" onClick={appModalActions.openShortcuts}>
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
    );
});

/** Isolated wrapper for MobileBottomNav so badge updates never re-render App or mounted tabs. */
export const MobileBottomNavHost = memo(function MobileBottomNavHost({
    activeTab,
    onNavigate,
    isViewer,
    isAdmin,
    darkMode,
    toggleDarkMode,
    density,
    toggleDensity,
    onSignOut,
    userEmail,
}: {
    activeTab: string;
    onNavigate: NavigateFn;
    isViewer: boolean;
    isAdmin: boolean;
    darkMode: boolean;
    toggleDarkMode: () => void;
    density: Density;
    toggleDensity: () => void;
    onSignOut: () => void;
    userEmail: string | undefined;
}) {
    const isMobile = useIsMobile();
    const { count: pendingApprovalsCount } = usePendingApprovalsCount(isMobile && isAdmin);
    const todoStats = useAdminTodoStats(isMobile && isAdmin);

    if (!isMobile) return null;

    return (
        <MobileBottomNav
            activeTab={activeTab}
            onNavigate={onNavigate}
            isViewer={isViewer}
            darkMode={darkMode}
            toggleDarkMode={toggleDarkMode}
            density={density}
            toggleDensity={toggleDensity}
            onOpenCommandPalette={appModalActions.openCommandPalette}
            onSignOut={onSignOut}
            userEmail={userEmail}
            pendingApprovalsCount={isViewer ? 0 : pendingApprovalsCount}
            todoOpenCount={!isViewer && todoStats.available ? todoStats.openCount : 0}
            todoOverdueCount={!isViewer && todoStats.available ? todoStats.overdueCount : 0}
        />
    );
});

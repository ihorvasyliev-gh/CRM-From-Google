import type { Student } from './types';
import type { TodoDraftSeed } from '../components/Todos/TodoQuickAdd';

/**
 * Core admin tabs kept alive via React `<Activity>` for the entire session once visited.
 * Switching between them is instant and preserves filters, scroll position, and drafts.
 */
export const CORE_KEPT_PAGES: ReadonlySet<string> = new Set([
    'dashboard',
    'enrollments',
    'students',
    'outcomes',
    'todos',
]);

/**
 * Heavy tool pages (PDF/canvas/Recharts/Word/settings) kept in a bounded LRU cache so memory
 * and GPU backing stores stay bounded while switching back and forth between recent tools
 * remains instant (drafts persist independently in localStorage/sessionStorage).
 */
export const HEAVY_KEPT_PAGES: ReadonlySet<string> = new Set([
    'analytics',
    'documents',
    'pdf-forms',
    'cheque-reqs',
    'settings',
]);

export const MAX_HEAVY_KEPT = 2;

export function isKeptAdminPage(tab: string): boolean {
    return CORE_KEPT_PAGES.has(tab) || HEAVY_KEPT_PAGES.has(tab);
}

export interface KeptPagesState {
    userId: string | undefined;
    /** Core pages visited so far, in visit order (never evicted until sign-out/user switch). */
    core: readonly string[];
    /** Heavy pages kept in recency order (oldest at index 0, most recently visited at end). */
    heavyLru: readonly string[];
}

export const EMPTY_KEPT_PAGES: KeptPagesState = {
    userId: undefined,
    core: [],
    heavyLru: [],
};

/**
 * Pure state transition for the Hybrid `<Activity>` policy.
 * Returns the exact same object reference when no change is required.
 */
export function nextKeptPages(
    prev: KeptPagesState,
    userId: string | undefined,
    tab: string,
    eligible: boolean,
): KeptPagesState {
    if (!userId) {
        if (prev.userId === undefined && prev.core.length === 0 && prev.heavyLru.length === 0) return prev;
        return EMPTY_KEPT_PAGES;
    }

    const baseCore = prev.userId === userId ? prev.core : [];
    const baseHeavy = prev.userId === userId ? prev.heavyLru : [];

    if (!eligible || !isKeptAdminPage(tab)) {
        if (prev.userId === userId) return prev;
        return { userId, core: baseCore, heavyLru: baseHeavy };
    }

    if (CORE_KEPT_PAGES.has(tab)) {
        if (prev.userId === userId && baseCore.includes(tab)) return prev;
        return {
            userId,
            core: baseCore.includes(tab) ? baseCore : [...baseCore, tab],
            heavyLru: baseHeavy,
        };
    }

    // Heavy tool page: promote to most-recent and evict beyond MAX_HEAVY_KEPT
    if (prev.userId === userId && baseHeavy[baseHeavy.length - 1] === tab) {
        return prev;
    }
    const nextHeavy = [...baseHeavy.filter(p => p !== tab), tab].slice(-MAX_HEAVY_KEPT);
    return {
        userId,
        core: baseCore,
        heavyLru: nextHeavy,
    };
}

/**
 * Returns all currently mounted kept pages in a stable DOM order so promoting a heavy page in
 * `heavyLru` never reorders sibling `<Activity>` nodes in `<main>`.
 */
export function mountedKeptPagesInStableOrder(state: KeptPagesState): string[] {
    if (state.heavyLru.length <= 1) {
        return [...state.core, ...state.heavyLru];
    }
    return [...state.core, ...[...state.heavyLru].sort()];
}

// ---------------------------------------------------------------------------
// Global modal command bus — decouples trigger buttons/pages from modal state
// so opening Cmd+K, Quick To-Do, Approvals, or Student Detail triggers 0
// re-renders of App, sidebar, header, or mounted <Activity> pages.
// ---------------------------------------------------------------------------

export interface StudentDetailActions {
    onEdit?: (student: Student) => void;
    onDelete?: (student: Student) => void;
    studentList?: Student[];
}

export type AppModalCommand =
    | { type: 'open-command-palette' }
    | { type: 'toggle-command-palette' }
    | { type: 'open-shortcuts' }
    | { type: 'toggle-shortcuts' }
    | { type: 'open-approvals' }
    | { type: 'open-quick-todo'; seed?: Omit<TodoDraftSeed, 'key'> }
    | { type: 'open-add-student' }
    | { type: 'open-enroll-modal'; studentId?: string }
    | { type: 'open-student-by-id'; studentId: string }
    | { type: 'open-student-by-email'; email: string }
    | { type: 'open-student-record'; student: Student; actions?: StudentDetailActions };

type ModalListener = (cmd: AppModalCommand) => void;

const modalListeners = new Set<ModalListener>();

export function subscribeAppModals(listener: ModalListener): () => void {
    modalListeners.add(listener);
    return () => {
        modalListeners.delete(listener);
    };
}

export function dispatchAppModal(cmd: AppModalCommand): void {
    for (const listener of modalListeners) {
        listener(cmd);
    }
}

export const appModalActions = {
    openCommandPalette: () => dispatchAppModal({ type: 'open-command-palette' }),
    toggleCommandPalette: () => dispatchAppModal({ type: 'toggle-command-palette' }),
    openShortcuts: () => dispatchAppModal({ type: 'open-shortcuts' }),
    toggleShortcuts: () => dispatchAppModal({ type: 'toggle-shortcuts' }),
    openApprovals: () => dispatchAppModal({ type: 'open-approvals' }),
    openQuickTodo: (seed?: Omit<TodoDraftSeed, 'key'>) => dispatchAppModal({ type: 'open-quick-todo', seed }),
    openAddStudent: () => dispatchAppModal({ type: 'open-add-student' }),
    openEnrollModal: (studentId?: string) => dispatchAppModal({ type: 'open-enroll-modal', studentId }),
    openStudentById: (studentId: string) => dispatchAppModal({ type: 'open-student-by-id', studentId }),
    openStudentByEmail: (email: string) => dispatchAppModal({ type: 'open-student-by-email', email }),
    openStudentRecord: (student: Student, actions?: StudentDetailActions) =>
        dispatchAppModal({ type: 'open-student-record', student, actions }),
};

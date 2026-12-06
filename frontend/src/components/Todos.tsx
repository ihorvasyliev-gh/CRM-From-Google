import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
    AlertCircle,
    Calendar,
    CheckCircle2,
    CheckSquare,
    Clock,
    Database,
    Layers,
    Pin,
    RefreshCw,
    Trash2,
    UserCheck,
    X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { fetchCourses } from '../lib/queries';
import type { NavigateFn, NavState } from '../lib/navigation';
import { todayISO } from '../lib/dateUtils';
import { errorMessage } from '../lib/errors';
import { toast } from '../lib/toast';
import {
    addDaysISO,
    adminDisplayName,
    computeTodoStats,
    countDueSoonTodos,
    createChecklistItem,
    filterTodos,
    groupTodos,
    nextMondayISO,
    TODO_CATEGORIES,
    type AdminProfile,
    type AdminTodo,
    type TodoFilterState,
    type TodoGroupBy,
    type TodoLinkedStudent,
} from '../lib/todos';
import {
    useAdminProfiles,
    useAdminTodos,
    useBulkUpdateTodos,
    useClearCompletedTodos,
    useCreateTodo,
    useDeleteTodo,
    useUpdateTodo,
    type CreateTodoInput,
    type UpdateTodoInput,
} from '../hooks/useTodos';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { usePageVirtualizer } from '../hooks/usePageVirtualizer';
import { usePersistentState } from '../hooks/usePersistentState';
import { isAnyModalOpen } from '../hooks/useModalBehavior';
import Card from './ui/Card';
import Badge from './ui/Badge';
import { Button, IconButton } from './ui/Button';
import SearchInput from './ui/SearchInput';
import { Segmented, UnderlineTabs, type SegmentOption, type UnderlineTab } from './ui/Tabs';
import { EmptyState, SkeletonRows } from './ui/States';
import { calloutCls } from './ui/styles';
import AnimatedList from './ui/AnimatedList';
import ConfirmDialog from './ConfirmDialog';
import TodoQuickAdd, { type TodoDraftSeed } from './Todos/TodoQuickAdd';
import TodoRow from './Todos/TodoRow';
import TodoDetailModal from './Todos/TodoDetailModal';
import { CATEGORY_META } from './Todos/todoMeta';

export interface TodosProps {
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
    /** Optional router state passed when opening /todos from Dashboard, Cmd+K or StudentDetail. */
    navState?: NavState | null;
    /** Unique token incremented on navigation into /todos so kept-alive page reacts to new navState. */
    navKey?: string;
}

type PersistedTodoFilters = Omit<TodoFilterState, 'search'>;

const DEFAULT_FILTERS: PersistedTodoFilters = {
    tab: 'active',
    category: 'all',
    assignee: 'all',
    focus: 'all',
};

const VALID_CATEGORY_FILTERS = new Set<string>(['all', ...TODO_CATEGORIES]);
const VALID_FOCUS_FILTERS = new Set<string>(['all', 'in_progress', 'overdue', 'due_soon', 'pinned']);
const VALID_GROUPS = new Set<string>(['none', 'due', 'course', 'assignee']);

function isValidTodoFilters(value: unknown): value is PersistedTodoFilters {
    if (!value || typeof value !== 'object') return false;
    const v = value as Record<string, unknown>;
    return (
        (v.tab === 'active' || v.tab === 'done') &&
        typeof v.category === 'string' &&
        VALID_CATEGORY_FILTERS.has(v.category) &&
        typeof v.assignee === 'string' &&
        typeof v.focus === 'string' &&
        VALID_FOCUS_FILTERS.has(v.focus)
    );
}

function isValidGroupBy(value: unknown): value is TodoGroupBy {
    return typeof value === 'string' && VALID_GROUPS.has(value);
}

/** Syncs `?todo=<id>` search param with selected task state when rendered inside React Router. */
function RouterTodoSync({
    selectedTodoId,
    onTodoFromUrl,
    registerSyncUrl,
}: {
    selectedTodoId: string | null;
    onTodoFromUrl: (id: string | null) => void;
    registerSyncUrl: (fn: ((id: string | null) => void) | null) => void;
}) {
    const [searchParams, setSearchParams] = useSearchParams();
    const urlTodoId = searchParams.get('todo');
    const prevUrlTodoRef = useRef<string | null | undefined>(undefined);

    useEffect(() => {
        if (prevUrlTodoRef.current === urlTodoId) return;
        prevUrlTodoRef.current = urlTodoId;
        if (urlTodoId) {
            onTodoFromUrl(urlTodoId);
        } else if (selectedTodoId !== null) {
            onTodoFromUrl(null);
        }
    }, [urlTodoId, selectedTodoId, onTodoFromUrl]);

    useEffect(() => {
        registerSyncUrl(nextId => {
            prevUrlTodoRef.current = nextId;
            setSearchParams(
                prev => {
                    const next = new URLSearchParams(prev);
                    if (nextId) next.set('todo', nextId);
                    else next.delete('todo');
                    return next;
                },
                { replace: true },
            );
        });
        return () => registerSyncUrl(null);
    }, [registerSyncUrl, setSearchParams]);

    return null;
}

function splitStudentName(name?: string): { first_name: string; last_name: string } {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return { first_name: 'Student', last_name: '' };
    const idx = trimmed.indexOf(' ');
    if (idx === -1) return { first_name: trimmed, last_name: '' };
    return { first_name: trimmed.slice(0, idx), last_name: trimmed.slice(idx + 1).trim() };
}

function todoToCreateInput(todo: AdminTodo, overrides: Partial<CreateTodoInput> = {}): CreateTodoInput {
    return {
        title: todo.title,
        description: todo.description,
        category: todo.category,
        status: todo.status,
        priority: todo.priority,
        is_pinned: todo.is_pinned,
        due_date: todo.due_date,
        course_id: todo.course_id,
        course_date: todo.course_date,
        student_id: todo.student_id,
        checklist: todo.checklist,
        assignee_id: todo.assignee_id,
        ...overrides,
    };
}

export default function Todos({
    onNavigate,
    onOpenStudentDetail,
    navState,
    navKey,
}: TodosProps) {
    const inRouter = useInRouterContext();
    const { user } = useAuth();
    const [filters, setFilters] = usePersistentState<PersistedTodoFilters>('todos.filters', DEFAULT_FILTERS, {
        validate: isValidTodoFilters,
    });
    const [search, setSearch] = useState('');
    const deferredSearch = useDeferredValue(search);
    const [groupBy, setGroupBy] = usePersistentState<TodoGroupBy>('todos.groupBy', 'none', {
        validate: isValidGroupBy,
    });
    const [selectedTodoId, setSelectedTodoId] = useState<string | null>(null);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const lastSelectedIdRef = useRef<string | null>(null);
    const [focusedIndex, setFocusedIndex] = useState<number>(-1);
    const [deleteTarget, setDeleteTarget] = useState<AdminTodo | null>(null);
    const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
    const [bulkWorking, setBulkWorking] = useState(false);
    const [clearDoneOpen, setClearDoneOpen] = useState(false);
    const [draftSeed, setDraftSeed] = useState<TodoDraftSeed | null>(null);

    const syncUrlTodoRef = useRef<((id: string | null) => void) | null>(null);
    const registerSyncUrl = useCallback((fn: ((id: string | null) => void) | null) => {
        syncUrlTodoRef.current = fn;
    }, []);
    const selectTodo = useCallback((id: string | null) => {
        setSelectedTodoId(id);
        syncUrlTodoRef.current?.(id);
    }, []);

    const { data, isLoading, isFetching, error, refetch } = useAdminTodos();
    const { profiles, byId: profilesById } = useAdminProfiles();
    const { data: courses = [] } = useQuery({
        queryKey: ['courses'],
        queryFn: fetchCourses,
        staleTime: 5 * 60_000,
    });

    const createTodo = useCreateTodo();
    const updateTodo = useUpdateTodo();
    const bulkUpdateTodos = useBulkUpdateTodos();
    const deleteTodo = useDeleteTodo();
    const clearCompleted = useClearCompletedTodos();
    const { mutateAsync: createTodoAsync } = createTodo;
    const { mutateAsync: updateTodoAsync } = updateTodo;
    const { mutateAsync: bulkUpdateTodosAsync } = bulkUpdateTodos;
    const { mutateAsync: deleteTodoAsync } = deleteTodo;
    const { mutateAsync: clearCompletedAsync } = clearCompleted;

    const todos = useMemo(() => data?.rows ?? [], [data?.rows]);
    const available = data?.available ?? true;
    const today = todayISO();
    const nextMon = useMemo(() => nextMondayISO(today), [today]);

    // React to incoming navigation intents (Dashboard "+ Add", StudentDetail "Add To-Do", Cmd+K, clicking a card item)
    const handledNavKeyRef = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (!navState || !navKey || handledNavKeyRef.current === navKey) return;
        handledNavKeyRef.current = navKey;

        if (navState.todoId) {
            selectTodo(navState.todoId);
            return;
        }
        if (navState.todoFilter) {
            if (navState.todoFilter === 'mine') {
                setFilters(prev => ({ ...prev, tab: 'active', assignee: 'mine', focus: 'all' }));
            } else {
                setFilters(prev => ({ ...prev, tab: 'active', focus: navState.todoFilter as 'overdue' | 'due_soon' }));
            }
            return;
        }
        if (navState.newTodo || navState.studentId) {
            setFilters(prev => ({ ...prev, tab: 'active' }));
            const linkedStudent: TodoLinkedStudent | null = navState.studentId
                ? { id: navState.studentId, ...splitStudentName(navState.studentName) }
                : null;
            setDraftSeed({
                key: Date.now(),
                focus: true,
                category: navState.studentId ? 'student' : navState.courseId ? 'course' : undefined,
                student: linkedStudent,
                courseId: navState.courseId ?? null,
                courseDate: navState.courseDate ?? null,
            });
        }
    }, [navState, navKey, selectTodo, setFilters]);

    const stats = useMemo(() => computeTodoStats(todos, today), [todos, today]);
    const dueSoonCount = useMemo(() => countDueSoonTodos(todos, today), [todos, today]);

    const effectiveFilters = useMemo<TodoFilterState>(
        () => ({ ...filters, search: deferredSearch }),
        [filters, deferredSearch],
    );

    const filtered = useMemo(
        () => filterTodos(todos, effectiveFilters, user?.id, profilesById, today),
        [todos, effectiveFilters, user?.id, profilesById, today],
    );

    const pinnedItems = useMemo(
        () => (filters.tab === 'active' && groupBy === 'none' ? filtered.filter(t => t.is_pinned) : []),
        [filtered, filters.tab, groupBy],
    );
    const regularItems = useMemo(
        () => (filters.tab === 'active' && groupBy === 'none' ? filtered.filter(t => !t.is_pinned) : filtered),
        [filtered, filters.tab, groupBy],
    );
    const groupedSections = useMemo(
        () => (groupBy !== 'none' ? groupTodos(filtered, groupBy, profilesById, today) : []),
        [filtered, groupBy, profilesById, today],
    );
    const flatVisible = useMemo(
        () => (groupBy !== 'none' ? groupedSections.flatMap(g => g.items) : [...pinnedItems, ...regularItems]),
        [groupBy, groupedSections, pinnedItems, regularItems],
    );
    const flatVisibleRef = useRef(flatVisible);
    useEffect(() => {
        flatVisibleRef.current = flatVisible;
    }, [flatVisible]);

    // Prune bulk selection when items disappear
    useEffect(() => {
        setSelectedIds(prev => {
            if (prev.size === 0) return prev;
            const live = new Set(filtered.map(t => t.id));
            const next = new Set([...prev].filter(id => live.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [filtered]);

    const selectedTodo = useMemo(
        () => (selectedTodoId ? todos.find(t => t.id === selectedTodoId) ?? null : null),
        [todos, selectedTodoId],
    );
    const detailMount = useDialogMount(Boolean(selectedTodo));
    const shownDetailTodo = useLastPresent(selectedTodo);
    const deleteConfirmMount = useDialogMount(Boolean(deleteTarget));
    const shownDeleteTarget = useLastPresent(deleteTarget);
    const bulkDeleteMount = useDialogMount(bulkDeleteConfirmOpen);
    const clearDoneMount = useDialogMount(clearDoneOpen);

    const hasActiveFilters =
        search.trim().length > 0 ||
        filters.category !== 'all' ||
        filters.assignee !== 'all' ||
        (filters.tab === 'active' && filters.focus !== 'all');

    const resetFilters = useCallback(() => {
        setSearch('');
        setFilters(prev => ({ ...DEFAULT_FILTERS, tab: prev.tab }));
    }, [setFilters]);

    const handleCreate = useCallback(async (input: CreateTodoInput) => {
        try {
            await createTodoAsync(input);
            toast.success('To-Do added');
        } catch (err) {
            toast.error(errorMessage(err, 'Could not add to-do'));
        }
    }, [createTodoAsync]);

    const handleSaveDetail = useCallback(async (input: UpdateTodoInput, options?: { silent?: boolean }) => {
        try {
            await updateTodoAsync(input);
            if (!options?.silent) {
                toast.success('Changes saved');
            }
        } catch (err) {
            toast.error(errorMessage(err, 'Could not save changes'));
            throw err;
        }
    }, [updateTodoAsync]);

    const handleQuickUpdate = useCallback(async (todo: AdminTodo, patch: UpdateTodoInput['patch']) => {
        try {
            await updateTodoAsync({ id: todo.id, patch });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not update task'));
        }
    }, [updateTodoAsync]);

    const handleToggleChecklistItem = useCallback(async (todo: AdminTodo, itemId: string) => {
        const next = todo.checklist.map(item => (item.id === itemId ? { ...item, done: !item.done } : item));
        try {
            await updateTodoAsync({ id: todo.id, patch: { checklist: next } });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not update checklist'));
        }
    }, [updateTodoAsync]);

    const handleToggleDone = useCallback(async (todo: AdminTodo) => {
        const previousStatus = todo.status;
        const nextStatus = todo.status === 'done' ? 'open' : 'done';
        try {
            await updateTodoAsync({ id: todo.id, patch: { status: nextStatus } });
            if (nextStatus === 'done') {
                toast.success(`Completed "${todo.title}"`, {
                    action: {
                        label: 'Undo',
                        onClick: () => {
                            void updateTodoAsync({ id: todo.id, patch: { status: previousStatus } });
                        },
                    },
                });
            } else {
                toast.info(`Reopened "${todo.title}"`);
            }
        } catch (err) {
            toast.error(errorMessage(err, 'Could not update status'));
        }
    }, [updateTodoAsync]);

    const handleToggleInProgress = useCallback(async (todo: AdminTodo) => {
        const nextStatus = todo.status === 'in_progress' ? 'open' : 'in_progress';
        try {
            await updateTodoAsync({ id: todo.id, patch: { status: nextStatus } });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not update status'));
        }
    }, [updateTodoAsync]);

    const handleTogglePin = useCallback(async (todo: AdminTodo) => {
        try {
            await updateTodoAsync({ id: todo.id, patch: { is_pinned: !todo.is_pinned } });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not update pin'));
        }
    }, [updateTodoAsync]);

    const handleOpenTodo = useCallback((item: AdminTodo) => {
        selectTodo(item.id);
    }, [selectTodo]);

    const handleDuplicate = useCallback(async (todo: AdminTodo) => {
        try {
            const duplicated = await createTodoAsync(
                todoToCreateInput(todo, {
                    title: `${todo.title} (copy)`,
                    status: 'open',
                    is_pinned: false,
                    checklist: todo.checklist.map(c => createChecklistItem(c.text)),
                }),
            );
            toast.success('Task duplicated');
            selectTodo(duplicated.id);
        } catch (err) {
            toast.error(errorMessage(err, 'Could not duplicate to-do'));
        }
    }, [createTodoAsync, selectTodo]);

    const handleConfirmDelete = async () => {
        if (!deleteTarget) return;
        const target = deleteTarget;
        setDeleteTarget(null);
        if (selectedTodoId === target.id) selectTodo(null);
        setSelectedIds(prev => {
            if (!prev.has(target.id)) return prev;
            const next = new Set(prev);
            next.delete(target.id);
            return next;
        });
        try {
            await deleteTodoAsync(target.id);
            toast.success(`Deleted "${target.title}"`, {
                duration: 8000,
                action: {
                    label: 'Undo',
                    onClick: () => {
                        void createTodoAsync(todoToCreateInput(target)).then(() => {
                            toast.info(`Restored "${target.title}"`);
                        });
                    },
                },
            });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not delete to-do'));
        }
    };

    const handleClearCompleted = async () => {
        const doneIds = todos.filter(t => t.status === 'done').map(t => t.id);
        setClearDoneOpen(false);
        if (doneIds.length === 0) return;
        try {
            const count = await clearCompletedAsync(doneIds);
            toast.success(`Cleared ${count} completed item${count === 1 ? '' : 's'}`);
        } catch (err) {
            toast.error(errorMessage(err, 'Could not clear completed items'));
        }
    };

    const toggleSelectRow = useCallback((todo: AdminTodo, shiftKey: boolean) => {
        const anchor = lastSelectedIdRef.current;
        lastSelectedIdRef.current = todo.id;
        setSelectedIds(prev => {
            if (shiftKey && anchor) {
                const visible = flatVisibleRef.current;
                const from = visible.findIndex(t => t.id === anchor);
                const to = visible.findIndex(t => t.id === todo.id);
                if (from !== -1 && to !== -1) {
                    const [lo, hi] = from < to ? [from, to] : [to, from];
                    const selectRange = !prev.has(todo.id);
                    const next = new Set(prev);
                    for (let i = lo; i <= hi; i++) {
                        if (selectRange) next.add(visible[i].id);
                        else next.delete(visible[i].id);
                    }
                    return next;
                }
            }
            const next = new Set(prev);
            if (next.has(todo.id)) next.delete(todo.id);
            else next.add(todo.id);
            return next;
        });
    }, []);

    const selectedTodosList = useMemo(
        () => flatVisible.filter(t => selectedIds.has(t.id)),
        [flatVisible, selectedIds],
    );

    const runBulkPatch = async (patch: UpdateTodoInput['patch'], successLabel: string) => {
        if (selectedTodosList.length === 0 || bulkWorking) return;
        setBulkWorking(true);
        try {
            await bulkUpdateTodosAsync({ ids: selectedTodosList.map(t => t.id), patch });
            toast.success(`${successLabel} (${selectedTodosList.length})`);
            setSelectedIds(new Set());
        } catch (err) {
            toast.error(errorMessage(err, 'Bulk update failed'));
        } finally {
            setBulkWorking(false);
        }
    };

    const handleBulkDelete = async () => {
        const snapshot = [...selectedTodosList];
        setBulkDeleteConfirmOpen(false);
        if (snapshot.length === 0 || bulkWorking) return;
        setBulkWorking(true);
        try {
            await clearCompletedAsync(snapshot.map(t => t.id));
            setSelectedIds(new Set());
            toast.success(`Deleted ${snapshot.length} to-do${snapshot.length === 1 ? '' : 's'}`, {
                duration: 8000,
                action: {
                    label: 'Undo',
                    onClick: () => {
                        void Promise.all(snapshot.map(t => createTodoAsync(todoToCreateInput(t)))).then(() => {
                            toast.info(`Restored ${snapshot.length} to-do${snapshot.length === 1 ? '' : 's'}`);
                        });
                    },
                },
            });
        } catch (err) {
            toast.error(errorMessage(err, 'Could not delete selected to-dos'));
        } finally {
            setBulkWorking(false);
        }
    };

    // Keyboard list navigation (ArrowUp/ArrowDown, Space = toggle done, Enter = open, Esc = clear selection/focus)
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (isAnyModalOpen() || selectedTodoId) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
                return;
            }
            if (e.key === 'Escape') {
                if (selectedIds.size > 0) {
                    setSelectedIds(new Set());
                    e.preventDefault();
                } else if (focusedIndex !== -1) {
                    setFocusedIndex(-1);
                }
                return;
            }
            if (flatVisible.length === 0) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setFocusedIndex(idx => (idx < flatVisible.length - 1 ? idx + 1 : 0));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setFocusedIndex(idx => (idx > 0 ? idx - 1 : flatVisible.length - 1));
            } else if (focusedIndex >= 0 && focusedIndex < flatVisible.length) {
                const current = flatVisible[focusedIndex];
                if (e.key === 'Enter') {
                    e.preventDefault();
                    selectTodo(current.id);
                } else if (e.key === ' ') {
                    e.preventDefault();
                    void handleToggleDone(current);
                }
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [flatVisible, focusedIndex, selectedIds.size, selectedTodoId, selectTodo, handleToggleDone]);

    const handleOpenCourse = useCallback((courseId: string, courseDate?: string | null) => {
        onNavigate?.('enrollments', { courseId, ...(courseDate ? { courseDate } : {}) });
    }, [onNavigate]);

    const toggleHeaderFocus = (targetFocus: TodoFilterState['focus']) => {
        setFilters(prev => ({
            ...prev,
            tab: 'active',
            focus: prev.tab === 'active' && prev.focus === targetFocus ? 'all' : targetFocus,
        }));
    };

    const tabs: UnderlineTab<'active' | 'done'>[] = [
        {
            value: 'active',
            label: 'Active',
            icon: CheckSquare,
            count: stats.openCount,
            countTone: stats.overdueCount > 0 ? 'danger' : 'brand',
        },
        {
            value: 'done',
            label: 'Done',
            icon: CheckCircle2,
            count: stats.doneCount,
            countTone: 'default',
        },
    ];

    const focusOptions: SegmentOption<TodoFilterState['focus']>[] = [
        { value: 'all', label: 'All' },
        { value: 'overdue', label: 'Overdue', count: stats.overdueCount || undefined },
        { value: 'due_soon', label: 'Due soon', count: dueSoonCount || undefined },
        { value: 'in_progress', label: 'In Progress', count: stats.inProgressCount || undefined },
        { value: 'pinned', label: 'Pinned', count: stats.pinnedCount || undefined },
    ];

    const focusedTodoId = focusedIndex >= 0 && focusedIndex < flatVisible.length ? flatVisible[focusedIndex].id : null;
    const listResetKey = `${filters.tab}|${filters.focus}|${filters.category}|${filters.assignee}|${groupBy}|${deferredSearch}`;

    return (
        <div className={`w-full max-w-5xl mx-auto space-y-4 sm:space-y-5 ${selectedIds.size > 0 ? 'pb-20' : ''}`}>
            {inRouter && (
                <RouterTodoSync
                    selectedTodoId={selectedTodoId}
                    onTodoFromUrl={setSelectedTodoId}
                    registerSyncUrl={registerSyncUrl}
                />
            )}
            {/* Migration notice if migration 96 hasn't been run yet */}
            {!available && (
                <div className={`${calloutCls.warning} p-4 flex items-start gap-3`}>
                    <Database size={18} className="text-status-requested shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1 min-w-0">
                        <p className="font-semibold text-sm text-primary">Database migration required</p>
                        <p className="text-muted leading-relaxed">
                            Run <code className="font-mono text-primary bg-surface px-1.5 py-0.5 rounded-sm border border-border-subtle">supabase/96_admin_todos.sql</code> in the Supabase SQL Editor to enable the shared admin To-Do workspace.
                        </p>
                    </div>
                </div>
            )}

            {/* Header Tabs + Clickable Status Summary Badges */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <UnderlineTabs
                    ariaLabel="To-Do views"
                    tabs={tabs}
                    value={filters.tab}
                    onChange={tab => setFilters(prev => ({ ...prev, tab }))}
                    className="flex-1 min-w-[200px]"
                />

                <div className="flex items-center gap-2 shrink-0">
                    {stats.overdueCount > 0 && (
                        <button
                            type="button"
                            onClick={() => toggleHeaderFocus('overdue')}
                            className="cursor-pointer rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-danger/40"
                            title="Filter overdue tasks"
                        >
                            <Badge tone="danger" shape="pill" className="tabular-nums hover:opacity-85 transition-opacity">
                                {stats.overdueCount} overdue
                            </Badge>
                        </button>
                    )}
                    {stats.dueTodayCount > 0 && (
                        <button
                            type="button"
                            onClick={() => toggleHeaderFocus('due_soon')}
                            className="cursor-pointer rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-warning/40"
                            title="Filter tasks due soon"
                        >
                            <Badge tone="warning" shape="pill" className="tabular-nums hover:opacity-85 transition-opacity">
                                {stats.dueTodayCount} due today
                            </Badge>
                        </button>
                    )}
                    {stats.inProgressCount > 0 && (
                        <button
                            type="button"
                            onClick={() => toggleHeaderFocus('in_progress')}
                            className="cursor-pointer rounded-full hidden sm:inline-flex focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500/40"
                            title="Filter in-progress tasks"
                        >
                            <Badge tone="brand" shape="pill" className="tabular-nums hover:opacity-85 transition-opacity">
                                <Clock size={11} />
                                {stats.inProgressCount} in progress
                            </Badge>
                        </button>
                    )}
                    <IconButton
                        size="sm"
                        label="Refresh to-dos"
                        onClick={() => refetch()}
                        disabled={isFetching}
                    >
                        <RefreshCw size={15} className={isFetching ? 'animate-spin' : ''} />
                    </IconButton>
                </div>
            </div>

            {/* Quick Add Bar (shown on Active tab) */}
            {filters.tab === 'active' && (
                <TodoQuickAdd
                    courses={courses}
                    profiles={profiles}
                    currentUserId={user?.id}
                    disabled={!available}
                    submitting={createTodo.isPending}
                    seed={draftSeed}
                    onSubmit={handleCreate}
                />
            )}

            {/* Search & Filters Toolbar */}
            <div className="rounded-2xl bg-surface border border-border-subtle shadow-card p-3 sm:p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <SearchInput
                        value={search}
                        onChange={setSearch}
                        placeholder="Search tasks, bookings, courses, students, notes…"
                        className="flex-1 min-w-0"
                    />

                    <div className="flex items-center gap-2 flex-wrap">
                        {filters.tab === 'active' && (
                            <Segmented
                                ariaLabel="Quick filter"
                                options={focusOptions}
                                value={filters.focus}
                                onChange={focus => setFilters(prev => ({ ...prev, focus }))}
                                size="sm"
                            />
                        )}

                        <label className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-surface-elevated border border-border-subtle text-xs text-muted">
                            <UserCheck size={13} className="shrink-0" />
                            <select
                                aria-label="Filter by assignee"
                                value={filters.assignee}
                                onChange={e => setFilters(prev => ({ ...prev, assignee: e.target.value }))}
                                className="bg-transparent text-xs font-semibold text-primary focus:outline-hidden cursor-pointer max-w-[140px]"
                            >
                                <option value="all">All assignees</option>
                                <option value="mine">Assigned to me</option>
                                <option value="unassigned">Unassigned</option>
                                {profiles.map(p => (
                                    <option key={p.id} value={p.id}>
                                        {adminDisplayName(p)}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-surface-elevated border border-border-subtle text-xs text-muted">
                            <Layers size={13} className="shrink-0" />
                            <select
                                aria-label="Group to-dos"
                                value={groupBy}
                                onChange={e => setGroupBy(e.target.value as TodoGroupBy)}
                                className="bg-transparent text-xs font-semibold text-primary focus:outline-hidden cursor-pointer"
                            >
                                <option value="none">No grouping</option>
                                <option value="due">By due date</option>
                                <option value="course">By course</option>
                                <option value="assignee">By assignee</option>
                            </select>
                        </label>

                        {filters.tab === 'done' && stats.doneCount > 0 && (
                            <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setClearDoneOpen(true)}
                                loading={clearCompleted.isPending}
                            >
                                <Trash2 size={13} />
                                Clear done
                            </Button>
                        )}
                    </div>
                </div>

                {/* Category Filter Strip */}
                <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                        type="button"
                        onClick={() => setFilters(prev => ({ ...prev, category: 'all' }))}
                        aria-pressed={filters.category === 'all'}
                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            filters.category === 'all'
                                ? 'bg-brand-500/10 text-brand-600 dark:text-brand-400 border-brand-500/25'
                                : 'bg-surface-elevated/60 text-muted border-border-subtle hover:text-primary'
                        }`}
                    >
                        All categories
                    </button>
                    {TODO_CATEGORIES.map(catKey => {
                        const meta = CATEGORY_META[catKey];
                        const Icon = meta.icon;
                        const active = filters.category === catKey;
                        return (
                            <button
                                key={catKey}
                                type="button"
                                onClick={() => setFilters(prev => ({ ...prev, category: active ? 'all' : catKey }))}
                                aria-pressed={active}
                                className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                    active
                                        ? meta.pillCls
                                        : 'bg-surface-elevated/60 text-muted border-border-subtle hover:text-primary'
                                }`}
                            >
                                <Icon size={12} />
                                <span>{meta.label}</span>
                            </button>
                        );
                    })}

                    {hasActiveFilters && (
                        <button
                            type="button"
                            onClick={resetFilters}
                            className="ml-auto inline-flex items-center gap-1 h-7 px-2 rounded-lg text-xs font-semibold text-muted hover:text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                        >
                            <X size={12} />
                            Reset filters
                        </button>
                    )}
                </div>
            </div>

            {/* Error State */}
            {error && (
                <div className={`${calloutCls.danger} p-4 flex items-center justify-between gap-3`}>
                    <div className="flex items-center gap-2.5 text-sm">
                        <AlertCircle size={17} className="text-status-rejected shrink-0" />
                        <span>{errorMessage(error, 'Failed to load team to-dos')}</span>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => refetch()}>
                        Retry
                    </Button>
                </div>
            )}

            {/* Loading State */}
            {isLoading ? (
                <Card flush>
                    <div className="p-4">
                        <SkeletonRows rows={5} />
                    </div>
                </Card>
            ) : filtered.length === 0 ? (
                <EmptyState
                    icon={filters.tab === 'done' ? <CheckCircle2 size={22} /> : <CheckSquare size={22} />}
                    title={
                        hasActiveFilters
                            ? 'No matching to-dos'
                            : filters.tab === 'done'
                                ? 'No completed items yet'
                                : 'Nothing on the list yet'
                    }
                    description={
                        hasActiveFilters
                            ? 'Try clearing your search or switching category / assignee filters.'
                            : filters.tab === 'done'
                                ? 'Completed tasks and bookings will appear here as team history.'
                                : 'Add a task, record who booked a room or trainer, or pin an important note for all admins above.'
                    }
                    action={
                        hasActiveFilters ? (
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={resetFilters}
                            >
                                Reset filters
                            </Button>
                        ) : undefined
                    }
                />
            ) : groupBy !== 'none' ? (
                <div className="space-y-4">
                    {groupedSections.map(group => (
                        <Card
                            key={group.key}
                            title={
                                <span className="inline-flex items-center gap-2">
                                    <span>{group.label}</span>
                                    <Badge tone={group.key === 'overdue' ? 'danger' : 'brand'} shape="pill" className="tabular-nums">
                                        {group.items.length}
                                    </Badge>
                                </span>
                            }
                            divided
                            flush
                        >
                            <TodoListSection
                                items={group.items}
                                resetKey={listResetKey}
                                profilesById={profilesById}
                                currentUserId={user?.id}
                                today={today}
                                nextMon={nextMon}
                                selectedIds={selectedIds}
                                focusedTodoId={focusedTodoId}
                                onToggleSelect={toggleSelectRow}
                                onOpen={handleOpenTodo}
                                onToggleDone={handleToggleDone}
                                onToggleInProgress={handleToggleInProgress}
                                onTogglePin={handleTogglePin}
                                onQuickUpdate={handleQuickUpdate}
                                onToggleChecklistItem={handleToggleChecklistItem}
                                onDelete={setDeleteTarget}
                                onOpenCourse={handleOpenCourse}
                                onOpenStudent={onOpenStudentDetail}
                            />
                        </Card>
                    ))}
                </div>
            ) : (
                <div className="space-y-4">
                    {/* Pinned Section (Active tab) */}
                    {pinnedItems.length > 0 && (
                        <Card
                            title={
                                <span className="inline-flex items-center gap-2">
                                    <span>Pinned</span>
                                    <Badge tone="warning" shape="pill" className="tabular-nums">
                                        {pinnedItems.length}
                                    </Badge>
                                </span>
                            }
                            subtitle="Important notes, active bookings and key reminders visible at the top"
                            icon={Pin}
                            tone="warning"
                            divided
                            flush
                        >
                            <TodoListSection
                                items={pinnedItems}
                                resetKey={listResetKey}
                                profilesById={profilesById}
                                currentUserId={user?.id}
                                today={today}
                                nextMon={nextMon}
                                selectedIds={selectedIds}
                                focusedTodoId={focusedTodoId}
                                onToggleSelect={toggleSelectRow}
                                onOpen={handleOpenTodo}
                                onToggleDone={handleToggleDone}
                                onToggleInProgress={handleToggleInProgress}
                                onTogglePin={handleTogglePin}
                                onQuickUpdate={handleQuickUpdate}
                                onToggleChecklistItem={handleToggleChecklistItem}
                                onDelete={setDeleteTarget}
                                onOpenCourse={handleOpenCourse}
                                onOpenStudent={onOpenStudentDetail}
                            />
                        </Card>
                    )}

                    {/* Main List (Unpinned Active or Done History) */}
                    {regularItems.length > 0 && (
                        <Card
                            title={
                                <span className="inline-flex items-center gap-2">
                                    <span>{filters.tab === 'done' ? 'Completed History' : pinnedItems.length > 0 ? 'Tasks & Notes' : 'Team To-Do'}</span>
                                    <Badge tone={filters.tab === 'done' ? 'neutral' : 'brand'} shape="pill" className="tabular-nums">
                                        {regularItems.length}
                                    </Badge>
                                </span>
                            }
                            subtitle={
                                filters.tab === 'done'
                                    ? 'Click any item to review details or reopen it'
                                    : 'Visible to all CRM admins in real time · ↑/↓ navigate, Space done, Enter open'
                            }
                            icon={filters.tab === 'done' ? CheckCircle2 : CheckSquare}
                            tone={filters.tab === 'done' ? 'success' : 'brand'}
                            divided
                            flush
                        >
                            <TodoListSection
                                items={regularItems}
                                resetKey={listResetKey}
                                profilesById={profilesById}
                                currentUserId={user?.id}
                                today={today}
                                nextMon={nextMon}
                                selectedIds={selectedIds}
                                focusedTodoId={focusedTodoId}
                                onToggleSelect={toggleSelectRow}
                                onOpen={handleOpenTodo}
                                onToggleDone={handleToggleDone}
                                onToggleInProgress={handleToggleInProgress}
                                onTogglePin={handleTogglePin}
                                onQuickUpdate={handleQuickUpdate}
                                onToggleChecklistItem={handleToggleChecklistItem}
                                onDelete={setDeleteTarget}
                                onOpenCourse={handleOpenCourse}
                                onOpenStudent={onOpenStudentDetail}
                            />
                        </Card>
                    )}
                </div>
            )}

            {/* Floating Bulk Action Bar */}
            {selectedIds.size > 0 && (
                <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[95vw] px-3 py-2 rounded-2xl bg-surface border border-border-strong shadow-float flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-primary px-1.5 tabular-nums">
                        {selectedIds.size} selected
                    </span>

                    <label className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-surface-elevated border border-border-subtle text-xs text-muted">
                        <UserCheck size={12} />
                        <select
                            aria-label="Bulk assign to-dos"
                            defaultValue=""
                            disabled={bulkWorking}
                            onChange={e => {
                                const val = e.target.value;
                                if (!val) return;
                                e.target.value = '';
                                void runBulkPatch(
                                    { assignee_id: val === '__unassign__' ? null : val },
                                    val === '__unassign__' ? 'Unassigned' : 'Reassigned',
                                );
                            }}
                            className="bg-transparent text-xs font-semibold text-primary focus:outline-hidden cursor-pointer max-w-[120px]"
                        >
                            <option value="">Assign…</option>
                            <option value="__unassign__">Unassigned</option>
                            {profiles.map(p => (
                                <option key={p.id} value={p.id}>
                                    {adminDisplayName(p)}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-surface-elevated border border-border-subtle text-xs text-muted">
                        <Calendar size={12} />
                        <select
                            aria-label="Bulk reschedule to-dos"
                            defaultValue=""
                            disabled={bulkWorking}
                            onChange={e => {
                                const val = e.target.value;
                                if (!val) return;
                                e.target.value = '';
                                const nextDate =
                                    val === 'tomorrow' ? addDaysISO(today, 1)
                                        : val === 'next_mon' ? nextMon
                                            : val === 'next_week' ? addDaysISO(today, 7)
                                                : null;
                                void runBulkPatch({ due_date: nextDate }, nextDate ? 'Rescheduled' : 'Cleared due date');
                            }}
                            className="bg-transparent text-xs font-semibold text-primary focus:outline-hidden cursor-pointer"
                        >
                            <option value="">Reschedule…</option>
                            <option value="tomorrow">Tomorrow</option>
                            <option value="next_mon">Next Monday</option>
                            <option value="next_week">Next week (+7d)</option>
                            <option value="clear">Clear due date</option>
                        </select>
                    </label>

                    {filters.tab === 'active' && (
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={bulkWorking}
                            onClick={() => void runBulkPatch({ status: 'done' }, 'Marked done')}
                        >
                            <CheckCircle2 size={13} />
                            Done
                        </Button>
                    )}

                    <Button
                        size="sm"
                        variant="danger"
                        disabled={bulkWorking}
                        onClick={() => setBulkDeleteConfirmOpen(true)}
                    >
                        <Trash2 size={13} />
                        Delete
                    </Button>

                    <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        aria-label="Clear selection"
                        className="p-1 text-muted hover:text-primary rounded-lg hover:bg-surface-elevated cursor-pointer"
                    >
                        <X size={14} />
                    </button>
                </div>
            )}

            {/* Detail / Edit Modal */}
            {detailMount.mounted && shownDetailTodo && (
                <TodoDetailModal
                    key={`detail-${detailMount.key}`}
                    open={Boolean(selectedTodo)}
                    todo={shownDetailTodo}
                    courses={courses}
                    profiles={profiles}
                    profilesById={profilesById}
                    currentUserId={user?.id}
                    saving={updateTodo.isPending}
                    onClose={() => selectTodo(null)}
                    onSave={handleSaveDetail}
                    onDuplicate={handleDuplicate}
                    onRequestDelete={item => setDeleteTarget(item)}
                    onOpenCourse={handleOpenCourse}
                    onOpenStudent={onOpenStudentDetail}
                />
            )}

            {/* Confirm Single Delete */}
            {deleteConfirmMount.mounted && (
                <ConfirmDialog
                    key={`del-${deleteConfirmMount.key}`}
                    open={Boolean(deleteTarget)}
                    onCancel={() => setDeleteTarget(null)}
                    onConfirm={() => void handleConfirmDelete()}
                    title="Delete To-Do?"
                    message={
                        shownDeleteTarget
                            ? `Delete "${shownDeleteTarget.title}"? This will remove the item and its comments for all admins.`
                            : ''
                    }
                    confirmLabel="Delete"
                    variant="danger"
                />
            )}

            {/* Confirm Bulk Delete */}
            {bulkDeleteMount.mounted && (
                <ConfirmDialog
                    key={`bulk-del-${bulkDeleteMount.key}`}
                    open={bulkDeleteConfirmOpen}
                    onCancel={() => setBulkDeleteConfirmOpen(false)}
                    onConfirm={() => void handleBulkDelete()}
                    title={`Delete ${selectedIds.size} selected to-do${selectedIds.size === 1 ? '' : 's'}?`}
                    message="You can undo this deletion from the toast immediately afterwards."
                    confirmLabel="Delete selected"
                    variant="danger"
                />
            )}

            {/* Confirm Clear Completed */}
            {clearDoneMount.mounted && (
                <ConfirmDialog
                    key={`clear-done-${clearDoneMount.key}`}
                    open={clearDoneOpen}
                    onCancel={() => setClearDoneOpen(false)}
                    onConfirm={() => void handleClearCompleted()}
                    title="Clear completed items?"
                    message={`Permanently remove all ${stats.doneCount} completed item${stats.doneCount === 1 ? '' : 's'} from history?`}
                    confirmLabel="Clear all"
                    variant="danger"
                />
            )}
        </div>
    );
}

interface TodoListSectionProps {
    items: AdminTodo[];
    resetKey: string;
    profilesById: ReadonlyMap<string, AdminProfile>;
    currentUserId?: string;
    today: string;
    nextMon: string;
    selectedIds: Set<string>;
    focusedTodoId: string | null;
    onToggleSelect: (todo: AdminTodo, shiftKey: boolean) => void;
    onOpen: (todo: AdminTodo) => void;
    onToggleDone: (todo: AdminTodo) => void;
    onToggleInProgress: (todo: AdminTodo) => void;
    onTogglePin: (todo: AdminTodo) => void;
    onQuickUpdate: (todo: AdminTodo, patch: UpdateTodoInput['patch']) => void;
    onToggleChecklistItem: (todo: AdminTodo, itemId: string) => void;
    onDelete: (todo: AdminTodo) => void;
    onOpenCourse: (courseId: string, courseDate?: string | null) => void;
    onOpenStudent?: (studentId: string) => void;
}

const TodoListSection = memo(function TodoListSection({
    items,
    resetKey,
    profilesById,
    currentUserId,
    today,
    nextMon,
    selectedIds,
    focusedTodoId,
    onToggleSelect,
    onOpen,
    onToggleDone,
    onToggleInProgress,
    onTogglePin,
    onQuickUpdate,
    onToggleChecklistItem,
    onDelete,
    onOpenCourse,
    onOpenStudent,
}: TodoListSectionProps) {
    const getItemKey = useCallback((index: number) => items[index]?.id ?? index, [items]);
    const estimateSize = useCallback(() => 82, []);
    const { listRef, virtualized, virtualItems, paddingTop, paddingBottom, measureElement } = usePageVirtualizer({
        count: items.length,
        estimateSize,
        getItemKey,
        overscan: 6,
    });

    const renderTodo = (todo: AdminTodo, index?: number) => (
        <TodoRow
            key={todo.id}
            todo={todo}
            profilesById={profilesById}
            currentUserId={currentUserId}
            today={today}
            nextMon={nextMon}
            selected={selectedIds.has(todo.id)}
            focused={focusedTodoId === todo.id}
            onToggleSelect={onToggleSelect}
            onOpen={onOpen}
            onToggleDone={onToggleDone}
            onToggleInProgress={onToggleInProgress}
            onTogglePin={onTogglePin}
            onQuickUpdate={onQuickUpdate}
            onToggleChecklistItem={onToggleChecklistItem}
            onDelete={onDelete}
            onOpenCourse={onOpenCourse}
            onOpenStudent={onOpenStudent}
            measureRef={index !== undefined ? measureElement : undefined}
            dataIndex={index}
        />
    );

    if (virtualized) {
        return (
            <ul ref={listRef} className="divide-y divide-border-subtle">
                {paddingTop > 0 && <li aria-hidden="true" className="border-t-0!" style={{ height: paddingTop }} />}
                {virtualItems.map(vRow => renderTodo(items[vRow.index], vRow.index))}
                {paddingBottom > 0 && <li aria-hidden="true" className="border-t-0!" style={{ height: paddingBottom }} />}
            </ul>
        );
    }

    return (
        <AnimatedList resetKey={resetKey} className="divide-y divide-border-subtle">
            {items.map(todo => renderTodo(todo))}
        </AnimatedList>
    );
});

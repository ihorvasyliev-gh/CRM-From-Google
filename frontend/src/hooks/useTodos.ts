import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/queries';
import { todayISO } from '../lib/dateUtils';
import { useOptionalAuth } from '../contexts/AuthContext';
import { toast } from '../lib/toast';
import { showNotification } from '../lib/notifications';
import { pushNotificationEvent } from '../lib/notificationCenter';
import { subscribeWithRetry } from '../lib/realtimeSync';
import {
    isGlobalRealtimeActive,
    subscribeGlobalRealtimeOwner,
    subscribeGlobalRealtimeTable,
} from '../lib/realtimeBus';
import {
    adminDisplayName,
    computeTodoStats,
    normalizeChecklist,
    TODO_CATEGORIES,
    TODO_PRIORITIES,
    TODO_STATUSES,
    type AdminProfile,
    type AdminTodo,
    type AdminTodoComment,
    type TodoBadgeStats,
    type TodoCategory,
    type TodoChecklistItem,
    type TodoLinkedCourse,
    type TodoLinkedStudent,
    type TodoPriority,
    type TodoStatus,
} from '../lib/todos';

export const TODOS_KEY = ['admin_todos'] as const;
export const ADMIN_TODO_BADGE_COUNTS_KEY = ['admin_todo_badge_counts'] as const;
export const ADMIN_PROFILES_KEY = ['admin_profiles'] as const;

const LOCAL_WRITE_WINDOW_MS = 10_000;
const recentLocalTodoWrites = new Map<string, number>();

function markLocalTodoWrite(todoId: string) {
    const now = Date.now();
    recentLocalTodoWrites.set(todoId, now);
    if (recentLocalTodoWrites.size > 100) {
        for (const [id, ts] of recentLocalTodoWrites) {
            if (now - ts > LOCAL_WRITE_WINDOW_MS) recentLocalTodoWrites.delete(id);
        }
    }
}

function isRecentLocalTodoWrite(todoId: string): boolean {
    const ts = recentLocalTodoWrites.get(todoId);
    if (ts === undefined) return false;
    if (Date.now() - ts > LOCAL_WRITE_WINDOW_MS) {
        recentLocalTodoWrites.delete(todoId);
        return false;
    }
    return true;
}
export const TODO_COMMENTS_PREFIX = 'admin_todo_comments';
export const todoCommentsKey = (todoId: string) => [TODO_COMMENTS_PREFIX, todoId] as const;

export interface AdminTodosResult {
    rows: AdminTodo[];
    /** false until migration 96 is applied */
    available: boolean;
}

const VALID_CATEGORIES = new Set<string>(TODO_CATEGORIES);
const VALID_STATUSES = new Set<string>(TODO_STATUSES);
const VALID_PRIORITIES = new Set<string>(TODO_PRIORITIES);

function isMissingRelation(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;
    if (error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST202' || error.code === '42883') return true;
    const msg = (error.message ?? '').toLowerCase();
    return msg.includes('could not find the table') || msg.includes('could not find the function');
}

interface RawTodoRow {
    id: string;
    title: string;
    description?: string | null;
    category?: string | null;
    status?: string | null;
    priority?: string | null;
    is_pinned?: boolean | null;
    due_date?: string | null;
    course_id?: string | null;
    course_date?: string | null;
    student_id?: string | null;
    checklist?: unknown;
    assignee_id?: string | null;
    created_by?: string | null;
    completed_by?: string | null;
    completed_at?: string | null;
    created_at: string;
    updated_at: string;
    courses?: TodoLinkedCourse | TodoLinkedCourse[] | null;
    students?: TodoLinkedStudent | TodoLinkedStudent[] | null;
    admin_todo_comments?: { count?: number }[] | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
    if (!value) return null;
    return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function normalizeTodoRow(row: RawTodoRow): AdminTodo {
    const category = row.category && VALID_CATEGORIES.has(row.category) ? (row.category as TodoCategory) : 'general';
    const status = row.status && VALID_STATUSES.has(row.status) ? (row.status as TodoStatus) : 'open';
    const priority = row.priority && VALID_PRIORITIES.has(row.priority) ? (row.priority as TodoPriority) : 'normal';
    const commentCount = Array.isArray(row.admin_todo_comments) ? Number(row.admin_todo_comments[0]?.count ?? 0) : 0;

    return {
        id: row.id,
        title: row.title ?? '',
        description: row.description ?? '',
        category,
        status,
        priority,
        is_pinned: Boolean(row.is_pinned),
        due_date: row.due_date ? row.due_date.slice(0, 10) : null,
        course_id: row.course_id ?? null,
        course_date: row.course_date ? row.course_date.slice(0, 10) : null,
        student_id: row.student_id ?? null,
        checklist: normalizeChecklist(row.checklist),
        assignee_id: row.assignee_id ?? null,
        created_by: row.created_by ?? null,
        completed_by: row.completed_by ?? null,
        completed_at: row.completed_at ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
        courses: unwrapSingle(row.courses),
        students: unwrapSingle(row.students),
        comment_count: Number.isFinite(commentCount) ? commentCount : 0,
    };
}

const TODO_SELECT = `
    id, title, description, category, status, priority, is_pinned, due_date,
    course_id, course_date, student_id, checklist,
    assignee_id, created_by, completed_by, completed_at, created_at, updated_at,
    courses ( id, name ),
    students ( id, first_name, last_name ),
    admin_todo_comments ( count )
`;

export async function fetchAdminTodos(): Promise<AdminTodosResult> {
    try {
        const data = await fetchAllPages<RawTodoRow>((from, to) =>
            supabase
                .from('admin_todos')
                .select(TODO_SELECT)
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to),
        );
        return { rows: data.map(normalizeTodoRow), available: true };
    } catch (error) {
        if (isMissingRelation(error as { code?: string; message?: string } | null)) {
            return { rows: [], available: false };
        }
        throw error;
    }
}

export async function fetchAdminProfiles(): Promise<AdminProfile[]> {
    const { data, error } = await supabase.rpc('list_admin_profiles');
    if (!error && Array.isArray(data)) {
        return (data as AdminProfile[]).map(p => ({
            id: p.id,
            email: p.email ?? '',
            full_name: p.full_name ?? null,
        }));
    }

    // Fallback before migration 96 is applied: derive admins from list_app_users
    if (isMissingRelation(error)) {
        const fallback = await supabase.rpc('list_app_users');
        if (!fallback.error && Array.isArray(fallback.data)) {
            return (fallback.data as { id: string; email: string; role: string }[])
                .filter(u => !u.role || u.role === 'admin')
                .map(u => ({ id: u.id, email: u.email, full_name: null }));
        }
        return [];
    }

    throw error;
}

export interface AdminTodoBadgeCounts extends TodoBadgeStats {
    /** false until migration 96 is applied */
    available: boolean;
}

interface RawTodoBadgeCountsRow {
    open_count?: number | string | null;
    in_progress_count?: number | string | null;
    overdue_count?: number | string | null;
    due_today_count?: number | string | null;
    urgent_count?: number | string | null;
    pinned_count?: number | string | null;
    done_count?: number | string | null;
}

/** Lightweight sidebar/header badge counts (migration 110 RPC with graceful pre-migration fallback). */
export async function fetchAdminTodoBadgeCounts(today = todayISO()): Promise<AdminTodoBadgeCounts> {
    if (typeof supabase.rpc === 'function') {
        const { data, error } = await supabase.rpc('get_admin_todo_badge_counts', { p_today: today });
        if (!error) {
            const row = (Array.isArray(data) ? data[0] : data) as RawTodoBadgeCountsRow | null | undefined;
            return {
                openCount: Number(row?.open_count ?? 0),
                inProgressCount: Number(row?.in_progress_count ?? 0),
                overdueCount: Number(row?.overdue_count ?? 0),
                dueTodayCount: Number(row?.due_today_count ?? 0),
                urgentCount: Number(row?.urgent_count ?? 0),
                pinnedCount: Number(row?.pinned_count ?? 0),
                doneCount: Number(row?.done_count ?? 0),
                available: true,
            };
        }
        if (!isMissingRelation(error)) {
            throw error;
        }
    }
    const result = await fetchAdminTodos();
    return {
        ...computeTodoStats(result.rows, today),
        available: result.available,
    };
}

function syncBadgeCountsFromTodos(
    queryClient: ReturnType<typeof useQueryClient>,
    next: AdminTodosResult | undefined,
) {
    if (!next) return;
    queryClient.setQueryData<AdminTodoBadgeCounts>(ADMIN_TODO_BADGE_COUNTS_KEY, {
        ...computeTodoStats(next.rows),
        available: next.available,
    });
}

export function useAdminTodos(enabled = true) {
    return useQuery({
        queryKey: TODOS_KEY,
        queryFn: fetchAdminTodos,
        enabled,
    });
}

export function useAdminTodoStats(enabled = true) {
    const query = useQuery({
        queryKey: ADMIN_TODO_BADGE_COUNTS_KEY,
        queryFn: () => fetchAdminTodoBadgeCounts(),
        enabled,
    });
    const data = query.data;
    return {
        openCount: data?.openCount ?? 0,
        inProgressCount: data?.inProgressCount ?? 0,
        overdueCount: data?.overdueCount ?? 0,
        dueTodayCount: data?.dueTodayCount ?? 0,
        urgentCount: data?.urgentCount ?? 0,
        pinnedCount: data?.pinnedCount ?? 0,
        doneCount: data?.doneCount ?? 0,
        available: data?.available ?? true,
        isLoading: query.isLoading,
    };
}

export function useAdminProfiles(enabled = true) {
    const user = useOptionalAuth()?.user ?? null;
    const query = useQuery({
        queryKey: ADMIN_PROFILES_KEY,
        queryFn: fetchAdminProfiles,
        enabled,
        staleTime: 5 * 60_000,
    });

    const profiles = useMemo(() => {
        const list = query.data ?? [];
        if (user && !list.some(p => p.id === user.id)) {
            const fullName =
                typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()
                    ? user.user_metadata.full_name.trim()
                    : null;
            return [{ id: user.id, email: user.email ?? '', full_name: fullName }, ...list];
        }
        return list;
    }, [query.data, user]);

    const byId = useMemo(() => new Map(profiles.map(p => [p.id, p])), [profiles]);

    return {
        ...query,
        profiles,
        byId,
    };
}

export interface CreateTodoInput {
    title: string;
    description?: string;
    category?: TodoCategory;
    status?: TodoStatus;
    priority?: TodoPriority;
    is_pinned?: boolean;
    due_date?: string | null;
    course_id?: string | null;
    course_date?: string | null;
    student_id?: string | null;
    checklist?: TodoChecklistItem[];
    assignee_id?: string | null;
}

export function useCreateTodo() {
    const queryClient = useQueryClient();
    const user = useOptionalAuth()?.user ?? null;

    return useMutation({
        mutationFn: async (input: CreateTodoInput): Promise<AdminTodo> => {
            const payload = {
                title: input.title.trim(),
                description: (input.description ?? '').trim(),
                category: input.category ?? 'general',
                status: input.status ?? 'open',
                priority: input.priority ?? 'normal',
                is_pinned: Boolean(input.is_pinned),
                due_date: input.due_date || null,
                course_id: input.course_id || null,
                course_date: input.course_id ? (input.course_date || null) : null,
                student_id: input.student_id || null,
                checklist: input.checklist ?? [],
                assignee_id: input.assignee_id || null,
                created_by: user?.id ?? null,
            };
            const { data, error } = await supabase
                .from('admin_todos')
                .insert(payload)
                .select(TODO_SELECT)
                .single();
            if (error) throw error;
            return normalizeTodoRow(data as RawTodoRow);
        },
        onMutate: async (input) => {
            await queryClient.cancelQueries({ queryKey: TODOS_KEY });
            const previous = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            const tempId = `optimistic-todo-${Date.now()}`;
            if (previous) {
                const nowIso = new Date().toISOString();
                const optimistic: AdminTodo = {
                    id: tempId,
                    title: input.title.trim(),
                    description: (input.description ?? '').trim(),
                    category: input.category ?? 'general',
                    status: input.status ?? 'open',
                    priority: input.priority ?? 'normal',
                    is_pinned: Boolean(input.is_pinned),
                    due_date: input.due_date || null,
                    course_id: input.course_id || null,
                    course_date: input.course_id ? (input.course_date || null) : null,
                    student_id: input.student_id || null,
                    checklist: input.checklist ?? [],
                    assignee_id: input.assignee_id || null,
                    created_by: user?.id ?? null,
                    completed_by: null,
                    completed_at: null,
                    created_at: nowIso,
                    updated_at: nowIso,
                    courses: null,
                    students: null,
                    comment_count: 0,
                };
                const next: AdminTodosResult = { available: true, rows: [optimistic, ...previous.rows] };
                queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, next);
                syncBadgeCountsFromTodos(queryClient, next);
            }
            return { previous, tempId };
        },
        onError: (_err, _input, context) => {
            if (context?.previous) {
                queryClient.setQueryData(TODOS_KEY, context.previous);
                syncBadgeCountsFromTodos(queryClient, context.previous);
            }
        },
        onSuccess: (created, _input, context) => {
            markLocalTodoWrite(created.id);
            const next = queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, prev => {
                if (!prev) return { available: true, rows: [created] };
                const filtered = prev.rows.filter(r => r.id !== created.id && r.id !== context?.tempId);
                return { available: true, rows: [created, ...filtered] };
            });
            syncBadgeCountsFromTodos(queryClient, next);
        },
    });
}

export interface UpdateTodoInput {
    id: string;
    patch: {
        title?: string;
        description?: string;
        category?: TodoCategory;
        status?: TodoStatus;
        priority?: TodoPriority;
        is_pinned?: boolean;
        due_date?: string | null;
        course_id?: string | null;
        course_date?: string | null;
        student_id?: string | null;
        checklist?: TodoChecklistItem[];
        assignee_id?: string | null;
    };
}

function buildTodoUpdatePayload(patch: UpdateTodoInput['patch'], userId: string | null): Record<string, unknown> {
    const payload: Record<string, unknown> = { ...patch };
    if (typeof payload.title === 'string') payload.title = payload.title.trim();
    if (typeof payload.description === 'string') payload.description = payload.description.trim();
    if ('course_id' in payload && !payload.course_id) {
        payload.course_id = null;
        payload.course_date = null;
    }
    if (patch.status === 'done') {
        payload.completed_by = userId;
        payload.completed_at = new Date().toISOString();
    } else if (patch.status === 'open' || patch.status === 'in_progress') {
        payload.completed_by = null;
        payload.completed_at = null;
    }
    return payload;
}

function applyTodoPatchLocally(
    row: AdminTodo,
    patch: UpdateTodoInput['patch'],
    userId: string | null,
    nowIso: string,
): AdminTodo {
    const nextStatus = patch.status ?? row.status;
    return {
        ...row,
        ...patch,
        status: nextStatus,
        completed_by:
            patch.status === 'done'
                ? (userId ?? row.completed_by)
                : patch.status
                    ? null
                    : row.completed_by,
        completed_at:
            patch.status === 'done'
                ? nowIso
                : patch.status
                    ? null
                    : row.completed_at,
        updated_at: nowIso,
    };
}

export function useUpdateTodo() {
    const queryClient = useQueryClient();
    const user = useOptionalAuth()?.user ?? null;

    return useMutation({
        mutationFn: async ({ id, patch }: UpdateTodoInput): Promise<AdminTodo> => {
            const payload = buildTodoUpdatePayload(patch, user?.id ?? null);
            const { data, error } = await supabase
                .from('admin_todos')
                .update(payload)
                .eq('id', id)
                .select(TODO_SELECT)
                .single();
            if (error) throw error;
            return normalizeTodoRow(data as RawTodoRow);
        },
        onMutate: async ({ id, patch }) => {
            markLocalTodoWrite(id);
            await queryClient.cancelQueries({ queryKey: TODOS_KEY });
            const previous = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            if (previous) {
                const nowIso = new Date().toISOString();
                const next: AdminTodosResult = {
                    ...previous,
                    rows: previous.rows.map(row =>
                        row.id === id ? applyTodoPatchLocally(row, patch, user?.id ?? null, nowIso) : row,
                    ),
                };
                queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, next);
                syncBadgeCountsFromTodos(queryClient, next);
            }
            return { previous };
        },
        onError: (_err, _vars, context) => {
            if (context?.previous) {
                queryClient.setQueryData(TODOS_KEY, context.previous);
                syncBadgeCountsFromTodos(queryClient, context.previous);
            }
        },
        onSuccess: updated => {
            const next = queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, prev =>
                prev ? { ...prev, rows: prev.rows.map(r => (r.id === updated.id ? updated : r)) } : { available: true, rows: [updated] },
            );
            syncBadgeCountsFromTodos(queryClient, next);
        },
    });
}

/** Single-request batched update for bulk To-Do actions (replaces N per-row UPDATE requests). */
export function useBulkUpdateTodos() {
    const queryClient = useQueryClient();
    const user = useOptionalAuth()?.user ?? null;

    return useMutation({
        mutationFn: async ({ ids, patch }: { ids: string[]; patch: UpdateTodoInput['patch'] }): Promise<AdminTodo[]> => {
            if (ids.length === 0) return [];
            const payload = buildTodoUpdatePayload(patch, user?.id ?? null);
            const { data, error } = await supabase
                .from('admin_todos')
                .update(payload)
                .in('id', ids)
                .select(TODO_SELECT);
            if (error) throw error;
            return ((data ?? []) as RawTodoRow[]).map(normalizeTodoRow);
        },
        onMutate: async ({ ids, patch }) => {
            ids.forEach(markLocalTodoWrite);
            await queryClient.cancelQueries({ queryKey: TODOS_KEY });
            const previous = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            if (previous) {
                const idSet = new Set(ids);
                const nowIso = new Date().toISOString();
                const next: AdminTodosResult = {
                    ...previous,
                    rows: previous.rows.map(row =>
                        idSet.has(row.id) ? applyTodoPatchLocally(row, patch, user?.id ?? null, nowIso) : row,
                    ),
                };
                queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, next);
                syncBadgeCountsFromTodos(queryClient, next);
            }
            return { previous };
        },
        onError: (_err, _vars, context) => {
            if (context?.previous) {
                queryClient.setQueryData(TODOS_KEY, context.previous);
                syncBadgeCountsFromTodos(queryClient, context.previous);
            }
        },
        onSuccess: updatedRows => {
            if (updatedRows.length === 0) return;
            const byId = new Map(updatedRows.map(r => [r.id, r]));
            const next = queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, prev =>
                prev ? { ...prev, rows: prev.rows.map(r => byId.get(r.id) ?? r) } : { available: true, rows: updatedRows },
            );
            syncBadgeCountsFromTodos(queryClient, next);
        },
    });
}

export function useDeleteTodo() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (id: string) => {
            const { error } = await supabase.from('admin_todos').delete().eq('id', id);
            if (error) throw error;
            return id;
        },
        onMutate: async id => {
            await queryClient.cancelQueries({ queryKey: TODOS_KEY });
            const previous = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            if (previous) {
                const next: AdminTodosResult = {
                    ...previous,
                    rows: previous.rows.filter(r => r.id !== id),
                };
                queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, next);
                syncBadgeCountsFromTodos(queryClient, next);
            }
            return { previous };
        },
        onError: (_err, _id, context) => {
            if (context?.previous) {
                queryClient.setQueryData(TODOS_KEY, context.previous);
                syncBadgeCountsFromTodos(queryClient, context.previous);
            }
        },
    });
}

export function useClearCompletedTodos() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (ids: string[]) => {
            if (ids.length === 0) return 0;
            const { error } = await supabase.from('admin_todos').delete().in('id', ids);
            if (error) throw error;
            return ids.length;
        },
        onMutate: async ids => {
            await queryClient.cancelQueries({ queryKey: TODOS_KEY });
            const previous = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            if (previous) {
                const idSet = new Set(ids);
                const next: AdminTodosResult = {
                    ...previous,
                    rows: previous.rows.filter(r => !idSet.has(r.id)),
                };
                queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, next);
                syncBadgeCountsFromTodos(queryClient, next);
            }
            return { previous };
        },
        onError: (_err, _ids, context) => {
            if (context?.previous) {
                queryClient.setQueryData(TODOS_KEY, context.previous);
                syncBadgeCountsFromTodos(queryClient, context.previous);
            }
        },
    });
}

export function useTodoComments(todoId: string | null | undefined) {
    return useQuery<AdminTodoComment[]>({
        queryKey: todoId ? todoCommentsKey(todoId) : [TODO_COMMENTS_PREFIX, 'none'],
        enabled: Boolean(todoId),
        queryFn: async () => {
            if (!todoId) return [];
            const { data, error } = await supabase
                .from('admin_todo_comments')
                .select('id, todo_id, body, created_by, created_at')
                .eq('todo_id', todoId)
                .order('created_at', { ascending: true });
            if (error) {
                if (isMissingRelation(error)) return [];
                throw error;
            }
            return (data ?? []) as AdminTodoComment[];
        },
    });
}

export function useAddTodoComment() {
    const queryClient = useQueryClient();
    const user = useOptionalAuth()?.user ?? null;

    return useMutation({
        mutationFn: async ({ todoId, body }: { todoId: string; body: string }): Promise<AdminTodoComment> => {
            const { data, error } = await supabase
                .from('admin_todo_comments')
                .insert({
                    todo_id: todoId,
                    body: body.trim(),
                    created_by: user?.id ?? null,
                })
                .select('id, todo_id, body, created_by, created_at')
                .single();
            if (error) throw error;
            return data as AdminTodoComment;
        },
        onMutate: async ({ todoId, body }) => {
            const key = todoCommentsKey(todoId);
            await queryClient.cancelQueries({ queryKey: key });
            const previousComments = queryClient.getQueryData<AdminTodoComment[]>(key);
            const previousTodos = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            const tempId = `optimistic-comment-${Date.now()}`;
            const optimistic: AdminTodoComment = {
                id: tempId,
                todo_id: todoId,
                body: body.trim(),
                created_by: user?.id ?? null,
                created_at: new Date().toISOString(),
            };
            queryClient.setQueryData<AdminTodoComment[]>(key, prev => [...(prev ?? []), optimistic]);
            queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, prev =>
                prev
                    ? { ...prev, rows: prev.rows.map(r => (r.id === todoId ? { ...r, comment_count: r.comment_count + 1 } : r)) }
                    : prev,
            );
            return { previousComments, previousTodos, tempId, key };
        },
        onError: (_err, _vars, context) => {
            if (context) {
                if (context.previousComments !== undefined) queryClient.setQueryData(context.key, context.previousComments);
                if (context.previousTodos !== undefined) queryClient.setQueryData(TODOS_KEY, context.previousTodos);
            }
        },
        onSuccess: (comment, { todoId }, context) => {
            queryClient.setQueryData<AdminTodoComment[]>(todoCommentsKey(todoId), prev => {
                const base = (prev ?? []).filter(c => c.id !== context?.tempId && c.id !== comment.id);
                return [...base, comment];
            });
        },
    });
}

export function useDeleteTodoComment() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ id, todoId }: { id: string; todoId: string }) => {
            const { error } = await supabase.from('admin_todo_comments').delete().eq('id', id);
            if (error) throw error;
            return { id, todoId };
        },
        onMutate: async ({ id, todoId }) => {
            const key = todoCommentsKey(todoId);
            await queryClient.cancelQueries({ queryKey: key });
            const previousComments = queryClient.getQueryData<AdminTodoComment[]>(key);
            const previousTodos = queryClient.getQueryData<AdminTodosResult>(TODOS_KEY);
            queryClient.setQueryData<AdminTodoComment[]>(key, prev => (prev ?? []).filter(c => c.id !== id));
            queryClient.setQueryData<AdminTodosResult>(TODOS_KEY, prev =>
                prev
                    ? { ...prev, rows: prev.rows.map(r => (r.id === todoId ? { ...r, comment_count: Math.max(0, r.comment_count - 1) } : r)) }
                    : prev,
            );
            return { previousComments, previousTodos, key };
        },
        onError: (_err, _vars, context) => {
            if (context) {
                if (context.previousComments !== undefined) queryClient.setQueryData(context.key, context.previousComments);
                if (context.previousTodos !== undefined) queryClient.setQueryData(TODOS_KEY, context.previousTodos);
            }
        },
    });
}

export function useUpdateTodoComment() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ id, body }: { id: string; todoId: string; body: string }): Promise<AdminTodoComment> => {
            const { data, error } = await supabase
                .from('admin_todo_comments')
                .update({ body: body.trim() })
                .eq('id', id)
                .select('id, todo_id, body, created_by, created_at')
                .single();
            if (error) throw error;
            return data as AdminTodoComment;
        },
        onSuccess: (updated, { todoId }) => {
            queryClient.setQueryData<AdminTodoComment[]>(todoCommentsKey(todoId), prev =>
                (prev ?? []).map(c => (c.id === updated.id ? updated : c)),
            );
            queryClient.invalidateQueries({ queryKey: todoCommentsKey(todoId) });
        },
    });
}

interface RealtimeTodoPayloadRow {
    id?: string;
    title?: string | null;
    assignee_id?: string | null;
    created_by?: string | null;
}

interface RealtimeTodoCommentPayloadRow {
    id?: string;
    todo_id?: string | null;
    body?: string | null;
    created_by?: string | null;
}

/**
 * Listens via the shared root `global_sync` Realtime channel (falling back to a
 * dedicated channel only when mounted standalone in isolation) for tasks assigned
 * to the current admin by another admin and for new comments on tasks the current
 * admin owns or is assigned to.
 *
 * Mount once at the admin App shell level (`useTodoRealtimeNotifier(isAdmin)`).
 */
export function useTodoRealtimeNotifier(
    enabled: boolean,
    onOpenTodo?: (todoId: string) => void,
) {
    const user = useOptionalAuth()?.user ?? null;
    const queryClient = useQueryClient();
    const globalActive = useSyncExternalStore(subscribeGlobalRealtimeOwner, isGlobalRealtimeActive);
    const notifiedKeysRef = useRef<Set<string>>(new Set());
    const onOpenTodoRef = useRef(onOpenTodo);

    useEffect(() => {
        onOpenTodoRef.current = onOpenTodo;
    }, [onOpenTodo]);

    useEffect(() => {
        const userId = user?.id;
        if (!enabled || !userId) return;

        const rememberKey = (key: string): boolean => {
            const set = notifiedKeysRef.current;
            if (set.has(key)) return false;
            set.add(key);
            if (set.size > 500) {
                const oldest = set.values().next().value;
                if (oldest) set.delete(oldest);
            }
            return true;
        };

        const openTodo = (todoId: string) => {
            if (onOpenTodoRef.current) {
                onOpenTodoRef.current(todoId);
                return;
            }
            const targetUrl = `/todos?todo=${encodeURIComponent(todoId)}`;
            window.history.pushState({}, '', targetUrl);
            window.dispatchEvent(new PopStateEvent('popstate'));
        };

        const lookupAdminName = (adminId: string | null | undefined): string => {
            if (!adminId) return 'An admin';
            const profiles = queryClient.getQueryData<AdminProfile[]>(ADMIN_PROFILES_KEY) ?? [];
            const match = profiles.find(p => p.id === adminId);
            return match ? adminDisplayName(match) : 'An admin';
        };

        const notifyAssigned = (todoId: string, rawTitle: string | null | undefined, actorId?: string | null) => {
            if (!rememberKey(`assign:${todoId}`)) return;
            const title = (rawTitle ?? '').trim() || 'Untitled task';
            const actor = actorId ? lookupAdminName(actorId) : null;
            const message = actor ? `${actor} assigned you "${title}"` : `Task assigned to you: "${title}"`;
            pushNotificationEvent({
                id: `todo-assign-${todoId}`,
                kind: 'todo_assigned',
                title: 'To-Do Assigned to You',
                body: actor ? `${actor}: ${title}` : title,
                navTab: 'todos',
                navState: { todoId },
            });
            toast.info(message, {
                action: {
                    label: 'Open',
                    kind: 'navigate',
                    onClick: () => openTodo(todoId),
                },
            });
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                const notif = showNotification('To-Do Assigned to You', {
                    body: actor ? `${actor}: ${title}` : title,
                    icon: '/icon-192.png',
                    tag: `todo-assign-${todoId}`,
                });
                if (notif) {
                    notif.onclick = () => {
                        window.focus();
                        openTodo(todoId);
                    };
                }
            }
        };

        const handleTodoInsert = (row: RealtimeTodoPayloadRow | undefined) => {
            if (!row?.id || row.assignee_id !== userId) return;
            if (row.created_by === userId || isRecentLocalTodoWrite(row.id)) return;
            notifyAssigned(row.id, row.title, row.created_by);
        };

        const handleTodoUpdate = (
            row: RealtimeTodoPayloadRow | undefined,
            oldRow: Partial<RealtimeTodoPayloadRow> | undefined,
        ) => {
            if (!row?.id) return;
            if (row.assignee_id !== userId) {
                notifiedKeysRef.current.delete(`assign:${row.id}`);
                return;
            }
            if (isRecentLocalTodoWrite(row.id)) return;
            const cached = queryClient
                .getQueryData<AdminTodosResult>(TODOS_KEY)
                ?.rows.find(t => t.id === row.id);
            if (cached && cached.assignee_id === userId) return;
            if (!cached && (oldRow?.assignee_id === userId || row.created_by === userId)) return;
            notifyAssigned(row.id, row.title);
        };

        const handleCommentInsert = (comment: RealtimeTodoCommentPayloadRow | undefined) => {
            if (!comment?.id || !comment?.todo_id) return;
            if (comment.created_by === userId) return;
            const cached = queryClient
                .getQueryData<AdminTodosResult>(TODOS_KEY)
                ?.rows.find(t => t.id === comment.todo_id);
            if (!cached || (cached.assignee_id !== userId && cached.created_by !== userId)) return;
            if (!rememberKey(`comment:${comment.id}`)) return;
            const actor = lookupAdminName(comment.created_by);
            const title = cached.title.trim() || 'a task';
            const preview = (comment.body ?? '').trim().slice(0, 80);
            pushNotificationEvent({
                id: `todo-comment-${comment.id}`,
                kind: 'todo_comment',
                title: `Comment on "${title}"`,
                body: preview ? `${actor}: ${preview}` : `${actor} left a comment`,
                navTab: 'todos',
                navState: { todoId: cached.id },
            });
            toast.info(`${actor} commented on "${title}"`, {
                action: {
                    label: 'Open',
                    kind: 'navigate',
                    onClick: () => openTodo(cached.id),
                },
            });
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                const notif = showNotification(`New comment on "${title}"`, {
                    body: preview ? `${actor}: ${preview}` : `${actor} left a comment`,
                    icon: '/icon-192.png',
                    tag: `todo-comment-${comment.id}`,
                });
                if (notif) {
                    notif.onclick = () => {
                        window.focus();
                        openTodo(cached.id);
                    };
                }
            }
        };

        if (globalActive) {
            const unsubTodos = subscribeGlobalRealtimeTable('admin_todos', payload => {
                const ev = (payload.eventType ?? '').toUpperCase();
                if (ev === 'INSERT') {
                    handleTodoInsert(payload.new as RealtimeTodoPayloadRow | undefined);
                } else if (ev === 'UPDATE') {
                    handleTodoUpdate(
                        payload.new as RealtimeTodoPayloadRow | undefined,
                        payload.old as Partial<RealtimeTodoPayloadRow> | undefined,
                    );
                }
            });
            const unsubComments = subscribeGlobalRealtimeTable('admin_todo_comments', payload => {
                const ev = (payload.eventType ?? '').toUpperCase();
                if (ev === 'INSERT') {
                    handleCommentInsert(payload.new as RealtimeTodoCommentPayloadRow | undefined);
                }
            });
            return () => {
                unsubTodos();
                unsubComments();
            };
        }

        return subscribeWithRetry(
            () =>
                supabase
                    .channel('todo_realtime_notifier')
                    .on<RealtimeTodoPayloadRow>(
                        'postgres_changes',
                        { event: 'INSERT', schema: 'public', table: 'admin_todos' },
                        payload => handleTodoInsert(payload.new),
                    )
                    .on<RealtimeTodoPayloadRow>(
                        'postgres_changes',
                        { event: 'UPDATE', schema: 'public', table: 'admin_todos' },
                        payload => handleTodoUpdate(payload.new, payload.old as Partial<RealtimeTodoPayloadRow> | undefined),
                    )
                    .on<RealtimeTodoCommentPayloadRow>(
                        'postgres_changes',
                        { event: 'INSERT', schema: 'public', table: 'admin_todo_comments' },
                        payload => handleCommentInsert(payload.new),
                    ),
            'todo_realtime_notifier',
        );
    }, [enabled, user?.id, queryClient, globalActive]);
}

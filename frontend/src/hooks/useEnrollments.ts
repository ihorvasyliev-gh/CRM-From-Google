import { useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { ENROLLMENT_SELECT, fetchAllPages } from '../lib/queries';
import type { EnrollmentWithRelations } from '../lib/documentUtils';
import { fullName, type EnrollmentStatus } from '../lib/types';
import type { ShowToast } from '../lib/toast';
import { todayISO } from '../lib/dateUtils';
import { changeEnrollmentStatus, linkedRows, statusUpdate } from '../lib/enrollmentStatus';
import { registerBoardUndo, undoStatusChange, UNDO_TOAST_MS } from '../lib/statusUndo';
import { STATUS_CONFIG } from '../lib/statusConfig';
import type { CourseSession } from '../lib/courseSessions';
import {
    ENROLLMENTS_KEY, cancelListReload, isPartialList, markListPartial, noteFullLoad,
    restoreCachedRows, subscribePartialList, withHistory,
} from '../lib/enrollmentCache';

export type EnrollmentRow = EnrollmentWithRelations;

/** A status change, taken from the rows loaded when it was asked for. */
interface StatusChange {
    all: EnrollmentRow[];
    row: EnrollmentRow;
    status: EnrollmentStatus;
    dates: { confirmedDate?: string; invitedDate?: string; sessions?: ReadonlyMap<string, CourseSession> };
}

interface UseEnrollmentsProps {
    showToast: ShowToast;
    openInviteModal: (ids: string[], bulk: boolean) => void;
    openConfirmModal: (id: string, defaultDate: string, courseId: string) => void;
    /** Course date schedules so completing a multi-day course computes its final day */
    sessions?: ReadonlyMap<string, CourseSession>;
}


/**
 * What the board says after one card moved: "Anna Murphy → Completed", plus what else the move
 * did to the same person's other requests for the course.
 */
export function statusChangeMessage(name: string, status: EnrollmentStatus, alsoUpdated: number, removed: number): string {
    const plural = (n: number) => (n === 1 ? 'their other request' : `their ${n} other requests`);
    const moved = `${name} → ${STATUS_CONFIG[status]?.label ?? status}`;
    if (removed > 0) return `${moved}. Removed ${plural(removed)} for this course`;
    if (alsoUpdated > 0) return `${moved}, with ${plural(alsoUpdated)} for this course`;
    return moved;
}

/** The statuses the board and dashboard work with; completed, withdrawn and rejected are history. */
const CURRENT_STATUSES = '(requested,invited,confirmed)';
/** History changed within this many days comes with the current enrollments (recent activity). */
const RECENT_HISTORY_DAYS = 30;

type EnrollmentQuery = ReturnType<ReturnType<typeof supabase.from>['select']>;

/**
 * Enrollments newest first; id breaks ties (rows imported together share created_at). `part`
 * narrows them: the current ones (and history changed since `since`), or the rest.
 */
function readEnrollments(part?: { current: boolean; since: string }): Promise<EnrollmentRow[]> {
    const narrow = (query: EnrollmentQuery) => !part ? query
        : part.current ? query.or(`status.in.${CURRENT_STATUSES},updated_at.gte.${part.since}`)
            : query.not('status', 'in', CURRENT_STATUSES).or(`updated_at.lt.${part.since},updated_at.is.null`);
    return fetchAllPages((from, to) => narrow(supabase.from('enrollments').select(ENROLLMENT_SELECT))
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ) as Promise<EnrollmentRow[]>;
}

/** Every enrollment, newest first. */
export function readAllEnrollments(): Promise<EnrollmentRow[]> {
    return readEnrollments();
}

/** How many enrollments the database holds; null when it can't say. */
async function countEnrollments(): Promise<number | null> {
    try {
        const { count, error } = await supabase.from('enrollments').select('id', { count: 'exact', head: true });
        return error || typeof count !== 'number' ? null : count;
    } catch {
        return null;
    }
}

/** The list read has fewer enrollments than the database counts. */
export class IncompleteEnrollmentListError extends Error {
    constructor(readonly loaded: number, readonly total: number) {
        super(`Loaded ${loaded} of ${total} enrollments`);
        this.name = 'IncompleteEnrollmentListError';
    }
}

/**
 * The query function of the cached ['enrollments'] list. The first load comes in two parts: the
 * current enrollments (about a sixth of them) are shown as soon as they arrive, so the board and
 * dashboard don't wait for years of completed courses, which follow.
 */
export async function fetchAllEnrollments(context?: { client?: QueryClient }): Promise<EnrollmentRow[]> {
    const client = context?.client;
    // Counted alongside the read: a page can come back short or empty without an error (one sent
    // while the sign-in was being renewed reads no rows), which once left the dashboard showing
    // 838 requests out of 1400+ and a course date with half its confirmed people
    const counted = countEnrollments();
    let rows: EnrollmentRow[];
    if (client && !client.getQueryData(ENROLLMENTS_KEY)) {
        const since = new Date(Date.now() - RECENT_HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
        // Both parts are requested at once; the smaller one arrives first
        const historyRead = readEnrollments({ current: false, since });
        historyRead.catch(() => { /* thrown where it is awaited below */ });
        const current = await readEnrollments({ current: true, since });
        // Shown while the rest loads (the query stays "fetching")
        client.setQueryData(ENROLLMENTS_KEY, current);
        markListPartial(client);
        const history = await historyRead;
        // The current rows as cached now: changes made to them meanwhile are kept
        rows = withHistory(client.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY) ?? current, history);
    } else {
        rows = await readEnrollments();
    }
    const total = await counted;
    if (total !== null && rows.length < total) {
        // Read once more, whole; still short, it fails (and is retried) rather than show too few:
        // the list already cached stays, and on a first load the dashboard keeps the database's counts
        console.warn(`[enrollments] Loaded ${rows.length} of ${total} enrollments, reading them again`);
        const [again, recount] = await Promise.all([readEnrollments(), countEnrollments()]);
        if (recount !== null && again.length < recount) throw new IncompleteEnrollmentListError(again.length, recount);
        rows = again;
    }
    // Later catch-ups (after a dropped realtime channel) read only what changed after this load
    noteFullLoad(rows);
    return rows;
}

/**
 * The cached list of every enrollment. `complete` is false while only its first part (the current
 * enrollments) has arrived: what needs every enrollment waits for it.
 */
export function useEnrollmentList() {
    const query = useQuery({ queryKey: ENROLLMENTS_KEY, queryFn: fetchAllEnrollments });
    const partial = useSyncExternalStore(subscribePartialList, isPartialList);
    return { ...query, complete: query.data !== undefined && !partial };
}

export function useEnrollments({ showToast, openInviteModal, openConfirmModal, sessions }: UseEnrollmentsProps) {
    const queryClient = useQueryClient();

    // Ref to access current enrollments without re-creating callbacks
    const enrollmentsRef = useRef<EnrollmentRow[]>([]);

    const { data: enrollments = [], refetch: fetchEnrollments, complete } = useEnrollmentList();

    // Keep ref in sync
    useEffect(() => {
        enrollmentsRef.current = enrollments;
    }, [enrollments]);

    // Provide a backward-compatible setEnrollments for other hooks that might still depend on it
    const setEnrollments = useCallback(
        (updater: React.SetStateAction<EnrollmentRow[]>) => {
            queryClient.setQueryData<EnrollmentRow[]>(['enrollments'], (old = []) => {
                return typeof updater === 'function' ? updater(old) : updater;
            });
        },
        [queryClient]
    );

    // Realtime subscription is handled globally by useGlobalRealtimeSync in App.tsx

    // ─── Status Update Mutation ──────────────────────────────────
    const { mutate: mutateStatus } = useMutation({
        mutationFn: ({ all, row, status, dates }: StatusChange) => changeEnrollmentStatus(all, [row], status, dates),
        onMutate: async ({ all, row, status, dates }) => {
            // Cancel without awaiting to avoid blocking the UI thread
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            // Show the change straight away; the saved values replace it once the database answers
            const fields = statusUpdate(row, status, dates);
            const { alsoUpdate, remove } = linkedRows(all, [row], status);
            const updated = new Set([row.id, ...alsoUpdate.map(e => e.id)]);
            const removed = new Set(remove.map(e => e.id));
            setEnrollments(prev => prev
                .filter(e => !removed.has(e.id))
                .map(e => updated.has(e.id) ? { ...e, ...fields } : e)
            );
            return { previousEnrollments, changedIds: [...updated, ...removed] };
        },
        onSuccess: ({ updated, removed, removeFailed, undo }, { row, status }) => {
            const saved = new Map(updated.map(snap => [snap.id, snap]));
            const removedIds = new Set(removed.map(e => e.id));
            setEnrollments(prev => prev
                .filter(e => !removedIds.has(e.id))
                .map(e => saved.has(e.id) ? { ...e, ...saved.get(e.id)! } : e)
            );
            if (removeFailed) {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
                showToast('Completed, but the other request(s) for this course could not be removed', 'error');
                return;
            }
            // Every move can be taken back for a few seconds, whatever the column (button or Ctrl/Cmd+Z)
            const runUndo = () => { void undoStatusChange({ queryClient, setEnrollments, undo, removedRows: removed, showToast }); };
            registerBoardUndo(runUndo, UNDO_TOAST_MS);
            showToast(statusChangeMessage(fullName(row.students) || 'Student', status, updated.length - 1, removed.length), 'success', {
                action: { label: 'Undo', kind: 'undo', onClick: runUndo },
                duration: UNDO_TOAST_MS,
            });
        },
        onError: (err, _variables, context) => {
            console.error('Status update failed:', err);
            if (context?.previousEnrollments) {
                restoreCachedRows(queryClient, context.previousEnrollments, context.changedIds);
            } else {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            }
            showToast('Error updating status', 'error');
        }
    });

    const updateStatus = useCallback(async (id: string, newStatus: EnrollmentStatus, confirmedDate?: string, invitedDate?: string) => {
        const all = enrollmentsRef.current;
        const current = all.find(e => e.id === id);
        if (newStatus === 'invited' && !invitedDate) {
            openInviteModal([id], false);
            return;
        }
        if (newStatus === 'confirmed' && !confirmedDate) {
            const defaultDate = current?.invited_date || todayISO();
            if (current) openConfirmModal(id, defaultDate, current.course_id);
            return;
        }
        if (!current) return;
        mutateStatus({ all, row: current, status: newStatus, dates: { confirmedDate, invitedDate, sessions } });
    }, [openInviteModal, openConfirmModal, mutateStatus, sessions]);

    // ─── Toggle Priority Mutation ────────────────────────────────
    const { mutate: mutatePriority } = useMutation({
        mutationFn: async ({ id, currentPriority }: { id: string, currentPriority: boolean }) => {
            const newPriority = !currentPriority;
            const { error } = await supabase.from('enrollments').update({ is_priority: newPriority }).eq('id', id);
            if (error) throw error;
            return { id, newPriority };
        },
        onMutate: async ({ id, currentPriority }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            setEnrollments(prev => prev.map(e => e.id === id ? { ...e, is_priority: !currentPriority } : e));
            return { previousEnrollments };
        },
        onError: (_err, variables, context) => {
            if (context?.previousEnrollments) restoreCachedRows(queryClient, context.previousEnrollments, [variables.id]);
            showToast('Failed to update priority', 'error');
        }
    });

    const togglePriority = useCallback((id: string, currentPriority: boolean) => {
        mutatePriority({ id, currentPriority });
    }, [mutatePriority]);

    // ─── Update Note Mutation ────────────────────────────────────
    const { mutateAsync: saveNote } = useMutation({
        mutationFn: async ({ id, noteText }: { id: string, noteText: string }) => {
            const { error } = await supabase.from('enrollments').update({ notes: noteText }).eq('id', id);
            if (error) throw error;
            return { id, noteText };
        },
        onMutate: async ({ id, noteText }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            setEnrollments(prev => prev.map(e => e.id === id ? { ...e, notes: noteText } : e));
            return { previousEnrollments };
        },
        onSuccess: () => showToast('Note updated', 'success'),
        onError: (_err, variables, context) => {
            if (context?.previousEnrollments) restoreCachedRows(queryClient, context.previousEnrollments, [variables.id]);
            showToast('Failed to update note', 'error');
        }
    });

    /** Resolves to whether the note was saved (a failure is already reported by a toast). */
    const updateNote = useCallback(async (id: string, noteText: string): Promise<boolean> => {
        try {
            await saveNote({ id, noteText });
            return true;
        } catch {
            return false;
        }
    }, [saveNote]);

    // ─── Update Completed Date Mutation ──────────────────────────
    const { mutateAsync: saveCompletedDate } = useMutation({
        mutationFn: async ({ id, completedDate }: { id: string; completedDate: string }) => {
            const { error } = await supabase.from('enrollments').update({ completed_date: completedDate }).eq('id', id);
            if (error) throw error;
            return { id, completedDate };
        },
        onMutate: async ({ id, completedDate }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            setEnrollments(prev => prev.map(e => e.id === id ? { ...e, completed_date: completedDate } : e));
            return { previousEnrollments };
        },
        onSuccess: () => showToast('Completion date updated', 'success'),
        onError: (_err, variables, context) => {
            if (context?.previousEnrollments) restoreCachedRows(queryClient, context.previousEnrollments, [variables.id]);
            showToast('Failed to update completion date', 'error');
        }
    });

    const updateCompletedDate = useCallback(async (id: string, completedDate: string): Promise<boolean> => {
        try {
            await saveCompletedDate({ id, completedDate });
            return true;
        } catch {
            return false;
        }
    }, [saveCompletedDate]);

    // ─── Update Language / Variant Mutation (preserves created_at) ──
    const { mutateAsync: saveVariant } = useMutation({
        mutationFn: async ({ id, courseVariant }: { id: string; courseVariant: string | null }) => {
            const { error } = await supabase.from('enrollments').update({ course_variant: courseVariant }).eq('id', id);
            if (error) throw error;
            return { id, courseVariant };
        },
        onMutate: async ({ id, courseVariant }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            setEnrollments(prev => prev.map(e => e.id === id ? { ...e, course_variant: courseVariant } : e));
            return { previousEnrollments };
        },
        onSuccess: () => showToast('Language updated (queue position preserved)', 'success'),
        onError: (err: unknown, variables, context) => {
            if (context?.previousEnrollments) restoreCachedRows(queryClient, context.previousEnrollments, [variables.id]);
            const code = (err as { code?: string; message?: string })?.code;
            const msg = (err as { message?: string })?.message || '';
            if (code === '23505' || /duplicate|already/i.test(msg)) {
                showToast('Student already has an active enrollment in that language for this course', 'error');
            } else {
                showToast('Failed to update language', 'error');
            }
        }
    });

    const updateVariant = useCallback(async (id: string, courseVariant: string | null): Promise<boolean> => {
        try {
            await saveVariant({ id, courseVariant });
            return true;
        } catch {
            return false;
        }
    }, [saveVariant]);

    // ─── Delete Enrollment Mutation ──────────────────────────────
    const { mutateAsync: removeEnrollment } = useMutation({
        mutationFn: async (id: string) => {
            const { error } = await supabase.from('enrollments').delete().eq('id', id);
            if (error) throw error;
            return id;
        },
        onMutate: async (id) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            setEnrollments(prev => prev.filter(e => e.id !== id));
            return { previousEnrollments };
        },
        onSuccess: () => showToast('Enrollment deleted', 'success'),
        onError: (_err, id, context) => {
            if (context?.previousEnrollments) restoreCachedRows(queryClient, context.previousEnrollments, [id]);
            showToast('Failed to delete enrollment', 'error');
        }
    });

    /** Resolves to whether the enrollment was deleted (a failure is already reported by a toast). */
    const deleteEnrollment = useCallback(async (id: string): Promise<boolean> => {
        try {
            await removeEnrollment(id);
            return true;
        } catch {
            return false;
        }
    }, [removeEnrollment]);

    return {
        enrollments,
        /** False while older history (completed, withdrawn, rejected) is still loading */
        complete,
        setEnrollments, // For other hooks to do optimistic updates easily
        fetchEnrollments,
        updateStatus,
        togglePriority,
        updateNote,
        updateCompletedDate,
        updateVariant,
        deleteEnrollment,
    };
}

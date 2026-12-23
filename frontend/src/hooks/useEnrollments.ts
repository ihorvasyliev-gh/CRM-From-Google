import { useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { ENROLLMENT_SELECT, FETCH_ALL_PAGE_SIZE, FETCH_ALL_PARALLEL_PAGES, fetchAllPagesWithCount, type FetchAllPagesOptions } from '../lib/queries';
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
/** Phase 2 history loads in controlled chunks of 2 parallel pages to avoid saturating the browser/DB. */
const HISTORY_PARALLEL_PAGES = 2;

/**
 * How many enrollments the last load found on this device: `total`, and `current` of them in the
 * first phase. Numbers only. With them the next load asks for all its pages at once.
 */
interface KnownCounts { total: number; current: number }
const KNOWN_COUNTS_KEY = 'crm_enrollment_counts';

function readKnownCounts(): KnownCounts | null {
    try {
        const known = JSON.parse(localStorage.getItem(KNOWN_COUNTS_KEY) ?? 'null') as Partial<KnownCounts> | null;
        return typeof known?.total === 'number' && typeof known.current === 'number' ? { total: known.total, current: known.current } : null;
    } catch {
        return null; // storage unavailable: the first page tells
    }
}

function rememberCounts(rows: EnrollmentRow[], since: string) {
    const current = rows.filter(e => CURRENT_STATUSES.includes(e.status) || (e.updated_at ?? '') >= since).length;
    try {
        localStorage.setItem(KNOWN_COUNTS_KEY, JSON.stringify({ total: rows.length, current } satisfies KnownCounts));
    } catch {
        // storage unavailable: the next load goes page by page
    }
}

type EnrollmentQuery = ReturnType<ReturnType<typeof supabase.from>['select']>;

/**
 * Enrollments newest first; id breaks ties (rows imported together share created_at). `part`
 * narrows them: the current ones (and history changed since `since`), or the rest.
 * Requests `{ count: 'exact' }` on page 0 so pagination sends zero empty tail pages and each
 * partition can verify completeness without a separate HEAD count race.
 */
function readEnrollmentsWithCount(
    part?: { current: boolean; since: string },
    options?: FetchAllPagesOptions,
): Promise<{ rows: EnrollmentRow[]; count: number | null }> {
    const narrow = (query: EnrollmentQuery) => !part ? query
        : part.current ? query.or(`status.in.${CURRENT_STATUSES},updated_at.gte.${part.since}`)
            : query.not('status', 'in', CURRENT_STATUSES).or(`updated_at.lt.${part.since},updated_at.is.null`);
    return fetchAllPagesWithCount<EnrollmentRow>((from, to) =>
        narrow(supabase.from('enrollments').select(ENROLLMENT_SELECT, from === 0 ? { count: 'exact' } : undefined))
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to) as PromiseLike<{ data: EnrollmentRow[] | null; error: unknown; count?: number | null }>,
        options,
    );
}

async function readEnrollments(part?: { current: boolean; since: string }): Promise<EnrollmentRow[]> {
    const { rows } = await readEnrollmentsWithCount(part);
    return rows;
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

/** Yield briefly after publishing Phase 1 so React commits and paints before Phase 2 starts. */
function yieldBeforeHistory(): Promise<void> {
    if (typeof window === 'undefined' || import.meta.env.MODE === 'test') return Promise.resolve();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();
    if (typeof window.requestIdleCallback === 'function') {
        return new Promise(resolve => {
            window.requestIdleCallback(() => resolve(), { timeout: 50 });
        });
    }
    return new Promise(resolve => { window.setTimeout(resolve, 16); });
}

/** The list read has fewer enrollments than the database counts. */
export class IncompleteEnrollmentListError extends Error {
    constructor(readonly loaded: number, readonly total: number) {
        super(`Loaded ${loaded} of ${total} enrollments`);
        this.name = 'IncompleteEnrollmentListError';
    }
}

/**
 * Reads one partition and verifies it against its own page-0 exact count.
 * Retries the partition once if a page came back truncated (e.g. during a JWT renewal);
 * throws `IncompleteEnrollmentListError` if still short.
 */
async function readPartitionChecked(
    part: { current: boolean; since: string },
    options?: FetchAllPagesOptions,
): Promise<{ rows: EnrollmentRow[]; count: number | null }> {
    const first = await readEnrollmentsWithCount(part, options);
    if (first.count === null || first.rows.length >= first.count) return first;
    console.warn(`[enrollments] Loaded ${first.rows.length} of ${first.count} ${part.current ? 'current' : 'history'} enrollments, reading partition again`);
    const retry = await readEnrollmentsWithCount(part, options);
    if (retry.count !== null && retry.rows.length < retry.count) {
        throw new IncompleteEnrollmentListError(retry.rows.length, retry.count);
    }
    return retry;
}

/**
 * The query function of the cached ['enrollments'] list. The first load runs in two non-competing
 * phases: Phase 1 loads current enrollments + last 30 days of activity with zero competition and
 * publishes them immediately so Dashboard and Board paint with 100% accurate active queues;
 * Phase 2 starts after Phase 1 commits and loads older history in controlled chunks (2 parallel pages).
 * A list known to fit in one round of parallel pages is read whole instead: one round trip, one render.
 */
export async function fetchAllEnrollments(context?: { client?: QueryClient }): Promise<EnrollmentRow[]> {
    const client = context?.client;
    let rows: EnrollmentRow[];
    let verifiedByCount = false;
    const since = new Date(Date.now() - RECENT_HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
    const known = readKnownCounts();
    const oneRound = known !== null && known.total <= FETCH_ALL_PAGE_SIZE * FETCH_ALL_PARALLEL_PAGES;

    if (client && !client.getQueryData(ENROLLMENTS_KEY) && !oneRound) {
        // Phase 1: current queues + recent 30d history without competing against older history
        const currentRes = await readPartitionChecked({ current: true, since }, { expectedCount: known?.current });
        // Shown while Phase 2 loads (the query stays "fetching")
        client.setQueryData(ENROLLMENTS_KEY, currentRes.rows);
        markListPartial(client);

        await yieldBeforeHistory();

        // Phase 2: older completed/withdrawn/rejected history in controlled chunks of 2 pages
        const historyRes = await readPartitionChecked(
            { current: false, since },
            { concurrency: HISTORY_PARALLEL_PAGES, expectedCount: known && known.total - known.current },
        );
        // The current rows as cached now: changes made to them meanwhile are kept
        rows = withHistory(client.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY) ?? currentRes.rows, historyRes.rows);
        verifiedByCount = currentRes.count !== null && historyRes.count !== null;
    } else {
        const fullRes = await readEnrollmentsWithCount(undefined, { expectedCount: known?.total });
        rows = fullRes.rows;
        if (fullRes.count !== null) {
            verifiedByCount = true;
            if (rows.length < fullRes.count) {
                console.warn(`[enrollments] Loaded ${rows.length} of ${fullRes.count} enrollments, reading them again`);
                const retry = await readEnrollmentsWithCount();
                if (retry.count !== null && retry.rows.length < retry.count) {
                    throw new IncompleteEnrollmentListError(retry.rows.length, retry.count);
                }
                rows = retry.rows;
            }
        }
    }

    // Fallback when page 0 didn't carry an inline count (e.g. minimal mocks or stripped Content-Range)
    if (!verifiedByCount) {
        const total = await countEnrollments();
        if (total !== null && rows.length < total) {
            // Read once more, whole; still short, it fails (and is retried) rather than show too few:
            // the list already cached stays, and on a first load the dashboard keeps the database's counts
            console.warn(`[enrollments] Loaded ${rows.length} of ${total} enrollments, reading them again`);
            const [again, recount] = await Promise.all([readEnrollments(), countEnrollments()]);
            if (recount !== null && again.length < recount) throw new IncompleteEnrollmentListError(again.length, recount);
            rows = again;
        }
    }

    // Later catch-ups (after a dropped realtime channel) read only what changed after this load
    noteFullLoad(rows);
    rememberCounts(rows, since);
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
                showToast('Completed, but their other requests for this course could not be removed', 'error');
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

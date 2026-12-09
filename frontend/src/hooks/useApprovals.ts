import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { getGlobalRealtimeStatus } from '../lib/realtimeBus';
import { PendingCompletionRequest } from '../lib/types';
import { refreshCachedEnrollments } from '../lib/enrollmentCache';

export const PENDING_COMPLETIONS_KEY = ['pending_completions'] as const;

export function usePendingApprovalsList(enabled: boolean = true) {
    return useQuery<PendingCompletionRequest[]>({
        queryKey: PENDING_COMPLETIONS_KEY,
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_pending_completions');
            if (error) {
                // If user is viewer or unauthorized, return empty array silently
                if (error.message?.includes('Unauthorized') || error.code === '42501') {
                    return [];
                }
                throw error;
            }
            return (data || []) as PendingCompletionRequest[];
        },
        enabled,
        // Requests are enrollment columns: global_sync Realtime pushes updates live;
        // only fall back to periodic polling when Realtime is not subscribed.
        refetchInterval: () => (getGlobalRealtimeStatus() === 'SUBSCRIBED' ? false : 5 * 60_000),
        refetchIntervalInBackground: false,
    });
}

export function usePendingApprovalsCount(enabled: boolean = true) {
    const query = usePendingApprovalsList(enabled);
    return {
        count: query.data?.length ?? 0,
        isLoading: query.isLoading,
        error: query.error,
        refetch: query.refetch,
    };
}

export function useRequestCompletion() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ enrollmentIds, completedDate }: { enrollmentIds: string[]; completedDate?: string }) => {
            const { data, error } = await supabase.rpc('request_course_completion', {
                p_enrollment_ids: enrollmentIds,
                p_completed_date: completedDate || null,
            });
            if (error) throw error;
            return data;
        },
        onSuccess: (_data, { enrollmentIds }) => {
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            queryClient.invalidateQueries({ queryKey: ['viewer_courses'] });
            queryClient.invalidateQueries({ queryKey: ['viewer_course_roster'] });
            queryClient.invalidateQueries({ queryKey: ['restricted_student_detail'] });
            void refreshCachedEnrollments(queryClient, enrollmentIds);
        },
    });
}

export function useApproveCompletion() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ enrollmentIds }: { enrollmentIds: string[] }) => {
            const { data, error } = await supabase.rpc('approve_course_completion', {
                p_enrollment_ids: enrollmentIds,
            });
            if (error) throw error;
            return data;
        },
        onMutate: async ({ enrollmentIds }) => {
            await queryClient.cancelQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            const previousPending = queryClient.getQueryData<PendingCompletionRequest[]>(PENDING_COMPLETIONS_KEY);
            const previousEnrollments = queryClient.getQueryData<Array<Record<string, unknown>>>(['enrollments']);
            const idSet = new Set(enrollmentIds);
            const pendingById = new Map((previousPending ?? []).map(p => [p.enrollment_id, p]));

            if (previousPending) {
                queryClient.setQueryData<PendingCompletionRequest[]>(
                    PENDING_COMPLETIONS_KEY,
                    previousPending.filter(p => !idSet.has(p.enrollment_id)),
                );
            }
            if (previousEnrollments) {
                const approvedPairs = new Set<string>();
                for (const req of previousPending ?? []) {
                    if (idSet.has(req.enrollment_id) && req.student_id && req.course_id) {
                        approvedPairs.add(`${req.student_id}|${req.course_id}`);
                    }
                }
                for (const row of previousEnrollments) {
                    const rowId = String(row.id ?? '');
                    if (idSet.has(rowId) && row.student_id && row.course_id) {
                        approvedPairs.add(`${String(row.student_id)}|${String(row.course_id)}`);
                    }
                }
                queryClient.setQueryData<Array<Record<string, unknown>>>(
                    ['enrollments'],
                    previousEnrollments
                        .filter(row => {
                            const rowId = String(row.id ?? '');
                            if (idSet.has(rowId) || row.status !== 'requested') return true;
                            const pair = `${String(row.student_id ?? '')}|${String(row.course_id ?? '')}`;
                            return !approvedPairs.has(pair);
                        })
                        .map(row => {
                            const rowId = String(row.id ?? '');
                            if (!idSet.has(rowId)) return row;
                            const req = pendingById.get(rowId);
                            return {
                                ...row,
                                status: 'completed',
                                completed_date: req?.pending_completion_date ?? row.completed_date ?? row.confirmed_date ?? null,
                                completion_request_status: null,
                            };
                        }),
                );
            }
            return { previousPending, previousEnrollments };
        },
        onError: (_err, _vars, context) => {
            if (context?.previousPending) {
                queryClient.setQueryData(PENDING_COMPLETIONS_KEY, context.previousPending);
            }
            if (context?.previousEnrollments) {
                queryClient.setQueryData(['enrollments'], context.previousEnrollments);
            }
        },
        onSuccess: (data, { enrollmentIds }) => {
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            const removedIds = Array.isArray((data as { removed_ids?: unknown } | null)?.removed_ids)
                ? new Set(((data as { removed_ids: unknown[] }).removed_ids).map(String))
                : null;
            if (removedIds && removedIds.size > 0) {
                queryClient.setQueryData<Array<Record<string, unknown>>>(
                    ['enrollments'],
                    prev => prev?.filter(row => !removedIds.has(String(row.id ?? ''))),
                );
            }
            void refreshCachedEnrollments(queryClient, enrollmentIds);
            queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
            queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
            queryClient.invalidateQueries({ queryKey: ['courses'] });
            queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
            queryClient.invalidateQueries({ queryKey: ['viewer_courses'] });
            queryClient.invalidateQueries({ queryKey: ['viewer_course_roster'] });
            queryClient.invalidateQueries({ queryKey: ['restricted_student_detail'] });
        },
    });
}

export function useRejectCompletion() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ enrollmentIds, reason }: { enrollmentIds: string[]; reason?: string }) => {
            const { data, error } = await supabase.rpc('reject_course_completion', {
                p_enrollment_ids: enrollmentIds,
                p_reason: reason || null,
            });
            if (error) throw error;
            return data;
        },
        onMutate: async ({ enrollmentIds, reason }) => {
            await queryClient.cancelQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            const previousPending = queryClient.getQueryData<PendingCompletionRequest[]>(PENDING_COMPLETIONS_KEY);
            const previousEnrollments = queryClient.getQueryData<Array<Record<string, unknown>>>(['enrollments']);
            const idSet = new Set(enrollmentIds);

            if (previousPending) {
                queryClient.setQueryData<PendingCompletionRequest[]>(
                    PENDING_COMPLETIONS_KEY,
                    previousPending.filter(p => !idSet.has(p.enrollment_id)),
                );
            }
            if (previousEnrollments) {
                queryClient.setQueryData<Array<Record<string, unknown>>>(
                    ['enrollments'],
                    previousEnrollments.map(row =>
                        idSet.has(String(row.id ?? ''))
                            ? {
                                ...row,
                                completion_request_status: 'rejected',
                                completion_rejection_reason: reason || null,
                            }
                            : row,
                    ),
                );
            }
            return { previousPending, previousEnrollments };
        },
        onError: (_err, _vars, context) => {
            if (context?.previousPending) {
                queryClient.setQueryData(PENDING_COMPLETIONS_KEY, context.previousPending);
            }
            if (context?.previousEnrollments) {
                queryClient.setQueryData(['enrollments'], context.previousEnrollments);
            }
        },
        onSuccess: (_data, { enrollmentIds }) => {
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            void refreshCachedEnrollments(queryClient, enrollmentIds);
            queryClient.invalidateQueries({ queryKey: ['viewer_courses'] });
            queryClient.invalidateQueries({ queryKey: ['viewer_course_roster'] });
            queryClient.invalidateQueries({ queryKey: ['restricted_student_detail'] });
        },
    });
}

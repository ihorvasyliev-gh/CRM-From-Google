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
        onSuccess: (_data, { enrollmentIds }) => {
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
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
        onSuccess: (_data, { enrollmentIds }) => {
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            void refreshCachedEnrollments(queryClient, enrollmentIds);
            queryClient.invalidateQueries({ queryKey: ['viewer_courses'] });
            queryClient.invalidateQueries({ queryKey: ['viewer_course_roster'] });
            queryClient.invalidateQueries({ queryKey: ['restricted_student_detail'] });
        },
    });
}

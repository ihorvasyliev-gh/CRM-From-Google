import { useCallback, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/queries';
import type { Course, StudentFlag } from '../lib/types';
import type { ShowToast } from '../lib/toast';

export interface UseStudentFlagsOptions {
    /** Defer querying until visible (e.g. closed StudentDetail drawer). */
    enabled?: boolean;
    /**
     * When inspecting a single student (e.g. StudentDetail opened from Dashboard where
     * `['student_flags']` has not been loaded yet), query only that student's flags instead
     * of downloading the entire `student_flags` table.
     */
    studentId?: string;
}

const ALL_FLAGS_KEY = ['student_flags'] as const;
const studentFlagsKey = (studentId: string) => ['student_flags', 'by_student', studentId] as const;

export function useStudentFlags(showToast: ShowToast, options: UseStudentFlagsOptions = {}) {
    const { enabled = true, studentId } = options;
    const queryClient = useQueryClient();

    // If a single studentId is requested and the full table isn't already cached,
    // fetch only that student's flags to avoid downloading the whole table from Dashboard/Outcomes.
    const hasGlobalCache = queryClient.getQueryData<StudentFlag[]>(ALL_FLAGS_KEY) !== undefined;
    const scopedToStudent = Boolean(studentId && !hasGlobalCache);

    const fetchAllFlagsFn = () => fetchAllPages((from, to) => supabase
        .from('student_flags')
        .select('*, courses(id, name)')
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ) as Promise<StudentFlag[]>;

    const fetchSingleStudentFlagsFn = async (): Promise<StudentFlag[]> => {
        if (!studentId) return [];
        const { data, error } = await supabase
            .from('student_flags')
            .select('*, courses(id, name)')
            .eq('student_id', studentId)
            .order('created_at', { ascending: false })
            .order('id');
        if (error) throw error;
        return (data ?? []) as StudentFlag[];
    };

    const { data: flags = [] } = useQuery({
        queryKey: scopedToStudent ? studentFlagsKey(studentId!) : ALL_FLAGS_KEY,
        queryFn: scopedToStudent ? fetchSingleStudentFlagsFn : fetchAllFlagsFn,
        enabled,
    });

    // Build a Map<student_id, StudentFlag[]> for O(1) lookups
    const flagsByStudentId = useMemo(() => {
        const map = new Map<string, StudentFlag[]>();
        flags.forEach(flag => {
            const existing = map.get(flag.student_id) || [];
            existing.push(flag);
            map.set(flag.student_id, existing);
        });
        return map;
    }, [flags]);

    // Realtime changes refresh ['student_flags'] (prefix-matches both global & per-student keys)

    // Add flag mutation (optimistic insert + temp-id swap on server response)
    const { mutate: mutateAddFlag } = useMutation({
        mutationFn: async ({ studentId: sId, courseId, comment }: { studentId: string; courseId: string; comment: string }) => {
            const { data, error } = await supabase
                .from('student_flags')
                .insert({ student_id: sId, course_id: courseId, comment: comment || null })
                .select('*, courses(id, name)')
                .single();
            if (error) throw error;
            return data as StudentFlag;
        },
        onMutate: async ({ studentId: sId, courseId, comment }) => {
            await queryClient.cancelQueries({ queryKey: ALL_FLAGS_KEY });
            const previousAll = queryClient.getQueryData<StudentFlag[]>(ALL_FLAGS_KEY);
            const scopedKey = studentFlagsKey(sId);
            const previousScoped = queryClient.getQueryData<StudentFlag[]>(scopedKey);
            const course = queryClient.getQueryData<Course[]>(['courses'])?.find(c => c.id === courseId);
            const tempId = `optimistic-flag-${Date.now()}`;
            const optimistic: StudentFlag = {
                id: tempId,
                student_id: sId,
                course_id: courseId,
                comment: comment || null,
                created_at: new Date().toISOString(),
                courses: course ?? undefined,
            };
            if (previousAll !== undefined) {
                queryClient.setQueryData<StudentFlag[]>(ALL_FLAGS_KEY, [optimistic, ...previousAll]);
            }
            if (previousScoped !== undefined) {
                queryClient.setQueryData<StudentFlag[]>(scopedKey, [optimistic, ...previousScoped]);
            }
            return { previousAll, previousScoped, scopedKey, tempId };
        },
        onSuccess: (newFlag, _vars, context) => {
            const swap = (old: StudentFlag[] | undefined) => {
                if (!old) return [newFlag];
                const withoutTemp = context?.tempId ? old.filter(f => f.id !== context.tempId && f.id !== newFlag.id) : old.filter(f => f.id !== newFlag.id);
                return [newFlag, ...withoutTemp];
            };
            if (queryClient.getQueryData(ALL_FLAGS_KEY) !== undefined || !scopedToStudent) {
                queryClient.setQueryData<StudentFlag[]>(ALL_FLAGS_KEY, swap);
            }
            if (context?.scopedKey && queryClient.getQueryData(context.scopedKey) !== undefined) {
                queryClient.setQueryData<StudentFlag[]>(context.scopedKey, swap);
            }
            showToast('Student flagged', 'success');
        },
        onError: (_err, _vars, context) => {
            if (context?.previousAll !== undefined) {
                queryClient.setQueryData(ALL_FLAGS_KEY, context.previousAll);
            }
            if (context?.scopedKey && context?.previousScoped !== undefined) {
                queryClient.setQueryData(context.scopedKey, context.previousScoped);
            }
            showToast('Failed to add flag', 'error');
        },
    });

    // Remove flag mutation
    const { mutate: mutateRemoveFlag } = useMutation({
        mutationFn: async (flagId: string) => {
            const { error } = await supabase.from('student_flags').delete().eq('id', flagId);
            if (error) throw error;
            return flagId;
        },
        onMutate: async (flagId) => {
            await queryClient.cancelQueries({ queryKey: ALL_FLAGS_KEY });
            const previousAll = queryClient.getQueryData<StudentFlag[]>(ALL_FLAGS_KEY);
            const scopedKey = studentId ? studentFlagsKey(studentId) : null;
            const previousScoped = scopedKey ? queryClient.getQueryData<StudentFlag[]>(scopedKey) : undefined;
            if (previousAll !== undefined) {
                queryClient.setQueryData<StudentFlag[]>(ALL_FLAGS_KEY, previousAll.filter(f => f.id !== flagId));
            }
            if (scopedKey && previousScoped !== undefined) {
                queryClient.setQueryData<StudentFlag[]>(scopedKey, previousScoped.filter(f => f.id !== flagId));
            }
            return { previousAll, previousScoped, scopedKey };
        },
        onSuccess: () => {
            showToast('Flag removed', 'success');
        },
        onError: (_err, _flagId, context) => {
            if (context?.previousAll !== undefined) queryClient.setQueryData(ALL_FLAGS_KEY, context.previousAll);
            if (context?.scopedKey && context?.previousScoped !== undefined) {
                queryClient.setQueryData(context.scopedKey, context.previousScoped);
            }
            showToast('Failed to remove flag', 'error');
        },
    });

    const addFlag = useCallback((sId: string, courseId: string, comment: string) => {
        mutateAddFlag({ studentId: sId, courseId, comment });
    }, [mutateAddFlag]);

    const removeFlag = useCallback((flagId: string) => {
        mutateRemoveFlag(flagId);
    }, [mutateRemoveFlag]);

    return {
        flags,
        flagsByStudentId,
        addFlag,
        removeFlag,
    };
}

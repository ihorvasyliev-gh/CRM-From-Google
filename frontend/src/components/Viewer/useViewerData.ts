import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { getGlobalRealtimeStatus } from '../../lib/realtimeBus';
import { sessionFromRow } from '../../lib/courseSessions';
import type { ViewerCourse, ViewerUpcomingCourse } from '../../lib/types';

/** All courses with per-status counts. Shared cache between every viewer page. */
export function useViewerCourses(enabled = true) {
    return useQuery<ViewerCourse[]>({
        queryKey: ['viewer_courses'],
        enabled,
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_viewer_courses');
            if (error) throw error;
            return ((data || []) as Record<string, unknown>[]).map(c => ({
                id: c.id as string,
                name: c.name as string,
                archived_at: (c.archived_at as string | null) ?? null,
                created_at: c.created_at as string,
                total_count: Number(c.total_count || 0),
                requested_count: Number(c.requested_count || 0),
                invited_count: Number(c.invited_count || 0),
                confirmed_count: Number(c.confirmed_count || 0),
                completed_count: Number(c.completed_count || 0),
                rejected_count: Number(c.rejected_count || 0),
                pending_approval_count: Number(c.pending_approval_count || 0),
            }));
        },
    });
}

/** Upcoming course sessions (today onwards), chronological. Dates with nobody pending/confirmed/completed are dropped. */
export function useViewerUpcoming() {
    return useQuery<ViewerUpcomingCourse[]>({
        queryKey: ['viewer_upcoming_courses'],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_viewer_upcoming_courses');
            if (error) throw error;
            return ((data || []) as Record<string, unknown>[])
                .map(row => {
                    const courseDate = row.course_date as string;
                    const parsed = sessionFromRow({
                        course_date: courseDate,
                        start_time: row.start_time,
                        end_time: row.end_time,
                        location: row.location,
                        days: row.days,
                    });
                    return {
                        course_id: row.course_id as string,
                        course_name: row.course_name as string,
                        course_date: courseDate,
                        confirmed_count: Number(row.confirmed_count || 0),
                        pending_count: Number(row.pending_count || 0),
                        completed_count: Number(row.completed_count || 0),
                        total_active_count: Number(row.total_active_count || 0),
                        // Before migration 66 these columns don't exist: no limit, never full
                        max_capacity: row.max_capacity == null ? null : Number(row.max_capacity),
                        is_full: row.is_full === true,
                        start_time: parsed?.start_time ?? null,
                        end_time: parsed?.end_time ?? null,
                        location: parsed?.location ?? null,
                        days: parsed?.days ?? null,
                    };
                })
                .filter(s => s.confirmed_count + s.pending_count + s.completed_count > 0);
        },
        // Kept fresh via global_sync Realtime (enrollments, courses, invite_dates); only poll when Realtime is offline
        refetchInterval: () => (getGlobalRealtimeStatus() === 'SUBSCRIBED' ? false : 60_000),
        refetchIntervalInBackground: false,
    });
}

/** Earliest upcoming session per course id. */
export function useNextSessionByCourse(upcoming: ViewerUpcomingCourse[]) {
    return useMemo(() => {
        const map = new Map<string, ViewerUpcomingCourse>();
        for (const s of upcoming) {
            const existing = map.get(s.course_id);
            if (!existing || s.course_date < existing.course_date) map.set(s.course_id, s);
        }
        return map;
    }, [upcoming]);
}

import { useQuery } from '@tanstack/react-query';
import { COURSE_ENROLLMENT_COUNTS_KEY } from '../lib/queries';
import { fetchPublicSchedule, type ScheduleCourse } from '../lib/publicSchedule';

// Under the counts' key, so everything that refreshes the counts refreshes the dates too
export const COURSE_DATES_KEY = [...COURSE_ENROLLMENT_COUNTS_KEY, 'dates'] as const;

/** By trimmed course name (names are unique) */
async function fetchCourseDates(): Promise<Record<string, ScheduleCourse>> {
    const { upcoming } = await fetchPublicSchedule();
    return Object.fromEntries(upcoming.map(c => [c.name, c]));
}

/**
 * Upcoming dates of every course with the people confirmed for each, by course name.
 * An extra to the screens that show it: `data` stays undefined when it can't be read
 * (e.g. migration 117 not run). Re-read on every visit, since dates are added on the board.
 */
export function useCourseDates(enabled = true) {
    return useQuery({ queryKey: COURSE_DATES_KEY, queryFn: fetchCourseDates, enabled, staleTime: 0 });
}

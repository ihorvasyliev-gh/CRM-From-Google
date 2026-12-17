import { useQuery } from '@tanstack/react-query';
import { fetchStudentEligibility, STUDENT_ELIGIBILITY_KEY, type EligibilityMark } from '../lib/eligibility';

const EMPTY: ReadonlyMap<string, EligibilityMark> = new Map();

/**
 * Student id → eligibility mark for every student marked not eligible or with a hint to check.
 * Refreshed with the other student lists whenever a student changes (realtime included).
 */
export function useStudentEligibility(options: { enabled?: boolean } = {}): ReadonlyMap<string, EligibilityMark> {
    const { data } = useQuery({
        queryKey: STUDENT_ELIGIBILITY_KEY,
        queryFn: fetchStudentEligibility,
        enabled: options.enabled ?? true,
        staleTime: 60_000,
    });
    return data ?? EMPTY;
}

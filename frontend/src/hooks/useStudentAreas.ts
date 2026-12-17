import { useQuery } from '@tanstack/react-query';
import { fetchStudentAreas, STUDENT_AREAS_KEY } from '../lib/serviceArea';
import type { StudentArea } from '../lib/types';

const EMPTY_AREAS: ReadonlyMap<string, StudentArea> = new Map();

/**
 * Student id → area for every student with a mark (outside Cork City, approved, or unknown).
 * Refreshed with the other student lists whenever a student changes (realtime included).
 */
export function useStudentAreas(options: { enabled?: boolean } = {}): ReadonlyMap<string, StudentArea> {
    const { data } = useQuery({
        queryKey: STUDENT_AREAS_KEY,
        queryFn: fetchStudentAreas,
        enabled: options.enabled ?? true,
        staleTime: 60_000,
    });
    return data ?? EMPTY_AREAS;
}

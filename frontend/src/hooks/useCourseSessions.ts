import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { shareSessionMap, type CourseSession } from '../lib/courseSessions';
import {
    fetchInviteDates,
    INVITE_DATES_QUERY_KEY,
    projectCourseSessions,
    type InviteDateRecord,
} from '../lib/inviteDatesCache';

/** Shared cache key for invite_dates (sessions + sent reminders). */
export const COURSE_SESSIONS_QUERY_KEY = INVITE_DATES_QUERY_KEY;

const EMPTY: ReadonlyMap<string, CourseSession> = new Map();

// React Query shares plain objects and arrays between fetches, not a Map:
// cache the projected Map per row-array identity and structurally share unchanged CourseSession entries
// across fetches so memoized Board cards and columns skip re-renders.
const projectedByRows = new WeakMap<InviteDateRecord[], ReadonlyMap<string, CourseSession>>();
let lastProjected: ReadonlyMap<string, CourseSession> | undefined;

function getSharedSessions(rows: InviteDateRecord[] | undefined): ReadonlyMap<string, CourseSession> {
    if (!rows || rows.length === 0) return EMPTY;
    const cached = projectedByRows.get(rows);
    if (cached) return cached;
    const next = shareSessionMap(lastProjected, projectCourseSessions(rows));
    lastProjected = next;
    projectedByRows.set(rows, next);
    return next;
}

/** Time, place and days of every scheduled course date (admin pages only: viewers can't read invite_dates). */
export function useCourseSessions(enabled = true): ReadonlyMap<string, CourseSession> {
    const { data } = useQuery({
        queryKey: INVITE_DATES_QUERY_KEY,
        queryFn: fetchInviteDates,
        enabled,
    });
    return useMemo(() => getSharedSessions(data), [data]);
}

import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { fullName, getCoursePill, type StudentArea } from '../../lib/types';
import { isOutsideArea, outsideAreaPeople, SERVICE_AREA_NAME } from '../../lib/serviceArea';
import { formatDayDateShort, normalizeDateList } from '../../lib/dateUtils';

/**
 * Who a dialog is about and which course: "Anna Murphy · Safe Pass (English)" for one person,
 * "5 people · Safe Pass" for several (the language only when they all share it).
 */
export function describePeople(people: readonly EnrollmentRow[]): string {
    if (people.length === 0) return '';
    const who = people.length === 1 ? (fullName(people[0].students) || '1 person') : `${people.length} people`;
    const pills = new Set(people.map(getCoursePill));
    const courses = new Set(people.map(e => e.courses?.name).filter(Boolean));
    const course = pills.size === 1 ? [...pills][0] : courses.size === 1 ? [...courses][0] : `${courses.size} courses`;
    return `${who} · ${course}`;
}

/**
 * The course dates these people are invited for, e.g. "Fri, 20 Nov" or "Fri, 20 Nov or Fri, 27 Nov"
 * (a multi-date invitation); null when nobody has an invitation.
 */
export function invitedForLabel(people: readonly EnrollmentRow[]): string | null {
    const dates = normalizeDateList(people.flatMap(e =>
        e.status !== 'invited' ? [] : e.invited_dates && e.invited_dates.length > 1 ? e.invited_dates : e.invited_date ? [e.invited_date] : []
    ).map(d => d.split('T')[0]));
    if (dates.length === 0) return null;
    if (dates.length > 3) return `${dates.length} different dates`;
    return dates.map(formatDayDateShort).join(' or ');
}

/** The question before a bulk invite that includes people living outside Cork City. */
export interface OutsideInviteQuestion {
    title: string;
    message: string;
    confirmLabel: string;
    /** "Invite without them", when anybody else is left */
    secondaryLabel?: string;
    /** The chosen enrollments of the people inside the area (or approved, or unknown) */
    withoutIds: string[];
}

/**
 * For a bulk invite of `ids`: null when nobody chosen lives outside the area (approved people
 * are not asked about), otherwise the question naming them, e.g. "Anna Murphy and Tom Walsh
 * live outside Cork City. Invite them all anyway?"
 */
export function outsideInviteQuestion(
    ids: readonly string[],
    rows: readonly EnrollmentRow[],
    areas: ReadonlyMap<string, StudentArea>,
): OutsideInviteQuestion | null {
    const wanted = new Set(ids);
    const chosen = rows.filter(e => wanted.has(e.id));
    const outside = outsideAreaPeople(chosen, areas);
    if (outside.length === 0) return null;

    const names = outside.map(e => fullName(e.students) || 'Someone');
    const who = names.length > 3
        ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
        : names.length === 2 ? names.join(' and ') : names.join(', ');
    const one = outside.length === 1;
    const withoutIds = chosen.filter(e => !isOutsideArea(areas.get(e.student_id))).map(e => e.id);
    const othersLeft = withoutIds.length > 0;
    return {
        title: `Outside ${SERVICE_AREA_NAME}`,
        message: `${who} ${one ? 'lives' : 'live'} outside ${SERVICE_AREA_NAME}. Invite ${one ? 'them' : 'them all'} anyway? `
            + '(To stop this question for someone, approve them in their profile.)',
        confirmLabel: othersLeft ? 'Invite all' : 'Invite anyway',
        secondaryLabel: othersLeft ? 'Invite without them' : undefined,
        withoutIds,
    };
}

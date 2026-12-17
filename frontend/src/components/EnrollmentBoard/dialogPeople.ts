import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { fullName, getCoursePill, type StudentArea } from '../../lib/types';
import { isOutsideArea, outsideAreaPeople, SERVICE_AREA_NAME } from '../../lib/serviceArea';
import { isNotEligible, notEligiblePeople, notEligibleReasonWord, type EligibilityMark } from '../../lib/eligibility';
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

/** The question before a bulk invite that includes people who aren't ours: outside Cork City or not eligible. */
export interface OutsideInviteQuestion {
    title: string;
    message: string;
    confirmLabel: string;
    /** "Invite without them", when anybody else is left */
    secondaryLabel?: string;
    /** The chosen enrollments of everyone else (inside the area or approved, and not marked not eligible) */
    withoutIds: string[];
}

const NO_ELIGIBILITY: ReadonlyMap<string, EligibilityMark> = new Map();

/** "Anna Murphy", "Anna Murphy and Tom Walsh", "Anna, Tom, Cara and 2 more" */
function namesText(names: string[]): string {
    if (names.length > 3) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
    return names.length === 2 ? names.join(' and ') : names.join(', ');
}

/**
 * For a bulk invite of `ids`: null when nobody chosen lives outside the area (approved people
 * are not asked about) or is marked not eligible, otherwise the question naming them, e.g.
 * "Anna Murphy and Tom Walsh live outside Cork City. Invite them all anyway?" or
 * "Tom Walsh (working) is marked not eligible. Invite them anyway?". Hints ("maybe") are not asked about.
 */
export function outsideInviteQuestion(
    ids: readonly string[],
    rows: readonly EnrollmentRow[],
    areas: ReadonlyMap<string, StudentArea>,
    eligibility: ReadonlyMap<string, EligibilityMark> = NO_ELIGIBILITY,
): OutsideInviteQuestion | null {
    const wanted = new Set(ids);
    const chosen = rows.filter(e => wanted.has(e.id));
    const outside = outsideAreaPeople(chosen, areas);
    const outsideIds = new Set(outside.map(e => e.student_id));
    // Someone both outside and not eligible is named once, as living outside
    const notEligible = notEligiblePeople(chosen, eligibility).filter(e => !outsideIds.has(e.student_id));
    if (outside.length === 0 && notEligible.length === 0) return null;

    const one = outside.length + notEligible.length === 1;
    const parts: string[] = [];
    if (outside.length > 0) {
        const who = namesText(outside.map(e => fullName(e.students) || 'Someone'));
        parts.push(`${who} ${outside.length === 1 ? 'lives' : 'live'} outside ${SERVICE_AREA_NAME}.`);
    }
    if (notEligible.length > 0) {
        const who = namesText(notEligible.map(e => {
            const name = fullName(e.students) || 'Someone';
            const word = notEligibleReasonWord(eligibility.get(e.student_id));
            return word ? `${name} (${word})` : name;
        }));
        parts.push(`${who} ${notEligible.length === 1 ? 'is' : 'are'} marked not eligible.`);
    }
    const howToStop = notEligible.length === 0
        ? 'approve them in their profile'
        : outside.length === 0
            ? 'take the mark off in their profile'
            : 'approve them or take the mark off in their profile';

    const notOurs = (e: EnrollmentRow) => isOutsideArea(areas.get(e.student_id)) || isNotEligible(eligibility.get(e.student_id));
    const withoutIds = chosen.filter(e => !notOurs(e)).map(e => e.id);
    const othersLeft = withoutIds.length > 0;
    return {
        title: notEligible.length === 0
            ? `Outside ${SERVICE_AREA_NAME}`
            : outside.length === 0 ? 'Not eligible' : `Outside ${SERVICE_AREA_NAME} or not eligible`,
        message: `${parts.join(' ')} Invite ${one ? 'them' : 'them all'} anyway? `
            + `(To stop this question for someone, ${howToStop}.)`,
        confirmLabel: othersLeft ? 'Invite all' : 'Invite anyway',
        secondaryLabel: othersLeft ? 'Invite without them' : undefined,
        withoutIds,
    };
}

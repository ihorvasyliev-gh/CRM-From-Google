// ─── Not ours? People who work or study full-time (migration 116) ─────
//
// Some people live in Cork City but aren't who the free courses are for: full-time students
// (often from abroad) or people in full-time work. The CRM never turns anyone away by itself:
//   - students.not_eligible is a mark the coordinator sets by hand ('working' | 'student' | 'other');
//   - students.eligibility_hint is what the data suggests (their answer on the confirmation page,
//     the outcome survey, a college email, a student address), shown until it's checked;
//   - students.eligibility is what the app shows: 'not_eligible' | 'maybe' | null.
import { supabase } from './supabase';
import { formatDateDMY } from './dateUtils';
import type {
    EligibilityHint,
    NotEligibleReason,
    Student,
    StudentEligibility,
    StudentSituation,
} from './types';

/** ['student_eligibility']: students with an eligibility mark (not eligible, or a hint to check). */
export const STUDENT_ELIGIBILITY_KEY = ['student_eligibility'] as const;

/** One student's mark, as the board and the invite question need it. */
export interface EligibilityMark {
    eligibility: StudentEligibility;
    /** not_eligible: why it was set by hand; maybe: what the hint suggests */
    reason: NotEligibleReason | EligibilityHint | null;
}

// ─── Their current situation (asked on the confirmation page) ─────────

/** The answers offered on the confirmation page, in order. */
export const SITUATION_OPTIONS: readonly { value: StudentSituation; label: string }[] = [
    { value: 'unemployed', label: 'Unemployed or looking for work' },
    { value: 'part_time', label: 'Working part-time' },
    { value: 'full_time', label: 'Working full-time' },
    { value: 'student', label: 'Full-time student' },
    { value: 'home', label: 'Looking after home or family' },
    { value: 'retired', label: 'Retired' },
    { value: 'other', label: 'Other' },
];

export function isStudentSituation(value: unknown): value is StudentSituation {
    return typeof value === 'string' && SITUATION_OPTIONS.some(o => o.value === value);
}

export function situationLabel(situation: StudentSituation | null | undefined): string | null {
    return SITUATION_OPTIONS.find(o => o.value === situation)?.label ?? null;
}

// ─── Marks ─────────────────────────────────────────────────────────────

export const NOT_ELIGIBLE_REASONS: readonly { value: NotEligibleReason; label: string; title: string }[] = [
    { value: 'working', label: 'Working', title: 'Works and can afford courses elsewhere' },
    { value: 'student', label: 'Student', title: 'Full-time student, e.g. from abroad' },
    { value: 'other', label: 'Other reason', title: 'Not one of ours for another reason' },
];

const REASON_WORDS: Record<NotEligibleReason, string> = {
    working: 'working',
    student: 'student',
    other: 'other reason',
};

export function isNotEligibleReason(value: unknown): value is NotEligibleReason {
    return value === 'working' || value === 'student' || value === 'other';
}

/** Marked by hand as not eligible: the red mark, the filter, and the invite question. */
export function isNotEligible(mark: EligibilityMark | null | undefined): boolean {
    return mark?.eligibility === 'not_eligible';
}

export interface EligibilityBadgeInfo {
    /** Short text for cards and lists */
    label: string;
    /** Longer text for the profile */
    longLabel: string;
    /** Tooltip */
    title: string;
    tone: 'danger' | 'warning';
}

/** How a mark looks; null when there's nothing to show. */
export function eligibilityBadgeInfo(
    eligibility: StudentEligibility | null | undefined,
    reason: NotEligibleReason | EligibilityHint | null | undefined,
): EligibilityBadgeInfo | null {
    if (eligibility === 'not_eligible') {
        const word = isNotEligibleReason(reason) ? REASON_WORDS[reason] : null;
        return {
            label: 'Not eligible',
            longLabel: word ? `Not eligible · ${word}` : 'Not eligible',
            title: word ? `Marked not eligible (${word}). Check before inviting.` : 'Marked not eligible. Check before inviting.',
            tone: 'danger',
        };
    }
    if (eligibility === 'maybe') {
        const working = reason === 'working';
        return {
            label: working ? 'Works?' : 'Student?',
            longLabel: working ? 'May work full-time' : 'May be a full-time student',
            title: working
                ? 'May not be eligible: may work full-time. Check the profile.'
                : 'May not be eligible: may be a full-time student. Check the profile.',
            tone: 'warning',
        };
    }
    return null;
}

/** A student's own mark reason: the hand-set reason, or the hint while it waits to be checked. */
export function studentEligibilityReason(
    student: Pick<Student, 'eligibility' | 'not_eligible' | 'eligibility_hint'>,
): NotEligibleReason | EligibilityHint | null {
    if (student.eligibility === 'not_eligible') return student.not_eligible ?? null;
    if (student.eligibility === 'maybe') return student.eligibility_hint ?? null;
    return null;
}

/** Where the hint came from, in words, for the profile. */
export function hintSourceText(
    student: Pick<Student, 'eligibility_hint' | 'eligibility_hint_source' | 'situation_at' | 'email'>,
): string | null {
    switch (student.eligibility_hint_source) {
        case 'situation': {
            const when = student.situation_at ? ` (${formatDateDMY(student.situation_at)})` : '';
            return student.eligibility_hint === 'working'
                ? `Said they work full-time when confirming a course${when}`
                : `Said they are a full-time student when confirming a course${when}`;
        }
        case 'outcome':
            return 'The outcome survey says they work full-time';
        case 'email': {
            const domain = (student.email || '').split('@')[1]?.trim().toLowerCase();
            return domain ? `College or university email (${domain})` : 'College or university email';
        }
        case 'address':
            return 'The address looks like student accommodation';
        default:
            return null;
    }
}

/** The Eligible column of the export. Blank when there's nothing to say. */
export function eligibilityExportText(
    student: Pick<Student, 'eligibility' | 'not_eligible' | 'eligibility_hint' | 'eligibility_ok'>,
): string {
    if (isNotEligibleReason(student.not_eligible)) return `No (${REASON_WORDS[student.not_eligible]})`;
    if (student.eligibility === 'not_eligible') return 'No';
    if (student.eligibility_hint) {
        const word = student.eligibility_hint === 'working' ? 'may work full-time' : 'may be a student';
        if (student.eligibility === 'maybe') return `Check (${word})`;
        if (student.eligibility_ok === true) return `Yes (checked: ${word})`;
    }
    return '';
}

// ─── Reading and saving ────────────────────────────────────────────────

function isMissingEligibilityColumn(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return (error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST100')
        && /eligib|situation|heard_about/i.test(error.message ?? '');
}

/**
 * Every student with an eligibility mark (not eligible, or a hint to check), as student id → mark.
 * Empty before migration 116 is applied.
 */
export async function fetchStudentEligibility(): Promise<Map<string, EligibilityMark>> {
    const map = new Map<string, EligibilityMark>();
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
            .from('students')
            .select('id, eligibility, not_eligible, eligibility_hint')
            .not('eligibility', 'is', null)
            .order('id')
            .range(from, from + PAGE - 1);
        if (error) {
            if (isMissingEligibilityColumn(error)) return map;
            throw error;
        }
        const rows = (data || []) as Array<{ id: string; eligibility: unknown; not_eligible: unknown; eligibility_hint: unknown }>;
        for (const row of rows) {
            if (row.eligibility === 'not_eligible') {
                map.set(row.id, { eligibility: 'not_eligible', reason: isNotEligibleReason(row.not_eligible) ? row.not_eligible : null });
            } else if (row.eligibility === 'maybe') {
                const hint = row.eligibility_hint === 'working' || row.eligibility_hint === 'student' ? row.eligibility_hint : null;
                map.set(row.id, { eligibility: 'maybe', reason: hint });
            }
        }
        if (rows.length < PAGE) return map;
    }
}

export type EligibilityChoice =
    /** Mark not eligible, with this reason */
    | NotEligibleReason
    /** Take the mark off (they were checked: the hint stays hidden) */
    | 'clear'
    /** The hint was checked: they're fine */
    | 'ok'
    /** Take back "they're fine": the hint shows again */
    | 'recheck';

/** The columns a choice in the profile writes. */
export function eligibilityChoicePatch(choice: EligibilityChoice): Pick<Student, 'not_eligible' | 'eligibility_ok'> | Pick<Student, 'eligibility_ok'> {
    switch (choice) {
        case 'working':
        case 'student':
        case 'other':
            return { not_eligible: choice, eligibility_ok: false };
        case 'clear':
            return { not_eligible: null, eligibility_ok: true };
        case 'ok':
            return { eligibility_ok: true };
        case 'recheck':
            return { eligibility_ok: false };
    }
}

/** Saves a choice from the profile; resolves to the stored row. */
export async function setStudentEligibility(id: string, choice: EligibilityChoice): Promise<Student> {
    const { data, error } = await supabase
        .from('students')
        .update(eligibilityChoicePatch(choice))
        .eq('id', id)
        .select()
        .single();
    if (error) {
        if (isMissingEligibilityColumn(error)) {
            throw new Error('Run supabase/116_eligibility.sql first: the eligibility columns are missing');
        }
        throw new Error(error.message);
    }
    return data as Student;
}

/** The people in `rows` marked not eligible by hand, in order, once each. */
export function notEligiblePeople<T extends { student_id: string }>(
    rows: readonly T[],
    marks: ReadonlyMap<string, EligibilityMark>,
): T[] {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const row of rows) {
        if (!isNotEligible(marks.get(row.student_id)) || seen.has(row.student_id)) continue;
        seen.add(row.student_id);
        out.push(row);
    }
    return out;
}

/** The reason word for the invite question, e.g. "working". */
export function notEligibleReasonWord(mark: EligibilityMark | null | undefined): string | null {
    return mark && isNotEligibleReason(mark.reason) ? REASON_WORDS[mark.reason] : null;
}

/**
 * The confirmation page: stores "Your current situation" for the person who just confirmed.
 * Best effort: false when it couldn't be stored (e.g. before migration 116); never throws.
 */
export async function savePublicSituation(args: {
    email: string;
    courseId: string;
    studentId: string | null;
    situation: StudentSituation;
}): Promise<boolean> {
    try {
        const { data, error } = await supabase.rpc('public_save_situation', {
            p_email: args.email,
            p_course_id: args.courseId,
            p_student_id: args.studentId,
            p_situation: args.situation,
        });
        if (error) {
            console.warn('public_save_situation error:', error);
            return false;
        }
        return Boolean((data as { success?: boolean } | null)?.success);
    } catch (err) {
        console.warn('public_save_situation exception:', err);
        return false;
    }
}

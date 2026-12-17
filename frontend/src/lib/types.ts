import { normalizePhone, safeIrisUrl } from './contactUtils';
import type { SessionDay } from './courseSessions';

// ─── Shared Type Definitions ─────────────────────────────────
// Single source of truth for all domain types used across components.

export interface Student {
    id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    address: string | null;
    eircode: string | null;
    dob: string | null;
    /** IRIS (SICAP) Individual ID, e.g. "26/17-1/00987" (migration 112). */
    iris_id?: string | null;
    /** Direct HTTPS link to this person's Dynamics 365 IRIS record (migration 112). */
    iris_url?: string | null;
    /**
     * Lives inside Cork City, our service area? (migration 115). What the app shows: a hand-set
     * answer wins over the automatic one; NULL = not checked yet (or the migration isn't applied).
     */
    area?: StudentArea | null;
    /** The automatic answer, from the Eircode / address (NULL = waiting for the check) */
    area_auto?: 'inside' | 'outside' | 'unknown' | null;
    /** What the automatic answer was based on */
    area_source?: 'eircode' | 'address' | 'routing_key' | null;
    /** Set by hand in the profile; wins over area_auto */
    area_override?: 'inside' | 'outside' | null;
    /** Lives outside, but we take them anyway */
    area_approved?: boolean | null;
    area_lat?: number | null;
    area_lng?: number | null;
    area_checked_at?: string | null;
    /** Their own answer to "Your current situation" on the confirmation page (migration 116) */
    situation?: StudentSituation | null;
    situation_at?: string | null;
    /** "How did you hear about us?" from the registration form (migration 116) */
    heard_about?: string | null;
    /** Marked by hand as not one of ours, and why (migration 116) */
    not_eligible?: NotEligibleReason | null;
    /** What the data suggests (their answer, the outcome survey, a college email, the address) */
    eligibility_hint?: EligibilityHint | null;
    eligibility_hint_source?: EligibilityHintSource | null;
    /** The hint was checked by hand: they're fine */
    eligibility_ok?: boolean | null;
    /** What the app shows: 'not_eligible' (by hand), 'maybe' (a hint to check) or NULL */
    eligibility?: StudentEligibility | null;
    created_at: string;
}

/** Where a student lives, relative to Cork City (students.area, migration 115). */
export type StudentArea = 'inside' | 'outside' | 'approved' | 'unknown';

/** Their answer to "Your current situation" (students.situation, migration 116). */
export type StudentSituation = 'unemployed' | 'part_time' | 'full_time' | 'student' | 'home' | 'retired' | 'other';
/** Why someone was marked not eligible by hand (students.not_eligible, migration 116). */
export type NotEligibleReason = 'working' | 'student' | 'other';
/** What the data suggests about someone (students.eligibility_hint, migration 116). */
export type EligibilityHint = 'working' | 'student';
export type EligibilityHintSource = 'situation' | 'outcome' | 'email' | 'address';
/** The eligibility mark the app shows (students.eligibility, migration 116). */
export type StudentEligibility = 'not_eligible' | 'maybe';

export interface Course {
    id: string;
    name: string;
    requires_english?: boolean;
    /** Max confirmed participants per course date (null/undefined = unlimited) */
    max_capacity?: number | null;
    /** Document templates used for this course; empty = all active templates */
    template_ids?: string[] | null;
    /** This course's own text for the course card in invitation/reminder emails */
    email_templates?: CourseEmailInfo | null;
    /** Set when archived (migration 100): hidden from active pickers while keeping history intact */
    archived_at?: string | null;
    created_at: string;
}

export interface CourseEmailInfo {
    /** Shown under the course title, e.g. an overview */
    description?: string;
    /** Shown under the date, e.g. duration, time, address */
    details?: string;
}

/** Enrollment statuses in pipeline order; the database CHECK constraint allows exactly these. */
export const PIPELINE_STATUSES = ['requested', 'invited', 'confirmed', 'completed'] as const;
export const SECONDARY_STATUSES = ['withdrawn', 'rejected'] as const;
export const ALL_STATUSES = [...PIPELINE_STATUSES, ...SECONDARY_STATUSES] as const;
export type EnrollmentStatus = typeof ALL_STATUSES[number];

export function isEnrollmentStatus(value: unknown): value is EnrollmentStatus {
    return (ALL_STATUSES as readonly unknown[]).includes(value);
}

export interface Enrollment {
    id: string;
    student_id: string;
    course_id: string;
    status: EnrollmentStatus;
    course_variant: string | null;
    notes: string | null;
    confirmed_date: string | null;
    confirmed_at: string | null;
    invited_date: string | null;
    /** Dates offered in a multi-date invitation (student picks one). Null for single-date invites. */
    invited_dates?: string[] | null;
    invited_at: string | null;
    completed_date: string | null;
    completed_at: string | null;
    is_priority: boolean;
    response_days: number | null;
    pending_completion_date?: string | null;
    completion_requested_at?: string | null;
    completion_requested_by?: string | null;
    completion_request_status?: 'none' | 'pending' | 'approved' | 'rejected' | null;
    completion_rejection_reason?: string | null;
    /** Left out of Analytics and the one-page report (course run marked "Ignore in reports", migration 82) */
    exclude_from_reports?: boolean | null;
    created_at: string;
    updated_at: string;
}

export interface ViewerCourse {
    id: string;
    name: string;
    requires_english?: boolean;
    archived_at?: string | null;
    created_at: string;
    total_count: number;
    requested_count: number;
    invited_count: number;
    confirmed_count: number;
    completed_count: number;
    rejected_count: number;
    pending_approval_count: number;
}

export interface ViewerCourseRosterItem {
    enrollment_id: string;
    student_id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    status: EnrollmentStatus;
    course_variant: string | null;
    notes: string | null;
    is_priority: boolean;
    queue_position: number | null;
    invited_date: string | null;
    invited_at: string | null;
    confirmed_date: string | null;
    confirmed_at: string | null;
    completed_date: string | null;
    completed_at: string | null;
    pending_completion_date: string | null;
    completion_request_status: 'none' | 'pending' | 'approved' | 'rejected';
    completion_requested_at: string | null;
    completion_requested_by: string | null;
    completion_rejection_reason: string | null;
    created_at: string;
}

export interface PendingCompletionRequest {
    enrollment_id: string;
    student_id: string;
    student_name: string;
    student_email: string;
    student_phone: string | null;
    course_id: string;
    course_name: string;
    course_variant: string | null;
    confirmed_date: string | null;
    pending_completion_date: string | null;
    completion_requested_at: string;
    completion_requested_by: string | null;
}

/** Form data for creating/editing a student. */
export interface StudentFormData {
    id?: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    address: string;
    eircode: string;
    dob: string;
    iris_id?: string;
    iris_url?: string;
}

/** Cleaned student data ready to be written to the database (empty optional fields → null). */
export interface StudentPayload {
    id?: string;
    first_name: string;
    last_name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    eircode: string | null;
    dob: string | null;
    iris_id?: string | null;
    iris_url?: string | null;
}

/** Converts raw form input into a clean DB payload. */
export function toStudentPayload(form: StudentFormData): StudentPayload {
    const email = form.email.trim().toLowerCase();
    const phone = normalizePhone(form.phone);
    const irisId = form.iris_id !== undefined ? (form.iris_id.trim() || null) : undefined;
    const irisUrl = form.iris_url !== undefined ? (irisId ? safeIrisUrl(form.iris_url) : null) : undefined;
    return {
        ...(form.id ? { id: form.id } : {}),
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        email: email || null,
        phone: phone || null,
        address: form.address.trim() || null,
        eircode: form.eircode.trim().toUpperCase() || null,
        dob: form.dob || null,
        ...(irisId !== undefined ? { iris_id: irisId } : {}),
        ...(irisUrl !== undefined ? { iris_url: irisUrl } : {}),
    };
}

export interface DocumentTemplate {
    id: string;
    name: string;
    /** Optional friendly label shown in UI & ZIP folders (migration 93); falls back to `name`. */
    display_name?: string | null;
    /** Optional short note describing when this template is used (migration 93). */
    description?: string | null;
    storage_path: string;
    is_active: boolean;
    /** Explicit ordering across document templates (migration 93). */
    sort_order?: number | null;
    /** Cached {placeholder} names extracted from the .docx on upload (migration 93). */
    tags?: string[] | null;
    /** Uploaded .docx file size in bytes (migration 93). */
    size_bytes?: number | null;
    created_at: string;
    updated_at: string;
}

/** Label used for a template in UI and ZIP folders: display_name when set, else filename. */
export function templateLabel(tpl: Pick<DocumentTemplate, 'name' | 'display_name'>): string {
    const custom = tpl.display_name?.trim();
    return custom || tpl.name;
}

export interface TemplateVariable {
    id: string;
    var_key: string;
    /** The text of a 'text' variable; unused for 'date' variables. */
    var_value: string;
    /** 'date': worked out per participant from `date_rule` (migration 74). Missing = 'text'. */
    kind?: 'text' | 'date';
    /** { base, amount, unit, format } — see DateRule in documentRender.ts */
    date_rule?: unknown;
    created_at: string;
    updated_at?: string;
}

/** One recorded document generation run (migration 93, document_generations). */
export interface DocumentGenerationRecord {
    id: string;
    created_at: string;
    created_by?: string | null;
    staff_name: string;
    course_id: string | null;
    course_name: string;
    session_date: string | null;
    status: 'confirmed' | 'completed' | 'mixed';
    participant_count: number;
    template_names: string[];
    extras: string[];
    file_name: string;
    total_docs: number;
    had_problems: boolean;
    source: 'documents' | 'board';
}

/** A graduate's answer to the employment survey (employment_status table, one row per student). */
export interface EmploymentStatusRow {
    id: string;
    student_id: string;
    email: string | null;
    is_working: boolean | null;
    /** 'YYYY-MM' */
    started_month: string | null;
    field_of_work: string | null;
    /** 'full_time' | 'part_time' | 'self_employed' | 'ce_tus' */
    employment_type: string | null;
    /** 'not_contacted' when the row only holds a call mark (no survey sent yet) */
    status: 'not_contacted' | 'pending' | 'responded' | null;
    last_invited_at: string | null;
    last_responded_at: string | null;
    /** Phoned and didn't pick up (migration 90); the status is left as it was */
    called_no_answer_at?: string | null;
    /** Number of unanswered call attempts (migration 104) */
    call_attempts?: number;
    /** Optional call / coordinator notes (migration 104) */
    notes?: string | null;
}

export interface StudentFlag {
    id: string;
    student_id: string;
    course_id: string;
    comment: string | null;
    created_at: string;
    courses?: Course | null;
}

export interface ViewerStudentDirectoryItem {
    student_id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    address: string | null;
    eircode: string | null;
    dob: string | null;
    created_at: string;
    primary_course_name: string | null;
    primary_course_id: string | null;
    primary_status: EnrollmentStatus | null;
    primary_course_variant: string | null;
    primary_queue_position: number | null;
    is_priority: boolean;
    total_enrollments: number;
    notes_count: number;
    total_count: number;
}

export interface ViewerUpcomingCourse {
    course_id: string;
    course_name: string;
    course_date: string; // YYYY-MM-DD
    confirmed_count: number;
    pending_count: number;
    completed_count: number;
    total_active_count: number;
    /** Max confirmed participants per date (null = no limit). Migration 66. */
    max_capacity: number | null;
    /** The date is fully booked (same rule that blocks new confirmations). */
    is_full: boolean;
    /** Session schedule fields (migration 105). */
    start_time?: string | null;
    end_time?: string | null;
    location?: string | null;
    days?: SessionDay[] | null;
}


// ─── UI Utilities ────────────────────────────────────────────

const AVATAR_GRADIENTS = [
    'from-brand-500 to-brand-600',
    'from-violet-500 to-purple-600',
    'from-emerald-500 to-teal-600',
    'from-amber-500 to-orange-600',
    'from-rose-500 to-pink-600',
    'from-cyan-500 to-blue-600',
];

export function getAvatarGradient(id: string): string {
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = id.charCodeAt(i) + ((hash << 5) - hash);
    return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

/** "First Last", leaving out a missing part ("" when both are missing). */
export function fullName(p: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
    return `${p?.first_name || ''} ${p?.last_name || ''}`.trim();
}

/** "Course (Variant)" label for an enrollment, e.g. "ECDL (Ukrainian)". */
export function getCoursePill(enrollment: { courses?: { name: string } | null; course_variant: string | null }): string {
    const name = enrollment.courses?.name || 'Unknown';
    return `${name} (${cleanVariant(name, enrollment.course_variant)})`;
}

/** Readable variant label ("English" by default); google-apps-script/Code.gs cleanVariant_ mirrors it. */
export function cleanVariant(courseName: string, variant: string | null | undefined): string {
    if (!variant || !variant.trim()) return 'English';
    let v = variant.trim();
    // Extract text inside parentheses
    const match = v.match(/\((.*?)\)/);
    if (match && match[1].trim()) {
        v = match[1].trim();
    } else {
        // Remove course name from beginning
        const lowerV = v.toLowerCase();
        const lowerName = courseName.toLowerCase();
        if (lowerName && lowerV.startsWith(lowerName)) {
            let stripped = v.substring(courseName.length).trim();
            stripped = stripped.replace(/^[-()_:]+|[-()_:]+$/g, '').trim();
            if (stripped) {
                v = stripped;
            }
        }
    }
    // Capitalize first letter
    return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
}

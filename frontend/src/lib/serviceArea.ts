// ─── Cork City, our service area: who lives inside it (migration 115) ──────
//
// The database answers from the Eircode's routing key at once (D08, V94, P51... are outside);
// Google Apps Script locates the rest on the map within minutes. students.area is what the
// app shows: 'inside' | 'outside' | 'approved' (outside, taken anyway) | 'unknown' | null.
import { supabase } from './supabase';
import type { Student, StudentArea } from './types';

export const SERVICE_AREA_NAME = 'Cork City';

/** ['student_areas']: students whose area is worth a mark (everyone but those inside). */
export const STUDENT_AREAS_KEY = ['student_areas'] as const;

const AREA_VALUES: readonly StudentArea[] = ['inside', 'outside', 'approved', 'unknown'];

export function isStudentArea(value: unknown): value is StudentArea {
    return typeof value === 'string' && (AREA_VALUES as readonly string[]).includes(value);
}

/** Lives outside and hasn't been approved: the red mark, and the invite warning. */
export function isOutsideArea(area: StudentArea | null | undefined): boolean {
    return area === 'outside';
}

export interface AreaBadgeInfo {
    /** Short text for cards and lists */
    label: string;
    /** Longer text for the profile */
    longLabel: string;
    /** Tooltip */
    title: string;
    tone: 'danger' | 'muted';
}

/** How a mark looks; null for students inside the area or not checked yet (no mark). */
export function areaBadgeInfo(area: StudentArea | null | undefined): AreaBadgeInfo | null {
    switch (area) {
        case 'outside':
            return {
                label: 'Outside',
                longLabel: `Outside ${SERVICE_AREA_NAME}`,
                title: `Lives outside ${SERVICE_AREA_NAME}, our area of work`,
                tone: 'danger',
            };
        case 'approved':
            return {
                label: 'Outside · OK',
                longLabel: 'Outside · approved',
                title: `Lives outside ${SERVICE_AREA_NAME}, but was approved to join`,
                tone: 'muted',
            };
        case 'unknown':
            return {
                label: 'Area?',
                longLabel: 'Area unknown',
                title: `Couldn't tell from the Eircode or address whether they live in ${SERVICE_AREA_NAME}. Check the profile.`,
                tone: 'muted',
            };
        default:
            return null;
    }
}

/** What the automatic answer was based on, for the profile. */
export function areaSourceText(student: Pick<Student, 'area_source' | 'eircode'>): string | null {
    switch (student.area_source) {
        case 'eircode':
            return 'from the Eircode';
        case 'address':
            return 'from the address';
        case 'routing_key': {
            const key = (student.eircode || '').replace(/\s+/g, '').slice(0, 3).toUpperCase();
            return key ? `from the Eircode area (${key})` : 'from the Eircode area';
        }
        default:
            return null;
    }
}

function isMissingAreaColumn(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return (error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST100')
        && /area/i.test(error.message ?? '');
}

/**
 * Every student with a mark (outside, approved or unknown), as student id → area. Students
 * inside or not checked yet are left out. Empty before migration 115 is applied.
 */
export async function fetchStudentAreas(): Promise<Map<string, StudentArea>> {
    const map = new Map<string, StudentArea>();
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
            .from('students')
            .select('id, area')
            .in('area', ['outside', 'approved', 'unknown'])
            .order('id')
            .range(from, from + PAGE - 1);
        if (error) {
            if (isMissingAreaColumn(error)) return map;
            throw error;
        }
        const rows = (data || []) as Array<{ id: string; area: unknown }>;
        for (const row of rows) {
            if (isStudentArea(row.area)) map.set(row.id, row.area);
        }
        if (rows.length < PAGE) return map;
    }
}

export type AreaChoice =
    /** Follow the Eircode / address (clears what was set by hand) */
    | 'auto'
    /** Lives in Cork City, whatever the check said */
    | 'inside'
    /** Lives outside, whatever the check said */
    | 'outside'
    /** Lives outside, but take them anyway */
    | 'approve'
    /** Take back the approval */
    | 'unapprove';

/** The columns a choice in the profile writes. */
export function areaChoicePatch(choice: AreaChoice): Pick<Student, 'area_override' | 'area_approved'> | Pick<Student, 'area_approved'> {
    switch (choice) {
        case 'auto':
            return { area_override: null, area_approved: false };
        case 'inside':
            return { area_override: 'inside', area_approved: false };
        case 'outside':
            return { area_override: 'outside', area_approved: false };
        case 'approve':
            return { area_approved: true };
        case 'unapprove':
            return { area_approved: false };
    }
}

/** Saves a choice from the profile; resolves to the stored row. */
export async function setStudentArea(id: string, choice: AreaChoice): Promise<Student> {
    const { data, error } = await supabase
        .from('students')
        .update(areaChoicePatch(choice))
        .eq('id', id)
        .select()
        .single();
    if (error) {
        if (isMissingAreaColumn(error)) {
            throw new Error('Run supabase/115_service_area.sql first: the area columns are missing');
        }
        throw new Error(error.message);
    }
    return data as Student;
}

/** The people in `rows` who live outside the area (not approved), in order, once each. */
export function outsideAreaPeople<T extends { student_id: string }>(
    rows: readonly T[],
    areas: ReadonlyMap<string, StudentArea>,
): T[] {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const row of rows) {
        if (!isOutsideArea(areas.get(row.student_id)) || seen.has(row.student_id)) continue;
        seen.add(row.student_id);
        out.push(row);
    }
    return out;
}

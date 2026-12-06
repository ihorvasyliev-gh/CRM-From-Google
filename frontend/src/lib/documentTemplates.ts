// Lightweight read-only metadata helpers for document templates, custom variables,
// Excel column settings, and course presets. Kept separate from documentUtils.ts /
// documentRender.ts so App, CourseList, and useTabPrefetch never pull the Word/Excel
// rendering engine into the initial bundle.
import { supabase } from './supabase';
import { getConfig, type ExcelColumn } from './appConfig';
import type { DocumentGenerationRecord, DocumentTemplate, TemplateVariable } from './types';

// ─── Error helpers ──────────────────────────────────────────

/** PostgREST (PGRST205) or Postgres (42P01): the table does not exist yet, its migration has not run. */
export const isMissingTable = (error: { code?: string; message?: string } | null | undefined) =>
    error?.code === 'PGRST205' || error?.code === '42P01';

/** PostgREST (PGRST204) or Postgres (42703): a column added by a newer migration does not exist yet. */
export const isMissingColumn = (error: { code?: string; message?: string } | null | undefined) =>
    error?.code === 'PGRST204' || error?.code === '42703' || /column .* does not exist|could not find the .* column/i.test(error?.message || '');

// ─── Templates ──────────────────────────────────────────────

export type TemplateTable = 'document_templates' | 'attendance_templates' | 'label_templates' | 'sicap_templates';

/** The attendance sheet, address labels and the SICAP course form: one current template each. */
export const SINGLE_TEMPLATES = {
    attendance: { table: 'attendance_templates', queryKey: 'doc_att_template', prefix: 'template_att', label: 'Attendance template' },
    labels: { table: 'label_templates', queryKey: 'doc_label_template', prefix: 'template_lbl', label: 'Label template' },
    sicap: { table: 'sicap_templates', queryKey: 'doc_sicap_template', prefix: 'template_sicap', label: 'SICAP form template' },
} as const;
export type SingleKind = keyof typeof SINGLE_TEMPLATES;

export async function fetchDocumentTemplates(): Promise<DocumentTemplate[]> {
    const ordered = await supabase
        .from('document_templates')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
    if (!ordered.error) return (ordered.data || []) as DocumentTemplate[];
    if (!isMissingColumn(ordered.error)) throw ordered.error;

    // Pre-migration 93 fallback: sort_order column does not exist yet
    const legacy = await supabase.from('document_templates').select('*').order('created_at', { ascending: true });
    if (legacy.error) throw legacy.error;
    return (legacy.data || []) as DocumentTemplate[];
}

export async function fetchSingleTemplate(kind: SingleKind): Promise<DocumentTemplate | null> {
    const { data, error } = await supabase
        .from(SINGLE_TEMPLATES[kind].table)
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(1);
    // Before migration 91 there is no SICAP table: the card says to run it, the rest works as before
    if (error && kind === 'sicap' && isMissingTable(error)) return null;
    if (error) throw error;
    return (data?.[0] as DocumentTemplate | undefined) ?? null;
}

/** Whether the SICAP template table exists (migration 91 has run). */
export async function sicapTableReady(): Promise<boolean> {
    const { error } = await supabase.from(SINGLE_TEMPLATES.sicap.table).select('id', { head: true, count: 'exact' }).limit(1);
    return !isMissingTable(error);
}

export async function fetchTemplateVariables(): Promise<TemplateVariable[]> {
    const { data, error } = await supabase.from('template_variables').select('*').order('created_at', { ascending: true });
    if (error) throw error;
    return (data || []) as TemplateVariable[];
}

// ─── Course presets ─────────────────────────────────────────

export type PresetState = 'all' | 'preset' | 'preset-off';

/**
 * Which templates a course uses. A course that picked templates uses the picked ones (in the
 * order they were picked) that are switched on — or none, if they are all switched off
 * ('preset-off'), rather than silently falling back to every active template.
 * No picks (or only picks of deleted templates) = all active.
 */
export function coursePreset<T extends { id: string; is_active: boolean }>(templates: T[], templateIds?: string[] | null): { templates: T[]; state: PresetState } {
    const byId = new Map(templates.map(t => [t.id, t]));
    const picked = (templateIds ?? []).map(id => byId.get(id)).filter((t): t is T => !!t);
    if (!picked.length) return { templates: templates.filter(t => t.is_active), state: 'all' };
    const active = picked.filter(t => t.is_active);
    return { templates: active, state: active.length ? 'preset' : 'preset-off' };
}

export function templatesForCourse<T extends { id: string; is_active: boolean }>(templates: T[], templateIds?: string[] | null): T[] {
    return coursePreset(templates, templateIds).templates;
}

// ─── Excel columns & generation history ─────────────────────

const isColumn = (c: unknown): c is ExcelColumn =>
    !!c && typeof (c as ExcelColumn).header === 'string' && typeof (c as ExcelColumn).placeholder === 'string';

/**
 * Columns of Participants.xlsx. They live in the shared document_settings row (migration 73);
 * until someone saves them there — or before that migration runs — this browser's copy is used.
 */
export async function fetchExcelColumns(): Promise<{ columns: ExcelColumn[]; shared: boolean }> {
    const { data, error } = await supabase.from('document_settings').select('excel_columns').eq('id', true).maybeSingle();
    if (error) {
        // Table not created yet (PostgREST: PGRST205, Postgres: 42P01): keep using this browser's copy
        if (isMissingTable(error)) return { columns: getConfig().excelColumns, shared: false };
        throw error;
    }
    const saved = data?.excel_columns;
    return { columns: Array.isArray(saved) ? saved.filter(isColumn) : getConfig().excelColumns, shared: true };
}

export async function fetchDocumentGenerations(limit = 30): Promise<{ records: DocumentGenerationRecord[]; ready: boolean }> {
    const { data, error } = await supabase
        .from('document_generations')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
    if (error) {
        if (isMissingTable(error)) return { records: [], ready: false };
        throw error;
    }
    return { records: (data || []) as DocumentGenerationRecord[], ready: true };
}

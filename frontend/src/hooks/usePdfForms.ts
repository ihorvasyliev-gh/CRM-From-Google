import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { DEFAULT_SETTINGS, templateFormat, type FormFormat, type PdfFormTemplate, type PdfFormTemplateDraft } from '../lib/pdfForms/types';

// Templates live in public.pdf_form_templates, their PDF / Word files in the private "pdf-forms" bucket (migration 75).
const PDF_FORMS_BUCKET = 'pdf-forms';
export const PDF_FORMS_KEY = ['pdf_form_templates'] as const;
const MAX_FORM_BYTES = 20 * 1024 * 1024;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOCX_ACCEPT = `.docx,${DOCX_MIME}`;
export const FORM_ACCEPT = `application/pdf,.pdf,.docx,${DOCX_MIME}`;

function normalize(row: PdfFormTemplate): PdfFormTemplate {
    const settings = { ...DEFAULT_SETTINGS, ...(row.settings ?? {}) };
    const format = templateFormat({ pdf_name: row.pdf_name, settings });
    return {
        ...row,
        fields: Array.isArray(row.fields) ? row.fields : [],
        column_aliases: row.column_aliases && typeof row.column_aliases === 'object' ? row.column_aliases : {},
        settings: { ...settings, format },
    };
}

/** The signed-in person as printed by {user} (e.g. "LDC Staff Member"): their name, else their email */
export function useFormUserName(): string {
    const { user } = useAuth();
    const meta = (user?.user_metadata ?? {}) as { full_name?: string; name?: string };
    return (meta.full_name || meta.name || user?.email || '').trim();
}

const PDF_FORM_TEMPLATE_SELECT = 'id, name, description, pdf_path, pdf_name, revision, fields, column_aliases, settings, created_at, updated_at';

export async function fetchPdfFormTemplates(): Promise<PdfFormTemplate[]> {
    const { data, error } = await supabase.from('pdf_form_templates').select(PDF_FORM_TEMPLATE_SELECT).order('name');
    if (error) throw error;
    return ((data ?? []) as PdfFormTemplate[]).map(normalize);
}

export function usePdfFormTemplates() {
    return useQuery({ queryKey: PDF_FORMS_KEY, queryFn: fetchPdfFormTemplates });
}

// Downloaded template files (PDF or Word), by storage path (a new revision gets a new path)
const pdfCache = new Map<string, Promise<Uint8Array>>();

export function downloadTemplatePdf(path: string): Promise<Uint8Array> {
    let cached = pdfCache.get(path);
    if (!cached) {
        cached = supabase.storage
            .from(PDF_FORMS_BUCKET)
            .download(path)
            .then(async ({ data, error }) => {
                if (error || !data) throw new Error(error?.message || 'Could not download the form file');
                return new Uint8Array(await data.arrayBuffer());
            });
        cached.catch(() => pdfCache.delete(path));
        pdfCache.set(path, cached);
    }
    return cached;
}

export function checkPdfFile(file: File): string | null {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return 'Choose a PDF file.';
    if (file.size > MAX_FORM_BYTES) return 'The PDF is larger than 20 MB.';
    return null;
}

export function checkDocxFile(file: File): string | null {
    if (/\.doc$/i.test(file.name)) {
        return 'This is an older Word format (.doc). Open it in Word, choose File → Save As → “Word Document (.docx)”, then choose the new file here.';
    }
    if (!/\.docx$/i.test(file.name) && file.type !== DOCX_MIME) return 'Choose a Word (.docx) file.';
    if (file.size > MAX_FORM_BYTES) return 'The Word file is larger than 20 MB.';
    return null;
}

export function checkFormFile(file: File): { format: FormFormat; error: null } | { format: null; error: string } {
    if (/\.doc$/i.test(file.name)) {
        return {
            format: null,
            error: 'This is an older Word format (.doc). Open it in Word, choose File → Save As → “Word Document (.docx)”, then choose the new file here.',
        };
    }
    if (/\.docx$/i.test(file.name) || file.type === DOCX_MIME) {
        if (file.size > MAX_FORM_BYTES) return { format: null, error: 'The Word file is larger than 20 MB.' };
        return { format: 'docx', error: null };
    }
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
        if (file.size > MAX_FORM_BYTES) return { format: null, error: 'The PDF is larger than 20 MB.' };
        return { format: 'pdf', error: null };
    }
    return { format: null, error: 'Choose a PDF (.pdf) or Word (.docx) file.' };
}

function isDocxFile(file: File): boolean {
    return /\.docx$/i.test(file.name) || file.type === DOCX_MIME;
}

function storagePath(file: File): string {
    const ext = isDocxFile(file) ? 'docx' : 'pdf';
    const safe = file.name.replace(/\.(pdf|docx)$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60) || 'form';
    return `${crypto.randomUUID()}/${safe}.${ext}`;
}

export interface SaveTemplateInput {
    id?: string;
    draft: PdfFormTemplateDraft;
    /** A new PDF or Word (.docx) file (new template, or a new revision of an existing one) */
    pdf?: File;
}

export function useSavePdfFormTemplate() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, draft, pdf }: SaveTemplateInput): Promise<PdfFormTemplate> => {
            const previous = id ? queryClient.getQueryData<PdfFormTemplate[]>(PDF_FORMS_KEY)?.find(t => t.id === id) : undefined;
            let upload: { pdf_path: string; pdf_name: string } | null = null;
            if (pdf) {
                const path = storagePath(pdf);
                const contentType = isDocxFile(pdf) ? DOCX_MIME : 'application/pdf';
                const { error } = await supabase.storage.from(PDF_FORMS_BUCKET).upload(path, pdf, { contentType, upsert: false });
                if (error) throw new Error(`Could not upload the form file: ${error.message}`);
                upload = { pdf_path: path, pdf_name: pdf.name };
            }

            const format: FormFormat = pdf
                ? (isDocxFile(pdf) ? 'docx' : 'pdf')
                : draft.settings.format ?? (previous ? templateFormat(previous) : 'pdf');

            const row = {
                name: draft.name.trim(),
                description: draft.description?.trim() || null,
                fields: draft.fields,
                column_aliases: draft.column_aliases,
                settings: { ...draft.settings, format },
                ...(upload ?? {}),
            };

            const query = id
                ? supabase.from('pdf_form_templates').update({ ...row, ...(upload ? { revision: (previous?.revision ?? 1) + 1 } : {}) }).eq('id', id)
                : supabase.from('pdf_form_templates').insert(row);
            const { data, error } = await query.select('*').single();
            if (error || !data) {
                // Don't leave an orphaned upload behind
                if (upload) await supabase.storage.from(PDF_FORMS_BUCKET).remove([upload.pdf_path]);
                throw new Error(error?.message || 'Could not save the template');
            }
            // The old revision's file is no longer used
            if (upload && previous?.pdf_path && previous.pdf_path !== upload.pdf_path) {
                await supabase.storage.from(PDF_FORMS_BUCKET).remove([previous.pdf_path]);
            }
            return normalize(data as PdfFormTemplate);
        },
        onSuccess: saved => {
            queryClient.setQueryData<PdfFormTemplate[]>(PDF_FORMS_KEY, prev => {
                const others = (prev ?? []).filter(t => t.id !== saved.id);
                return [...others, saved].sort((a, b) => a.name.localeCompare(b.name));
            });
        },
    });
}

/** Save only the remembered column matches (from the fill screen) */
export function useSaveColumnAliases() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, column_aliases }: { id: string; column_aliases: Record<string, string[]> }) => {
            const { data, error } = await supabase.from('pdf_form_templates').update({ column_aliases }).eq('id', id).select('*').single();
            if (error || !data) throw new Error(error?.message || 'Could not save the column matches');
            return normalize(data as PdfFormTemplate);
        },
        onSuccess: saved => {
            queryClient.setQueryData<PdfFormTemplate[]>(PDF_FORMS_KEY, prev => (prev ?? []).map(t => (t.id === saved.id ? saved : t)));
        },
    });
}

export function useDeletePdfFormTemplate() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (template: PdfFormTemplate) => {
            const { error } = await supabase.from('pdf_form_templates').delete().eq('id', template.id);
            if (error) throw new Error(error.message);
            await supabase.storage.from(PDF_FORMS_BUCKET).remove([template.pdf_path]);
        },
        onSuccess: (_d, template) => {
            queryClient.setQueryData<PdfFormTemplate[]>(PDF_FORMS_KEY, prev => (prev ?? []).filter(t => t.id !== template.id));
        },
    });
}

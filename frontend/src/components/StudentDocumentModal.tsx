import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, FileText, FileType2, Loader2 } from 'lucide-react';
import Modal from './ui/Modal';
import Badge from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyState, SkeletonRows } from './ui/States';
import {
    coursePreset,
    fetchDocContext,
    fetchDocumentTemplates,
    fetchTemplateBuffer,
    fetchTemplateVariables,
    renderSinglePreview,
    variablesForArchive,
    type EnrollmentWithRelations,
} from '../lib/documentUtils';
import { docxBufferToPdfBytes, type DocumentOutputFormat } from '../lib/documentPdf';
import { downloadBlob } from '../lib/download';
import { errorMessage } from '../lib/errors';
import { notify } from '../lib/toast';
import { fullName, templateLabel, type Course, type DocumentTemplate, type EnrollmentStatus, type Student } from '../lib/types';
import { formatDisplayDate } from '../lib/dateUtils';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF_MIME = 'application/pdf';

export interface StudentDocEnrollment {
    id: string;
    student_id: string;
    course_id: string;
    status: EnrollmentStatus;
    course_variant: string | null;
    notes?: string | null;
    is_priority?: boolean | null;
    response_days?: number | null;
    created_at: string;
    confirmed_date: string | null;
    confirmed_at?: string | null;
    invited_date: string | null;
    invited_at?: string | null;
    completed_date?: string | null;
    completed_at?: string | null;
    courses: { name: string } | null;
}

interface Props {
    open: boolean;
    student: Student;
    enrollment: StudentDocEnrollment;
    onClose: () => void;
    onOpenStudio?: (courseId: string, courseDate?: string, status?: 'confirmed' | 'completed') => void;
}

/**
 * Quick 1-click document generator for a single student enrollment from StudentDetail.
 * Renders any active Word template directly to .docx or .pdf without leaving the drawer.
 */
export default function StudentDocumentModal({ open, student, enrollment, onClose, onOpenStudio }: Props) {
    const queryClient = useQueryClient();
    const [busyKey, setBusyKey] = useState<string | null>(null);

    const { data: templates = [], isLoading: templatesLoading } = useQuery({
        queryKey: ['doc_templates'],
        queryFn: fetchDocumentTemplates,
        enabled: open,
        staleTime: 60_000,
    });

    const { data: variables = [] } = useQuery({
        queryKey: ['doc_custom_vars'],
        queryFn: fetchTemplateVariables,
        enabled: open,
        staleTime: 60_000,
    });

    const cachedCourses = queryClient.getQueryData<Course[]>(['courses']);
    const course = cachedCourses?.find(c => c.id === enrollment.course_id);

    const { presetIds, orderedTemplates } = useMemo(() => {
        const active = templates.filter(t => t.is_active);
        const preset = coursePreset(active, course?.template_ids);
        const pIds = new Set(preset.state === 'preset' ? preset.templates.map(t => t.id) : []);
        const sorted = [...active].sort((a, b) => {
            const aIn = pIds.has(a.id) ? 0 : 1;
            const bIn = pIds.has(b.id) ? 0 : 1;
            if (aIn !== bIn) return aIn - bIn;
            return templateLabel(a).localeCompare(templateLabel(b));
        });
        return { presetIds: pIds, orderedTemplates: sorted };
    }, [templates, course?.template_ids]);

    const courseDate = (enrollment.completed_date || enrollment.confirmed_date || enrollment.invited_date || '').slice(0, 10) || undefined;

    const handleDownload = async (tpl: DocumentTemplate, format: DocumentOutputFormat) => {
        const key = `${tpl.id}:${format}`;
        if (busyKey) return;
        setBusyKey(key);
        try {
            const enrollmentWithRel: EnrollmentWithRelations = {
                id: enrollment.id,
                student_id: enrollment.student_id,
                course_id: enrollment.course_id,
                status: enrollment.status,
                course_variant: enrollment.course_variant,
                notes: enrollment.notes ?? null,
                is_priority: Boolean(enrollment.is_priority),
                response_days: enrollment.response_days ?? null,
                created_at: enrollment.created_at,
                updated_at: enrollment.created_at,
                confirmed_date: enrollment.confirmed_date,
                confirmed_at: enrollment.confirmed_at ?? null,
                invited_date: enrollment.invited_date,
                invited_at: enrollment.invited_at ?? null,
                completed_date: enrollment.completed_date ?? null,
                completed_at: enrollment.completed_at ?? null,
                students: student,
                courses: course ?? {
                    id: enrollment.course_id,
                    name: enrollment.courses?.name || 'Course',
                    created_at: enrollment.created_at,
                    template_ids: null,
                },
            };
            const [buffer, context] = await Promise.all([
                fetchTemplateBuffer(tpl.storage_path),
                fetchDocContext([enrollmentWithRel]),
            ]);
            const { customVariables, dateVariables } = variablesForArchive(variables);
            const rendered = await renderSinglePreview({
                kind: 'word',
                templateName: templateLabel(tpl),
                buffer,
                enrollment: enrollmentWithRel,
                context,
                customVariables,
                dateVariables,
            });
            if (format === 'pdf') {
                const pdfBytes = await docxBufferToPdfBytes(rendered.buffer, templateLabel(tpl));
                const pdfName = rendered.fileName.replace(/\.docx$/i, '.pdf');
                downloadBlob(new Blob([pdfBytes as BlobPart], { type: PDF_MIME }), pdfName);
                notify({ message: `Downloaded ${pdfName}`, type: 'success' });
            } else {
                downloadBlob(new Blob([rendered.buffer], { type: DOCX_MIME }), rendered.fileName);
                notify({ message: `Downloaded ${rendered.fileName}`, type: 'success' });
            }
        } catch (err) {
            console.error('Single student document generation failed:', err);
            notify({ message: errorMessage(err, 'Could not generate document'), type: 'error' });
        } finally {
            setBusyKey(null);
        }
    };

    const studioStatus: 'confirmed' | 'completed' = enrollment.status === 'completed' ? 'completed' : 'confirmed';

    return (
        <Modal
            open={open}
            onClose={() => !busyKey && onClose()}
            dismissible={!busyKey}
            title="Generate single document"
            subtitle={`${fullName(student)} · ${enrollment.courses?.name || 'Course'}${courseDate ? ` (${formatDisplayDate(courseDate)})` : ''}`}
            icon={FileText}
            tone="brand"
            size="md"
            labelId="student-doc-modal-title"
            footer={
                <>
                    {onOpenStudio && (
                        <Button
                            variant="ghost"
                            disabled={!!busyKey}
                            onClick={() => {
                                onClose();
                                onOpenStudio(enrollment.course_id, courseDate, studioStatus);
                            }}
                            className="mr-auto"
                        >
                            <ExternalLink size={14} />
                            Open Documents Studio
                        </Button>
                    )}
                    <Button variant="secondary" disabled={!!busyKey} onClick={onClose}>Close</Button>
                </>
            }
        >
            {templatesLoading ? (
                <SkeletonRows rows={3} />
            ) : orderedTemplates.length === 0 ? (
                <EmptyState
                    bare
                    icon={<FileText size={22} />}
                    title="No active Word templates"
                    description="Upload a Word (.docx) template in Documents → Templates first."
                />
            ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
                    {orderedTemplates.map(tpl => {
                        const label = templateLabel(tpl);
                        const isPreset = presetIds.has(tpl.id);
                        const docxBusy = busyKey === `${tpl.id}:docx`;
                        const pdfBusy = busyKey === `${tpl.id}:pdf`;
                        return (
                            <div
                                key={tpl.id}
                                className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl border border-border-subtle bg-surface-elevated/40 hover:bg-surface-elevated/75 transition-colors"
                            >
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-sm font-medium text-primary truncate">{label}</span>
                                        {isPreset && <Badge tone="brand" shape="pill">Course preset</Badge>}
                                    </div>
                                    {tpl.description && (
                                        <p className="text-xs text-muted truncate mt-0.5">{tpl.description}</p>
                                    )}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={!!busyKey}
                                        onClick={() => void handleDownload(tpl, 'docx')}
                                        title={`Download ${label} as Word (.docx)`}
                                    >
                                        {docxBusy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                                        .docx
                                    </Button>
                                    <Button
                                        variant="brand-soft"
                                        size="sm"
                                        disabled={!!busyKey}
                                        onClick={() => void handleDownload(tpl, 'pdf')}
                                        title={`Download ${label} as PDF (.pdf)`}
                                    >
                                        {pdfBusy ? <Loader2 size={12} className="animate-spin" /> : <FileType2 size={12} />}
                                        .pdf
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </Modal>
    );
}

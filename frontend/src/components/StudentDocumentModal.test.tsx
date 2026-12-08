import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import StudentDocumentModal, { type StudentDocEnrollment } from './StudentDocumentModal';
import { downloadBlob } from '../lib/download';
import { notify } from '../lib/toast';
import type { Course, DocumentTemplate, Student } from '../lib/types';

const docMocks = vi.hoisted(() => ({
    templates: [] as DocumentTemplate[],
    renderSinglePreview: vi.fn(),
    fetchTemplateBuffer: vi.fn(),
    fetchDocContext: vi.fn(),
}));

vi.mock('../lib/documentUtils', async () => {
    const actual = await vi.importActual<typeof import('../lib/documentUtils')>('../lib/documentUtils');
    return {
        ...actual,
        fetchDocumentTemplates: vi.fn(async () => docMocks.templates),
        fetchTemplateVariables: vi.fn(async () => []),
        fetchTemplateBuffer: (...args: unknown[]) => docMocks.fetchTemplateBuffer(...args),
        fetchDocContext: (...args: unknown[]) => docMocks.fetchDocContext(...args),
        renderSinglePreview: (...args: unknown[]) => docMocks.renderSinglePreview(...args),
    };
});

vi.mock('../lib/download', () => ({ downloadBlob: vi.fn() }));
vi.mock('../lib/toast', () => ({ notify: vi.fn() }));

const student: Student = {
    id: 's1',
    first_name: 'Ihor',
    last_name: 'Vasyliev',
    email: 'ihor@example.com',
    phone: '+353871234567',
    address: '2 Glen View',
    eircode: 'T23 Y2Y4',
    dob: '1992-06-08',
    created_at: '2026-01-01T00:00:00Z',
};

const enrollment: StudentDocEnrollment = {
    id: 'e1',
    student_id: 's1',
    course_id: 'c1',
    status: 'confirmed',
    course_variant: null,
    created_at: '2026-01-01T00:00:00Z',
    confirmed_date: '2026-12-08',
    invited_date: null,
    completed_date: null,
    courses: { name: 'FORKLIFT' },
};

function renderModal() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const courses: Course[] = [{ id: 'c1', name: 'FORKLIFT', created_at: '2026-01-01', template_ids: ['t2'] }];
    queryClient.setQueryData(['courses'], courses);
    return render(
        <QueryClientProvider client={queryClient}>
            <StudentDocumentModal open student={student} enrollment={enrollment} onClose={vi.fn()} />
        </QueryClientProvider>,
    );
}

describe('StudentDocumentModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        docMocks.templates = [
            { id: 't1', name: 'inter.docx', storage_path: 'inter.docx', is_active: true, created_at: '', updated_at: '' },
            { id: 't2', name: 'PAP Template IV.docx', storage_path: 'pap.docx', is_active: true, created_at: '', updated_at: '' },
        ];
        docMocks.fetchTemplateBuffer.mockResolvedValue(new ArrayBuffer(8));
        docMocks.fetchDocContext.mockResolvedValue({});
        docMocks.renderSinglePreview.mockResolvedValue({
            buffer: new ArrayBuffer(16),
            fileName: 'Ihor_Vasyliev_PAP_Template_IV.docx',
            unknownTags: [],
        });
    });

    it('lists course presets first, offers .docx download only, and downloads the filled document', async () => {
        renderModal();

        expect(await screen.findByText('PAP Template IV.docx')).toBeInTheDocument();
        expect(screen.getByText('Course preset')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /\.pdf/i })).not.toBeInTheDocument();

        const docxButtons = screen.getAllByRole('button', { name: /\.docx/i });
        expect(docxButtons).toHaveLength(2);
        expect(docxButtons[0]).toHaveAttribute('title', 'Download PAP Template IV.docx as Word (.docx)');

        fireEvent.click(docxButtons[0]);

        await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
        expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Ihor_Vasyliev_PAP_Template_IV.docx');
        expect(notify).toHaveBeenCalledWith({ message: 'Downloaded Ihor_Vasyliev_PAP_Template_IV.docx', type: 'success' });
    });
});

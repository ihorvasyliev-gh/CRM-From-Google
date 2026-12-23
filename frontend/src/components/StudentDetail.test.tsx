import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import StudentDetail from './StudentDetail';
import type { Student, EmploymentStatusRow } from '../lib/types';

const mockDb = vi.hoisted(() => ({
    enrollments: [] as Record<string, unknown>[],
    schedule: [] as Record<string, unknown>[],
    employmentStatus: [] as EmploymentStatusRow[],
    upsertCalls: [] as { table: string; payload: Record<string, unknown>; options?: Record<string, unknown> }[],
    updateCalls: [] as { table: string; payload: Record<string, unknown> }[],
    deleteCalls: [] as { table: string; column: string; value: unknown }[],
}));

vi.mock('../lib/supabase', () => ({
    supabase: {
        rpc: vi.fn(async (name: string) => (name === 'get_public_course_schedule'
            ? { data: mockDb.schedule, error: null }
            : { data: null, error: { code: 'PGRST202', message: 'no such function' } })),
        from: vi.fn((table: string) => ({
            select: vi.fn(() => ({
                eq: vi.fn(() => ({
                    order: vi.fn().mockImplementation(async () => {
                        if (table === 'enrollments') return { data: mockDb.enrollments, error: null };
                        if (table === 'employment_status') return { data: mockDb.employmentStatus, error: null };
                        return { data: [], error: null };
                    }),
                    single: vi.fn().mockResolvedValue({ data: null, error: null }),
                })),
                order: vi.fn().mockResolvedValue({ data: [], error: null }),
            })),
            upsert: vi.fn((payload: Record<string, unknown>, options?: Record<string, unknown>) => {
                mockDb.upsertCalls.push({ table, payload, options });
                return Promise.resolve({ error: null });
            }),
            update: vi.fn((payload: Record<string, unknown>) => {
                mockDb.updateCalls.push({ table, payload });
                return {
                    eq: vi.fn().mockResolvedValue({ error: null }),
                    in: vi.fn().mockResolvedValue({ error: null }),
                };
            }),
            delete: vi.fn(() => ({
                eq: vi.fn((column: string, value: unknown) => {
                    mockDb.deleteCalls.push({ table, column, value });
                    return Promise.resolve({ error: null });
                }),
            })),
        })),
    },
}));

vi.mock('../hooks/useApprovals', () => ({
    useApproveCompletion: () => ({
        mutateAsync: vi.fn().mockResolvedValue({}),
        isPending: false,
    }),
    useRejectCompletion: () => ({
        mutateAsync: vi.fn().mockResolvedValue({}),
        isPending: false,
    }),
}));

const mockStudent: Student = {
    id: 'student-123',
    first_name: 'John',
    last_name: 'Doe',
    email: 'john.doe@example.com',
    phone: '+353871234567',
    address: '123 Main Street',
    eircode: 'T12AB34',
    dob: '1995-05-15',
    created_at: '2026-01-01T00:00:00Z',
};

function renderWithQueryClient(ui: React.ReactElement) {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
        },
    });
    return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe('StudentDetail Component', () => {
    const mockOnClose = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        mockDb.enrollments = [];
        mockDb.schedule = [];
        mockDb.employmentStatus = [];
        mockDb.upsertCalls = [];
        mockDb.updateCalls = [];
        mockDb.deleteCalls = [];
    });

    it('renders student details with correct container animation classes', () => {
        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        expect(screen.getByText('John Doe')).toBeInTheDocument();
        expect(screen.getByText('john.doe@example.com')).toBeInTheDocument();

        // The outer overlay must have overflow-hidden to prevent horizontal scroll during slide-in
        const backdrop = screen.getByText('John Doe').closest('.fixed.inset-0');
        expect(backdrop).not.toBeNull();
        expect(backdrop?.className).toContain('overflow-hidden');
        expect(backdrop?.className).toContain('animate-fadeIn');
        expect(backdrop?.className).toContain('sm:justify-end');

        // The inner card must have sm:animate-slideInRight to slide in from screen edge without translate(-50%) glitch
        const card = screen.getByText('John Doe').closest('.animate-slideUp');
        expect(card).not.toBeNull();
        expect(card?.className).toContain('sm:animate-slideInRight');
        expect(card?.className).toContain('animate-slideUp');
    });

    it('renders close button and responds to click', () => {
        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        // Backdrop click closes (the panel is portaled to <body>, the backdrop just before it)
        const backdropBg = screen.getByRole('dialog').previousElementSibling;
        expect(backdropBg).not.toBeNull();
        fireEvent.click(backdropBg!);
        expect(mockOnClose).toHaveBeenCalled();
    });

    it('hides Employment Outcome section when student has no completed enrollments and no employment_status row', async () => {
        mockDb.enrollments = [
            {
                id: 'en-1',
                student_id: mockStudent.id,
                course_id: 'course-1',
                status: 'confirmed',
                course_variant: null,
                created_at: '2026-02-01T00:00:00Z',
                confirmed_date: '2026-02-10',
                confirmed_at: '2026-02-01T00:00:00Z',
                invited_date: null,
                invited_dates: null,
                invited_at: null,
                courses: { name: 'Safe Pass' },
            },
        ];

        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        expect(await screen.findByText('Safe Pass')).toBeInTheDocument();
        expect(screen.queryByText('Employment Outcome')).not.toBeInTheDocument();
    });

    it('shows Employment Outcome section for a graduate with badges and opens OutcomeEditModal on Edit click', async () => {
        mockDb.enrollments = [
            {
                id: 'en-1',
                student_id: mockStudent.id,
                course_id: 'course-1',
                status: 'completed',
                course_variant: null,
                created_at: '2026-02-01T00:00:00Z',
                confirmed_date: '2026-02-10',
                confirmed_at: '2026-02-01T00:00:00Z',
                invited_date: null,
                invited_dates: null,
                invited_at: null,
                completed_date: '2026-02-10',
                courses: { name: 'Manual Handling' },
            },
        ];
        mockDb.employmentStatus = [
            {
                id: 'es-1',
                student_id: mockStudent.id,
                email: mockStudent.email,
                status: 'responded',
                is_working: true,
                started_month: '2026-03',
                field_of_work: 'Hospitality',
                employment_type: 'full_time',
                last_invited_at: '2026-03-01T10:00:00Z',
                last_responded_at: '2026-04-10T10:00:00Z',
                called_no_answer_at: null,
            },
        ];

        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        expect(await screen.findByText('Employment Outcome')).toBeInTheDocument();
        expect(screen.getByText('Responded')).toBeInTheDocument();
        expect(screen.getByText(/Working · Full-time/)).toBeInTheDocument();
        expect(screen.getByText('in Hospitality')).toBeInTheDocument();
        expect(screen.getByText('Since Mar 2026')).toBeInTheDocument();
        expect(screen.getByText(/Updated 10 Apr 2026/)).toBeInTheDocument();
        // Call mark button is hidden when already responded
        expect(screen.queryByRole('button', { name: /called, no answer/i })).not.toBeInTheDocument();

        // Clicking Edit opens OutcomeEditModal
        fireEvent.click(screen.getByTitle('Edit employment outcome'));
        expect(await screen.findByText('Edit Employment Status')).toBeInTheDocument();

        // Saving from OutcomeEditModal upserts employment_status and clears called_no_answer_at
        fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
        await waitFor(() => {
            expect(mockDb.upsertCalls).toHaveLength(1);
        });
        expect(mockDb.upsertCalls[0]).toEqual({
            table: 'employment_status',
            payload: expect.objectContaining({
                student_id: mockStudent.id,
                email: mockStudent.email,
                status: 'responded',
                is_working: true,
                started_month: '2026-03',
                field_of_work: 'Hospitality',
                employment_type: 'full_time',
                called_no_answer_at: null,
                last_responded_at: expect.any(String),
            }),
            options: { onConflict: 'student_id' },
        });
    });

    it('shows CallMarkButton when not responded and preserves call mark when resetting status to not_contacted', async () => {
        mockDb.employmentStatus = [
            {
                id: 'es-2',
                student_id: mockStudent.id,
                email: mockStudent.email,
                status: 'pending',
                is_working: null,
                started_month: null,
                field_of_work: null,
                employment_type: null,
                last_invited_at: '2026-04-02T09:00:00Z',
                last_responded_at: null,
                called_no_answer_at: '2026-04-05T12:00:00Z',
            },
        ];

        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        expect(await screen.findByText('Employment Outcome')).toBeInTheDocument();
        expect(screen.getByText('Pending')).toBeInTheDocument();
        expect(screen.getByText(/Sent 2 Apr 2026/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /called, no answer/i })).toBeInTheDocument();

        // Resetting to Not contacted keeps the row (updates instead of deleting) so called_no_answer_at isn't lost
        fireEvent.click(screen.getByTitle('Edit employment outcome'));
        expect(await screen.findByText('Edit Employment Status')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Not contacted' }));
        fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

        await waitFor(() => {
            expect(mockDb.updateCalls).toHaveLength(1);
        });
        expect(mockDb.deleteCalls).toHaveLength(0);
        expect(mockDb.updateCalls[0]).toEqual({
            table: 'employment_status',
            payload: {
                status: 'not_contacted',
                is_working: null,
                started_month: null,
                field_of_work: null,
                employment_type: null,
                last_invited_at: null,
                last_responded_at: null,
            },
        });
    });

    it('toggles CallMarkButton for a graduate with no outcome row yet', async () => {
        mockDb.enrollments = [
            {
                id: 'en-2',
                student_id: mockStudent.id,
                course_id: 'course-1',
                status: 'completed',
                course_variant: null,
                created_at: '2026-02-01T00:00:00Z',
                confirmed_date: null,
                confirmed_at: null,
                invited_date: null,
                invited_dates: null,
                invited_at: null,
                courses: { name: 'First Aid' },
            },
        ];

        renderWithQueryClient(
            <StudentDetail
                student={mockStudent}
                onClose={mockOnClose}
            />
        );

        expect(await screen.findByText('Employment Outcome')).toBeInTheDocument();
        expect(screen.getByText('Not contacted')).toBeInTheDocument();
        expect(screen.getByText('No data')).toBeInTheDocument();

        const callBtn = screen.getByRole('button', { name: /mark john doe as called, no answer/i });
        fireEvent.click(callBtn);

        await waitFor(() => {
            expect(mockDb.upsertCalls).toHaveLength(1);
            expect(mockDb.updateCalls).toHaveLength(1);
        });
        expect(mockDb.upsertCalls[0]).toEqual({
            table: 'employment_status',
            payload: { student_id: mockStudent.id, email: mockStudent.email, status: 'not_contacted' },
            options: { onConflict: 'student_id', ignoreDuplicates: true },
        });
        expect(mockDb.updateCalls[0]).toEqual({
            table: 'employment_status',
            payload: { called_no_answer_at: expect.any(String), call_attempts: 1 },
        });
    });

    const enrollmentRow = (id: string, status: string, course: string) => ({
        id,
        student_id: mockStudent.id,
        course_id: `course-${id}`,
        status,
        course_variant: null,
        created_at: '2026-02-01T00:00:00Z',
        confirmed_date: null,
        confirmed_at: null,
        invited_date: null,
        invited_dates: null,
        invited_at: null,
        courses: { name: course },
    });

    it('lists active enrollments first, with a summary by status in the header', async () => {
        mockDb.enrollments = [
            enrollmentRow('1', 'withdrawn', 'Forklift'),
            enrollmentRow('2', 'completed', 'Safe Pass'),
            enrollmentRow('3', 'requested', 'Barista Skills'),
        ];
        renderWithQueryClient(<StudentDetail student={mockStudent} onClose={mockOnClose} />);

        await screen.findByRole('button', { name: 'Forklift' });
        const names = screen.getAllByTitle('View in Enrollment Board').map(b => b.textContent);
        expect(names).toEqual(['Barista Skills', 'Safe Pass', 'Forklift']);
        expect(screen.getByTitle('Go to enrollments')).toHaveTextContent('1 requested · 1 completed · 1 withdrawn');
    });

    it('confirms a requested enrollment for the soonest course date with a place left', async () => {
        const date = (day: string, confirmed: number) => ({
            course_name: 'Barista Skills', max_capacity: 10, queue_count: 0, queue_languages: null,
            course_date: day, start_time: null, end_time: null, location: null, days: null, confirmed_count: confirmed,
        });
        mockDb.schedule = [date('2099-03-02', 10), date('2099-03-09', 4)];
        mockDb.enrollments = [enrollmentRow('1', 'requested', 'Barista Skills')];
        renderWithQueryClient(<StudentDetail student={mockStudent} onClose={mockOnClose} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        // The full date is offered but not suggested
        expect(await screen.findByRole('button', { name: /10\/10 full/ })).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(await screen.findByRole('button', { name: /^Confirm for .*9 Mar/ }));

        await waitFor(() => expect(mockDb.updateCalls).toEqual([
            { table: 'enrollments', payload: expect.objectContaining({ status: 'confirmed', confirmed_date: '2099-03-09' }) },
        ]));
        // The course remembers the date, as when confirming on the board
        await waitFor(() => expect(mockDb.upsertCalls).toEqual([
            { table: 'invite_dates', payload: { course_id: 'course-1', invite_date: '2099-03-09' }, options: { onConflict: 'course_id,invite_date' } },
        ]));
        expect(screen.queryByRole('group', { name: 'Confirm for a course date' })).not.toBeInTheDocument();
    });

    it('returns a withdrawn enrollment to the queue instead of offering to withdraw it', async () => {
        mockDb.enrollments = [enrollmentRow('1', 'withdrawn', 'Forklift')];
        renderWithQueryClient(<StudentDetail student={mockStudent} onClose={mockOnClose} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Back to queue' }));
        await waitFor(() => expect(mockDb.updateCalls).toEqual([
            { table: 'enrollments', payload: expect.objectContaining({ status: 'requested' }) },
        ]));
    });

    it('asks in a confirm dialog before deleting an enrollment', async () => {
        mockDb.enrollments = [
            {
                id: 'en-9',
                student_id: mockStudent.id,
                course_id: 'course-1',
                status: 'requested',
                course_variant: null,
                created_at: '2026-02-01T00:00:00Z',
                confirmed_date: null,
                confirmed_at: null,
                invited_date: null,
                invited_dates: null,
                invited_at: null,
                courses: { name: 'Barista Skills' },
            },
        ];
        renderWithQueryClient(<StudentDetail student={mockStudent} onClose={mockOnClose} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Delete the Barista Skills enrollment' }));
        const dialog = await screen.findByRole('alertdialog');
        expect(dialog).toHaveTextContent('John Doe will be taken off Barista Skills');
        expect(mockDb.deleteCalls).toHaveLength(0);

        fireEvent.click(screen.getByRole('button', { name: 'Delete enrollment' }));
        await waitFor(() => expect(mockDb.deleteCalls).toEqual([{ table: 'enrollments', column: 'id', value: 'en-9' }]));
    });

    it('shows In IRIS header badge, IRIS ID field, and clickable Open in IRIS link when linked', () => {
        const irisStudent = {
            ...mockStudent,
            iris_id: '26/17-1/00987',
            iris_url: 'https://sicap.crm4.dynamics.com/main.aspx?appid=app-1&pagetype=entityrecord&etn=contact&id=stu-1',
        };
        renderWithQueryClient(<StudentDetail student={irisStudent} onClose={mockOnClose} />);

        expect(screen.getByText('26/17-1/00987')).toBeInTheDocument();
        const headerBadge = screen.getByRole('link', { name: /^In IRIS$/i });
        expect(headerBadge).toHaveAttribute('href', irisStudent.iris_url);
        const openBtn = screen.getByRole('link', { name: /Open in IRIS/i });
        expect(openBtn).toHaveAttribute('href', irisStudent.iris_url);
        expect(openBtn).toHaveAttribute('target', '_blank');
    });

    it('labels its close button', () => {
        renderWithQueryClient(<StudentDetail student={mockStudent} onClose={mockOnClose} />);
        fireEvent.click(screen.getByRole('button', { name: 'Close student details' }));
        expect(mockOnClose).toHaveBeenCalled();
    });
});

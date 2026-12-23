import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import CourseList from './CourseList';
import { supabase } from '../lib/supabase';
import { subscribeToasts, type ToastData } from '../lib/toast';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', () => ({
    useNavigate: () => mockNavigate,
    useLocation: () => ({ pathname: '/courses', state: null }),
}));

vi.mock('../lib/supabase', () => ({
    supabase: {
        from: vi.fn(),
        // Without the counting function (migration 44) the page counts enrollments itself
        rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'function get_course_enrollment_counts does not exist' } }),
    },
}));

function renderWithClient(ui: React.ReactElement) {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            {ui}
        </QueryClientProvider>
    );
}

describe('CourseList Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (supabase.rpc as any).mockResolvedValue({ data: null, error: { message: 'no such function' } });
    });

    const mockCourses = [
        { id: 'course-1', name: 'Patient moving and handling', created_at: '2026-01-01T00:00:00Z' },
        { id: 'course-2', name: 'Manual Handling', created_at: '2026-01-01T00:00:00Z' },
    ];

    const mockEnrollments = [
        // Patient moving and handling: 1 completed, 2 confirmed, 1 invited, 3 requested, 1 withdrawn = total 8
        { id: 'en-1', course_id: 'course-1', status: 'completed', student_id: 'st-1', created_at: '2026-01-01' },
        { id: 'en-2', course_id: 'course-1', status: 'confirmed', student_id: 'st-2', created_at: '2026-01-02' },
        { id: 'en-3', course_id: 'course-1', status: 'confirmed', student_id: 'st-3', created_at: '2026-01-03' },
        { id: 'en-4', course_id: 'course-1', status: 'invited', student_id: 'st-4', created_at: '2026-01-04' },
        { id: 'en-5', course_id: 'course-1', status: 'requested', student_id: 'st-5', created_at: '2026-01-05' },
        { id: 'en-6', course_id: 'course-1', status: 'requested', student_id: 'st-6', created_at: '2026-01-06' },
        { id: 'en-7', course_id: 'course-1', status: 'requested', student_id: 'st-7', created_at: '2026-01-07' },
        { id: 'en-8', course_id: 'course-1', status: 'withdrawn', student_id: 'st-8', created_at: '2026-01-08' },
        // Manual Handling: 5 requested = total 5
        { id: 'en-9', course_id: 'course-2', status: 'requested', student_id: 'st-9', created_at: '2026-01-09' },
        { id: 'en-10', course_id: 'course-2', status: 'requested', student_id: 'st-10', created_at: '2026-01-10' },
        { id: 'en-11', course_id: 'course-2', status: 'requested', student_id: 'st-11', created_at: '2026-01-11' },
        { id: 'en-12', course_id: 'course-2', status: 'requested', student_id: 'st-12', created_at: '2026-01-12' },
        { id: 'en-13', course_id: 'course-2', status: 'requested', student_id: 'st-13', created_at: '2026-01-13' },
    ];

    const mockTables = () => {
        (supabase.from as any).mockImplementation((table: string) => ({
            select: vi.fn().mockReturnValue({
                order: table === 'courses'
                    ? vi.fn().mockResolvedValue({ data: mockCourses, error: null })
                    : vi.fn().mockReturnValue({
                        order: vi.fn().mockReturnValue({ range: vi.fn().mockResolvedValue({ data: mockEnrollments, error: null }) }),
                    }),
            }),
        }));
    };

    it('shows the next date and its places, opens the board on it, and sorts by it', async () => {
        mockTables();
        (supabase.rpc as any).mockImplementation(async (name: string) => (name === 'get_public_course_schedule'
            ? {
                data: [{
                    course_name: 'Patient moving and handling', max_capacity: 12, queue_count: 3, queue_languages: null,
                    course_date: '2099-03-02', start_time: null, end_time: null, location: null, days: null, confirmed_count: 2,
                }],
                error: null,
            }
            : { data: null, error: { message: 'no such function' } }));

        const { unmount } = renderWithClient(<CourseList />);
        fireEvent.click(await screen.findByRole('button', { name: /2 Mar.*2\/12 confirmed/ }));
        expect(mockNavigate).toHaveBeenCalledTimes(1);
        expect(mockNavigate).toHaveBeenCalledWith('/enrollments', { state: { courseId: 'course-1', courseDate: '2099-03-02' } });
        expect(screen.getByText('No date planned')).toBeInTheDocument();

        const titles = () => screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent);
        expect(titles()).toEqual(['Manual Handling', 'Patient moving and handling']);
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'next' } });
        expect(titles()).toEqual(['Patient moving and handling', 'Manual Handling']);

        // The order chosen is still there when the page is opened again
        unmount();
        renderWithClient(<CourseList />);
        await screen.findByText('Manual Handling');
        expect(screen.getByRole('combobox')).toHaveValue('next');
        window.localStorage.clear();
        window.sessionStorage.clear();
    });

    it('accurately renders course list with total enrolled counts and breakdown numbers', async () => {
        (supabase.from as any).mockImplementation((table: string) => {
            if (table === 'courses') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockResolvedValue({ data: mockCourses, error: null }),
                    }),
                };
            }
            if (table === 'enrollments') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockReturnValue({
                            order: vi.fn().mockReturnValue({
                                range: vi.fn().mockResolvedValue({ data: mockEnrollments, error: null }),
                            }),
                        }),
                    }),
                };
            }
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        });

        renderWithClient(<CourseList />);

        // Expect course cards to be rendered
        await waitFor(() => {
            expect(screen.getByText('Patient moving and handling')).toBeInTheDocument();
            expect(screen.getByText('Manual Handling')).toBeInTheDocument();
        });

        // Total students count
        expect(screen.getByText('8')).toBeInTheDocument();
        expect(screen.getByText('5')).toBeInTheDocument();

        // Breakdown items for Patient moving and handling
        expect(screen.getByText('1 Completed')).toBeInTheDocument();
        expect(screen.getByText('2 Confirmed')).toBeInTheDocument();
        expect(screen.getByText('1 Invited')).toBeInTheDocument();
        expect(screen.getByText('3 Requested')).toBeInTheDocument();
        expect(screen.getByText('1 Withdrawn')).toBeInTheDocument();

        // Breakdown items for Manual Handling
        expect(screen.getByText('5 Requested')).toBeInTheDocument();
    });

    it('navigates to /enrollments with courseId filter when course card is clicked', async () => {
        (supabase.from as any).mockImplementation((table: string) => {
            if (table === 'courses') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockResolvedValue({ data: mockCourses, error: null }),
                    }),
                };
            }
            if (table === 'enrollments') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockReturnValue({
                            order: vi.fn().mockReturnValue({
                                range: vi.fn().mockResolvedValue({ data: mockEnrollments, error: null }),
                            }),
                        }),
                    }),
                };
            }
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        });

        renderWithClient(<CourseList />);

        await waitFor(() => {
            expect(screen.getByText('Patient moving and handling')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText('Patient moving and handling'));

        expect(mockNavigate).toHaveBeenCalledWith('/enrollments', {
            state: { courseId: 'course-1' },
        });
    });

    it('uses get_course_enrollment_counts RPC when available', async () => {
        const mockRpc = vi.fn().mockResolvedValue({
            data: [
                {
                    course_id: 'course-1',
                    total: 10,
                    requested: 4,
                    invited: 2,
                    confirmed: 3,
                    completed: 1,
                    withdrawn: 0,
                    rejected: 0,
                },
                {
                    course_id: 'course-2',
                    total: 6,
                    requested: 6,
                    invited: 0,
                    confirmed: 0,
                    completed: 0,
                    withdrawn: 0,
                    rejected: 0,
                },
            ],
            error: null,
        });

        (supabase as any).rpc = mockRpc;
        (supabase.from as any).mockImplementation((table: string) => {
            if (table === 'courses') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockResolvedValue({ data: mockCourses, error: null }),
                    }),
                };
            }
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        });

        renderWithClient(<CourseList />);

        await waitFor(() => {
            expect(screen.getByText('Patient moving and handling')).toBeInTheDocument();
            expect(screen.getByText('10')).toBeInTheDocument();
            expect(screen.getByText('6')).toBeInTheDocument();
        });

        expect(mockRpc).toHaveBeenCalledWith('get_course_enrollment_counts');
    });

    it('switches the English level in one click and offers to switch it back', async () => {
        const update = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
        (supabase.from as any).mockImplementation((table: string) => {
            if (table === 'courses') {
                return {
                    select: vi.fn().mockReturnValue({
                        order: vi.fn().mockResolvedValue({ data: mockCourses, error: null }),
                    }),
                    update,
                };
            }
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        });
        const toasts: ToastData[] = [];
        const unsubscribe = subscribeToasts(t => toasts.push(t));

        renderWithClient(<CourseList />);
        await waitFor(() => expect(screen.getAllByText('Standard letter')).toHaveLength(2));

        fireEvent.click(screen.getAllByText('Standard letter')[0]);
        await waitFor(() => expect(toasts).toHaveLength(1));
        expect(update).toHaveBeenLastCalledWith({ requires_english: true });
        expect(screen.getByText('High English letter')).toBeInTheDocument();
        // The card's click (open the board) is not triggered
        expect(mockNavigate).not.toHaveBeenCalled();

        toasts[0].action!.onClick();
        await waitFor(() => expect(update).toHaveBeenLastCalledWith({ requires_english: false }));
        await waitFor(() => expect(screen.getAllByText('Standard letter')).toHaveLength(2));
        // Undoing does not offer another undo
        expect(toasts[1].action).toBeUndefined();
        unsubscribe();
    });

    it('tells how many enrollments a delete will remove', async () => {
        (supabase.from as any).mockImplementation((table: string) => {
            if (table === 'courses') {
                return { select: vi.fn().mockReturnValue({ order: vi.fn().mockResolvedValue({ data: [mockCourses[0]], error: null }) }) };
            }
            return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
        });
        (supabase.rpc as any).mockResolvedValue({
            data: [{ course_id: 'course-1', total: 12, requested: 12, invited: 0, confirmed: 0, completed: 0, withdrawn: 0, rejected: 0 }],
            error: null,
        });
        renderWithClient(<CourseList />);
        await waitFor(() => expect(screen.getByText('12')).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: 'Delete Patient moving and handling' }));
        expect(await screen.findByText(/12 enrollments will be deleted too/)).toBeInTheDocument();
    });
});

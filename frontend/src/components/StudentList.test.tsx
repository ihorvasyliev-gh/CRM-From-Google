import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import StudentList from './StudentList';
import { Student } from '../lib/types';

const mockStudents: Student[] = [
    {
        id: 'stu-1',
        first_name: 'Alice',
        last_name: 'Wonderland',
        email: 'alice@example.com',
        phone: '+353871112233',
        address: '10 Rabbit Hole Way',
        eircode: 'D01AB12',
        dob: '1998-04-12',
        iris_id: '26/17-1/00987',
        iris_url: 'https://sicap.crm4.dynamics.com/main.aspx?appid=app-1&pagetype=entityrecord&etn=contact&id=stu-1',
        created_at: '2026-05-10T12:00:00Z',
    },
    {
        id: 'stu-2',
        first_name: 'Bob',
        last_name: 'Marley',
        email: 'bob@example.com',
        phone: '+353874445566',
        address: '5 Kingston Blvd',
        eircode: 'D02XY34',
        dob: '1985-02-06',
        eligibility: 'not_eligible',
        not_eligible: 'working',
        created_at: '2026-06-15T09:30:00Z',
    },
];

vi.mock('../lib/supabase', () => ({
    supabase: {
        from: vi.fn(() => ({
            select: vi.fn(() => ({
                // .order('created_at').order('id').range()
                order: vi.fn(function order() {
                    return {
                        order,
                        range: vi.fn().mockResolvedValue({
                            data: mockStudents,
                            count: mockStudents.length,
                            error: null,
                        }),
                    };
                }),
                eq: vi.fn(() => ({
                    order: vi.fn().mockResolvedValue({ data: [] }),
                })),
            })),
            delete: vi.fn(() => ({
                eq: vi.fn().mockResolvedValue({ error: null }),
            })),
        })),
    },
}));

function renderStudentList() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={queryClient}>
            <StudentList />
        </QueryClientProvider>
    );
}

describe('StudentList Responsive Mobile Cards & Desktop Table', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.innerWidth = 1024;
        window.dispatchEvent(new Event('resize'));
    });

    it('renders desktop table only (no duplicate mobile card DOM) on desktop viewports', async () => {
        renderStudentList();

        // Single branch: Alice Wonderland appears once (in desktop table, not duplicated in hidden mobile cards)
        const aliceNames = await screen.findAllByText(/Alice Wonderland/i);
        expect(aliceNames).toHaveLength(1);
        expect(screen.queryByText(/Joined 10 May 2026/i)).not.toBeInTheDocument();

        const waLinks = screen.getAllByLabelText('Chat on WhatsApp');
        expect(waLinks).toHaveLength(2);
        expect(waLinks[0].getAttribute('href')).toContain('wa.me/353871112233');

        // IRIS column shows "In IRIS" badge and clickable link for Alice
        expect(screen.getByRole('columnheader', { name: /^IRIS/ })).toBeInTheDocument();
        const irisLink = screen.getByRole('link', { name: /26\/17-1\/00987/ });
        expect(irisLink).toHaveAttribute('href', 'https://sicap.crm4.dynamics.com/main.aspx?appid=app-1&pagetype=entityrecord&etn=contact&id=stu-1');
        expect(irisLink).toHaveAttribute('target', '_blank');
    });

    it('renders students with contact links and metadata in cards on mobile viewports', async () => {
        window.innerWidth = 375;
        window.dispatchEvent(new Event('resize'));
        renderStudentList();

        const aliceNames = await screen.findAllByText(/Alice Wonderland/i);
        expect(aliceNames).toHaveLength(1);

        // Joined date is visible in mobile card and no desktop table is mounted
        expect(screen.getByText(/Joined 10 May 2026/i)).toBeInTheDocument();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();

        // Check WhatsApp link
        const waLinks = screen.getAllByLabelText('Chat on WhatsApp');
        expect(waLinks).toHaveLength(2);
        expect(waLinks[0].getAttribute('href')).toContain('wa.me/353871112233');

        // Check Call links
        const phoneCalls = screen.getAllByText('087 111 2233');
        expect(phoneCalls).toHaveLength(1);

        // Check Eircode badges
        const eircodes = screen.getAllByText('D01AB12');
        expect(eircodes).toHaveLength(1);

        // Check mobile IRIS badge link
        const irisLink = screen.getByRole('link', { name: /In IRIS.*26\/17-1\/00987/ });
        expect(irisLink).toHaveAttribute('href', 'https://sicap.crm4.dynamics.com/main.aspx?appid=app-1&pagetype=entityrecord&etn=contact&id=stu-1');

        // Eligibility badge renders once per ineligible student (not duplicated)
        expect(screen.getAllByTestId('eligibility-badge')).toHaveLength(1);
    });

    it('renders Enroll button on mobile card to quickly enroll student', async () => {
        window.innerWidth = 375;
        window.dispatchEvent(new Event('resize'));
        renderStudentList();

        const enrollBtns = await screen.findAllByTitle('Enroll student in course');
        expect(enrollBtns.length).toBe(2);

        fireEvent.click(enrollBtns[0]);

        // Enrollment modal should open with title "New Enrollment" or "Enroll Student"
        expect(await screen.findByText(/Enroll Student|New Enrollment/i)).toBeInTheDocument();
    });

    it('opens StudentDetail drawer when clicking student row', async () => {
        renderStudentList();

        const aliceRow = await screen.findByText(/Alice Wonderland/i);
        fireEvent.click(aliceRow);

        // StudentDetail drawer should open showing Contact Info / Copy Contact Summary
        expect(await screen.findByText('Copy Contact Summary')).toBeInTheDocument();
    });

    it('sorts by a column header and tells screen readers which one', async () => {
        renderStudentList();
        expect(await screen.findByText('Alice Wonderland')).toBeInTheDocument();

        const header = (name: RegExp) => screen.getByRole('columnheader', { name });
        // Newest first to start with
        expect(header(/^Added/)).toHaveAttribute('aria-sort', 'descending');
        expect(header(/^Student/)).not.toHaveAttribute('aria-sort');

        fireEvent.click(within(header(/^Student/)).getByRole('button'));
        expect(header(/^Student/)).toHaveAttribute('aria-sort', 'ascending');
        expect(header(/^Added/)).not.toHaveAttribute('aria-sort');

        fireEvent.click(within(header(/^Student/)).getByRole('button'));
        expect(header(/^Student/)).toHaveAttribute('aria-sort', 'descending');
        expect(await screen.findByText('Alice Wonderland')).toBeInTheDocument();
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PublicSchedule from './PublicSchedule';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => ({
    supabase: {
        rpc: vi.fn(),
    },
}));

const rpc = supabase.rpc as unknown as ReturnType<typeof vi.fn>;

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <PublicSchedule />
        </QueryClientProvider>,
    );
}

function mockSchedule(rows: unknown[]) {
    rpc.mockImplementation(async (name: string) => {
        if (name === 'get_public_course_schedule') return { data: rows, error: null };
        return { data: null, error: null };
    });
}

const base = {
    queue_languages: [],
    start_time: null,
    end_time: null,
    location: null,
    days: null,
};

describe('PublicSchedule', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows each course with its places, the people confirmed for each date and the queue', async () => {
        mockSchedule([
            {
                ...base,
                course_name: 'ESOL Level 1',
                max_capacity: 12,
                queue_count: 6,
                queue_languages: [{ language: 'English', count: 4 }, { language: 'Ukrainian', count: 3 }],
                course_date: '2099-03-04',
                start_time: '10:00',
                end_time: '13:00',
                location: 'Tory Top Road Library',
                confirmed_count: 4,
            },
            { ...base, course_name: 'ESOL Level 1', max_capacity: 12, queue_count: 6, course_date: '2099-03-18', confirmed_count: 12 },
            { ...base, course_name: 'Manual Handling', max_capacity: null, queue_count: 0, course_date: '2099-03-10', confirmed_count: 0 },
            { ...base, course_name: 'Barista Skills', max_capacity: 10, queue_count: 5, course_date: null, confirmed_count: 0 },
        ]);
        renderPage();

        const esol = await screen.findByRole('region', { name: 'ESOL Level 1' });
        expect(within(esol).getByText('12 places on each date')).toBeInTheDocument();
        expect(within(esol).getByText('waiting').parentElement).toHaveTextContent('6 waiting');
        expect(within(esol).getByText('8 places left')).toBeInTheDocument();
        expect(within(esol).getByText('Full')).toBeInTheDocument();
        expect(within(esol).getByRole('progressbar', { name: '4 of 12 places confirmed' })).toBeInTheDocument();
        expect(within(esol).getByText('10:00 – 13:00')).toBeInTheDocument();
        expect(within(esol).getByRole('link', { name: /Tory Top Road Library/ })).toHaveAttribute('href', expect.stringContaining('google.com/maps'));
        expect(within(within(esol).getByRole('list', { name: 'Waiting by language' })).getAllByRole('listitem')).toHaveLength(2);

        const manual = screen.getByRole('region', { name: 'Manual Handling' });
        expect(within(manual).getByText('No limit on places')).toBeInTheDocument();
        expect(within(manual).getByText('Nobody waiting')).toBeInTheDocument();

        const waiting = screen.getByRole('region', { name: 'Waiting for a date' });
        expect(within(waiting).getByText('Barista Skills')).toBeInTheDocument();
        expect(within(waiting).getByText('waiting').parentElement).toHaveTextContent('5 waiting');

        // Pending invitations are never mentioned
        expect(screen.queryByText(/pending|invited/i)).not.toBeInTheDocument();
    });

    it('says when there is nothing coming up', async () => {
        mockSchedule([]);
        renderPage();
        expect(await screen.findByText('No upcoming courses right now')).toBeInTheDocument();
    });

    it('says the page is not available yet before the database has it', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
        renderPage();
        expect(await screen.findByText('Not available yet')).toBeInTheDocument();
    });

    it('offers to try again when the courses cannot be loaded', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: '500', message: 'boom' } });
        renderPage();
        expect(await screen.findByText("Couldn't load the courses")).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
    });
});

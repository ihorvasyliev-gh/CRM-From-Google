import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Student } from '../lib/types';

const setStudentAreaMock = vi.hoisted(() => vi.fn());
const showToastMock = vi.hoisted(() => vi.fn());

vi.mock('../lib/serviceArea', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/serviceArea')>()),
    setStudentArea: setStudentAreaMock,
}));
vi.mock('../lib/toast', () => ({ showToast: showToastMock }));

import StudentAreaRow from './StudentAreaRow';
import { areaRowView } from './studentAreaView';

function student(over: Partial<Student> = {}): Student {
    return {
        id: 's1',
        first_name: 'Ann',
        last_name: 'Murphy',
        email: 'ann@example.com',
        phone: null,
        address: 'Main Street, Carrigaline',
        eircode: 'P43 AB12',
        dob: null,
        created_at: '2026-01-01T00:00:00Z',
        area: 'outside',
        area_auto: 'outside',
        area_source: 'eircode',
        area_override: null,
        area_approved: false,
        ...over,
    } as Student;
}

function renderRow(s: Student, onUpdated = vi.fn()) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <StudentAreaRow student={s} onUpdated={onUpdated} />
        </QueryClientProvider>,
    );
    return onUpdated;
}

describe('areaRowView', () => {
    it('shows nothing before the migration adds the area columns', () => {
        const s = student();
        delete (s as Partial<Student>).area;
        delete (s as Partial<Student>).area_auto;
        expect(areaRowView(s)).toBeNull();
    });

    it('offers to take someone from outside anyway, or to say they live in the city', () => {
        const view = areaRowView(student());
        expect(view?.title).toBe('Lives outside Cork City');
        expect(view?.detail).toBe('from the Eircode');
        expect(view?.actions.map(a => a.choice)).toEqual(['approve', 'inside']);
    });

    it('lets an approval be taken back', () => {
        const view = areaRowView(student({ area: 'approved', area_approved: true }));
        expect(view?.title).toMatch(/approved/);
        expect(view?.actions.map(a => a.choice)).toEqual(['unapprove']);
    });

    it('goes back to the Eircode after a choice made by hand', () => {
        const view = areaRowView(student({ area: 'inside', area_override: 'inside' }));
        expect(view?.title).toBe('Lives in Cork City');
        expect(view?.detail).toBe('set by hand');
        expect(view?.actions.map(a => a.choice)).toEqual(['auto']);
    });

    it('asks for a choice when the place is unknown or not checked yet', () => {
        expect(areaRowView(student({ area: 'unknown', area_auto: 'unknown' }))?.actions.map(a => a.choice))
            .toEqual(['inside', 'outside']);
        const pending = areaRowView(student({ area: null, area_auto: null }));
        expect(pending?.title).toBe('Area not checked yet');
        expect(pending?.detail).toMatch(/within a few minutes/);
    });
});

describe('StudentAreaRow', () => {
    beforeEach(() => {
        setStudentAreaMock.mockReset();
        showToastMock.mockReset();
    });

    it('takes a student from outside the area anyway', async () => {
        const saved = student({ area: 'approved', area_approved: true });
        setStudentAreaMock.mockResolvedValueOnce(saved);
        const onUpdated = renderRow(student());

        fireEvent.click(screen.getByRole('button', { name: 'Take anyway' }));

        await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(saved));
        expect(setStudentAreaMock).toHaveBeenCalledWith('s1', 'approve');
        expect(showToastMock).toHaveBeenCalledWith('Approved to join from outside the area', 'success');
    });

    it('says so when the choice could not be saved', async () => {
        setStudentAreaMock.mockRejectedValueOnce(new Error('Run supabase/115_service_area.sql first'));
        const onUpdated = renderRow(student());

        fireEvent.click(screen.getByRole('button', { name: 'Lives in Cork City' }));

        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('Run supabase/115_service_area.sql first', 'error'));
        expect(onUpdated).not.toHaveBeenCalled();
    });
});

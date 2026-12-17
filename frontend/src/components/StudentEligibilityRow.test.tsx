import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Student } from '../lib/types';

const setStudentEligibilityMock = vi.hoisted(() => vi.fn());
const showToastMock = vi.hoisted(() => vi.fn());

vi.mock('../lib/eligibility', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/eligibility')>()),
    setStudentEligibility: setStudentEligibilityMock,
}));
vi.mock('../lib/toast', () => ({ showToast: showToastMock }));

import StudentEligibilityRow from './StudentEligibilityRow';
import { eligibilityRowView } from './studentEligibilityView';

function student(over: Partial<Student> = {}): Student {
    return {
        id: 's1',
        first_name: 'Ana',
        last_name: 'Silva',
        email: 'ana@umail.ucc.ie',
        phone: null,
        address: null,
        eircode: null,
        dob: null,
        created_at: '2026-01-01T00:00:00Z',
        situation: null,
        situation_at: null,
        heard_about: null,
        not_eligible: null,
        eligibility_hint: 'student',
        eligibility_hint_source: 'email',
        eligibility_ok: false,
        eligibility: 'maybe',
        ...over,
    } as Student;
}

function renderRow(s: Student, onUpdated = vi.fn()) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <StudentEligibilityRow student={s} onUpdated={onUpdated} />
        </QueryClientProvider>,
    );
    return onUpdated;
}

describe('eligibilityRowView', () => {
    it('shows nothing before the migration adds the columns', () => {
        const s = student();
        delete (s as Partial<Student>).eligibility;
        delete (s as Partial<Student>).not_eligible;
        expect(eligibilityRowView(s)).toBeNull();
    });

    it('offers to mark a hint not eligible, or to say they are fine', () => {
        const view = eligibilityRowView(student());
        expect(view?.title).toBe('May be a full-time student');
        expect(view?.detail).toBe('College or university email (umail.ucc.ie)');
        expect(view?.actions.map(a => a.choice)).toEqual(['student', 'ok']);
    });

    it('offers to take a hand-set mark off', () => {
        const view = eligibilityRowView(student({ not_eligible: 'working', eligibility: 'not_eligible' }));
        expect(view?.title).toBe('Not eligible · working');
        expect(view?.actions.map(a => a.choice)).toEqual(['clear']);
    });

    it('lets a checked hint be undone', () => {
        const view = eligibilityRowView(student({ eligibility_ok: true, eligibility: null }));
        expect(view?.title).toBe('Checked: eligible');
        expect(view?.actions.map(a => a.choice)).toEqual(['recheck']);
    });

    it('offers every reason when there is nothing to check', () => {
        const view = eligibilityRowView(student({ eligibility_hint: null, eligibility_hint_source: null, eligibility: null }));
        expect(view?.title).toBe('No concerns');
        expect(view?.actions.map(a => a.choice)).toEqual(['working', 'student', 'other']);
    });

    it('shows their own answer and how they heard about us', () => {
        const view = eligibilityRowView(student({ situation: 'part_time', situation_at: '2026-12-10T09:00:00Z', heard_about: 'Facebook' }));
        expect(view?.facts).toEqual([
            { label: 'Their situation', value: 'Working part-time · 10/12/2026' },
            { label: 'Heard about us', value: 'Facebook' },
        ]);
    });
});

describe('StudentEligibilityRow', () => {
    beforeEach(() => {
        setStudentEligibilityMock.mockReset();
        showToastMock.mockReset();
    });

    it('marks someone not eligible from a hint and hands the stored row back', async () => {
        const stored = student({ not_eligible: 'student', eligibility: 'not_eligible' });
        setStudentEligibilityMock.mockResolvedValueOnce(stored);
        const onUpdated = renderRow(student());

        fireEvent.click(screen.getByRole('button', { name: 'Not eligible' }));

        await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ not_eligible: 'student' })));
        expect(setStudentEligibilityMock).toHaveBeenCalledWith('s1', 'student');
        expect(showToastMock).toHaveBeenCalledWith('Marked not eligible: student', 'success');
    });

    it('says what went wrong when saving fails', async () => {
        setStudentEligibilityMock.mockRejectedValueOnce(new Error('Run supabase/116_eligibility.sql first'));
        renderRow(student());

        fireEvent.click(screen.getByRole('button', { name: "They're fine" }));

        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('Run supabase/116_eligibility.sql first', 'error'));
    });
});

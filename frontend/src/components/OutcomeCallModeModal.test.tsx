import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import OutcomeCallModeModal, { type CallModePerson } from './OutcomeCallModeModal';

const SAMPLE_PERSON: CallModePerson = {
    id: 's1',
    first_name: 'Cara',
    last_name: 'Collins',
    email: 'cara@example.com',
    phone: '+353863334444',
    tracking_status: 'pending',
    is_working: false,
    started_month: null,
    field_of_work: null,
    employment_type: null,
    last_sent_at: '2026-10-01T10:00:00Z',
    called_no_answer_at: null,
    courses: ['Safe Pass'],
    completed_date: '2026-09-15',
};

describe('OutcomeCallModeModal', () => {
    it('renders reserved phone card, colleague indicator, and records a Working outcome inline', async () => {
        const onSaveOutcome = vi.fn().mockResolvedValue(undefined);
        const onMarkNoAnswer = vi.fn().mockResolvedValue(undefined);
        const onSkip = vi.fn().mockResolvedValue(undefined);
        const onClose = vi.fn();

        render(
            <OutcomeCallModeModal
                open
                person={SAMPLE_PERSON}
                loadingNext={false}
                remainingCount={8}
                stats={{ answered: 2, noAnswer: 1, skipped: 0 }}
                retryNoAnswer={false}
                claimsAvailable
                activeColleagues={['Anna']}
                skippedCount={0}
                onSaveOutcome={onSaveOutcome}
                onMarkNoAnswer={onMarkNoAnswer}
                onSkip={onSkip}
                onClose={onClose}
            />,
        );

        expect(screen.getByText('Cara Collins')).toBeInTheDocument();
        expect(screen.getByText('086 333 4444')).toBeInTheDocument();
        expect(screen.getByText('Anna is calling')).toBeInTheDocument();
        expect(screen.getByText('Safe Pass')).toBeInTheDocument();

        // Select Working → inline fields appear → submit Save & Next
        fireEvent.click(screen.getByRole('button', { name: 'Working' }));
        fireEvent.change(screen.getByLabelText('Field / Sector'), { target: { value: 'Logistics' } });
        fireEvent.click(screen.getByRole('button', { name: 'Full-time' }));
        fireEvent.click(screen.getByRole('button', { name: /Save .*Working.* & Next/i }));

        await waitFor(() => {
            expect(onSaveOutcome).toHaveBeenCalledWith(SAMPLE_PERSON, {
                tracking_status: 'responded',
                is_working: true,
                started_month: null,
                field_of_work: 'Logistics',
                employment_type: 'full_time',
            });
        });
    });

    it('advances on 1-click No answer and Skip actions', async () => {
        const onMarkNoAnswer = vi.fn().mockResolvedValue(undefined);
        const onSkip = vi.fn().mockResolvedValue(undefined);

        render(
            <OutcomeCallModeModal
                open
                person={SAMPLE_PERSON}
                loadingNext={false}
                remainingCount={4}
                stats={{ answered: 0, noAnswer: 0, skipped: 0 }}
                retryNoAnswer={false}
                claimsAvailable
                activeColleagues={[]}
                skippedCount={0}
                onSaveOutcome={vi.fn()}
                onMarkNoAnswer={onMarkNoAnswer}
                onSkip={onSkip}
                onClose={vi.fn()}
            />,
        );

        fireEvent.click(screen.getByRole('button', { name: /No answer/i }));
        await waitFor(() => expect(onMarkNoAnswer).toHaveBeenCalledWith(SAMPLE_PERSON));

        fireEvent.click(screen.getByRole('button', { name: /Skip/i }));
        await waitFor(() => expect(onSkip).toHaveBeenCalledWith(SAMPLE_PERSON));
    });

    it('shows queue complete summary and allows revisiting skipped contacts', () => {
        const onCallSkipped = vi.fn().mockResolvedValue(undefined);
        const onClose = vi.fn();

        render(
            <OutcomeCallModeModal
                open
                person={null}
                loadingNext={false}
                remainingCount={0}
                stats={{ answered: 3, noAnswer: 2, skipped: 1 }}
                retryNoAnswer={false}
                claimsAvailable={false}
                activeColleagues={[]}
                skippedCount={1}
                onSaveOutcome={vi.fn()}
                onMarkNoAnswer={vi.fn()}
                onSkip={vi.fn()}
                onCallSkipped={onCallSkipped}
                onClose={onClose}
            />,
        );

        expect(screen.getByText('Queue complete')).toBeInTheDocument();
        expect(screen.getByText(/102_outcome_call_claims\.sql/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Revisit 1 skipped/i }));
        expect(onCallSkipped).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

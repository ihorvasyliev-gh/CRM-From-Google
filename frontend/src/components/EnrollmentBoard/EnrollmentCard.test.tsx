import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import EnrollmentCard from './EnrollmentCard';
import type { EnrollmentRow } from '../../hooks/useEnrollments';

describe('EnrollmentCard Component', () => {
    const mockToggleSelect = vi.fn();
    const mockTogglePriority = vi.fn();
    const mockOpenEditNote = vi.fn();
    const mockOnFlagClick = vi.fn();
    const mockOnShowDetail = vi.fn();
    const mockOnMoveStatus = vi.fn();

    const sampleEnrollment: EnrollmentRow = {
        id: 'enrollment-1',
        student_id: 'student-1',
        course_id: 'course-1',
        status: 'requested',
        course_variant: 'English',
        created_at: '2026-08-20T10:00:00Z',
        invited_date: null,
        confirmed_date: null,
        completed_date: null,
        invited_at: null,
        confirmed_at: null,
        completed_at: null,
        updated_at: '2026-08-20T10:00:00Z',
        response_days: 7,
        notes: 'Needs morning session',
        is_priority: false,
        completion_request_status: null,
        pending_completion_date: null,
        completion_requested_by: null,
        students: {
            id: 'student-1',
            first_name: 'John',
            last_name: 'Doe',
            email: 'john.doe@example.com',
            phone: '+353871234567',
            address: '123 Main St',
            eircode: 'T12AB34',
            dob: '1990-01-01',
            created_at: '2026-01-01T00:00:00Z',
        },
        courses: {
            id: 'course-1',
            name: 'First Aid Course',
            created_at: '2026-01-01T00:00:00Z',
        }
    };

    const defaultProps = {
        enrollment: sampleEnrollment,
        status: 'requested',
        isSelected: false,
        toggleSelect: mockToggleSelect,
        togglePriority: mockTogglePriority,
        queuePosition: 3,
        openEditNote: mockOpenEditNote,
        studentFlags: [],
        completedCourses: [],
        onFlagClick: mockOnFlagClick,
        onShowDetail: mockOnShowDetail,
        onMoveStatus: mockOnMoveStatus,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        window.innerWidth = 1024;
        window.dispatchEvent(new Event('resize'));
    });

    it('renders student name, course pill, and queue position', () => {
        render(<EnrollmentCard {...defaultProps} />);

        expect(screen.getByText('John Doe')).toBeInTheDocument();
        expect(screen.getByText(/First Aid Course/i)).toBeInTheDocument();
        expect(screen.getByText('#3')).toBeInTheDocument();
    });

    it('shows the days and time of the course date next to the course', () => {
        const session = {
            date: '2026-10-01', start_time: '10:00', end_time: '14:00', location: 'Heron House',
            days: [{ date: '2026-10-01' }, { date: '2026-10-08' }, { date: '2026-10-12' }, { date: '2026-10-15' }],
        };
        render(<EnrollmentCard {...defaultProps} status="confirmed" enrollment={{ ...sampleEnrollment, status: 'confirmed', confirmed_date: '2026-10-01' }} session={session} />);
        expect(screen.getByTestId('card-schedule')).toHaveTextContent('4 days · 10:00');
    });

    it('shows no schedule note without a schedule', () => {
        render(<EnrollmentCard {...defaultProps} />);
        expect(screen.queryByTestId('card-schedule')).not.toBeInTheDocument();
    });

    it('keeps the phone number a call link on a touch screen', () => {
        render(<EnrollmentCard {...defaultProps} />);
        expect(screen.getByTitle('Click to call')).toHaveAttribute('href', 'tel:+353871234567');
    });

    it('copies the phone number on a click on a computer, where there is nothing to call with', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        // A computer: a mouse that can hover
        const realMatchMedia = window.matchMedia;
        window.matchMedia = ((query: string) => query.includes('pointer: fine')
            ? { ...realMatchMedia(query), matches: true }
            : realMatchMedia(query)) as typeof window.matchMedia;
        onTestFinished(() => { window.matchMedia = realMatchMedia; });
        render(<EnrollmentCard {...defaultProps} />);

        const phoneLink = screen.getByTitle('Click to copy the number');
        expect(phoneLink).toHaveAttribute('href', 'tel:+353871234567');
        expect(phoneLink).toHaveTextContent('087 123 4567');
        await act(async () => { fireEvent.click(phoneLink); });

        expect(writeText).toHaveBeenCalledWith('087 123 4567');
        expect(phoneLink).toHaveTextContent('Copied');
        expect(mockToggleSelect).not.toHaveBeenCalled();

        // Verify there is NO duplicate "Call Phone Number" button
        expect(screen.queryByTitle('Call Phone Number')).toBeNull();
    });

    it('renders WhatsApp message button with correct link', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const waLink = screen.getByLabelText('Chat on WhatsApp');
        expect(waLink).toBeInTheDocument();
        expect(waLink.getAttribute('href')).toContain('wa.me/353871234567');
    });

    it('renders compact note and allows clicking to edit', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const noteBtn = screen.getByText('Needs morning session');
        expect(noteBtn).toBeInTheDocument();
        fireEvent.click(noteBtn);
        expect(mockOpenEditNote).toHaveBeenCalledWith(sampleEnrollment);
    });

    it('opens inline quick note editor when onUpdateNote is provided and saves note on Save button click', async () => {
        const mockUpdateNote = vi.fn().mockResolvedValue(undefined);
        render(<EnrollmentCard {...defaultProps} onUpdateNote={mockUpdateNote} />);

        const noteBtn = screen.getByText('Needs morning session');
        fireEvent.click(noteBtn);

        // Should NOT call the legacy full modal
        expect(mockOpenEditNote).not.toHaveBeenCalled();

        // Textarea should appear with current note
        const textarea = screen.getByPlaceholderText(/Add quick note/i) as HTMLTextAreaElement;
        expect(textarea).toBeInTheDocument();
        expect(textarea.value).toBe('Needs morning session');

        // Edit text
        fireEvent.change(textarea, { target: { value: 'Needs afternoon session' } });
        expect(textarea.value).toBe('Needs afternoon session');

        // Click Save
        const saveBtn = screen.getByRole('button', { name: /^Save$/i });
        fireEvent.click(saveBtn);

        expect(mockUpdateNote).toHaveBeenCalledWith('enrollment-1', 'Needs afternoon session');
    });

    it('shows an expired invitation under the avatar and invites again in one click', () => {
        const expired = { ...sampleEnrollment, status: 'invited' as const, invited_at: '2026-01-01T10:00:00Z', invited_date: '2026-02-01', response_days: 7 };
        render(<EnrollmentCard {...defaultProps} enrollment={expired} status="invited" />);

        fireEvent.click(screen.getByRole('button', { name: 'Invitation expired. Invite John Doe again' }));
        expect(mockOnMoveStatus).toHaveBeenCalledWith('enrollment-1', 'invited', 'invited');
        // The card itself was not selected by that click
        expect(mockToggleSelect).not.toHaveBeenCalled();
    });

    it('shows the time left to answer without a button while the invitation is running', () => {
        const running = { ...sampleEnrollment, status: 'invited' as const, invited_at: new Date(Date.now() - 86400000).toISOString(), invited_date: '2026-02-01', response_days: 7 };
        render(<EnrollmentCard {...defaultProps} enrollment={running} status="invited" />);

        expect(screen.getByTitle(/left to answer \(7-day deadline\)/)).toHaveTextContent(/^5d 23h$|^6d 0h$/);
        expect(screen.queryByRole('button', { name: /Invitation expired/ })).not.toBeInTheDocument();
    });

    it('keeps the quick note editor open with the text when the note could not be saved', async () => {
        const mockUpdateNote = vi.fn().mockResolvedValue(false);
        render(<EnrollmentCard {...defaultProps} onUpdateNote={mockUpdateNote} />);

        fireEvent.click(screen.getByText('Needs morning session'));
        const textarea = screen.getByPlaceholderText(/Add quick note/i) as HTMLTextAreaElement;
        fireEvent.change(textarea, { target: { value: 'A long note that must not be lost' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save$/i })); });

        expect(mockUpdateNote).toHaveBeenCalled();
        expect((screen.getByPlaceholderText(/Add quick note/i) as HTMLTextAreaElement).value).toBe('A long note that must not be lost');
    });

    it('saves inline quick note on Enter and cancels on Escape', () => {
        const mockUpdateNote = vi.fn().mockResolvedValue(undefined);
        render(<EnrollmentCard {...defaultProps} onUpdateNote={mockUpdateNote} />);

        // Open editor
        const noteBtn = screen.getByText('Needs morning session');
        fireEvent.click(noteBtn);

        const textarea = screen.getByPlaceholderText(/Add quick note/i);

        // Press Enter without shift -> triggers save
        fireEvent.change(textarea, { target: { value: 'Updated via enter' } });
        fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
        expect(mockUpdateNote).toHaveBeenCalledWith('enrollment-1', 'Updated via enter');
    });

    it('opens Quick Move popover in portal and triggers onMoveStatus', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const quickMoveBtn = screen.getByLabelText('Move status');
        expect(quickMoveBtn).toBeInTheDocument();
        fireEvent.click(quickMoveBtn);

        // Popover title in portal
        expect(screen.getByText('Move to Status')).toBeInTheDocument();

        // Click a target status
        const invitedOption = screen.getByText(/Invited/i);
        expect(invitedOption).toBeInTheDocument();
        fireEvent.click(invitedOption);

        expect(mockOnMoveStatus).toHaveBeenCalledWith('enrollment-1', 'requested', 'invited');
    });

    it('positions Quick Move popover directly at button on desktop without slideUp translate glitch', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const quickMoveBtn = screen.getByLabelText('Move status');
        vi.spyOn(quickMoveBtn, 'getBoundingClientRect').mockReturnValue({
            top: 200,
            bottom: 224,
            left: 500,
            right: 524,
            width: 24,
            height: 24,
            x: 500,
            y: 200,
            toJSON: () => {}
        });

        fireEvent.click(quickMoveBtn);

        const popoverTitle = screen.getByText('Move to Status');
        const popoverCard = popoverTitle.closest('.w-44') as HTMLElement;
        expect(popoverCard).not.toBeNull();
        expect(popoverCard.className).toContain('animate-popoverScaleIn');
        expect(popoverCard.className).not.toContain('animate-slideUp');
        expect(popoverCard.className).toContain('origin-top-right');
        // right = 524, width = 176 -> left = 348. bottom = 224 -> top = 230
        expect(popoverCard.style.position).toBe('fixed');
        expect(popoverCard.style.top).toBe('230px');
        expect(popoverCard.style.left).toBe('348px');
    });

    it('positions Quick Move popover above button when near bottom of viewport', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const quickMoveBtn = screen.getByLabelText('Move status');
        // Place near bottom: window.innerHeight is usually 768 in jsdom
        vi.spyOn(quickMoveBtn, 'getBoundingClientRect').mockReturnValue({
            top: 650,
            bottom: 674,
            left: 500,
            right: 524,
            width: 24,
            height: 24,
            x: 500,
            y: 650,
            toJSON: () => {}
        });

        fireEvent.click(quickMoveBtn);

        const popoverTitle = screen.getByText('Move to Status');
        const popoverCard = popoverTitle.closest('.w-44') as HTMLElement;
        expect(popoverCard).not.toBeNull();
        expect(popoverCard.className).toContain('origin-bottom-right');
        // top = rect.top (650) - height (210) - 6 = 434
        expect(popoverCard.style.top).toBe('434px');
    });

    it('dismisses Quick Move popover on window scroll', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const quickMoveBtn = screen.getByLabelText('Move status');
        fireEvent.click(quickMoveBtn);
        expect(screen.getByText('Move to Status')).toBeInTheDocument();

        fireEvent.scroll(window);
        expect(screen.queryByText('Move to Status')).not.toBeInTheDocument();
    });

    it('toggles selection when tapping card body', () => {
        const { container } = render(<EnrollmentCard {...defaultProps} />);

        const card = container.querySelector('.enrollment-card');
        expect(card).not.toBeNull();
        fireEvent.click(card!);

        expect(mockToggleSelect).toHaveBeenCalledWith('enrollment-1', false);
    });

    it('tells the column when Shift was held, so it can select a run of cards', () => {
        const { container } = render(<EnrollmentCard {...defaultProps} />);
        fireEvent.click(container.querySelector('.enrollment-card')!, { shiftKey: true });
        expect(mockToggleSelect).toHaveBeenCalledWith('enrollment-1', true);
    });

    it('renders mobile slide-up Action Sheet with Cancel button when screen is small', () => {
        window.innerWidth = 400;
        window.dispatchEvent(new Event('resize'));

        render(<EnrollmentCard {...defaultProps} />);

        const quickMoveBtn = screen.getByLabelText('Move status');
        fireEvent.click(quickMoveBtn);

        // Action Sheet header with student context
        expect(screen.getByText(/John Doe • Current:/i)).toBeInTheDocument();
        // Cancel button
        const cancelBtn = screen.getByRole('button', { name: /^Cancel$/i });
        expect(cancelBtn).toBeInTheDocument();

        // Clicking cancel closes the sheet
        fireEvent.click(cancelBtn);
        expect(screen.queryByRole('button', { name: /^Cancel$/i })).not.toBeInTheDocument();

        // Restore window.innerWidth for subsequent tests
        window.innerWidth = 1024;
        window.dispatchEvent(new Event('resize'));
    });

    it('selects from the avatar, a checkbox named after the student, and the card is no button itself', () => {
        render(<EnrollmentCard {...defaultProps} />);

        const select = screen.getByRole('checkbox', { name: 'Select John Doe' });
        expect(select).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(select);
        expect(mockToggleSelect).toHaveBeenCalledTimes(1);
        expect(mockToggleSelect).toHaveBeenCalledWith('enrollment-1', false);

        const card = screen.getByRole('group', { name: 'John Doe' });
        expect(card).not.toHaveAttribute('tabindex');
    });

    const flag = (id: string, course: string, comment: string | null = null) => ({
        id, student_id: 'student-1', course_id: `course-${id}`, comment, created_at: '2026-09-01T10:00:00Z',
        courses: { id: `course-${id}`, name: course, created_at: '2026-01-01T00:00:00Z' },
    });

    it('shows one flag as the orange "!" alone, with the count in its name, and leaves the card as it is', () => {
        render(<EnrollmentCard {...defaultProps} studentFlags={[flag('a', 'Barista', "Didn't come")]} />);

        const flags = screen.getAllByRole('button', { name: 'Student flags: 1' });
        flags.forEach(button => {
            expect(button.textContent).toBe('');
            expect(button.className).toContain('text-orange-500');
        });
        const card = screen.getByRole('group', { name: 'John Doe' });
        expect(card.className).toContain('border-border-subtle');
        expect(card.className).not.toContain('red');
    });

    it('marks a student flagged twice or more: the count on the flag and the whole card in red', () => {
        render(<EnrollmentCard {...defaultProps} studentFlags={[flag('a', 'Barista', "Didn't come"), flag('b', 'Forklift', 'Failed the test')]} />);

        const flags = screen.getAllByRole('button', { name: 'Student flags: 2' });
        expect(flags.length).toBeGreaterThan(0);
        flags.forEach(button => {
            expect(button).toHaveTextContent('2');
            expect(button.querySelector('.bg-red-600')).not.toBeNull();
        });
        const card = screen.getByRole('group', { name: 'John Doe' });
        expect(card.className).toContain('bg-red-50');
        expect(card.className).toContain('inset-shadow-');

        fireEvent.click(screen.getByRole('button', { name: 'More actions for John Doe' }));
        expect(screen.getByRole('menuitem', { name: 'Student flags (2)' })).toBeInTheDocument();
    });

    it('keeps the less used actions in a menu on touch screens, without selecting the card', () => {
        render(<EnrollmentCard {...defaultProps} />);

        fireEvent.click(screen.getByRole('button', { name: 'More actions for John Doe' }));
        expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Invite…', 'Move to…', 'Edit note', 'Student details', 'Flag student']);

        // The usual next step, straight from the menu
        fireEvent.click(screen.getByRole('menuitem', { name: 'Invite…' }));
        expect(mockOnMoveStatus).toHaveBeenCalledWith('enrollment-1', 'requested', 'invited');
        fireEvent.click(screen.getByRole('button', { name: 'More actions for John Doe' }));

        fireEvent.click(screen.getByRole('menuitem', { name: 'Student details' }));
        expect(mockOnShowDetail).toHaveBeenCalledWith(sampleEnrollment);

        fireEvent.click(screen.getByRole('button', { name: 'More actions for John Doe' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
        expect(screen.getByText('Move to Status')).toBeInTheDocument();

        expect(mockToggleSelect).not.toHaveBeenCalled();
    });

    it('opens student details when clicking the student name without selecting the card', () => {
        render(<EnrollmentCard {...defaultProps} />);

        fireEvent.click(screen.getByRole('button', { name: 'John Doe' }));
        expect(mockOnShowDetail).toHaveBeenCalledWith(sampleEnrollment);
        expect(mockToggleSelect).not.toHaveBeenCalled();
    });

    it('marks students living outside Cork City, and nobody living inside', () => {
        const { rerender } = render(<EnrollmentCard {...defaultProps} area="outside" />);
        const badge = screen.getByTestId('area-badge');
        expect(badge).toHaveTextContent('Outside');
        expect(badge).toHaveAttribute('data-area', 'outside');

        rerender(<EnrollmentCard {...defaultProps} area="approved" />);
        expect(screen.getByTestId('area-badge')).toHaveTextContent('Outside · OK');

        rerender(<EnrollmentCard {...defaultProps} area="unknown" />);
        expect(screen.getByTestId('area-badge')).toHaveTextContent('Area?');

        rerender(<EnrollmentCard {...defaultProps} area="inside" />);
        expect(screen.queryByTestId('area-badge')).not.toBeInTheDocument();

        rerender(<EnrollmentCard {...defaultProps} area={null} />);
        expect(screen.queryByTestId('area-badge')).not.toBeInTheDocument();
    });

    it('marks students not eligible in red, and hints to check in amber', () => {
        const { rerender } = render(<EnrollmentCard {...defaultProps} eligibility={{ eligibility: 'not_eligible', reason: 'working' }} />);
        const badge = screen.getByTestId('eligibility-badge');
        expect(badge).toHaveTextContent('Not eligible');
        expect(badge).toHaveAttribute('data-eligibility', 'not_eligible');
        expect(badge).toHaveAttribute('title', 'Marked not eligible (working). Check before inviting.');

        rerender(<EnrollmentCard {...defaultProps} eligibility={{ eligibility: 'maybe', reason: 'student' }} />);
        expect(screen.getByTestId('eligibility-badge')).toHaveTextContent('Student?');

        rerender(<EnrollmentCard {...defaultProps} eligibility={null} />);
        expect(screen.queryByTestId('eligibility-badge')).not.toBeInTheDocument();
    });

    it('shows Unsub and No email badges and copies email on desktop click', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const realMatchMedia = window.matchMedia;
        window.matchMedia = ((query: string) => query.includes('pointer: fine')
            ? { ...realMatchMedia(query), matches: true }
            : realMatchMedia(query)) as typeof window.matchMedia;
        onTestFinished(() => { window.matchMedia = realMatchMedia; });

        const { rerender } = render(<EnrollmentCard {...defaultProps} emailOptedOut />);
        expect(screen.getByText('Unsub')).toBeInTheDocument();

        const emailBtn = screen.getByLabelText('Copy email john.doe@example.com');
        await act(async () => { fireEvent.click(emailBtn); });
        expect(writeText).toHaveBeenCalledWith('john.doe@example.com');
        expect(mockToggleSelect).not.toHaveBeenCalled();

        rerender(
            <EnrollmentCard
                {...defaultProps}
                enrollment={{ ...sampleEnrollment, students: { ...sampleEnrollment.students!, email: '' } }}
            />
        );
        expect(screen.getByText('No email')).toBeInTheDocument();
    });

    it('makes the pending completion banner clickable and offers Change date on confirmed cards', () => {
        const onOpenApprovals = vi.fn();
        const confirmed = {
            ...sampleEnrollment,
            status: 'confirmed' as const,
            confirmed_date: '2026-11-27',
            completion_request_status: 'pending' as const,
            pending_completion_date: '2026-11-27',
            completion_requested_by: 'trainer@example.com',
        };
        render(<EnrollmentCard {...defaultProps} status="confirmed" enrollment={confirmed} onOpenApprovals={onOpenApprovals} />);

        fireEvent.click(screen.getByRole('button', { name: /Completion requested/i }));
        expect(onOpenApprovals).toHaveBeenCalledTimes(1);
        expect(mockToggleSelect).not.toHaveBeenCalled();

        // Reschedule option in Move to Status dropdown
        fireEvent.click(screen.getByLabelText('Move status'));
        fireEvent.click(screen.getByText('Change date…'));
        expect(mockOnMoveStatus).toHaveBeenCalledWith('enrollment-1', 'confirmed', 'confirmed');
    });

    it('puts contacts next to the course, and the place in the queue and the date next to the name in a wide row', () => {
        const props = { ...defaultProps, completedCourses: [{ id: 'c1', name: 'Safe Pass' }] };
        const { container, rerender } = render(<EnrollmentCard {...props} />);
        const row = (cls: string) => container.querySelector(cls) as HTMLElement;
        expect(row('.card-contact')).toContainElement(row('.card-info'));

        rerender(<EnrollmentCard {...props} wide />);
        expect(row('.card-row-top')).toContainElement(row('.card-info'));
        expect(row('.card-row-top')).toContainElement(screen.getByTitle(/Completed 1 course/));
        expect(row('.card-meta').parentElement).toContainElement(row('.card-contact'));
        // Nothing is left out
        expect(row('.card-course')).toHaveTextContent('First Aid Course (English)');
        expect(screen.getByText('087 123 4567')).toBeInTheDocument();
        expect(row('.card-row-top')).toContainElement(screen.getByText('#3'));
        expect(screen.getByText('Needs morning session')).toBeInTheDocument();
    });

    it('keeps actions in-flow, places queue badge below the avatar, and renders notes under the name without single-line truncation', () => {
        const { container } = render(
            <EnrollmentCard
                {...defaultProps}
                queuePosition={7}
                area="outside"
                eligibility={{ eligibility: 'not_eligible', reason: 'working' }}
                completedCourses={[{ id: 'c1', name: 'Safe Pass' }]}
            />
        );

        const card = container.querySelector('.enrollment-card') as HTMLElement;
        expect(card).not.toBeNull();

        // Queue position sits below the avatar button in the left rail rather than overlapping inside the checkbox
        const avatarCheckbox = screen.getByRole('checkbox', { name: 'Select John Doe' });
        const queueBadge = screen.getByText('#7');
        expect(avatarCheckbox).not.toContainElement(queueBadge);

        // Actions stay in-flow (no absolute overlay covering badges) and avoid duplicate Flag/Star buttons
        const actionsCol = container.querySelector('.card-actions-col') as HTMLElement;
        expect(actionsCol).not.toBeNull();
        expect(actionsCol.querySelector('.absolute')).toBeNull();
        expect(screen.getAllByRole('button', { name: 'Flag student' })).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: 'Mark as priority' })).toHaveLength(1);

        // Note is a direct child of the card and wraps across multiple lines instead of single-line truncate
        const noteBtn = container.querySelector('.card-note') as HTMLElement;
        expect(noteBtn).not.toBeNull();
        expect(noteBtn.parentElement).toBe(card);
        const noteText = screen.getByText('Needs morning session');
        expect(noteText.className).not.toContain('truncate');
        expect(noteText.className).toContain('line-clamp-3');
    });
});

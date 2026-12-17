import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import FilterBar from './FilterBar';

describe('FilterBar Component - Date Filter', () => {
    const mockSetSearchQuery = vi.fn();
    const mockSetEnrollModalOpen = vi.fn();
    const mockSetSelectedCourse = vi.fn();
    const mockSetSelectedVariant = vi.fn();
    const mockSetSelectedCourseDate = vi.fn();
    const mockSetDateFrom = vi.fn();
    const mockSetDateTo = vi.fn();
    const mockSetCourseDateFrom = vi.fn();
    const mockSetCourseDateTo = vi.fn();
    const mockSetSortOrder = vi.fn();
    const mockSetInviteFilter = vi.fn();

    const defaultProps = {
        enrollments: [],
        enrollmentCount: 30,
        filteredCount: 30,
        searchQuery: '',
        setSearchQuery: mockSetSearchQuery,
        setEnrollModalOpen: mockSetEnrollModalOpen,
        selectedCourse: 'course-1',
        setSelectedCourse: mockSetSelectedCourse,
        uniqueCourses: [{ id: 'course-1', name: 'Patient moving and handling' }],
        selectedVariant: 'all',
        setSelectedVariant: mockSetSelectedVariant,
        uniqueVariants: [],
        selectedCourseDate: 'all',
        setSelectedCourseDate: mockSetSelectedCourseDate,
        availableCourseDates: [
            { date: '2026-08-26', count: 5 },
            { date: '2026-08-27', count: 13 },
            { date: '2026-08-28', count: 12 },
        ],
        dateFrom: '',
        setDateFrom: mockSetDateFrom,
        dateTo: '',
        setDateTo: mockSetDateTo,
        courseDateFrom: '',
        setCourseDateFrom: mockSetCourseDateFrom,
        courseDateTo: '',
        setCourseDateTo: mockSetCourseDateTo,
        sortOrder: 'date-asc' as const,
        setSortOrder: mockSetSortOrder,
        inviteFilter: 'all' as const,
        setInviteFilter: mockSetInviteFilter,
        inviteCounts: { expired: 0, soon: 0 },
    };

    beforeEach(() => vi.clearAllMocks());

    it('renders Course Date chips with weekday, day, month and student counts', () => {
        render(<FilterBar {...defaultProps} />);

        // Should render "All Dates" button with sum count (30)
        const allDatesBtn = screen.getByText('All dates').closest('button');
        expect(allDatesBtn).toBeInTheDocument();
        expect(allDatesBtn).toHaveTextContent('30');

        // Should render date chips
        // 2026-08-26 is Wednesday
        const chip26 = screen.getByText(/26\s+Aug/i).closest('button');
        expect(chip26).toBeInTheDocument();
        expect(chip26).toHaveTextContent('5');

        // 2026-08-27 is Thursday
        const chip27 = screen.getByText(/27\s+Aug/i).closest('button');
        expect(chip27).toBeInTheDocument();
        expect(chip27).toHaveTextContent('13');

        // 2026-08-28 is Friday
        const chip28 = screen.getByText(/28\s+Aug/i).closest('button');
        expect(chip28).toBeInTheDocument();
        expect(chip28).toHaveTextContent('12');
    });

    it('triggers setSelectedCourseDate when clicking a date chip', () => {
        render(<FilterBar {...defaultProps} />);

        const chip28 = screen.getByText(/28\s+Aug/i).closest('button');
        expect(chip28).not.toBeNull();
        fireEvent.click(chip28!);

        expect(mockSetSelectedCourseDate).toHaveBeenCalledWith('2026-08-28');
    });

    it('resets date to all when clicking All Dates chip or clearing', () => {
        render(<FilterBar {...defaultProps} selectedCourseDate="2026-08-28" />);

        const allDatesBtn = screen.getByText('All dates').closest('button');
        expect(allDatesBtn).not.toBeNull();
        fireEvent.click(allDatesBtn!);

        expect(mockSetSelectedCourseDate).toHaveBeenCalledWith('all');
    });

    it('opens the mobile filter sheet with all filter groups and a results button', () => {
        render(<FilterBar {...defaultProps} filteredCount={12} />);

        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));

        const sheet = screen.getByRole('dialog');
        expect(sheet).toHaveTextContent('12 of 30 enrollments');
        expect(sheet).toHaveTextContent('Upcoming dates');
        expect(sheet).toHaveTextContent('Sort');

        fireEvent.click(screen.getByRole('button', { name: /Show 12 results/i }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('shows each active filter once as a removable chip, without duplicating search', () => {
        render(
            <FilterBar
                {...defaultProps}
                selectedCourse="course-1"
                selectedCourseDate="2026-08-28"
                searchQuery="Alice"
            />
        );

        // The Filters button counts the date: the course has its own chips (search its own field)
        expect(screen.getByRole('button', { name: /Open filters/i })).toHaveTextContent('1');
        expect(within(screen.getByRole('group', { name: 'Course' })).getByRole('button', { name: 'Patient moving and handling' }))
            .toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByText(/"Alice"/)).not.toBeInTheDocument();

        fireEvent.click(screen.getByLabelText('Remove Date filter'));
        expect(mockSetSelectedCourseDate).toHaveBeenCalledWith('all');

        fireEvent.click(screen.getByLabelText('Remove Course filter'));
        expect(mockSetSelectedCourse).toHaveBeenCalledWith('all');
        expect(mockSetSelectedVariant).toHaveBeenCalledWith('all');
    });

    it('clears every filter but keeps the search text', () => {
        render(<FilterBar {...defaultProps} selectedCourseDate="2026-08-28" searchQuery="Alice" dateFrom="2026-08-01T00:00" />);

        fireEvent.click(screen.getByRole('button', { name: /^Clear filters$/i }));
        expect(mockSetSelectedCourse).toHaveBeenCalledWith('all');
        expect(mockSetSelectedVariant).toHaveBeenCalledWith('all');
        expect(mockSetSelectedCourseDate).toHaveBeenCalledWith('all');
        expect(mockSetDateFrom).toHaveBeenCalledWith('');
        expect(mockSetDateTo).toHaveBeenCalledWith('');
        expect(mockSetCourseDateFrom).toHaveBeenCalledWith('');
        expect(mockSetCourseDateTo).toHaveBeenCalledWith('');
        expect(mockSetSearchQuery).not.toHaveBeenCalled();
    });

    it('keeps date ranges in the filter sheet and shows one that is set as a removable chip', () => {
        render(<FilterBar {...defaultProps} dateFrom="2026-08-01T00:00" />);

        const button = screen.getByRole('button', { name: /Open filters/i });
        expect(button).toHaveTextContent('1');
        // mobile strip + desktop toolbar
        expect(screen.getAllByLabelText('Remove Created filter')).toHaveLength(2);
        expect(screen.queryByText('Course date')).not.toBeInTheDocument();

        fireEvent.click(button);
        expect(within(screen.getByRole('dialog')).getByText('Course date')).toBeInTheDocument();
    });

    it('draws a range calendar over the filter sheet, so the sheet\'s scrolling body can\'t clip it', () => {
        render(<FilterBar {...defaultProps} />);
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        const sheet = screen.getByRole('dialog', { name: 'Filters' });
        const courseFrom = () => within(sheet).getAllByRole('button', { name: /^From:/ })[1];

        fireEvent.click(courseFrom());
        expect(courseFrom()).toHaveAttribute('aria-expanded', 'true');
        expect(sheet).not.toContainElement(screen.getByRole('dialog', { name: 'From date' }));

        // Escape closes the calendar and leaves the sheet open
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'From date' })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();

        fireEvent.click(courseFrom());
        fireEvent.click(within(screen.getByRole('dialog', { name: 'From date' })).getByRole('button', { name: '15' }));
        expect(mockSetCourseDateFrom).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-15T00:00$/));
        expect(screen.queryByRole('dialog', { name: 'From date' })).not.toBeInTheDocument();
    });

    it('shows every course as a chip on a larger screen, picked in one click, and the chosen course\'s dates once one is chosen', () => {
        const courses = [{ id: 'course-2', name: 'Barista Skills' }, { id: 'course-1', name: 'Patient moving and handling' }];
        const { rerender } = render(<FilterBar {...defaultProps} uniqueCourses={courses} selectedCourse="all" />);
        const row = screen.getByRole('group', { name: 'Course' });
        expect(within(row).getAllByRole('button').map(b => b.textContent)).toEqual(['All courses', 'Barista Skills', 'Patient moving and handling']);
        expect(within(row).getByRole('button', { name: 'All courses' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByText('All dates')).not.toBeInTheDocument();

        fireEvent.click(within(row).getByRole('button', { name: 'Barista Skills' }));
        expect(mockSetSelectedCourse).toHaveBeenCalledWith('course-2');
        expect(mockSetSelectedVariant).toHaveBeenCalledWith('all');

        rerender(<FilterBar {...defaultProps} uniqueCourses={courses} selectedCourse="course-2" />);
        expect(within(row).getByRole('button', { name: 'Barista Skills' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('All dates')).toBeInTheDocument();

        // Clicking the chosen course again goes back to every course
        fireEvent.click(within(row).getByRole('button', { name: 'Barista Skills' }));
        expect(mockSetSelectedCourse).toHaveBeenLastCalledWith('all');
    });

    it('changes sort order from the toolbar select', () => {
        render(<FilterBar {...defaultProps} />);

        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'name' } });
        expect(mockSetSortOrder).toHaveBeenCalledWith('name');
    });

    it('hides the language row when the course has a single language', () => {
        const { rerender } = render(<FilterBar {...defaultProps} uniqueVariants={['English']} />);
        expect(screen.queryByText('English')).not.toBeInTheDocument();

        rerender(<FilterBar {...defaultProps} uniqueVariants={['English', 'Ukrainian']} />);
        expect(screen.getByText('Ukrainian')).toBeInTheDocument();
    });

    it('hides the invite chips when nothing is expired or due', () => {
        render(<FilterBar {...defaultProps} />);
        expect(screen.queryByRole('button', { name: /^Expired/ })).not.toBeInTheDocument();
    });

    it('lets the user filter by expired invites', () => {
        render(<FilterBar {...defaultProps} inviteCounts={{ expired: 3, soon: 2 }} />);
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        const chip = screen.getByRole('button', { name: /^Expired\s*3/ });
        fireEvent.click(chip);
        expect(mockSetInviteFilter).toHaveBeenCalledWith('expired');
    });

    it('toggles an active invite filter off', () => {
        render(<FilterBar {...defaultProps} inviteFilter="expired" inviteCounts={{ expired: 3, soon: 2 }} />);
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        fireEvent.click(screen.getByRole('button', { name: /^Expired\s*3/ }));
        expect(mockSetInviteFilter).toHaveBeenCalledWith('all');
    });

    it('shows the desktop expired alert pill in Row 1 and toggles expired filter in one click', () => {
        render(<FilterBar {...defaultProps} inviteCounts={{ expired: 4, soon: 1 }} />);
        const pill = screen.getByRole('button', { name: 'Filter expired invitations (4)' });
        fireEvent.click(pill);
        expect(mockSetInviteFilter).toHaveBeenCalledWith('expired');
    });

    it('renders Past indicator and confirmed/max capacity on date chips and active counts on courses', () => {
        render(
            <FilterBar
                {...defaultProps}
                courseActiveCounts={new Map([['course-1', 19]])}
                courseActivePeopleCounts={new Map([['course-1', 11]])}
                availableCourseDates={[
                    { date: '2026-08-18', count: 6, confirmed: 6, invited: 0, isPast: true, maxCapacity: 12 },
                    { date: '2026-08-26', count: 14, confirmed: 13, invited: 1, isPast: false, maxCapacity: 12 },
                ]}
            />
        );
        const pastChip = screen.getByText(/18\s+Aug/i).closest('button');
        expect(pastChip).toHaveTextContent('Past');
        expect(pastChip).toHaveTextContent('6/12');

        const overChip = screen.getByText(/26\s+Aug/i).closest('button');
        expect(overChip).toHaveTextContent('13/12');

        const courseRow = screen.getByRole('group', { name: 'Course' });
        expect(within(courseRow).getByText('19')).toBeInTheDocument();
        expect(within(courseRow).getByText('19').closest('button')).toHaveAttribute(
            'title',
            'Patient moving and handling — 19 active in pipeline (11 unique people across languages)',
        );
    });

    it('exposes Priority, Flagged, Has note, and Email status quick filters in the Filters modal', () => {
        const setPriorityOnly = vi.fn();
        const setFlagFilter = vi.fn();
        const setEmailFilter = vi.fn();
        render(
            <FilterBar
                {...defaultProps}
                priorityOnly={false}
                setPriorityOnly={setPriorityOnly}
                flagFilter="all"
                setFlagFilter={setFlagFilter}
                emailFilter="all"
                setEmailFilter={setEmailFilter}
                attributeCounts={{ priority: 2, flagged: 3, pendingApproval: 0, hasNote: 5, unreachableEmail: 1 }}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        const dialog = screen.getByRole('dialog', { name: 'Filters' });

        fireEvent.click(within(dialog).getByRole('button', { name: /Priority\s*2/ }));
        expect(setPriorityOnly).toHaveBeenCalledWith(true);

        fireEvent.click(within(dialog).getByRole('button', { name: /Hide flagged/ }));
        expect(setFlagFilter).toHaveBeenCalledWith('unflagged');

        fireEvent.click(within(dialog).getByRole('button', { name: /No email \/ unsub/ }));
        expect(setEmailFilter).toHaveBeenCalledWith('unreachable');
    });

    it('filters people living outside Cork City from the Filters modal and shows the choice as a chip', () => {
        const setAreaFilter = vi.fn();
        const counts = { priority: 0, flagged: 0, pendingApproval: 0, hasNote: 0, unreachableEmail: 0, outsideArea: 4, unknownArea: 0 };
        const { rerender } = render(
            <FilterBar {...defaultProps} areaFilter="all" setAreaFilter={setAreaFilter} attributeCounts={counts} />
        );
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        const dialog = screen.getByRole('dialog', { name: 'Filters' });

        // Nobody unknown: no chip for them
        expect(within(dialog).queryByRole('button', { name: /Area unknown/ })).not.toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: /Outside Cork City\s*4/ }));
        expect(setAreaFilter).toHaveBeenCalledWith('outside');
        fireEvent.click(within(dialog).getByRole('button', { name: /Hide not ours/ }));
        expect(setAreaFilter).toHaveBeenCalledWith('hide_not_ours');

        rerender(<FilterBar {...defaultProps} areaFilter="outside" setAreaFilter={setAreaFilter} attributeCounts={counts} />);
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Filters' })).getByRole('button', { name: /Outside Cork City\s*4/ }));
        expect(setAreaFilter).toHaveBeenLastCalledWith('all');
    });

    it('filters people marked not eligible, and those with a hint only when there are any', () => {
        const setAreaFilter = vi.fn();
        const counts = { priority: 0, flagged: 0, pendingApproval: 0, hasNote: 0, unreachableEmail: 0, notEligible: 2, maybeNotEligible: 0 };
        const { rerender } = render(
            <FilterBar {...defaultProps} areaFilter="all" setAreaFilter={setAreaFilter} attributeCounts={counts} />
        );
        fireEvent.click(screen.getByRole('button', { name: /Open filters/i }));
        let dialog = screen.getByRole('dialog', { name: 'Filters' });
        expect(within(dialog).queryByRole('button', { name: /Maybe not eligible/ })).not.toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: /Not eligible\s*2/ }));
        expect(setAreaFilter).toHaveBeenCalledWith('not_eligible');

        rerender(<FilterBar {...defaultProps} areaFilter="all" setAreaFilter={setAreaFilter} attributeCounts={{ ...counts, maybeNotEligible: 3 }} />);
        dialog = screen.getByRole('dialog', { name: 'Filters' });
        fireEvent.click(within(dialog).getByRole('button', { name: /Maybe not eligible\s*3/ }));
        expect(setAreaFilter).toHaveBeenLastCalledWith('maybe');
    });
});

describe('FilterBar search', () => {
    const noop = () => {};
    const baseProps: Omit<ComponentProps<typeof FilterBar>, 'searchQuery' | 'setSearchQuery'> = {
        enrollments: [], enrollmentCount: 10, filteredCount: 10, setEnrollModalOpen: noop,
        selectedCourse: 'all', setSelectedCourse: noop, uniqueCourses: [], selectedVariant: 'all', setSelectedVariant: noop,
        uniqueVariants: [], selectedCourseDate: 'all', setSelectedCourseDate: noop, availableCourseDates: [],
        dateFrom: '', setDateFrom: noop, dateTo: '', setDateTo: noop, courseDateFrom: '', setCourseDateFrom: noop,
        courseDateTo: '', setCourseDateTo: noop, sortOrder: 'date-asc', setSortOrder: noop,
        inviteFilter: 'all', setInviteFilter: noop, inviteCounts: { expired: 0, soon: 0 },
    };

    /** The board's side: holds the search and can reset it, like "Reset filters" */
    function Board({ onSearch, initial = '' }: { onSearch: (q: string) => void; initial?: string }) {
        const [searchQuery, setSearchQuery] = useState(initial);
        return (
            <>
                <FilterBar {...baseProps} searchQuery={searchQuery} setSearchQuery={q => { onSearch(q); setSearchQuery(q); }} />
                <button onClick={() => setSearchQuery('')}>Reset filters</button>
                <output data-testid="board-search">{searchQuery}</output>
            </>
        );
    }

    const field = () => screen.getByPlaceholderText(/Name, email or phone/) as HTMLInputElement;
    const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('shows typing at once and hands the board the search once typing pauses', () => {
        const onSearch = vi.fn();
        render(<Board onSearch={onSearch} />);

        type('a');
        act(() => { vi.advanceTimersByTime(100); });
        type('al');
        act(() => { vi.advanceTimersByTime(100); });
        type('ali');
        expect(field().value).toBe('ali');
        expect(onSearch).not.toHaveBeenCalled();

        act(() => { vi.advanceTimersByTime(200); });
        expect(onSearch).toHaveBeenCalledTimes(1);
        expect(onSearch).toHaveBeenCalledWith('ali');
        expect(screen.getByTestId('board-search')).toHaveTextContent('ali');
        expect(field().value).toBe('ali');
    });

    it('keeps typing that goes on after the board took the search', () => {
        const onSearch = vi.fn();
        render(<Board onSearch={onSearch} />);

        type('ali');
        act(() => { vi.advanceTimersByTime(200); });
        type('alice');
        expect(field().value).toBe('alice');
        act(() => { vi.advanceTimersByTime(200); });
        expect(onSearch).toHaveBeenLastCalledWith('alice');
        expect(field().value).toBe('alice');
    });

    it('clears at once with × or Escape', () => {
        const onSearch = vi.fn();
        render(<Board onSearch={onSearch} initial="bob" />);
        expect(field().value).toBe('bob');

        fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
        expect(field().value).toBe('');
        expect(onSearch).toHaveBeenLastCalledWith('');

        type('carl');
        fireEvent.keyDown(field(), { key: 'Escape' });
        expect(field().value).toBe('');
        act(() => { vi.advanceTimersByTime(500); });
        expect(onSearch).not.toHaveBeenCalledWith('carl');
        expect(screen.getByTestId('board-search')).toBeEmptyDOMElement();
    });

    it('shows a search the board resets', () => {
        render(<Board onSearch={vi.fn()} initial="dan" />);
        fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
        expect(field().value).toBe('');

        type('eve');
        act(() => { vi.advanceTimersByTime(200); });
        expect(screen.getByTestId('board-search')).toHaveTextContent('eve');
    });
});

describe('FilterBar — ChipScroller ResizeObserver stability', () => {
    it('does not tear down and recreate ResizeObserver when FilterBar re-renders with unchanged chips', () => {
        let constructed = 0;
        let disconnected = 0;
        const OriginalRO = globalThis.ResizeObserver;
        class CountingResizeObserver {
            constructor() { constructed += 1; }
            observe() {}
            unobserve() {}
            disconnect() { disconnected += 1; }
        }
        globalThis.ResizeObserver = CountingResizeObserver as unknown as typeof ResizeObserver;

        try {
            const props: ComponentProps<typeof FilterBar> = {
                enrollments: [],
                enrollmentCount: 20,
                filteredCount: 20,
                searchQuery: '',
                setSearchQuery: vi.fn(),
                setEnrollModalOpen: vi.fn(),
                selectedCourse: 'c-1',
                setSelectedCourse: vi.fn(),
                uniqueCourses: [{ id: 'c-1', name: 'SafePass' }],
                selectedVariant: 'all',
                setSelectedVariant: vi.fn(),
                uniqueVariants: ['English', 'Ukrainian'],
                selectedCourseDate: 'all',
                setSelectedCourseDate: vi.fn(),
                availableCourseDates: [
                    { date: '2026-08-26', count: 5 },
                    { date: '2026-08-27', count: 8 },
                ],
                dateFrom: '',
                setDateFrom: vi.fn(),
                dateTo: '',
                setDateTo: vi.fn(),
                courseDateFrom: '',
                setCourseDateFrom: vi.fn(),
                courseDateTo: '',
                setCourseDateTo: vi.fn(),
                sortOrder: 'date-asc',
                setSortOrder: vi.fn(),
                inviteFilter: 'all',
                setInviteFilter: vi.fn(),
                inviteCounts: { expired: 0, soon: 0 },
            };

            const { rerender, unmount } = render(<FilterBar {...props} />);
            const initialConstructed = constructed;
            expect(initialConstructed).toBeGreaterThan(0);
            expect(disconnected).toBe(0);

            rerender(<FilterBar {...props} filteredCount={15} />);
            rerender(<FilterBar {...props} filteredCount={10} />);

            expect(constructed).toBe(initialConstructed);
            expect(disconnected).toBe(0);

            unmount();
            expect(disconnected).toBe(initialConstructed);
        } finally {
            globalThis.ResizeObserver = OriginalRO;
        }
    });
});

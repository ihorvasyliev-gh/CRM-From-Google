import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useBoardFilters, type UseBoardFiltersOptions } from './useBoardFilters';

const base: UseBoardFiltersOptions = {
    enrollments: [],
    flagsByStudentId: new Map(),
    optedOutEmails: new Set(),
};

describe('useBoardFilters: links from elsewhere', () => {
    beforeEach(() => {
        sessionStorage.clear();
        window.history.replaceState(null, '', '/');
    });

    it('clears a search left on the board when a status link opens it', () => {
        const { result, rerender } = renderHook((props: UseBoardFiltersOptions) => useBoardFilters(props), { initialProps: base });
        act(() => {
            result.current.setSearchQuery('byrne');
            result.current.setPriorityOnly(true);
        });

        rerender({ ...base, initialStatus: 'confirmed', navKey: 'nav-1' });

        expect(result.current.searchQuery).toBe('');
        expect(result.current.priorityOnly).toBe(false);
    });

    it('shows exactly the course and date a link names', () => {
        const { result, rerender } = renderHook((props: UseBoardFiltersOptions) => useBoardFilters(props), { initialProps: base });
        act(() => {
            result.current.setSearchQuery('byrne');
            result.current.setInviteFilter('expired');
        });

        rerender({ ...base, initialCourseFilter: 'c1', initialCourseDate: '2026-12-24', navKey: 'nav-1' });

        expect(result.current.selectedCourse).toBe('c1');
        expect(result.current.selectedCourseDate).toBe('2026-12-24');
        expect(result.current.searchQuery).toBe('');
        expect(result.current.inviteFilter).toBe('all');
    });

    it('applies a link once: a reload keeps the filters set since', () => {
        const props = { ...base, initialCourseFilter: 'c1', navKey: 'nav-1' };
        const first = renderHook(() => useBoardFilters(props));
        act(() => {
            first.result.current.setSelectedCourse('c2');
            first.result.current.setSearchQuery('byrne');
        });
        first.unmount();

        const second = renderHook(() => useBoardFilters(props));
        expect(second.result.current.selectedCourse).toBe('c2');
        expect(second.result.current.searchQuery).toBe('byrne');
    });
});

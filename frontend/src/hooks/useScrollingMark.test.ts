import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useScrollingMark } from './useScrollingMark';

describe('useScrollingMark', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('marks the element until its scrolling stops', () => {
        const { result } = renderHook(() => useScrollingMark());
        const column = document.createElement('div');

        result.current(column);
        vi.advanceTimersByTime(100);
        result.current(column); // still scrolling
        vi.advanceTimersByTime(100);
        expect(column).toHaveAttribute('data-scrolling');

        vi.advanceTimersByTime(50);
        expect(column).not.toHaveAttribute('data-scrolling');
    });

    it('leaves no mark behind when the column goes away mid-scroll', () => {
        const { result, unmount } = renderHook(() => useScrollingMark());
        const column = document.createElement('div');
        result.current(column);
        unmount();
        expect(column).not.toHaveAttribute('data-scrolling');
    });
});

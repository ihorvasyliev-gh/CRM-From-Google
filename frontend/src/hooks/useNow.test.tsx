import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen } from '@testing-library/react';
import { useNowMinute } from './useNow';

function MinuteProbe({ enabled = true }: { enabled?: boolean }) {
    const now = useNowMinute(enabled);
    return <span data-testid="now">{now}</span>;
}

describe('useNowMinute', () => {
    let visibility: DocumentVisibilityState = 'visible';

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-06-01T10:00:00Z'));
        visibility = 'visible';
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => visibility,
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('ticks every 60s while visible, pauses when hidden, and ticks immediately on return', () => {
        const { unmount } = render(<MinuteProbe />);
        const initial = Number(screen.getByTestId('now').textContent);
        expect(initial).toBe(Date.parse('2026-06-01T10:00:00Z'));

        // Advances while visible
        act(() => {
            vi.advanceTimersByTime(60_000);
        });
        const afterOneMin = Number(screen.getByTestId('now').textContent);
        expect(afterOneMin).toBe(initial + 60_000);

        // Hide tab -> timer must pause (no ticks while hidden)
        act(() => {
            visibility = 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
        });
        act(() => {
            vi.advanceTimersByTime(5 * 60_000);
        });
        expect(Number(screen.getByTestId('now').textContent)).toBe(afterOneMin);

        // Return to visible -> immediate catch-up tick + resumes 60s interval
        act(() => {
            visibility = 'visible';
            document.dispatchEvent(new Event('visibilitychange'));
        });
        const caughtUp = Number(screen.getByTestId('now').textContent);
        expect(caughtUp).toBe(initial + 6 * 60_000);

        act(() => {
            vi.advanceTimersByTime(60_000);
        });
        expect(Number(screen.getByTestId('now').textContent)).toBe(caughtUp + 60_000);

        unmount();
    });

    it('returns 0 and does not subscribe when enabled is false', () => {
        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const { unmount } = render(<MinuteProbe enabled={false} />);
        expect(screen.getByTestId('now').textContent).toBe('0');
        expect(setIntervalSpy).not.toHaveBeenCalled();
        unmount();
        setIntervalSpy.mockRestore();
    });
});

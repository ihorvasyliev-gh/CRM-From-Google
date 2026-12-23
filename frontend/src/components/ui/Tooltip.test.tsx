import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { CustomTooltip, TooltipProvider } from './Tooltip';

describe('CustomTooltip', () => {
    it('strips native title and preserves the exact trigger DOM node across hover without remounting', () => {
        render(
            <TooltipProvider>
                <CustomTooltip content="Helpful hint">
                    <button title="Native title">Trigger</button>
                </CustomTooltip>
            </TooltipProvider>
        );
        const buttonBefore = screen.getByRole('button', { name: 'Native title' });
        // native title converted to aria-label (no duplicate browser tooltip)
        expect(buttonBefore).not.toHaveAttribute('title');
        expect(buttonBefore).toHaveAttribute('data-state', 'closed');

        fireEvent.pointerMove(buttonBefore, { pointerType: 'mouse' });
        fireEvent.pointerEnter(buttonBefore, { pointerType: 'mouse' });
        const buttonAfter = screen.getByRole('button', { name: 'Native title' });
        expect(buttonAfter).toBe(buttonBefore);
    });

    it('works standalone without an outer TooltipProvider and keeps original handlers working', () => {
        let clicks = 0;
        render(
            <CustomTooltip content="Hint">
                <button onClick={() => { clicks++; }}>Go</button>
            </CustomTooltip>
        );
        const btn = screen.getByRole('button', { name: 'Go' });
        fireEvent.click(btn);
        fireEvent.pointerEnter(btn, { pointerType: 'mouse' });
        expect(screen.getByRole('button', { name: 'Go' })).toBe(btn);
        fireEvent.click(btn);
        expect(clicks).toBe(2);
    });

    it('shows the hint after the pointer rests on the trigger and hides it when the pointer goes', () => {
        vi.useFakeTimers();
        try {
            render(
                <TooltipProvider delayDuration={150}>
                    <CustomTooltip content="Move status">
                        <button aria-describedby="note">Move</button>
                    </CustomTooltip>
                </TooltipProvider>
            );
            const btn = screen.getByRole('button', { name: 'Move' });
            fireEvent.pointerMove(btn, { pointerType: 'mouse' });
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

            act(() => { vi.advanceTimersByTime(150); });
            const tooltip = screen.getByRole('tooltip');
            expect(tooltip).toHaveTextContent('Move status');
            // Screen readers hear it with what already described the button
            expect(btn.getAttribute('aria-describedby')).toBe(`note ${tooltip.id}`);

            fireEvent.click(btn);
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
            expect(btn.getAttribute('aria-describedby')).toBe('note');
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not open when the pointer left before the delay was over', () => {
        vi.useFakeTimers();
        try {
            render(<TooltipProvider delayDuration={150}><CustomTooltip content="Hint"><button>Go</button></CustomTooltip></TooltipProvider>);
            const btn = screen.getByRole('button', { name: 'Go' });
            fireEvent.pointerMove(btn, { pointerType: 'mouse' });
            fireEvent.pointerLeave(btn, { pointerType: 'mouse' });
            act(() => { vi.advanceTimersByTime(500); });
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('opens at once on keyboard focus, but not on the focus a press brings', () => {
        render(<TooltipProvider><CustomTooltip content="Hint"><button>Go</button></CustomTooltip></TooltipProvider>);
        const btn = screen.getByRole('button', { name: 'Go' });

        fireEvent.pointerDown(btn, { pointerType: 'touch' });
        fireEvent.focus(btn);
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        fireEvent.pointerUp(document, { pointerType: 'touch' });
        fireEvent.blur(btn);

        fireEvent.focus(btn);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Hint');
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });
});

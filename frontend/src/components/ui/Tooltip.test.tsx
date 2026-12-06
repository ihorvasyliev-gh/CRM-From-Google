import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
});

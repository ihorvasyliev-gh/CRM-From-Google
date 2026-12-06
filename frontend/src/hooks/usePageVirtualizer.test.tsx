import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useCallback } from 'react';
import { usePageVirtualizer } from './usePageVirtualizer';

function TestVirtualList({ count }: { count: number }) {
    const estimateSize = useCallback(() => 64, []);
    const getItemKey = useCallback((i: number) => `row-${i}`, []);
    const { listRef, virtualized, virtualItems, paddingTop, paddingBottom, measureElement } = usePageVirtualizer({
        count,
        estimateSize,
        getItemKey,
        overscan: 4,
    });

    return (
        <ul ref={listRef} data-virtualized={String(virtualized)}>
            {virtualized ? (
                <>
                    {paddingTop > 0 && <li aria-hidden="true" style={{ height: paddingTop }} />}
                    {virtualItems.map(v => (
                        <li
                            key={v.key}
                            data-testid="vrow"
                            data-index={v.index}
                            ref={measureElement}
                        >
                            Row {v.index}
                        </li>
                    ))}
                    {paddingBottom > 0 && <li aria-hidden="true" style={{ height: paddingBottom }} />}
                </>
            ) : (
                Array.from({ length: count }, (_, i) => (
                    <li key={`row-${i}`} data-testid="vrow">
                        Row {i}
                    </li>
                ))
            )}
        </ul>
    );
}

describe('usePageVirtualizer', () => {
    it('renders all rows directly when count is at or below threshold', () => {
        render(<TestVirtualList count={20} />);
        expect(screen.getByRole('list')).toHaveAttribute('data-virtualized', 'false');
        expect(screen.getAllByTestId('vrow')).toHaveLength(20);
        expect(screen.getByText('Row 0')).toBeInTheDocument();
        expect(screen.getByText('Row 19')).toBeInTheDocument();
    });

    it('caps DOM nodes for 200-row lists and keeps Row 0 at top even when jsdom offsetHeight is 0', () => {
        render(<TestVirtualList count={200} />);
        expect(screen.getByRole('list')).toHaveAttribute('data-virtualized', 'true');

        const rendered = screen.getAllByTestId('vrow');
        expect(rendered.length).toBeGreaterThan(0);
        expect(rendered.length).toBeLessThanOrEqual(35);

        // Regression check: safeMeasureElement prevents 0px measurements from collapsing range to middle
        expect(rendered[0]).toHaveAttribute('data-index', '0');
        expect(screen.getByText('Row 0')).toBeInTheDocument();
        expect(screen.queryByText('Row 199')).not.toBeInTheDocument();
    });
});

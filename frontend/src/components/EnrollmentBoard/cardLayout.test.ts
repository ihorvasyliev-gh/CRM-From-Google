import { describe, expect, it } from 'vitest';
import { cardLayout } from './cardLayout';

describe('cardLayout', () => {
    it.each([
        ['not measured', 0, 1, false],
        ['a phone or tablet column', 360, 1, false],
        ['four columns on a laptop', 276, 1, false],
        ['four columns on a large screen', 410, 1, true],
        ['two free columns on a large screen', 612, 2, false],
        ['two free columns on a very large screen', 820, 2, true],
    ])('%s', (_name, width, perRow, wide) => {
        expect(cardLayout(width)).toEqual({ perRow, wide });
    });
});

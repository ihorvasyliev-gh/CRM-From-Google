import { describe, expect, it } from 'vitest';
import { PREVIEW_WIDTH, previewShift } from './dragPosition';

describe('previewShift', () => {
    it('leaves the preview where the card was when the pointer is inside it', () => {
        expect(previewShift(40, 20)).toEqual({ x: 0, y: 0 });
    });

    it('brings the preview to a pointer that took the card further right or lower', () => {
        const shift = previewShift(480, 80);
        expect(480 - shift.x).toBeLessThan(PREVIEW_WIDTH);
        expect(480 - shift.x).toBeGreaterThan(0);
        expect(80 - shift.y).toBeLessThan(53);
    });
});

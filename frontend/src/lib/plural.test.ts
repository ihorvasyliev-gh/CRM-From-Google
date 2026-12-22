import { describe, expect, it } from 'vitest';
import { pluralize } from './plural';

describe('pluralize', () => {
    it('writes the count with the matching noun', () => {
        expect(pluralize(1, 'enrollment')).toBe('1 enrollment');
        expect(pluralize(0, 'enrollment')).toBe('0 enrollments');
        expect(pluralize(3, 'checkbox', 'checkboxes')).toBe('3 checkboxes');
    });
});

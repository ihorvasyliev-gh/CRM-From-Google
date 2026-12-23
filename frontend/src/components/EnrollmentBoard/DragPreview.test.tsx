import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import DragPreview from './DragPreview';
import type { EnrollmentRow } from '../../hooks/useEnrollments';

const enrollment = {
    id: 'e-1', status: 'requested', course_variant: 'English',
    students: { first_name: 'John', last_name: 'Doe' }, courses: { name: 'First Aid' },
} as unknown as EnrollmentRow;

describe('DragPreview', () => {
    it('names the person and the course', () => {
        render(<DragPreview enrollment={enrollment} />);
        expect(screen.getByText('John Doe')).toBeInTheDocument();
        expect(screen.getByText('First Aid (English)')).toBeInTheDocument();
        expect(screen.queryByTestId('drag-count')).not.toBeInTheDocument();
    });

    it('shows how many people travel together', () => {
        render(<DragPreview enrollment={enrollment} count={3} />);
        expect(screen.getByTestId('drag-count')).toHaveTextContent('3');
        expect(screen.getByText('and 2 more')).toBeInTheDocument();
    });
});

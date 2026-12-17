import { describe, it, expect } from 'vitest';
import { describePeople, invitedForLabel, outsideInviteQuestion } from './dialogPeople';
import type { StudentArea } from '../../lib/types';
import type { EligibilityMark } from '../../lib/eligibility';
import type { EnrollmentRow } from '../../hooks/useEnrollments';

function row(over: Partial<EnrollmentRow> = {}): EnrollmentRow {
    return {
        id: 'e1', student_id: 's1', course_id: 'c1', status: 'invited', course_variant: 'English',
        invited_date: '2026-11-20', invited_dates: null,
        students: { id: 's1', first_name: 'Anna', last_name: 'Murphy' },
        courses: { id: 'c1', name: 'Safe Pass' },
        ...over,
    } as EnrollmentRow;
}

describe('describePeople', () => {
    it('names one person and their course with its language', () => {
        expect(describePeople([row()])).toBe('Anna Murphy · Safe Pass (English)');
    });

    it('counts several people, with the language only when they share it', () => {
        expect(describePeople([row(), row({ id: 'e2' })])).toBe('2 people · Safe Pass (English)');
        expect(describePeople([row(), row({ id: 'e2', course_variant: 'Ukrainian' })])).toBe('2 people · Safe Pass');
    });

    it('says how many courses when the people are on different ones', () => {
        const other = row({ id: 'e2', course_id: 'c2', courses: { id: 'c2', name: 'Manual Handling' } as EnrollmentRow['courses'] });
        expect(describePeople([row(), other])).toBe('2 people · 2 courses');
    });

    it('is empty for nobody', () => {
        expect(describePeople([])).toBe('');
    });
});

describe('invitedForLabel', () => {
    it('shows the invited course date', () => {
        expect(invitedForLabel([row()])).toMatch(/20 Nov/);
    });

    it('lists every date of a multi-date invitation once', () => {
        const label = invitedForLabel([
            row({ invited_dates: ['2026-11-20', '2026-11-27'] }),
            row({ id: 'e2', invited_date: '2026-11-27' }),
        ])!;
        expect(label).toMatch(/20 Nov.* or .*27 Nov/);
        expect(label.match(/27 Nov/g)).toHaveLength(1);
    });

    it('is null when nobody is invited', () => {
        expect(invitedForLabel([row({ status: 'requested' })])).toBeNull();
        expect(invitedForLabel([row({ invited_date: null })])).toBeNull();
    });
});

describe('outsideInviteQuestion', () => {
    const person = (id: string, first: string) =>
        row({ id: `e-${id}`, student_id: id, status: 'requested', students: { id, first_name: first, last_name: 'Walsh' } as EnrollmentRow['students'] });
    const rows = [person('a', 'Anna'), person('b', 'Bob'), person('c', 'Cara'), person('d', 'Dan'), person('e', 'Eve')];

    it('asks nothing when nobody chosen lives outside the area, or they were approved', () => {
        const areas = new Map<string, StudentArea>([['a', 'approved'], ['b', 'unknown'], ['z', 'outside']]);
        expect(outsideInviteQuestion(['e-a', 'e-b', 'e-c'], rows, areas)).toBeNull();
    });

    it('names the person outside and offers to invite the rest without them', () => {
        const areas = new Map<string, StudentArea>([['a', 'outside']]);
        const q = outsideInviteQuestion(['e-a', 'e-b', 'e-c'], rows, areas);
        expect(q?.message).toMatch(/^Anna Walsh lives outside Cork City\. Invite them anyway\?/);
        expect(q?.confirmLabel).toBe('Invite all');
        expect(q?.secondaryLabel).toBe('Invite without them');
        expect(q?.withoutIds).toEqual(['e-b', 'e-c']);
    });

    it('offers only "invite anyway" when everybody chosen lives outside', () => {
        const areas = new Map<string, StudentArea>([['a', 'outside'], ['b', 'outside']]);
        const q = outsideInviteQuestion(['e-a', 'e-b'], rows, areas);
        expect(q?.message).toMatch(/^Anna Walsh and Bob Walsh live outside Cork City\. Invite them all anyway\?/);
        expect(q?.confirmLabel).toBe('Invite anyway');
        expect(q?.secondaryLabel).toBeUndefined();
        expect(q?.withoutIds).toEqual([]);
    });

    it('names three people and counts the rest', () => {
        const areas = new Map<string, StudentArea>(['a', 'b', 'c', 'd', 'e'].map(id => [id, 'outside']));
        const q = outsideInviteQuestion(rows.map(r => r.id), rows, areas);
        expect(q?.message).toMatch(/^Anna Walsh, Bob Walsh, Cara Walsh and 2 more live outside/);
    });

    it('names people marked not eligible, with the reason, and leaves hints alone', () => {
        const marks = new Map<string, EligibilityMark>([
            ['b', { eligibility: 'not_eligible', reason: 'working' }],
            ['c', { eligibility: 'maybe', reason: 'student' }],
        ]);
        const q = outsideInviteQuestion(['e-a', 'e-b', 'e-c'], rows, new Map(), marks);
        expect(q?.title).toBe('Not eligible');
        expect(q?.message).toBe('Bob Walsh (working) is marked not eligible. Invite them anyway? (To stop this question for someone, take the mark off in their profile.)');
        expect(q?.withoutIds).toEqual(['e-a', 'e-c']);
        expect(outsideInviteQuestion(['e-a', 'e-c'], rows, new Map(), marks)).toBeNull();
    });

    it('asks once about people outside and people not eligible', () => {
        const areas = new Map<string, StudentArea>([['a', 'outside'], ['b', 'outside']]);
        const marks = new Map<string, EligibilityMark>([
            ['b', { eligibility: 'not_eligible', reason: 'student' }],
            ['c', { eligibility: 'not_eligible', reason: 'student' }],
            ['d', { eligibility: 'not_eligible', reason: null }],
        ]);
        const q = outsideInviteQuestion(['e-a', 'e-b', 'e-c', 'e-d', 'e-e'], rows, areas, marks);
        expect(q?.title).toBe('Outside Cork City or not eligible');
        expect(q?.message).toMatch(/^Anna Walsh and Bob Walsh live outside Cork City\. Cara Walsh \(student\) and Dan Walsh are marked not eligible\. Invite them all anyway\?/);
        expect(q?.message).toMatch(/approve them or take the mark off in their profile/);
        expect(q?.withoutIds).toEqual(['e-e']);
    });
});

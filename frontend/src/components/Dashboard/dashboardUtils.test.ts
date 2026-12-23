import { describe, it, expect } from 'vitest';
import {
    buildActivityGroups,
    calculateExpiredInvites,
    countNewRequests,
    countRecentlyCompleted,
    dueReminders,
    groupUpcomingCohorts,
    relativeDayLabel,
    untilLabel,
    type DashboardEnrollment,
} from './dashboardUtils';
import type { EnrollmentStatus } from '../../lib/types';

describe('dashboardUtils - calculateExpiredInvites', () => {
    it('correctly identifies expired and expiring (<48h) invites and sorts by overdue urgency', () => {
        const now = new Date('2026-09-04T12:00:00Z').getTime();
        const enrollments: DashboardEnrollment[] = [
            {
                id: '1',
                student_id: 's1',
                course_id: 'c1',
                status: 'invited',
                invited_at: '2026-08-25T12:00:00Z', // 10 days ago, 7-day limit -> expired 3 days ago
                response_days: 7,
                students: { first_name: 'Alice', last_name: 'Cooper' },
                courses: { name: 'Manual Handling' },
            },
            {
                id: '2',
                student_id: 's2',
                course_id: 'c2',
                status: 'invited',
                invited_at: '2026-08-29T00:00:00Z', // 6.5 days ago -> ~12h remaining (<48h)
                response_days: 7,
                students: { first_name: 'Bob', last_name: 'Marley' },
                courses: { name: 'SafePass' },
            },
            {
                id: '3',
                student_id: 's3',
                course_id: 'c1',
                status: 'invited',
                invited_at: '2026-09-03T12:00:00Z', // 1 day ago -> 6 days remaining (NOT urgent)
                response_days: 7,
                students: { first_name: 'Charlie', last_name: 'Brown' },
                courses: { name: 'Manual Handling' },
            },
            {
                id: '4',
                student_id: 's4',
                course_id: 'c1',
                status: 'confirmed',
                invited_at: '2026-08-20T12:00:00Z',
                response_days: 7,
            },
        ];

        const urgent = calculateExpiredInvites(enrollments, now);
        expect(urgent).toHaveLength(2);
        // Alice is expired by 3 days -> most urgent, should be first
        expect(urgent[0].id).toBe('1');
        expect(urgent[0].isExpired).toBe(true);
        expect(urgent[0].studentName).toBe('Alice Cooper');
        expect(urgent[0].timeLabel).toBe('Expired 3d ago');

        // Bob has ~12h left -> urgent, second
        expect(urgent[1].id).toBe('2');
        expect(urgent[1].isExpired).toBe(false);
        expect(urgent[1].studentName).toBe('Bob Marley');
        expect(urgent[1].timeLabel).toBe('12h left');
    });

    it('formats time labels correctly for expired today and expiring in days', () => {
        const now = new Date('2026-09-04T12:00:00Z').getTime();
        const enrollments: DashboardEnrollment[] = [
            {
                id: '1',
                student_id: 's1',
                course_id: 'c1',
                status: 'invited',
                invited_at: '2026-09-01T10:00:00Z', // 3 days 2h ago, 3-day limit -> expired 2h ago (today)
                response_days: 3,
                students: { first_name: 'David' },
                courses: null,
            },
            {
                id: '2',
                student_id: 's2',
                course_id: 'c2',
                status: 'invited',
                invited_at: '2026-09-03T00:00:00Z', // 1.5 days ago, 3-day limit -> 36h left (>24h, <=48h)
                response_days: 3,
                students: null,
                courses: { name: 'First Aid' },
            },
        ];

        const urgent = calculateExpiredInvites(enrollments, now);
        expect(urgent).toHaveLength(2);
        expect(urgent[0].timeLabel).toBe('Expired today');
        expect(urgent[0].studentName).toBe('David');
        expect(urgent[0].courseName).toBe('Unknown Course');

        expect(urgent[1].timeLabel).toBe('1d 12h left');
        expect(urgent[1].studentName).toBe('Unknown Student');
        expect(urgent[1].courseName).toBe('First Aid');
    });

    it('ignores invalid dates or missing invite dates', () => {
        const enrollments: DashboardEnrollment[] = [
            { id: '1', course_id: 'c1', status: 'invited', invited_at: null },
            { id: '2', course_id: 'c1', status: 'invited', invited_at: 'invalid-date' },
        ];
        expect(calculateExpiredInvites(enrollments)).toEqual([]);
    });
});

describe('dashboardUtils - pending invites on upcoming dates', () => {
    const now = new Date('2026-10-01T12:00:00Z').getTime();
    const base = { course_id: 'c1', courses: { name: 'SafePass' } };
    const enrollments: DashboardEnrollment[] = [
        { ...base, id: '1', status: 'confirmed', confirmed_date: '2026-10-07' },
        { ...base, id: '2', status: 'invited', invited_at: '2026-09-30T00:00:00Z', response_days: 7, invited_date: '2026-10-07' },
        // multi-date invite: pending on both offered dates
        { ...base, id: '3', status: 'invited', invited_at: '2026-09-30T00:00:00Z', response_days: 7, invited_date: '2026-10-07', invited_dates: ['2026-10-07', '2026-10-09'] },
        // expired invite is not pending
        { ...base, id: '4', status: 'invited', invited_at: '2026-09-01T00:00:00Z', response_days: 7, invited_date: '2026-10-07' },
        // past date is ignored
        { ...base, id: '5', status: 'invited', invited_at: '2026-09-30T00:00:00Z', response_days: 7, invited_date: '2026-09-20' },
    ];

    it('counts open invitations per date, including pending-only dates', () => {
        expect(groupUpcomingCohorts(enrollments, '2026-10-01', now)).toEqual([
            { date: '2026-10-07', courseId: 'c1', courseName: 'SafePass', confirmedCount: 1, pendingCount: 2 },
            { date: '2026-10-09', courseId: 'c1', courseName: 'SafePass', confirmedCount: 0, pendingCount: 1 },
        ]);
    });

    it('keeps pending-only dates out of reminders', () => {
        expect(dueReminders(enrollments, new Set(), 30, '2026-10-01').map(c => c.date)).toEqual(['2026-10-07']);
    });
});

describe('dashboardUtils - groupUpcomingCohorts', () => {
    it('groups confirmed enrollments by upcoming confirmed_date and course', () => {
        const enrollments: DashboardEnrollment[] = [
            {
                id: 'e1',
                course_id: 'c1',
                status: 'confirmed',
                confirmed_date: '2026-09-10',
                courses: { name: 'SafePass' },
            },
            {
                id: 'e2',
                course_id: 'c1',
                status: 'confirmed',
                confirmed_date: '2026-09-10',
                courses: { name: 'SafePass' },
            },
            {
                id: 'e3',
                course_id: 'c2',
                status: 'confirmed',
                confirmed_date: '2026-09-15',
                courses: { name: 'Manual Handling' },
            },
            {
                id: 'e4',
                course_id: 'c1',
                status: 'confirmed',
                confirmed_date: '2026-09-01', // past date
                courses: { name: 'SafePass' },
            },
            {
                id: 'e5',
                course_id: 'c1',
                status: 'requested', // not confirmed
                confirmed_date: '2026-09-10',
                courses: { name: 'SafePass' },
            },
        ];

        const cohorts = groupUpcomingCohorts(enrollments, '2026-09-04');
        expect(cohorts).toHaveLength(2);
        expect(cohorts[0]).toEqual({
            date: '2026-09-10',
            courseId: 'c1',
            courseName: 'SafePass',
            confirmedCount: 2, pendingCount: 0,
        });
        expect(cohorts[1]).toEqual({
            date: '2026-09-15',
            courseId: 'c2',
            courseName: 'Manual Handling',
            confirmedCount: 1, pendingCount: 0,
        });
    });

    it('handles ISO timestamps with time component and caps at 12 cohorts', () => {
        const enrollments: DashboardEnrollment[] = [];
        // Create 15 unique days of cohorts
        for (let i = 1; i <= 15; i++) {
            const day = i < 10 ? `0${i}` : `${i}`;
            enrollments.push({
                id: `e-${i}`,
                course_id: `c-${i}`,
                status: 'confirmed',
                confirmed_date: `2026-10-${day}T09:00:00.000Z`,
                courses: { name: `Course ${i}` },
            });
        }

        const cohorts = groupUpcomingCohorts(enrollments, '2026-10-01');
        expect(cohorts).toHaveLength(12);
        expect(cohorts[0].date).toBe('2026-10-01');
        expect(cohorts[11].date).toBe('2026-10-12');
    });

    it('never cuts a day in half when capping at 12 cohorts', () => {
        const enrollments: DashboardEnrollment[] = [];
        for (let i = 1; i <= 11; i++) {
            const day = i < 10 ? `0${i}` : `${i}`;
            enrollments.push({ id: `e-${i}`, course_id: `c-${i}`, status: 'confirmed', confirmed_date: `2026-10-${day}`, courses: { name: `Course ${i}` } });
        }
        // Three different courses on the 12th: 11 + 3 = 14 cohorts
        for (const id of ['x', 'y', 'z']) {
            enrollments.push({ id: `e-${id}`, course_id: `c-${id}`, status: 'confirmed', confirmed_date: '2026-10-12', courses: { name: `Course ${id}` } });
        }
        enrollments.push({ id: 'e-late', course_id: 'c-late', status: 'confirmed', confirmed_date: '2026-10-13', courses: { name: 'Late' } });

        const cohorts = groupUpcomingCohorts(enrollments, '2026-10-01');
        expect(cohorts).toHaveLength(14);
        expect(cohorts.filter(c => c.date === '2026-10-12')).toHaveLength(3);
        expect(cohorts.some(c => c.date === '2026-10-13')).toBe(false);
    });

    it('handles missing course name or missing confirmed_date', () => {
        const enrollments: DashboardEnrollment[] = [
            { id: '1', course_id: 'c0', status: 'confirmed', confirmed_date: null },
            { id: '2', status: 'confirmed', confirmed_date: '2026-09-10', courses: null, course_id: 'c1' },
        ];
        const cohorts = groupUpcomingCohorts(enrollments, '2026-09-01');
        expect(cohorts).toHaveLength(1);
        expect(cohorts[0].courseName).toBe('Unknown Course');
    });
});

describe('dashboardUtils - buildActivityGroups', () => {
    const en = (id: string, student: string, course: string, status: EnrollmentStatus, created: string, variant: string | null = null): DashboardEnrollment => ({
        id,
        student_id: student,
        course_id: `c-${course}`,
        status,
        created_at: created,
        course_variant: variant,
        students: { first_name: student.toUpperCase(), last_name: 'Test' },
        courses: { name: course },
    });

    const data = [
        en('1', 'a', 'SafePass', 'requested', '2026-09-10T10:00:00'),
        en('2', 'a', 'SafePass', 'requested', '2026-09-10T11:00:00', 'Ukrainian'),
        en('3', 'a', 'First Aid', 'completed', '2026-08-01T10:00:00'),
        en('4', 'b', 'Forklift', 'confirmed', '2026-09-12T10:00:00'),
    ];

    it('groups by student + day (newest first), merges pills and attaches history', () => {
        const { groups, total } = buildActivityGroups(data);
        expect(total).toBe(3);
        expect(groups.map(g => g.key)).toEqual(['b__2026-09-12', 'a__2026-09-10', 'a__2026-08-01']);

        const aSep = groups[1];
        expect(aSep.enrollments).toHaveLength(1);
        expect(aSep.enrollments[0].courseVariant).toBe('Ukrainian, English');
        expect(aSep.isNew).toBe(false);
        expect(aSep.previousEnrollments.map(p => p.courseName)).toEqual(['First Aid']);

        expect(groups[2].isNew).toBe(true);
    });

    it('filters by status, searches by student or course, and limits results', () => {
        expect(buildActivityGroups(data, { filter: 'confirmed' }).groups.map(g => g.studentId)).toEqual(['b']);
        expect(buildActivityGroups(data, { search: 'first aid' }).groups.map(g => g.key)).toEqual(['a__2026-08-01']);
        expect(buildActivityGroups(data, { search: 'B test' }).groups.map(g => g.studentId)).toEqual(['b']);

        const limited = buildActivityGroups(data, { limit: 1 });
        expect(limited.groups).toHaveLength(1);
        expect(limited.total).toBe(3);
    });
});

describe('dashboardUtils - labels & metrics', () => {
    it('formats relative day labels', () => {
        expect(relativeDayLabel('2026-09-10', '10 Sep', '2026-09-10')).toBe('Today');
        expect(relativeDayLabel('2026-09-09', '09 Sep', '2026-09-10')).toBe('Yesterday');
        expect(relativeDayLabel('2026-09-07', '07 Sep', '2026-09-10')).toBe('3d ago');
        expect(relativeDayLabel('2026-08-01', '01 Aug', '2026-09-10')).toBe('01 Aug');
    });

    it('formats time-until labels across month boundaries', () => {
        expect(untilLabel('2026-09-10', '2026-09-10')).toBe('Today');
        expect(untilLabel('2026-09-11', '2026-09-10')).toBe('Tomorrow');
        expect(untilLabel('2026-10-02', '2026-09-28')).toBe('In 4 days');
    });

    it('counts requests that came in within the last days', () => {
        const now = new Date('2026-09-20T12:00:00Z').getTime();
        const enrollments: DashboardEnrollment[] = [
            { id: '1', course_id: 'c1', status: 'requested', created_at: '2026-09-01T12:00:00Z' },
            { id: '2', course_id: 'c1', status: 'requested', created_at: '2026-09-18T12:00:00Z' },
            { id: '3', course_id: 'c1', status: 'invited', created_at: '2026-09-18T12:00:00Z' },
            { id: '4', course_id: 'c1', status: 'requested' },
        ];
        expect(countNewRequests(enrollments, 7, now)).toBe(1);
    });

    it('counts recently completed courses by completion date', () => {
        const enrollments: DashboardEnrollment[] = [
            { id: '1', course_id: 'c1', status: 'completed', completed_date: '2026-09-10' },
            // Marked later: the course date counts, not the day it was entered
            { id: '2', course_id: 'c1', status: 'completed', completed_date: '2026-06-01', completed_at: '2026-09-19T10:00:00Z' },
            { id: '3', course_id: 'c1', status: 'completed', completed_at: '2026-09-19T10:00:00Z' },
            { id: '4', course_id: 'c1', status: 'confirmed', completed_date: '2026-09-10' },
            { id: '5', course_id: 'c1', status: 'completed' },
        ];
        expect(countRecentlyCompleted(enrollments, 30, '2026-09-20')).toBe(2);
    });
});

describe('dashboardUtils - dueReminders', () => {
    const en = (course_id: string, confirmed_date: string, status: EnrollmentStatus = 'confirmed'): DashboardEnrollment =>
        ({ id: `${course_id}-${confirmed_date}`, status, course_id, confirmed_date, courses: { name: course_id } });

    it('lists course dates within 7 days that are not marked as sent', () => {
        const enrollments: DashboardEnrollment[] = [
            en('c1', '2026-10-01'), en('c1', '2026-10-01'),
            en('c2', '2026-10-05'),                // marked as sent
            en('c3', '2026-10-09'),                // 8 days away
            en('c4', '2026-09-30'),                // past
            en('c5', '2026-10-02', 'invited'),     // not confirmed
        ];
        const due = dueReminders(enrollments, new Set(['c2|2026-10-05']), 7, '2026-10-01');
        expect(due).toEqual([{ date: '2026-10-01', courseId: 'c1', courseName: 'c1', confirmedCount: 2, pendingCount: 0, dayBefore: false }]);
    });

    describe('day before the course', () => {
        const today = '2026-10-01';
        const tomorrow = [en('c1', '2026-10-02')];

        it('flags tomorrow\'s course as a day-before reminder, other dates as usual', () => {
            const due = dueReminders([en('c1', '2026-10-01'), en('c2', '2026-10-02'), en('c3', '2026-10-03')], new Set(), 7, today);
            expect(due.map(c => [c.courseId, c.dayBefore])).toEqual([['c1', false], ['c2', true], ['c3', false]]);
        });

        it('still asks for the day-before reminder after the 7-day one was marked as sent', () => {
            const due = dueReminders(tomorrow, new Set(['c1|2026-10-02']), 7, today);
            expect(due.map(c => c.dayBefore)).toEqual([true]);
        });

        it('stops asking once the day-before reminder is marked as sent', () => {
            expect(dueReminders(tomorrow, new Set(), 7, today, new Set(['c1|2026-10-02']))).toEqual([]);
        });

        it('doesn\'t let the day-before mark hide any other date', () => {
            const due = dueReminders([en('c1', '2026-10-01'), en('c1', '2026-10-04')], new Set(), 7, today, new Set(['c1|2026-10-01', 'c1|2026-10-04']));
            expect(due.map(c => c.date)).toEqual(['2026-10-01', '2026-10-04']);
        });
    });
});

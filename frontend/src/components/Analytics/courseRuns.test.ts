import { describe, it, expect } from 'vitest';
import type { EnrollmentWithRelations } from '../../lib/documentUtils';
import { courseRunDate, courseRunKey, enrollmentRunKey, isReportable } from './courseRuns';

type RunFields = Parameters<typeof courseRunKey>[0];
const run = (fields: Partial<RunFields>): RunFields => ({
    course_id: 'c1',
    course_variant: null,
    courses: { id: 'c1', name: 'Safe Pass' } as EnrollmentWithRelations['courses'],
    invited_date: null,
    confirmed_date: null,
    completed_date: null,
    ...fields,
});

describe('courseRuns', () => {
    it('dates a run by the course date, then by the completion date', () => {
        expect(courseRunDate(run({ invited_date: '2026-07-16', confirmed_date: '2026-07-16', completed_date: '2026-07-16' }))).toBe('2026-07-16');
        expect(courseRunDate(run({ confirmed_date: '2026-07-16' }))).toBe('2026-07-16');
        expect(courseRunDate(run({ completed_date: '2026-07-20' }))).toBe('2026-07-20');
        expect(courseRunDate(run({}))).toBeNull();
    });

    it('is one run per course, language and date', () => {
        const english = courseRunKey(run({ invited_date: '2026-07-16' }));
        expect(courseRunKey(run({ invited_date: '2026-07-16', course_variant: 'English' }))).toBe(english);
        expect(courseRunKey(run({ invited_date: '2026-07-16', course_variant: 'Safe Pass (English)' }))).toBe(english);
        expect(courseRunKey(run({ invited_date: '2026-07-16', course_variant: 'Ukrainian' }))).not.toBe(english);
        expect(courseRunKey(run({ invited_date: '2026-07-17' }))).not.toBe(english);
        expect(courseRunKey(run({ invited_date: '2026-07-16', course_id: 'c2' }))).not.toBe(english);
    });

    it('never assigns requested or dateless non-completed rows to a course run', () => {
        expect(enrollmentRunKey({ ...run({}), status: 'requested' })).toBeNull();
        expect(enrollmentRunKey({ ...run({ invited_date: '2026-07-16' }), status: 'requested' })).toBeNull();
        expect(enrollmentRunKey({ ...run({}), status: 'withdrawn' })).toBeNull();
        expect(enrollmentRunKey({ ...run({}), status: 'rejected' })).toBeNull();
        expect(enrollmentRunKey({ ...run({}), status: 'completed' })).toBe('c1|english|no-date');
        expect(enrollmentRunKey({ ...run({ invited_date: '2026-07-16' }), status: 'withdrawn' })).toBe('c1|english|2026-07-16');
        expect(enrollmentRunKey({ ...run({ confirmed_date: '2026-07-16' }), status: 'confirmed' })).toBe('c1|english|2026-07-16');
    });

    it('counts everything not marked "Ignore in reports"', () => {
        expect(isReportable({ exclude_from_reports: true })).toBe(false);
        expect(isReportable({ exclude_from_reports: false })).toBe(true);
        expect(isReportable({ exclude_from_reports: null })).toBe(true);
        expect(isReportable({})).toBe(true);
    });
});

describe('listCourseRuns', () => {
    const graduate = (id: string, date: string | null, extra: Partial<EnrollmentWithRelations> = {}) => ({
        id,
        course_id: 'c1',
        course_variant: null,
        courses: { id: 'c1', name: 'Safe Pass' },
        invited_date: date,
        confirmed_date: date,
        completed_date: date,
        status: 'completed',
        ...extra,
    }) as EnrollmentWithRelations;

    it('lists runs with graduates newest first, ignored ones marked', async () => {
        const { listCourseRuns } = await import('./courseRuns');
        const runs = listCourseRuns([
            graduate('1', '2026-03-05'),
            graduate('2', '2026-03-05'),
            graduate('3', '2026-06-20', { exclude_from_reports: true }),
            graduate('4', '2026-07-01', { status: 'confirmed', completed_date: null }),
        ]);
        expect(runs.map(r => [r.date, r.ignored, r.graduates.length])).toEqual([
            ['2026-06-20', true, 1],
            ['2026-03-05', false, 2],
        ]);
    });

    it('keeps a dateless ignored run marked ignored even when requested rows exist for the same course and language', async () => {
        const { listCourseRuns } = await import('./courseRuns');
        const runs = listCourseRuns([
            graduate('1', null, { exclude_from_reports: true }),
            graduate('2', null, { status: 'requested', exclude_from_reports: false }),
        ]);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ date: null, ignored: true });
        expect(runs[0].graduates.map(g => g.id)).toEqual(['1']);
    });

    it('keeps only the graduates asked for', async () => {
        const { listCourseRuns } = await import('./courseRuns');
        const runs = listCourseRuns(
            [graduate('1', '2026-03-05'), graduate('2', '2025-03-05')],
            e => (e.completed_date ?? '') >= '2026-01-01',
        );
        expect(runs.map(r => r.date)).toEqual(['2026-03-05']);
    });
});

import { describe, it, expect } from 'vitest';
import { groupSchedule, placesOf, whenLabel, type ScheduleRow } from './publicSchedule';

function row(over: Partial<ScheduleRow>): ScheduleRow {
    return {
        course_name: 'ESOL Level 1',
        max_capacity: 12,
        queue_count: 0,
        queue_languages: [],
        course_date: null,
        start_time: null,
        end_time: null,
        location: null,
        days: null,
        confirmed_count: 0,
        ...over,
    };
}

describe('groupSchedule', () => {
    it('puts the dates of a course together, soonest first, and orders courses by their next date', () => {
        const { upcoming, waiting } = groupSchedule([
            row({ course_name: 'Barista', course_date: '2027-02-01', confirmed_count: 2 }),
            row({ course_date: '2027-01-20', confirmed_count: '4', queue_count: '6', start_time: '10:00', end_time: '13:00', location: 'Library' }),
            row({ course_date: '2027-01-10', queue_count: '6' }),
        ]);
        expect(waiting).toEqual([]);
        expect(upcoming.map(c => c.name)).toEqual(['ESOL Level 1', 'Barista']);
        const esol = upcoming[0];
        expect(esol.queue).toBe(6);
        expect(esol.capacity).toBe(12);
        expect(esol.dates.map(d => d.session.date)).toEqual(['2027-01-10', '2027-01-20']);
        expect(esol.dates[1].confirmed).toBe(4);
        expect(esol.dates[1].session).toMatchObject({ start_time: '10:00', end_time: '13:00', location: 'Library' });
    });

    it('lists courses with people waiting and no date apart, the longest queue first', () => {
        const { upcoming, waiting } = groupSchedule([
            row({ course_name: 'Barista', queue_count: 3 }),
            row({ course_name: 'Manual Handling', max_capacity: null, queue_count: 9 }),
            row({ course_name: 'Nobody', queue_count: 0 }),
        ]);
        expect(upcoming).toEqual([]);
        expect(waiting.map(c => [c.name, c.queue, c.capacity])).toEqual([
            ['Manual Handling', 9, null],
            ['Barista', 3, 12],
        ]);
    });

    it('reads the queue per language, largest first, and skips anything broken', () => {
        const { waiting } = groupSchedule([
            row({
                queue_count: 6,
                queue_languages: [
                    { language: 'Ukrainian', count: 3 },
                    { language: 'English', count: 4 },
                    { language: '', count: 2 },
                    { language: 'Arabic', count: 0 },
                    null,
                ],
            }),
        ]);
        expect(waiting[0].languages).toEqual([
            { language: 'English', count: 4 },
            { language: 'Ukrainian', count: 3 },
        ]);
    });

    it('keeps the last day of a multi-day course', () => {
        const { upcoming } = groupSchedule([
            row({ course_date: '2027-01-07', days: [{ date: '2027-01-07' }, { date: '2027-01-14' }] }),
        ]);
        expect(upcoming[0].dates[0].lastDay).toBe('2027-01-14');
    });
});

describe('placesOf', () => {
    it('counts the places left and warns when a date is filling up or full', () => {
        expect(placesOf(12, 4)).toEqual({ left: 8, state: 'open', pct: 33 });
        expect(placesOf(12, 10)).toEqual({ left: 2, state: 'filling', pct: 83 });
        expect(placesOf(12, 12)).toEqual({ left: 0, state: 'full', pct: 100 });
        expect(placesOf(12, 14)).toEqual({ left: 0, state: 'full', pct: 100 });
        expect(placesOf(null, 5)).toEqual({ left: null, state: 'unlimited', pct: 0 });
    });
});

describe('whenLabel', () => {
    it('says how far away a date is', () => {
        expect(whenLabel('2027-01-10', '2027-01-10')).toBe('Today');
        expect(whenLabel('2027-01-11', '2027-01-10')).toBe('Tomorrow');
        expect(whenLabel('2027-01-15', '2027-01-10')).toBe('In 5 days');
        expect(whenLabel('2027-02-01', '2027-01-10')).toBe('In 3 weeks');
        expect(whenLabel('2027-04-10', '2027-01-10')).toBe('In 3 months');
        expect(whenLabel('2027-01-09', '2027-01-10')).toBe('');
    });
});

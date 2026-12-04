import { describe, expect, it } from 'vitest';
import { buildCrmRosterSheet, CRM_ROSTER_HEADERS } from './crmSource';

describe('buildCrmRosterSheet', () => {
    it('builds standard headers, sorts A-Z by surname, and formats dates as DD/MM/YYYY', () => {
        const sheet = buildCrmRosterSheet(
            [
                {
                    firstName: 'Zoe',
                    lastName: 'Walsh',
                    email: 'zoe@example.ie',
                    phone: '+353871112222',
                    address: '10 Patrick St',
                    eircode: 'T12 AB34',
                    dob: '1992-05-14',
                    courseDate: '2026-09-21',
                    variant: 'English',
                    registeredAt: '2026-08-03T09:15:00Z',
                },
                {
                    firstName: 'Adam',
                    lastName: 'Byrne',
                    email: 'adam@example.ie',
                    phone: null,
                    address: null,
                    eircode: null,
                    dob: null,
                    courseDate: '2026-09-21',
                    variant: 'Ukrainian',
                    registeredAt: null,
                },
            ],
            { courseName: 'Manual Handling', dateLabel: '21/09/2026', statusLabel: 'Confirmed' },
        );

        expect(sheet.headers).toEqual([...CRM_ROSTER_HEADERS]);
        expect(sheet.fileName).toBe('CRM · Manual Handling · 21/09/2026 · Confirmed');
        expect(sheet.sheetName).toBe('CRM Roster');
        expect(sheet.rowNumbers).toEqual([2, 3]);
        expect(sheet.rows).toHaveLength(2);

        // Adam Byrne sorted before Zoe Walsh
        expect(sheet.rows[0]).toEqual([
            'Adam',
            'Byrne',
            'Adam Byrne',
            'adam@example.ie',
            '',
            '',
            '',
            '',
            'Manual Handling',
            '21/09/2026',
            'Ukrainian',
            '',
        ]);
        expect(sheet.rows[1]).toEqual([
            'Zoe',
            'Walsh',
            'Zoe Walsh',
            'zoe@example.ie',
            '+353871112222',
            '10 Patrick St',
            'T12 AB34',
            '14/05/1992',
            'Manual Handling',
            '21/09/2026',
            'English',
            '03/08/2026',
        ]);
    });

    it('handles empty roster cleanly', () => {
        const sheet = buildCrmRosterSheet([], { courseName: 'SafePass' });
        expect(sheet.rows).toEqual([]);
        expect(sheet.rowNumbers).toEqual([]);
        expect(sheet.headers).toEqual([...CRM_ROSTER_HEADERS]);
    });
});

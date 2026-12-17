import { describe, it, expect, vi, beforeEach } from 'vitest';

const rangeMock = vi.hoisted(() => vi.fn());
const singleMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());

vi.mock('./supabase', () => ({
    supabase: {
        from: () => ({
            select: () => ({ in: () => ({ order: () => ({ range: rangeMock }) }) }),
            update: (patch: unknown) => {
                updateMock(patch);
                return { eq: () => ({ select: () => ({ single: singleMock }) }) };
            },
        }),
    },
}));

import {
    areaBadgeInfo,
    areaChoicePatch,
    areaSourceText,
    fetchStudentAreas,
    isStudentArea,
    outsideAreaPeople,
    setStudentArea,
} from './serviceArea';
import type { StudentArea } from './types';

describe('serviceArea', () => {
    beforeEach(() => {
        rangeMock.mockReset();
        singleMock.mockReset();
        updateMock.mockReset();
    });

    it('marks everyone but the people inside Cork City', () => {
        expect(areaBadgeInfo('inside')).toBeNull();
        expect(areaBadgeInfo(null)).toBeNull();
        expect(areaBadgeInfo(undefined)).toBeNull();
        expect(areaBadgeInfo('outside')).toMatchObject({ longLabel: 'Outside Cork City', tone: 'danger' });
        expect(areaBadgeInfo('approved')).toMatchObject({ longLabel: 'Outside · approved', tone: 'muted' });
        expect(areaBadgeInfo('unknown')).toMatchObject({ label: 'Area?', tone: 'muted' });
    });

    it('accepts only known areas', () => {
        expect(isStudentArea('outside')).toBe(true);
        expect(isStudentArea('elsewhere')).toBe(false);
        expect(isStudentArea(null)).toBe(false);
    });

    it('says what the answer was based on', () => {
        expect(areaSourceText({ area_source: 'eircode', eircode: 'T12 AB34' })).toBe('from the Eircode');
        expect(areaSourceText({ area_source: 'address', eircode: null })).toBe('from the address');
        expect(areaSourceText({ area_source: 'routing_key', eircode: 'p51 xy12' })).toBe('from the Eircode area (P51)');
        expect(areaSourceText({ area_source: null, eircode: 'T12 AB34' })).toBeNull();
    });

    it('writes the right columns for each choice in the profile', () => {
        expect(areaChoicePatch('auto')).toEqual({ area_override: null, area_approved: false });
        expect(areaChoicePatch('inside')).toEqual({ area_override: 'inside', area_approved: false });
        expect(areaChoicePatch('outside')).toEqual({ area_override: 'outside', area_approved: false });
        expect(areaChoicePatch('approve')).toEqual({ area_approved: true });
        expect(areaChoicePatch('unapprove')).toEqual({ area_approved: false });
    });

    it('lists people outside the area once each, leaving approved people out', () => {
        const areas = new Map<string, StudentArea>([
            ['a', 'outside'],
            ['b', 'approved'],
            ['c', 'unknown'],
        ]);
        const rows = [
            { id: 1, student_id: 'a' },
            { id: 2, student_id: 'b' },
            { id: 3, student_id: 'c' },
            { id: 4, student_id: 'a' },
            { id: 5, student_id: 'd' },
        ];
        expect(outsideAreaPeople(rows, areas).map(r => r.id)).toEqual([1]);
    });

    it('loads the marks page by page and skips values it does not know', async () => {
        const firstPage = Array.from({ length: 1000 }, (_, i) => ({ id: `s${i}`, area: 'outside' }));
        rangeMock
            .mockResolvedValueOnce({ data: firstPage, error: null })
            .mockResolvedValueOnce({ data: [{ id: 'x', area: 'unknown' }, { id: 'y', area: 'weird' }], error: null });

        const areas = await fetchStudentAreas();

        expect(rangeMock).toHaveBeenNthCalledWith(1, 0, 999);
        expect(rangeMock).toHaveBeenNthCalledWith(2, 1000, 1999);
        expect(areas.size).toBe(1001);
        expect(areas.get('x')).toBe('unknown');
        expect(areas.has('y')).toBe(false);
    });

    it('shows no marks until the migration is applied', async () => {
        rangeMock.mockResolvedValueOnce({
            data: null,
            error: { code: '42703', message: 'column students.area does not exist' },
        });
        await expect(fetchStudentAreas()).resolves.toEqual(new Map());
    });

    it('passes other errors on', async () => {
        rangeMock.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
        await expect(fetchStudentAreas()).rejects.toMatchObject({ code: '42501' });
    });

    it('saves a choice and explains a missing migration', async () => {
        singleMock.mockResolvedValueOnce({ data: { id: 's1', area: 'approved' }, error: null });
        await expect(setStudentArea('s1', 'approve')).resolves.toEqual({ id: 's1', area: 'approved' });
        expect(updateMock).toHaveBeenCalledWith({ area_approved: true });

        singleMock.mockResolvedValueOnce({
            data: null,
            error: { code: 'PGRST204', message: "Could not find the 'area_approved' column of 'students'" },
        });
        await expect(setStudentArea('s1', 'approve')).rejects.toThrow(/115_service_area\.sql/);
    });
});

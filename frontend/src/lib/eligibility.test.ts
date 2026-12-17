import { describe, it, expect, vi, beforeEach } from 'vitest';

const rangeMock = vi.hoisted(() => vi.fn());
const singleMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const rpcMock = vi.hoisted(() => vi.fn());

vi.mock('./supabase', () => ({
    supabase: {
        from: () => ({
            select: () => ({ not: () => ({ order: () => ({ range: rangeMock }) }) }),
            update: (patch: unknown) => {
                updateMock(patch);
                return { eq: () => ({ select: () => ({ single: singleMock }) }) };
            },
        }),
        rpc: rpcMock,
    },
}));

import {
    eligibilityBadgeInfo,
    eligibilityChoicePatch,
    eligibilityExportText,
    fetchStudentEligibility,
    hintSourceText,
    isStudentSituation,
    notEligiblePeople,
    savePublicSituation,
    setStudentEligibility,
    situationLabel,
    studentEligibilityReason,
    type EligibilityMark,
} from './eligibility';

describe('eligibility', () => {
    beforeEach(() => {
        rangeMock.mockReset();
        singleMock.mockReset();
        updateMock.mockReset();
        rpcMock.mockReset();
    });

    it('marks people set as not eligible in red, and hints in amber', () => {
        expect(eligibilityBadgeInfo(null, null)).toBeNull();
        expect(eligibilityBadgeInfo('not_eligible', 'working')).toMatchObject({ label: 'Not eligible', longLabel: 'Not eligible · working', tone: 'danger' });
        expect(eligibilityBadgeInfo('not_eligible', 'other')).toMatchObject({ longLabel: 'Not eligible · other reason' });
        expect(eligibilityBadgeInfo('maybe', 'working')).toMatchObject({ label: 'Works?', tone: 'warning' });
        expect(eligibilityBadgeInfo('maybe', 'student')).toMatchObject({ label: 'Student?', longLabel: 'May be a full-time student' });
    });

    it('shows the hand-set reason, or the hint while it waits to be checked', () => {
        expect(studentEligibilityReason({ eligibility: 'not_eligible', not_eligible: 'student', eligibility_hint: 'working' })).toBe('student');
        expect(studentEligibilityReason({ eligibility: 'maybe', not_eligible: null, eligibility_hint: 'working' })).toBe('working');
        expect(studentEligibilityReason({ eligibility: null, not_eligible: null, eligibility_hint: 'working' })).toBeNull();
    });

    it('knows the answers offered on the confirmation page', () => {
        expect(isStudentSituation('full_time')).toBe(true);
        expect(isStudentSituation('astronaut')).toBe(false);
        expect(situationLabel('home')).toBe('Looking after home or family');
        expect(situationLabel(null)).toBeNull();
    });

    it('says where a hint came from', () => {
        expect(hintSourceText({ eligibility_hint: 'working', eligibility_hint_source: 'situation', situation_at: '2026-12-03T10:00:00Z', email: '' }))
            .toBe('Said they work full-time when confirming a course (03/12/2026)');
        expect(hintSourceText({ eligibility_hint: 'student', eligibility_hint_source: 'email', situation_at: null, email: 'ana@UMAIL.ucc.ie' }))
            .toBe('College or university email (umail.ucc.ie)');
        expect(hintSourceText({ eligibility_hint: 'working', eligibility_hint_source: 'outcome', situation_at: null, email: '' }))
            .toBe('The outcome survey says they work full-time');
        expect(hintSourceText({ eligibility_hint: 'student', eligibility_hint_source: 'address', situation_at: null, email: '' }))
            .toBe('The address looks like student accommodation');
        expect(hintSourceText({ eligibility_hint: null, eligibility_hint_source: null, situation_at: null, email: '' })).toBeNull();
    });

    it('writes the columns of each choice', () => {
        expect(eligibilityChoicePatch('working')).toEqual({ not_eligible: 'working', eligibility_ok: false });
        expect(eligibilityChoicePatch('clear')).toEqual({ not_eligible: null, eligibility_ok: true });
        expect(eligibilityChoicePatch('ok')).toEqual({ eligibility_ok: true });
        expect(eligibilityChoicePatch('recheck')).toEqual({ eligibility_ok: false });
    });

    it('fills the Eligible column of the export', () => {
        expect(eligibilityExportText({ eligibility: 'not_eligible', not_eligible: 'student', eligibility_hint: null, eligibility_ok: false })).toBe('No (student)');
        expect(eligibilityExportText({ eligibility: 'maybe', not_eligible: null, eligibility_hint: 'working', eligibility_ok: false })).toBe('Check (may work full-time)');
        expect(eligibilityExportText({ eligibility: null, not_eligible: null, eligibility_hint: 'student', eligibility_ok: true })).toBe('Yes (checked: may be a student)');
        expect(eligibilityExportText({ eligibility: null, not_eligible: null, eligibility_hint: null, eligibility_ok: false })).toBe('');
    });

    it('reads every mark, a page at a time', async () => {
        const page = Array.from({ length: 1000 }, (_, i) => ({ id: `s${i}`, eligibility: 'maybe', not_eligible: null, eligibility_hint: 'student' }));
        rangeMock
            .mockResolvedValueOnce({ data: page, error: null })
            .mockResolvedValueOnce({ data: [{ id: 'x', eligibility: 'not_eligible', not_eligible: 'working', eligibility_hint: 'student' }], error: null });

        const marks = await fetchStudentEligibility();

        expect(rangeMock).toHaveBeenNthCalledWith(2, 1000, 1999);
        expect(marks.size).toBe(1001);
        expect(marks.get('s0')).toEqual({ eligibility: 'maybe', reason: 'student' });
        expect(marks.get('x')).toEqual({ eligibility: 'not_eligible', reason: 'working' });
    });

    it('shows no marks until the migration is applied, and passes other errors on', async () => {
        rangeMock.mockResolvedValueOnce({ data: null, error: { code: '42703', message: 'column students.eligibility does not exist' } });
        await expect(fetchStudentEligibility()).resolves.toEqual(new Map());
        rangeMock.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
        await expect(fetchStudentEligibility()).rejects.toMatchObject({ code: '42501' });
    });

    it('saves a choice and explains a missing migration', async () => {
        singleMock.mockResolvedValueOnce({ data: { id: 's1', not_eligible: 'student' }, error: null });
        await expect(setStudentEligibility('s1', 'student')).resolves.toMatchObject({ not_eligible: 'student' });
        expect(updateMock).toHaveBeenCalledWith({ not_eligible: 'student', eligibility_ok: false });

        singleMock.mockResolvedValueOnce({ data: null, error: { code: 'PGRST204', message: "Could not find the 'not_eligible' column" } });
        await expect(setStudentEligibility('s1', 'other')).rejects.toThrow(/116_eligibility\.sql/);
    });

    it('names each person marked not eligible once, in order', () => {
        const marks = new Map<string, EligibilityMark>([
            ['a', { eligibility: 'not_eligible', reason: 'working' }],
            ['b', { eligibility: 'maybe', reason: 'student' }],
        ]);
        const rows = [{ student_id: 'b' }, { student_id: 'a' }, { student_id: 'a' }, { student_id: 'c' }];
        expect(notEligiblePeople(rows, marks)).toEqual([{ student_id: 'a' }]);
    });

    it('stores the answer from the confirmation page, and never throws', async () => {
        rpcMock.mockResolvedValueOnce({ data: { success: true }, error: null });
        await expect(savePublicSituation({ email: 'a@b.com', courseId: 'c1', studentId: 's1', situation: 'student' })).resolves.toBe(true);
        expect(rpcMock).toHaveBeenCalledWith('public_save_situation', { p_email: 'a@b.com', p_course_id: 'c1', p_student_id: 's1', p_situation: 'student' });

        rpcMock.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } });
        await expect(savePublicSituation({ email: 'a@b.com', courseId: 'c1', studentId: null, situation: 'other' })).resolves.toBe(false);

        rpcMock.mockRejectedValueOnce(new Error('offline'));
        await expect(savePublicSituation({ email: 'a@b.com', courseId: 'c1', studentId: null, situation: 'other' })).resolves.toBe(false);
    });
});

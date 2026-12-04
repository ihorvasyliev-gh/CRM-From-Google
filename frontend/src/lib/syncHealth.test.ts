import { describe, expect, it } from 'vitest';
import { evaluateSyncHealth, SYNC_STALE_THRESHOLD_MS, type SyncRunRecord } from './syncHealth';

function makeRun(overrides: Partial<SyncRunRecord> = {}): SyncRunRecord {
    return {
        id: 'run-1',
        job_name: 'syncFromSupabase',
        status: 'ok',
        started_at: '2026-10-01T10:00:00.000Z',
        finished_at: '2026-10-01T10:00:15.000Z',
        processed_count: 42,
        skipped_count: 0,
        error_message: null,
        created_courses: [],
        details: {},
        ...overrides,
    };
}

describe('evaluateSyncHealth', () => {
    const now = Date.parse('2026-10-01T11:00:00.000Z');

    it('returns empty state when no runs exist', () => {
        const res = evaluateSyncHealth([], now);
        expect(res.state).toBe('empty');
        expect(res.latestRun).toBeNull();
        expect(res.recentCreatedCourses).toEqual([]);
    });

    it('returns ok state when latest runs are recent and healthy', () => {
        const res = evaluateSyncHealth(
            [
                makeRun({ id: 'r1', job_name: 'syncFromSupabase', finished_at: '2026-10-01T10:30:00.000Z' }),
                makeRun({ id: 'r2', job_name: 'onFormSubmit', finished_at: '2026-10-01T10:15:00.000Z' }),
            ],
            now,
        );
        expect(res.state).toBe('ok');
        expect(res.staleHours).toBeNull();
        expect(res.latestMirrorRun?.id).toBe('r1');
        expect(res.latestUploadRun?.id).toBe('r2');
    });

    it('returns error state when latest core job failed', () => {
        const res = evaluateSyncHealth(
            [
                makeRun({ id: 'r1', job_name: 'syncFromSupabase', status: 'ok', finished_at: '2026-10-01T10:45:00.000Z' }),
                makeRun({
                    id: 'r2',
                    job_name: 'onFormSubmit',
                    status: 'error',
                    error_message: 'HTTP 500',
                    finished_at: '2026-10-01T10:30:00.000Z',
                }),
            ],
            now,
        );
        expect(res.state).toBe('error');
        expect(res.latestErrorRun?.id).toBe('r2');
    });

    it('returns stale state when latest run exceeds threshold', () => {
        const oldIso = new Date(now - SYNC_STALE_THRESHOLD_MS - 60 * 60 * 1000).toISOString();
        const res = evaluateSyncHealth([makeRun({ started_at: oldIso, finished_at: oldIso })], now);
        expect(res.state).toBe('stale');
        expect(res.staleHours).toBe(4);
    });

    it('returns warn state and collects auto-created courses from last 24h', () => {
        const res = evaluateSyncHealth(
            [
                makeRun({
                    id: 'r1',
                    job_name: 'onFormSubmit',
                    status: 'ok',
                    started_at: '2026-10-01T10:45:00.000Z',
                    finished_at: '2026-10-01T10:45:05.000Z',
                    created_courses: ['New Barista Course'],
                }),
                makeRun({
                    id: 'r2',
                    job_name: 'onFormSubmit',
                    status: 'ok',
                    started_at: '2026-09-29T08:00:00.000Z',
                    finished_at: '2026-09-29T08:00:05.000Z',
                    created_courses: ['Old Course Beyond 24h'],
                }),
            ],
            now,
        );
        expect(res.state).toBe('warn');
        expect(res.recentCreatedCourses).toEqual(['New Barista Course']);
    });
});

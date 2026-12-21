import { describe, expect, it, vi } from 'vitest';
import code from '../../../google-apps-script/Code.gs?raw';

/** Google's services, as far as the functions under test use them. */
function loadScript(props: Record<string, string> = {}) {
    const toasts: string[] = [];
    const rows = 451;
    const sheet = {
        getLastRow: () => rows,
        getLastColumn: () => 5,
        getRange: () => ({ getValues: () => [['Timestamp', 'First Name', 'Last Name', 'Email', 'SafePass']] }),
    };
    const store = {
        getProperty: (k: string) => props[k] ?? null,
        setProperty: (k: string, v: string) => { props[k] = v; },
        deleteProperty: (k: string) => { delete props[k]; },
    };
    const trigger = { timeBased: () => trigger, after: () => trigger, create: () => trigger };
    const newTrigger = vi.fn(() => trigger);
    const run = {
        SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet, toast: (m: string) => { toasts.push(m); } }) },
        PropertiesService: { getScriptProperties: () => store },
        ScriptApp: { newTrigger },
        Utilities: {
            formatDate: (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d),
        },
    };
    const exported = ['isNonCourseHeader_', 'formatInviteExpiry_', 'toSheetDate_', 'syncAllRowsBatched', 'syncAllRecent'];
    const mocks = { syncRowsRange: vi.fn(), recordSyncRun_: vi.fn() };
    // The script's own function declarations, with the network, the lock and the log replaced
    const script = new Function(...Object.keys(run), 'mocks', `${code}
        syncRowsRange = mocks.syncRowsRange; recordSyncRun_ = mocks.recordSyncRun_;
        withScriptLock_ = function (_name, fn) { fn(); };
        warmUpCourseCache = function () {}; log_ = function () {}; _fetchAll = function () { return []; };
        return { ${exported.join(', ')} };`)(...Object.values(run), mocks);
    mocks.syncRowsRange.mockReturnValue({ processedCount: 1, skippedCount: 0, enrollmentsCount: 1, createdCourses: [] });
    return { script, props, toasts, newTrigger, ...mocks };
}

describe('Apps Script: course columns of the registration form', () => {
    const { script } = loadScript();

    it('keeps a course whose name only contains the letters of another question', () => {
        for (const name of ['English Language', 'Waste Management', 'Notebook skills', 'Полировка авто', 'Manual Handling', 'HACCP']) {
            expect([name, script.isNonCourseHeader_(name)]).toEqual([name, false]);
        }
    });

    it('still leaves out the questions that are not courses', () => {
        for (const name of ['Age', 'Your age?', 'Age group', 'Возраст', 'Пол', 'PPS number', 'PPSN', 'Notes', 'Comments', 'Score', 'Email', 'Date of birth', 'GDPR consent', 'Mobile phone']) {
            expect([name, script.isNonCourseHeader_(name)]).toEqual([name, true]);
        }
    });
});

describe('Apps Script: Invite Expiry in the mirror', () => {
    const { script } = loadScript();
    const tz = 'Europe/Dublin';
    const now = Date.parse('2026-12-21T12:00:00Z');
    const label = (invited_at: string, status = 'invited') =>
        script.formatInviteExpiry_({ status, invited_at, response_days: 7 }, now, script.toSheetDate_(new Date(now).toISOString(), tz), tz);

    it('counts in days, so it stays right until the next refresh', () => {
        expect(label('2026-12-14T20:00:00Z')).toBe('Due today');
        expect(label('2026-12-15T09:00:00Z')).toBe('Due tomorrow');
        expect(label('2026-12-19T09:00:00Z')).toBe('5d left');
        expect(label('2026-12-14T09:00:00Z')).toBe('Expired today');
        expect(label('2026-12-13T20:00:00Z')).toBe('Expired (1d ago)');
        expect(label('2026-12-14T20:00:00Z', 'confirmed')).toBe('');
    });
});

describe('Apps Script: uploading the answers', () => {
    const ranges = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map(c => [c[1], c[2]]);

    it('uploads exactly the last 20 answers', () => {
        const run = loadScript();
        run.script.syncAllRecent();
        expect(ranges(run.syncRowsRange)).toEqual([[432, 451]]);
    });

    it('names the rows that failed instead of saying everything was synced', () => {
        const run = loadScript();
        run.syncRowsRange.mockImplementationOnce(() => { throw new Error('timeout'); });
        run.script.syncAllRowsBatched();
        expect(ranges(run.syncRowsRange)).toEqual([[2, 151], [152, 301], [302, 451]]);
        expect(run.recordSyncRun_).toHaveBeenCalledWith('syncAllRowsBatched', 'error', expect.any(String), expect.objectContaining({ errorMessage: 'Rows not synced: 2-151' }));
        expect(run.toasts.slice(-1)[0]).toContain('not synced: 2-151');
        expect(run.props).toEqual({});
    });

    it('goes on from the first failed row after three failures, and stops after five retries', () => {
        const run = loadScript();
        run.syncRowsRange.mockImplementation(() => { throw new Error('down'); });
        run.script.syncAllRowsBatched();
        expect(run.props).toMatchObject({ SYNC_START_ROW: '2', SYNC_FAILED_ROWS: '', SYNC_RETRY_COUNT: '1' });
        for (let i = 0; i < 5; i++) run.script.syncAllRowsBatched();
        expect(run.newTrigger).toHaveBeenCalledTimes(5);
        expect(run.props).toEqual({});
        expect(run.toasts.slice(-1)[0]).toContain('it keeps failing');
    });

    it('reports success when every batch went through', () => {
        const run = loadScript();
        run.script.syncAllRowsBatched();
        expect(run.recordSyncRun_).toHaveBeenCalledWith('syncAllRowsBatched', 'ok', expect.any(String), expect.anything());
        expect(run.toasts.slice(-1)[0]).toBe('Finished! All 450 answers synced.');
    });
});

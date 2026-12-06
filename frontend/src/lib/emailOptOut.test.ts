import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

const inMock = vi.hoisted(() => vi.fn());
const eqMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(() => ({ eq: eqMock })));

vi.mock('./supabase', () => ({
    supabase: {
        from: () => ({
            select: () => ({ in: inMock }),
            update: updateMock,
        }),
    },
}));

import {
    configureEmailOptOutCache,
    EMAIL_OPT_OUTS_KEY,
    fetchOptedOutEmails,
    normalizeEmail,
    partitionByOptOut,
    skippedNote,
    updateEmailOptOutNote,
} from './emailOptOut';

describe('emailOptOut', () => {
    beforeEach(() => {
        inMock.mockReset();
        eqMock.mockReset();
        updateMock.mockClear();
        configureEmailOptOutCache(null);
    });

    afterEach(() => {
        configureEmailOptOutCache(null);
    });

    it('normalizes emails', () => {
        expect(normalizeEmail('  John.Doe@Mail.COM ')).toBe('john.doe@mail.com');
        expect(normalizeEmail(null)).toBe('');
    });

    it('splits recipients regardless of email case and spacing', () => {
        const people = [
            { id: 1, email: 'A@x.com' },
            { id: 2, email: 'b@x.com ' },
            { id: 3, email: null },
        ];
        const { allowed, skipped } = partitionByOptOut(people, p => p.email, new Set(['a@x.com']));
        expect(allowed.map(p => p.id)).toEqual([2, 3]);
        expect(skipped.map(p => p.id)).toEqual([1]);
    });

    it('describes skipped people only when there are any', () => {
        expect(skippedNote(0)).toBe('');
        expect(skippedNote(2)).toBe(' · 2 unsubscribed skipped');
    });

    it('looks up unique normalized emails and skips the query when there are none', async () => {
        expect(await fetchOptedOutEmails([null, ' '])).toEqual(new Set());
        expect(inMock).not.toHaveBeenCalled();

        inMock.mockResolvedValueOnce({ data: [{ email: 'a@x.com' }], error: null });
        const result = await fetchOptedOutEmails(['A@x.com', 'a@x.com', 'b@x.com']);
        expect(inMock).toHaveBeenCalledWith('email', ['a@x.com', 'b@x.com']);
        expect(result).toEqual(new Set(['a@x.com']));
    });

    it('reuses a fresh React Query cache with zero Supabase requests', async () => {
        const client = new QueryClient();
        client.setQueryData(EMAIL_OPT_OUTS_KEY, [
            { email: 'unsub@example.com', note: null, opted_out_at: '2026-01-01T00:00:00Z' },
        ]);
        configureEmailOptOutCache(client);

        const result = await fetchOptedOutEmails(['UNSUB@example.com', 'active@example.com']);
        expect(result).toEqual(new Set(['unsub@example.com']));
        expect(inMock).not.toHaveBeenCalled();
    });

    it('treats a missing table (migration not applied) as an empty list', async () => {
        inMock.mockResolvedValueOnce({ data: null, error: { code: 'PGRST205', message: 'missing' } });
        expect(await fetchOptedOutEmails(['a@x.com'])).toEqual(new Set());
    });

    it('throws on other errors so a mailing never ignores the list', async () => {
        inMock.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } });
        await expect(fetchOptedOutEmails(['a@x.com'])).rejects.toMatchObject({ message: 'boom' });
    });

    it('updates and clears a note on an existing opt-out without touching opted_out_at', async () => {
        eqMock.mockResolvedValueOnce({ error: null });
        await updateEmailOptOutNote('  Alice@Example.com ', '  called office ');
        expect(updateMock).toHaveBeenCalledWith({ note: 'called office' });
        expect(eqMock).toHaveBeenCalledWith('email', 'alice@example.com');

        eqMock.mockResolvedValueOnce({ error: null });
        await updateEmailOptOutNote('alice@example.com', '   ');
        expect(updateMock).toHaveBeenLastCalledWith({ note: null });
        expect(eqMock).toHaveBeenLastCalledWith('email', 'alice@example.com');
    });
});

import { describe, it, expect } from 'vitest';
import {
    buildCallQueueCandidates,
    formatClaimAge,
    formatClaimerShortName,
    isClaimActive,
    isMissingCallClaimsRelation,
    isOwnClaim,
    isSameLocalDay,
    type CallQueueCandidate,
    type OutcomeCallClaim,
} from './callClaims';

describe('callClaims helpers', () => {
    it('formats short claimer names from full names, emails, and empty values', () => {
        expect(formatClaimerShortName('Anna Ivanova')).toBe('Anna');
        expect(formatClaimerShortName('ihor.vasyliev@example.com')).toBe('Ihor');
        expect(formatClaimerShortName('mary_jane@org.ie')).toBe('Mary');
        expect(formatClaimerShortName('')).toBe('Colleague');
        expect(formatClaimerShortName(null)).toBe('Colleague');
    });

    it('formats relative claim ages', () => {
        const now = Date.parse('2026-12-01T12:10:00Z');
        expect(formatClaimAge('2026-12-01T12:09:35Z', now)).toBe('just now');
        expect(formatClaimAge('2026-12-01T12:07:00Z', now)).toBe('3m ago');
        expect(formatClaimAge('2026-12-01T10:00:00Z', now)).toBe('2h+ ago');
    });

    it('detects active claims and session ownership', () => {
        const now = Date.parse('2026-12-01T12:00:00Z');
        const claim: OutcomeCallClaim = {
            target_type: 'graduate',
            target_id: 'g1',
            user_id: 'u1',
            session_id: 'tab-a',
            claimer_name: 'Anna',
            claimed_at: '2026-12-01T11:58:00Z',
            expires_at: '2026-12-01T12:08:00Z',
        };
        expect(isClaimActive(claim, now)).toBe(true);
        expect(isClaimActive({ ...claim, expires_at: '2026-12-01T11:59:59Z' }, now)).toBe(false);

        expect(isOwnClaim(claim, 'u1', 'tab-a')).toBe(true);
        // Same account in a second browser tab is treated as another session
        expect(isOwnClaim(claim, 'u1', 'tab-b')).toBe(false);
        expect(isOwnClaim(claim, 'u2', 'tab-a')).toBe(false);
    });

    it('detects whether a timestamp falls on the same local calendar day', () => {
        const localNoon = new Date(2026, 11, 1, 12, 0, 0).toISOString();
        const prevDay = new Date(2026, 10, 30, 15, 0, 0).toISOString();
        expect(isSameLocalDay(localNoon, '2026-12-01')).toBe(true);
        expect(isSameLocalDay(prevDay, '2026-12-01')).toBe(false);
        expect(isSameLocalDay(null, '2026-12-01')).toBe(false);
    });

    it('recognizes missing relation / RPC errors before migration 102 is applied', () => {
        expect(isMissingCallClaimsRelation({ code: '42P01' })).toBe(true);
        expect(isMissingCallClaimsRelation({ code: 'PGRST205' })).toBe(true);
        expect(isMissingCallClaimsRelation({ message: 'Could not find the table public.outcome_call_claims' })).toBe(true);
        expect(isMissingCallClaimsRelation({ message: 'permission denied' })).toBe(false);
    });
});

describe('buildCallQueueCandidates', () => {
    const TODAY = '2026-12-01';
    const TODAY_TS = new Date(2026, 11, 1, 9, 30, 0).toISOString();
    const YESTERDAY_TS = new Date(2026, 10, 30, 14, 0, 0).toISOString();

    const rows: CallQueueCandidate[] = [
        { id: 'responded', phone: '+353871111111', tracking_status: 'responded', called_no_answer_at: null },
        { id: 'no-phone', phone: null, tracking_status: 'pending', called_no_answer_at: null },
        { id: 'colleague-locked', phone: '+353872222222', tracking_status: 'pending', called_no_answer_at: null },
        { id: 'skipped-one', phone: '+353873333333', tracking_status: 'not_contacted', called_no_answer_at: null },
        { id: 'uncalled-a', phone: '+353874444444', tracking_status: 'pending', called_no_answer_at: null },
        { id: 'uncalled-b', phone: '+353875555555', tracking_status: 'not_contacted', called_no_answer_at: null },
        { id: 'no-answer-today', phone: '+353876666666', tracking_status: 'pending', called_no_answer_at: TODAY_TS },
        { id: 'no-answer-yesterday', phone: '+353877777777', tracking_status: 'pending', called_no_answer_at: YESTERDAY_TS },
    ];

    it('picks only uncalled, un-responded contacts with valid phones in default mode', () => {
        const ids = buildCallQueueCandidates(rows, {
            retryNoAnswer: false,
            todayIso: TODAY,
            skippedIds: new Set(['skipped-one']),
            otherClaimedIds: new Set(['colleague-locked']),
        });
        expect(ids).toEqual(['uncalled-a', 'uncalled-b']);
    });

    it('excludes an immediate excludeId when advancing to next', () => {
        const ids = buildCallQueueCandidates(rows, {
            retryNoAnswer: false,
            todayIso: TODAY,
            skippedIds: new Set(),
            otherClaimedIds: new Set(),
            excludeId: 'uncalled-a',
        });
        expect(ids).toEqual(['colleague-locked', 'skipped-one', 'uncalled-b']);
    });

    it('picks previously unanswered contacts on retry mode while skipping those already tried today', () => {
        const ids = buildCallQueueCandidates(rows, {
            retryNoAnswer: true,
            todayIso: TODAY,
            skippedIds: new Set(),
            otherClaimedIds: new Set(),
        });
        expect(ids).toEqual(['no-answer-yesterday']);
    });
});

import { describe, it, expect } from 'vitest';
import { shouldRetryQuery } from './queryRetry';

describe('shouldRetryQuery', () => {
    it('does not retry HTTP 4xx errors', () => {
        expect(shouldRetryQuery(0, { status: 400 })).toBe(false);
        expect(shouldRetryQuery(0, { status: 401 })).toBe(false);
        expect(shouldRetryQuery(0, { status: 403 })).toBe(false);
        expect(shouldRetryQuery(0, { status: 404 })).toBe(false);
        expect(shouldRetryQuery(0, { status: 422 })).toBe(false);
    });

    it('does not retry PostgREST or Postgres client/permission error codes', () => {
        expect(shouldRetryQuery(0, { code: '42501', message: 'permission denied' })).toBe(false);
        expect(shouldRetryQuery(0, { code: 'PGRST205', message: 'table not found' })).toBe(false);
        expect(shouldRetryQuery(0, { code: 'PGRST202', message: 'function not found' })).toBe(false);
        expect(shouldRetryQuery(0, { code: 'PGRST116', message: '0 rows' })).toBe(false);
        expect(shouldRetryQuery(0, { code: '22P02', message: 'invalid uuid' })).toBe(false);
        expect(shouldRetryQuery(0, { code: '23505', message: 'duplicate key' })).toBe(false);
        expect(shouldRetryQuery(0, { code: '42883', message: 'undefined function' })).toBe(false);
    });

    it('retries transient network and 5xx errors up to 2 times', () => {
        expect(shouldRetryQuery(0, new Error('Failed to fetch'))).toBe(true);
        expect(shouldRetryQuery(1, { status: 503 })).toBe(true);
        expect(shouldRetryQuery(2, { status: 503 })).toBe(false);
        expect(shouldRetryQuery(0, { code: '57014', message: 'statement timeout' })).toBe(true);
        expect(shouldRetryQuery(2, null)).toBe(false);
    });
});

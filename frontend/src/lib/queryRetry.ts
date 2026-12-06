/**
 * TanStack Query retry predicate for Supabase / PostgREST requests.
 *
 * Supabase `PostgrestError` objects expose a string `.code` (e.g. `42501`, `PGRST205`, `23505`)
 * without a numeric HTTP `.status`, so checking only `.status` previously caused every 4xx
 * permission, validation, or missing-RPC error to retry twice with backoff (~3s delay).
 */
const NON_RETRYABLE_CODE_RE = /^(PGRST|22|23|42)/;

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
    const err = error as { status?: number; code?: unknown } | null | undefined;
    if (err) {
        if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
            return false;
        }
        if (typeof err.code === 'string' && NON_RETRYABLE_CODE_RE.test(err.code)) {
            return false;
        }
    }
    return failureCount < 2;
}

import { supabase } from './supabase';
import { formatPhoneForCall } from './contactUtils';

export type CallClaimTargetType = 'graduate' | 'outreach';

export interface OutcomeCallClaim {
    target_type: CallClaimTargetType;
    target_id: string;
    user_id: string;
    session_id: string;
    claimer_name: string;
    claimed_at: string;
    expires_at: string;
}

export interface CallClaimsFetchResult {
    rows: OutcomeCallClaim[];
    /** false until migration 102 is applied in Supabase */
    available: boolean;
}

export type ClaimCallResult =
    | { status: 'claimed'; claim: OutcomeCallClaim }
    | { status: 'conflict'; claim: OutcomeCallClaim }
    | { status: 'unavailable' };

export type ClaimNextCallResult =
    | { status: 'claimed'; target_id: string; claim: OutcomeCallClaim }
    | { status: 'empty' }
    | { status: 'unavailable' };

/** Default server-side lease TTL: survives mobile dialer backgrounding during a real call. */
export const CALL_CLAIM_TTL_SECONDS = 600;
/** While the tab stays active with an open claim, silently extend the lease at this cadence. */
export const CALL_CLAIM_HEARTBEAT_MS = 180_000;
/** Periodic local sweep so expired badges clear promptly even if no DB write occurs. */
export const CALL_CLAIM_SWEEP_MS = 15_000;

const SESSION_STORAGE_KEY = 'crm_outcome_call_session_id';
let fallbackSessionId: string | null = null;

function generateSessionId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Stable identifier for this browser tab so two tabs under the same login don't collide. */
export function getCallSessionId(): string {
    if (fallbackSessionId) return fallbackSessionId;
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
            if (existing && existing.trim()) {
                fallbackSessionId = existing;
                return existing;
            }
            const created = generateSessionId();
            window.sessionStorage.setItem(SESSION_STORAGE_KEY, created);
            fallbackSessionId = created;
            return created;
        }
    } catch {
        // Private browsing / restricted storage
    }
    fallbackSessionId = generateSessionId();
    return fallbackSessionId;
}

/** Short human-readable label for claim pills (e.g. "Anna" from "Anna Ivanova" or "anna.s@org.ie"). */
export function formatClaimerShortName(claimerName: string | null | undefined): string {
    const raw = (claimerName ?? '').trim();
    if (!raw) return 'Colleague';
    if (raw.includes('@')) {
        const local = raw.split('@')[0] ?? '';
        const token = local.split(/[._-]+/).find(Boolean) ?? '';
        if (!token) return 'Colleague';
        return token.charAt(0).toUpperCase() + token.slice(1);
    }
    const firstWord = raw.split(/\s+/).find(Boolean);
    return firstWord || 'Colleague';
}

export function formatActiveColleaguesLabel(colleagues: string[]): string {
    if (colleagues.length === 0) return '';
    if (colleagues.length === 1) return `${colleagues[0]} is calling`;
    if (colleagues.length === 2) return `${colleagues[0]} & ${colleagues[1]} calling`;
    return `${colleagues[0]} +${colleagues.length - 1} calling`;
}

export function formatClaimAge(claimedAt: string, nowMs: number = Date.now()): string {
    const ts = Date.parse(claimedAt);
    if (Number.isNaN(ts)) return 'just now';
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) return 'just now';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    return `${Math.floor(mins / 60)}h+ ago`;
}

export function isClaimActive(claim: OutcomeCallClaim, nowMs: number = Date.now()): boolean {
    const exp = Date.parse(claim.expires_at);
    return !Number.isNaN(exp) && exp > nowMs;
}

export function isOwnClaim(
    claim: OutcomeCallClaim,
    userId: string | null | undefined,
    sessionId: string,
): boolean {
    if (!userId) return claim.session_id === sessionId;
    return claim.user_id === userId && claim.session_id === sessionId;
}

/** Whether an ISO timestamp falls on the given local calendar day (YYYY-MM-DD). */
export function isSameLocalDay(isoTimestamp: string | null | undefined, todayIso: string): boolean {
    if (!isoTimestamp || !todayIso) return false;
    const d = new Date(isoTimestamp);
    if (Number.isNaN(d.getTime())) return false;
    const pad = (n: number) => String(n).padStart(2, '0');
    const localDay = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return localDay === todayIso;
}

export interface CallQueueCandidate {
    id: string;
    phone: string | null | undefined;
    tracking_status: 'not_contacted' | 'pending' | 'responded';
    called_no_answer_at: string | null | undefined;
}

export interface BuildCallQueueOptions {
    /** True when the user explicitly filtered to "Called, no answer" for a retry round. */
    retryNoAnswer: boolean;
    /** When true in retry mode, also include contacts already called earlier today. */
    includeCalledToday?: boolean;
    /** Optional explicit set of IDs (e.g. "Call selected (N)"); bypasses called_no_answer_at filtering. */
    scopedIds?: ReadonlySet<string> | null;
    /** Local today date (YYYY-MM-DD) used to skip people already tried today on a retry round. */
    todayIso: string;
    /** IDs skipped during the current calling session. */
    skippedIds: ReadonlySet<string>;
    /** IDs currently claimed by another colleague. */
    otherClaimedIds: ReadonlySet<string>;
    /** Optional ID to exclude immediately (e.g. the person just handled before cache refreshes). */
    excludeId?: string | null;
}

/**
 * Builds the ordered list of eligible target IDs for Focus Call Mode from the
 * currently filtered & sorted table rows.
 */
export function buildCallQueueCandidates(
    rows: readonly CallQueueCandidate[],
    options: BuildCallQueueOptions,
): string[] {
    const {
        retryNoAnswer,
        includeCalledToday = false,
        scopedIds = null,
        todayIso,
        skippedIds,
        otherClaimedIds,
        excludeId,
    } = options;
    const ids: string[] = [];
    for (const row of rows) {
        if (scopedIds && !scopedIds.has(row.id)) continue;
        if (row.tracking_status === 'responded') continue;
        if (!formatPhoneForCall(row.phone)) continue;
        if (excludeId && row.id === excludeId) continue;
        if (skippedIds.has(row.id)) continue;
        if (otherClaimedIds.has(row.id)) continue;
        if (!scopedIds) {
            if (retryNoAnswer) {
                if (!row.called_no_answer_at) continue;
                if (!includeCalledToday && isSameLocalDay(row.called_no_answer_at, todayIso)) continue;
            } else {
                if (row.called_no_answer_at) continue;
            }
        }
        ids.push(row.id);
    }
    return ids;
}

export function isMissingCallClaimsRelation(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    if (error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST202' || error.code === '42883') {
        return true;
    }
    const msg = (error.message ?? '').toLowerCase();
    return msg.includes('outcome_call_claims')
        || msg.includes('claim_outcome_call')
        || msg.includes('claim_next_outcome_call')
        || msg.includes('release_outcome_call')
        || msg.includes('could not find the table')
        || msg.includes('could not find the function');
}

export async function fetchCallClaims(targetType: CallClaimTargetType): Promise<CallClaimsFetchResult> {
    try {
        const query = supabase.from('outcome_call_claims');
        if (!query || typeof query.select !== 'function') {
            return { rows: [], available: false };
        }
        const { data, error } = await query
            .select('target_type, target_id, user_id, session_id, claimer_name, claimed_at, expires_at')
            .eq('target_type', targetType)
            .gt('expires_at', new Date().toISOString());
        if (error) {
            if (isMissingCallClaimsRelation(error)) {
                return { rows: [], available: false };
            }
            throw error;
        }
        return { rows: (data ?? []) as OutcomeCallClaim[], available: true };
    } catch (err) {
        if (isMissingCallClaimsRelation(err as { code?: string; message?: string })) {
            return { rows: [], available: false };
        }
        throw err;
    }
}

export async function claimOutcomeCall(params: {
    targetType: CallClaimTargetType;
    targetId: string;
    sessionId: string;
    force?: boolean;
    ttlSeconds?: number;
}): Promise<ClaimCallResult> {
    const res = await supabase.rpc('claim_outcome_call', {
        p_target_type: params.targetType,
        p_target_id: params.targetId,
        p_session_id: params.sessionId,
        p_force: Boolean(params.force),
        p_ttl_seconds: params.ttlSeconds ?? CALL_CLAIM_TTL_SECONDS,
    });
    if (!res) return { status: 'unavailable' };
    if (res.error) {
        if (isMissingCallClaimsRelation(res.error)) return { status: 'unavailable' };
        throw res.error;
    }
    const payload = res.data as { status?: string; claim?: OutcomeCallClaim } | null;
    if (payload?.status === 'conflict' && payload.claim) {
        return { status: 'conflict', claim: payload.claim };
    }
    if (payload?.status === 'claimed' && payload.claim) {
        return { status: 'claimed', claim: payload.claim };
    }
    return { status: 'unavailable' };
}

export async function claimNextOutcomeCall(params: {
    targetType: CallClaimTargetType;
    candidateIds: string[];
    sessionId: string;
    ttlSeconds?: number;
}): Promise<ClaimNextCallResult> {
    if (params.candidateIds.length === 0) return { status: 'empty' };
    const res = await supabase.rpc('claim_next_outcome_call', {
        p_target_type: params.targetType,
        p_candidate_ids: params.candidateIds,
        p_session_id: params.sessionId,
        p_ttl_seconds: params.ttlSeconds ?? CALL_CLAIM_TTL_SECONDS,
    });
    if (!res) return { status: 'unavailable' };
    if (res.error) {
        if (isMissingCallClaimsRelation(res.error)) return { status: 'unavailable' };
        throw res.error;
    }
    const payload = res.data as { status?: string; target_id?: string; claim?: OutcomeCallClaim } | null;
    if (payload?.status === 'claimed' && payload.target_id && payload.claim) {
        return { status: 'claimed', target_id: payload.target_id, claim: payload.claim };
    }
    if (payload?.status === 'empty') {
        return { status: 'empty' };
    }
    return { status: 'unavailable' };
}

export async function releaseOutcomeCall(params: {
    sessionId: string;
    targetType?: CallClaimTargetType;
    targetId?: string;
}): Promise<void> {
    const res = await supabase.rpc('release_outcome_call', {
        p_session_id: params.sessionId,
        p_target_type: params.targetType ?? null,
        p_target_id: params.targetId ?? null,
    });
    if (!res) return;
    if (res.error && !isMissingCallClaimsRelation(res.error)) {
        throw res.error;
    }
}

/**
 * Best-effort claim release during pagehide/unload using fetch(..., { keepalive: true }),
 * so closing the browser tab frees the call lock immediately instead of waiting for the 10m TTL.
 */
export function releaseOutcomeCallKeepalive(params: {
    sessionId: string;
    targetType?: CallClaimTargetType;
    targetId?: string;
    accessToken: string | null;
}): void {
    const baseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, '');
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    if (!baseUrl || !anonKey || !params.accessToken || typeof fetch !== 'function') return;
    try {
        void fetch(`${baseUrl}/rest/v1/rpc/release_outcome_call`, {
            method: 'POST',
            keepalive: true,
            headers: {
                apikey: anonKey,
                Authorization: `Bearer ${params.accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                p_session_id: params.sessionId,
                p_target_type: params.targetType ?? null,
                p_target_id: params.targetId ?? null,
            }),
        }).catch(() => {});
    } catch {
        // Ignore network errors during unload
    }
}

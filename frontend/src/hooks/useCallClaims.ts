import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { useOptionalAuth } from '../contexts/AuthContext';
import { useSharedNetworkStatus } from '../contexts/NetworkStatusContext';
import { supabase } from '../lib/supabase';
import { subscribeWithRetry } from '../lib/realtimeSync';
import {
    CALL_CLAIM_HEARTBEAT_MS,
    CALL_CLAIM_TTL_SECONDS,
    claimNextOutcomeCall,
    claimOutcomeCall,
    fetchCallClaims,
    formatClaimerShortName,
    getCallSessionId,
    isClaimActive,
    isOwnClaim,
    releaseOutcomeCall,
    releaseOutcomeCallKeepalive,
    type CallClaimTargetType,
    type CallClaimsFetchResult,
    type ClaimCallResult,
    type ClaimNextCallResult,
    type OutcomeCallClaim,
} from '../lib/callClaims';

export const CALL_CLAIMS_KEY_PREFIX = 'outcome_call_claims';
export const callClaimsKey = (targetType: CallClaimTargetType) => [CALL_CLAIMS_KEY_PREFIX, targetType] as const;

/** Fallback poll used ONLY when Realtime is disconnected (zero idle polls while WS is healthy). */
const CALL_CLAIMS_DISCONNECTED_POLL_MS = 60_000;
/** Ignore our own postgres_changes echo shortly after a local optimistic cache patch. */
const LOCAL_MUTATION_ECHO_MS = 1_500;
/** Coalesce a broadcast ping + trailing postgres_changes event for the same colleague change. */
const REFRESH_COALESCE_MS = 80;

const EMPTY_ROWS: OutcomeCallClaim[] = [];
const EMPTY_CLAIMS_MAP = new Map<string, OutcomeCallClaim>();
const EMPTY_STRING_SET = new Set<string>();
const EMPTY_STRING_ARRAY: string[] = [];

interface DerivedClaims {
    claimsById: Map<string, OutcomeCallClaim>;
    otherClaimedIds: Set<string>;
    myClaim: OutcomeCallClaim | null;
    activeColleagues: string[];
}

const EMPTY_DERIVED: DerivedClaims = {
    claimsById: EMPTY_CLAIMS_MAP,
    otherClaimedIds: EMPTY_STRING_SET,
    myClaim: null,
    activeColleagues: EMPTY_STRING_ARRAY,
};

export interface TargetClaimState {
    claim: OutcomeCallClaim | null;
    isMine: boolean;
    isOther: boolean;
}

export interface UseCallClaimsResult {
    /** True once migration 102 is applied and live multi-caller DB locks are active. */
    available: boolean;
    /** Active claims keyed by target_id. */
    claimsById: Map<string, OutcomeCallClaim>;
    /** IDs actively claimed by another colleague/session. */
    otherClaimedIds: Set<string>;
    /** The single claim currently held by this browser tab, if any. */
    myClaim: OutcomeCallClaim | null;
    /** Distinct short names of other colleagues currently holding a claim. */
    activeColleagues: string[];
    /** Current wall clock snapshot for expiry / conflict display. */
    nowMs: number;
    /** Helper to inspect claim ownership for a given row. */
    getTargetClaim: (targetId: string) => TargetClaimState;
    /** Claim a single row (releases any previous claim by this session). */
    claim: (targetId: string, options?: { force?: boolean }) => Promise<ClaimCallResult>;
    /** Atomically claim the first free candidate from an ordered ID list. */
    claimNext: (candidateIds: string[]) => Promise<ClaimNextCallResult>;
    /** Release this session's claim (optionally only if it matches targetId). */
    release: (targetId?: string) => Promise<void>;
}

function buildLocalClaim(
    targetType: CallClaimTargetType,
    targetId: string,
    userId: string | undefined,
    sessionId: string,
    claimerName: string,
): OutcomeCallClaim {
    const now = Date.now();
    return {
        target_type: targetType,
        target_id: targetId,
        user_id: userId ?? 'local',
        session_id: sessionId,
        claimer_name: claimerName,
        claimed_at: new Date(now).toISOString(),
        expires_at: new Date(now + CALL_CLAIM_TTL_SECONDS * 1000).toISOString(),
    };
}

export function useCallClaims(targetType: CallClaimTargetType): UseCallClaimsResult {
    const queryClient = useQueryClient();
    const auth = useOptionalAuth();
    const networkStatus = useSharedNetworkStatus();
    const realtimeConnected = networkStatus?.realtimeConnected ?? false;
    const user = auth?.user ?? null;
    const userId = user?.id;
    const sessionId = useMemo(() => getCallSessionId(), []);
    const myDisplayName = useMemo(() => {
        const meta = user?.user_metadata as { full_name?: string; name?: string } | undefined;
        return (meta?.full_name || meta?.name || user?.email || 'You').trim();
    }, [user]);

    const { data, dataUpdatedAt } = useQuery<CallClaimsFetchResult>({
        queryKey: callClaimsKey(targetType),
        queryFn: () => fetchCallClaims(targetType),
        staleTime: realtimeConnected ? 30_000 : 10_000,
        refetchOnWindowFocus: !realtimeConnected,
        refetchOnReconnect: true,
        refetchInterval: query =>
            query.state.data?.available && !realtimeConnected ? CALL_CLAIMS_DISCONNECTED_POLL_MS : false,
        refetchIntervalInBackground: false,
        retry: false,
    });

    const available = data?.available ?? false;
    const serverRows = data?.rows ?? EMPTY_ROWS;

    // Local fallback claim so Call Mode & row highlighting still work before migration 102 runs
    const [localClaim, setLocalClaim] = useState<OutcomeCallClaim | null>(null);
    // Bumped only when a claim actually expires (single targeted timeout) or is mutated locally
    const [sweepTickMs, setSweepTickMs] = useState<number>(() => Date.now());

    // Dedicated realtime channel for instant multi-caller sync:
    // 1. Broadcast ping (~50ms over WebSocket, carries no PII — triggers an RLS-checked DB refetch)
    // 2. Filtered postgres_changes listener on outcome_call_claims for this target_type
    const channelRef = useRef<RealtimeChannel | null>(null);
    const lastLocalReleaseRef = useRef<{ targetId: string | null; at: number }>({ targetId: null, at: 0 });

    const broadcastClaimChanged = useCallback(() => {
        const ch = channelRef.current;
        if (!ch || typeof ch.send !== 'function') return;
        void ch.send({
            type: 'broadcast',
            event: 'claim_changed',
            payload: { targetType, ts: Date.now() },
        });
    }, [targetType]);

    useEffect(() => {
        if (!available) return;
        if (typeof supabase.channel !== 'function' || typeof supabase.removeChannel !== 'function') return;

        const key = callClaimsKey(targetType);
        let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
        const scheduleRefresh = () => {
            if (coalesceTimer !== null) return;
            coalesceTimer = setTimeout(() => {
                coalesceTimer = null;
                void queryClient.invalidateQueries({ queryKey: key });
            }, REFRESH_COALESCE_MS);
        };

        const handlePostgresChange = (payload?: {
            eventType?: string;
            new?: { session_id?: string; target_id?: string };
            old?: { session_id?: string; target_id?: string };
        }) => {
            if (payload?.new?.session_id === sessionId || payload?.old?.session_id === sessionId) {
                return;
            }
            if (
                payload?.eventType === 'DELETE'
                && Date.now() - lastLocalReleaseRef.current.at < LOCAL_MUTATION_ECHO_MS
                && (!lastLocalReleaseRef.current.targetId || payload.old?.target_id === lastLocalReleaseRef.current.targetId)
            ) {
                return;
            }
            scheduleRefresh();
        };

        const channelName = `outcome_call_claims:${targetType}`;
        const stop = subscribeWithRetry(() => {
            const ch = supabase
                .channel(channelName, { config: { broadcast: { self: false } } })
                .on('broadcast', { event: 'claim_changed' }, () => scheduleRefresh())
                .on(
                    'postgres_changes',
                    {
                        event: '*',
                        schema: 'public',
                        table: 'outcome_call_claims',
                        filter: `target_type=eq.${targetType}`,
                    },
                    handlePostgresChange,
                );
            channelRef.current = ch;
            return ch;
        }, channelName);

        return () => {
            if (coalesceTimer !== null) {
                clearTimeout(coalesceTimer);
                coalesceTimer = null;
            }
            channelRef.current = null;
            stop();
        };
    }, [available, targetType, queryClient, sessionId]);

    const rawClaims = useMemo(() => {
        if (available) return serverRows;
        return localClaim ? [localClaim] : EMPTY_ROWS;
    }, [available, serverRows, localClaim]);

    const effectiveNowMs = rawClaims.length === 0
        ? sweepTickMs
        : Math.max(sweepTickMs, dataUpdatedAt || 0);

    // Schedule a single targeted timeout for the earliest active claim's expiry instead of a 15s interval
    useEffect(() => {
        if (rawClaims.length === 0) return;
        const now = Date.now();
        let earliestExpiresAt = Infinity;
        for (const c of rawClaims) {
            const exp = Date.parse(c.expires_at);
            if (Number.isFinite(exp) && exp > now && exp < earliestExpiresAt) {
                earliestExpiresAt = exp;
            }
        }
        if (!Number.isFinite(earliestExpiresAt)) return;
        const delayMs = Math.max(500, earliestExpiresAt - now + 250);
        const timer = setTimeout(() => setSweepTickMs(Date.now()), delayMs);
        return () => clearTimeout(timer);
    }, [rawClaims, sweepTickMs]);

    // Serialize active claims into a deterministic primitive string so React's memoization
    // compares by value and keeps Map/Set/Array identities stable across unchanged refetches
    // without touching any refs during render.
    const activeClaimsKey = useMemo(() => {
        if (rawClaims.length === 0) return '';
        const active: OutcomeCallClaim[] = [];
        for (const c of rawClaims) {
            if (isClaimActive(c, effectiveNowMs)) active.push(c);
        }
        if (active.length === 0) return '';
        active.sort((a, b) => a.target_id.localeCompare(b.target_id));
        return JSON.stringify(active);
    }, [rawClaims, effectiveNowMs]);

    const derived = useMemo<DerivedClaims>(() => {
        if (!activeClaimsKey) return EMPTY_DERIVED;
        const active = JSON.parse(activeClaimsKey) as OutcomeCallClaim[];

        const byId = new Map<string, OutcomeCallClaim>();
        const others = new Set<string>();
        const colleagueNames = new Set<string>();
        let mine: OutcomeCallClaim | null = null;

        for (const c of active) {
            byId.set(c.target_id, c);
            if (isOwnClaim(c, userId, sessionId)) {
                mine = c;
            } else {
                others.add(c.target_id);
                colleagueNames.add(formatClaimerShortName(c.claimer_name));
            }
        }

        return {
            claimsById: byId,
            otherClaimedIds: others.size > 0 ? others : EMPTY_STRING_SET,
            myClaim: mine,
            activeColleagues: colleagueNames.size > 0 ? Array.from(colleagueNames) : EMPTY_STRING_ARRAY,
        };
    }, [activeClaimsKey, userId, sessionId]);

    const { claimsById, otherClaimedIds, myClaim, activeColleagues } = derived;

    const patchCacheWithClaim = useCallback((nextClaim: OutcomeCallClaim, isMineClaim: boolean) => {
        setSweepTickMs(Date.now());
        queryClient.setQueryData<CallClaimsFetchResult>(callClaimsKey(targetType), prev => {
            const existing = prev?.rows ?? [];
            const filtered = existing.filter(c => {
                if (c.target_id === nextClaim.target_id) return false;
                if (isMineClaim && isOwnClaim(c, userId, sessionId)) {
                    lastLocalReleaseRef.current = { targetId: c.target_id, at: Date.now() };
                    return false;
                }
                return true;
            });
            return { available: true, rows: [...filtered, nextClaim] };
        });
    }, [queryClient, targetType, userId, sessionId]);

    const removeOwnFromCache = useCallback((targetId?: string) => {
        lastLocalReleaseRef.current = { targetId: targetId ?? null, at: Date.now() };
        queryClient.setQueryData<CallClaimsFetchResult>(callClaimsKey(targetType), prev => {
            if (!prev) return prev;
            return {
                ...prev,
                rows: prev.rows.filter(c => {
                    if (!isOwnClaim(c, userId, sessionId)) return true;
                    if (targetId && c.target_id !== targetId) return true;
                    return false;
                }),
            };
        });
    }, [queryClient, targetType, userId, sessionId]);

    // Heartbeat: keep an active claim alive while the user stays engaged in this tab
    const activeClaimTargetId = myClaim?.target_id ?? null;

    const accessTokenRef = useRef<string | null>(auth?.session?.access_token ?? null);
    const activeClaimRef = useRef<{ available: boolean; targetId: string | null }>({
        available: false,
        targetId: null,
    });

    useEffect(() => {
        activeClaimRef.current = { available, targetId: activeClaimTargetId };
    }, [available, activeClaimTargetId]);

    // Prefer the token already tracked by AuthContext (avoids getSession + extra auth listener per <Activity> show)
    const contextAccessToken = auth?.session?.access_token ?? null;
    useEffect(() => {
        if (contextAccessToken !== null) {
            accessTokenRef.current = contextAccessToken;
            return;
        }
        if (auth) {
            accessTokenRef.current = null;
            return;
        }
        const authClient = supabase?.auth;
        if (!authClient || typeof authClient.getSession !== 'function') return;
        let cancelled = false;
        void authClient.getSession().then(res => {
            if (!cancelled) accessTokenRef.current = res.data?.session?.access_token ?? null;
        }).catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [auth, contextAccessToken]);

    // Release active claim immediately when the browser tab closes (pagehide) or when Outcomes
    // is hidden in <Activity> / unmounted, so colleagues don't wait 10 minutes for TTL expiry.
    useEffect(() => {
        const handlePageHide = () => {
            const { available: isAvail, targetId } = activeClaimRef.current;
            if (!isAvail || !targetId) return;
            releaseOutcomeCallKeepalive({
                sessionId,
                targetType,
                targetId,
                accessToken: accessTokenRef.current,
            });
        };
        window.addEventListener('pagehide', handlePageHide);
        return () => {
            window.removeEventListener('pagehide', handlePageHide);
            const { available: isAvail, targetId } = activeClaimRef.current;
            if (isAvail && targetId) {
                void releaseOutcomeCall({ sessionId, targetType, targetId })
                    .then(() => broadcastClaimChanged())
                    .catch(() => {});
            }
        };
    }, [sessionId, targetType, broadcastClaimChanged]);

    useEffect(() => {
        if (!available || !activeClaimTargetId) return;
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void claimOutcomeCall({
                targetType,
                targetId: activeClaimTargetId,
                sessionId,
                ttlSeconds: CALL_CLAIM_TTL_SECONDS,
            }).then(res => {
                if (res.status === 'claimed') {
                    patchCacheWithClaim(res.claim, true);
                }
            }).catch(() => {
                // Silent best-effort renewal; 10-minute TTL gives plenty of buffer
            });
        }, CALL_CLAIM_HEARTBEAT_MS);
        return () => clearInterval(timer);
    }, [available, activeClaimTargetId, targetType, sessionId, patchCacheWithClaim]);

    const claim = useCallback(async (targetId: string, options?: { force?: boolean }): Promise<ClaimCallResult> => {
        if (!available) {
            const next = buildLocalClaim(targetType, targetId, userId, sessionId, myDisplayName);
            setSweepTickMs(Date.now());
            setLocalClaim(next);
            return { status: 'claimed', claim: next };
        }

        const res = await claimOutcomeCall({
            targetType,
            targetId,
            sessionId,
            force: options?.force,
            ttlSeconds: CALL_CLAIM_TTL_SECONDS,
        });

        if (res.status === 'unavailable') {
            const next = buildLocalClaim(targetType, targetId, userId, sessionId, myDisplayName);
            setSweepTickMs(Date.now());
            setLocalClaim(next);
            return { status: 'claimed', claim: next };
        }
        if (res.status === 'claimed') {
            patchCacheWithClaim(res.claim, true);
            broadcastClaimChanged();
        } else if (res.status === 'conflict') {
            patchCacheWithClaim(res.claim, false);
        }
        return res;
    }, [available, targetType, userId, sessionId, myDisplayName, patchCacheWithClaim, broadcastClaimChanged]);

    const claimNext = useCallback(async (candidateIds: string[]): Promise<ClaimNextCallResult> => {
        if (candidateIds.length === 0) {
            setLocalClaim(null);
            removeOwnFromCache();
            if (available) {
                void releaseOutcomeCall({ sessionId, targetType })
                    .then(() => broadcastClaimChanged())
                    .catch(() => {});
            }
            return { status: 'empty' };
        }

        if (!available) {
            const nextId = candidateIds[0];
            const next = buildLocalClaim(targetType, nextId, userId, sessionId, myDisplayName);
            setSweepTickMs(Date.now());
            setLocalClaim(next);
            return { status: 'claimed', target_id: nextId, claim: next };
        }

        const res = await claimNextOutcomeCall({
            targetType,
            candidateIds,
            sessionId,
            ttlSeconds: CALL_CLAIM_TTL_SECONDS,
        });

        if (res.status === 'unavailable') {
            const nextId = candidateIds[0];
            const next = buildLocalClaim(targetType, nextId, userId, sessionId, myDisplayName);
            setSweepTickMs(Date.now());
            setLocalClaim(next);
            return { status: 'claimed', target_id: nextId, claim: next };
        }
        if (res.status === 'claimed') {
            patchCacheWithClaim(res.claim, true);
            broadcastClaimChanged();
        } else if (res.status === 'empty') {
            removeOwnFromCache();
            broadcastClaimChanged();
        }
        return res;
    }, [available, targetType, userId, sessionId, myDisplayName, patchCacheWithClaim, removeOwnFromCache, broadcastClaimChanged]);

    const release = useCallback(async (targetId?: string): Promise<void> => {
        setLocalClaim(prev => {
            if (!prev) return null;
            if (targetId && prev.target_id !== targetId) return prev;
            return null;
        });
        removeOwnFromCache(targetId);
        if (!available) return;
        try {
            await releaseOutcomeCall({ sessionId, targetType, targetId });
            broadcastClaimChanged();
        } catch (err) {
            console.warn('[useCallClaims] Could not release claim:', err);
        }
    }, [available, sessionId, targetType, removeOwnFromCache, broadcastClaimChanged]);

    const getTargetClaim = useCallback((targetId: string): TargetClaimState => {
        const found = claimsById.get(targetId) ?? null;
        if (!found) return { claim: null, isMine: false, isOther: false };
        const isMine = isOwnClaim(found, userId, sessionId);
        return { claim: found, isMine, isOther: !isMine };
    }, [claimsById, userId, sessionId]);

    return {
        available,
        claimsById,
        otherClaimedIds,
        myClaim,
        activeColleagues,
        nowMs: effectiveNowMs,
        getTargetClaim,
        claim,
        claimNext,
        release,
    };
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { useOptionalAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { subscribeWithRetry } from '../lib/realtimeSync';
import {
    CALL_CLAIM_HEARTBEAT_MS,
    CALL_CLAIM_SWEEP_MS,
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

/** Lightweight safety-net poll while Outcomes is visible, in case WebSockets are blocked or drop silently. */
const CALL_CLAIMS_FALLBACK_POLL_MS = 10_000;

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
    /** Current wall clock used for relative claim ages and expiry checks. */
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
        staleTime: 0,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        refetchInterval: query => (query.state.data?.available ? CALL_CLAIMS_FALLBACK_POLL_MS : false),
        refetchIntervalInBackground: false,
        retry: false,
    });

    const available = data?.available ?? false;
    const serverRows = useMemo(() => data?.rows ?? [], [data?.rows]);

    // Local fallback claim so Call Mode & row highlighting still work before migration 102 runs
    const [localClaim, setLocalClaim] = useState<OutcomeCallClaim | null>(null);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const effectiveNowMs = Math.max(nowMs, dataUpdatedAt || 0);

    // Dedicated realtime channel for instant multi-caller sync:
    // 1. Broadcast ping (~50ms over WebSocket, carries no PII — triggers an RLS-checked DB refetch)
    // 2. Dedicated postgres_changes listener on outcome_call_claims (independent of global_sync)
    const channelRef = useRef<RealtimeChannel | null>(null);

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
        const triggerRefresh = () => {
            setNowMs(Date.now());
            void queryClient.invalidateQueries({ queryKey: key });
        };

        const channelName = `outcome_call_claims:${targetType}`;
        const stop = subscribeWithRetry(() => {
            const ch = supabase
                .channel(channelName, { config: { broadcast: { self: false } } })
                .on('broadcast', { event: 'claim_changed' }, triggerRefresh)
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'outcome_call_claims' },
                    triggerRefresh,
                );
            channelRef.current = ch;
            return ch;
        }, channelName);

        // Also refetch immediately whenever this channel connects/re-mounts (e.g. returning to Outcomes tab)
        triggerRefresh();

        return () => {
            channelRef.current = null;
            stop();
        };
    }, [available, targetType, queryClient]);

    const rawClaims = useMemo(() => {
        if (available) return serverRows;
        return localClaim ? [localClaim] : [];
    }, [available, serverRows, localClaim]);

    // Only tick the sweep timer when there is at least one claim to monitor
    useEffect(() => {
        if (rawClaims.length === 0) return;
        const timer = setInterval(() => setNowMs(Date.now()), CALL_CLAIM_SWEEP_MS);
        return () => clearInterval(timer);
    }, [rawClaims.length]);

    const { claimsById, otherClaimedIds, myClaim, activeColleagues } = useMemo(() => {
        const byId = new Map<string, OutcomeCallClaim>();
        const others = new Set<string>();
        const colleagueNames = new Set<string>();
        let mine: OutcomeCallClaim | null = null;

        for (const c of rawClaims) {
            if (!isClaimActive(c, effectiveNowMs)) continue;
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
            otherClaimedIds: others,
            myClaim: mine,
            activeColleagues: Array.from(colleagueNames),
        };
    }, [rawClaims, effectiveNowMs, userId, sessionId]);

    const patchCacheWithClaim = useCallback((nextClaim: OutcomeCallClaim, isMineClaim: boolean) => {
        setNowMs(Date.now());
        queryClient.setQueryData<CallClaimsFetchResult>(callClaimsKey(targetType), prev => {
            const existing = prev?.rows ?? [];
            const filtered = existing.filter(c => {
                if (c.target_id === nextClaim.target_id) return false;
                if (isMineClaim && isOwnClaim(c, userId, sessionId)) return false;
                return true;
            });
            return { available: true, rows: [...filtered, nextClaim] };
        });
    }, [queryClient, targetType, userId, sessionId]);

    const removeOwnFromCache = useCallback((targetId?: string) => {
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

    const accessTokenRef = useRef<string | null>(null);
    const activeClaimRef = useRef<{ available: boolean; targetId: string | null }>({
        available: false,
        targetId: null,
    });

    useEffect(() => {
        activeClaimRef.current = { available, targetId: activeClaimTargetId };
    }, [available, activeClaimTargetId]);

    useEffect(() => {
        const authClient = supabase?.auth;
        if (!authClient || typeof authClient.getSession !== 'function') return;
        let cancelled = false;
        void authClient.getSession().then(res => {
            if (!cancelled) accessTokenRef.current = res.data?.session?.access_token ?? null;
        }).catch(() => {});
        const sub = typeof authClient.onAuthStateChange === 'function'
            ? authClient.onAuthStateChange((_event, session) => {
                accessTokenRef.current = session?.access_token ?? null;
            }).data?.subscription
            : undefined;
        return () => {
            cancelled = true;
            sub?.unsubscribe?.();
        };
    }, []);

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
            setNowMs(Date.now());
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
            setNowMs(Date.now());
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
            setNowMs(Date.now());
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
            setNowMs(Date.now());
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

import { useCallback, useMemo, useRef, useState } from 'react';
import { useCallClaims } from './useCallClaims';
import {
    buildCallQueueCandidates,
    formatClaimAge,
    formatClaimerShortName,
    type CallClaimTargetType,
    type CallQueueCandidate,
    type OutcomeCallClaim,
} from '../lib/callClaims';
import type { CallModeSessionStats } from '../components/OutcomeCallModeModal';
import { showToast } from '../lib/toast';

export interface CallHistoryEntry {
    id: string;
    kind: 'answered' | 'noAnswer' | 'skipped';
}

export interface CallConflictPrompt {
    targetId: string;
    personName: string;
    claim: OutcomeCallClaim;
    onProceed?: () => void;
}

export interface UseOutcomeCallSessionOptions {
    targetType: CallClaimTargetType;
    /** Currently filtered and sorted rows from the table. */
    candidates: readonly CallQueueCandidate[];
    /** True when the user explicitly filtered to "Called, no answer" for a retry round. */
    retryNoAnswer: boolean;
    /** Local today date (YYYY-MM-DD). */
    todayIso: string;
}

/**
 * Coordinates both Focus Call Mode ("Start Calling" / "Next") and table-level live soft-locks
 * ("Calling" button, phone copy/dial, Edit Status, takeover prompt) for Graduates and External Lists.
 */
export function useOutcomeCallSession({
    targetType,
    candidates,
    retryNoAnswer,
    todayIso,
}: UseOutcomeCallSessionOptions) {
    const claims = useCallClaims(targetType);

    const [callModeOpen, setCallModeOpen] = useState(false);
    const [startingCallMode, setStartingCallMode] = useState(false);
    const [loadingNext, setLoadingNext] = useState(false);
    const [currentCallId, setCurrentCallId] = useState<string | null>(null);
    const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set());
    const [scopedIds, setScopedIds] = useState<Set<string> | null>(null);
    const [includeCalledToday, setIncludeCalledToday] = useState(false);
    const [history, setHistory] = useState<CallHistoryEntry[]>([]);
    const [sessionStats, setSessionStats] = useState<CallModeSessionStats>({
        answered: 0,
        noAnswer: 0,
        skipped: 0,
    });
    const [claimBusyId, setClaimBusyId] = useState<string | null>(null);
    const [conflictPrompt, setConflictPrompt] = useState<CallConflictPrompt | null>(null);

    // Track whether the current claim was created automatically by opening Edit Status,
    // so closing Edit without saving releases it without disturbing an explicit "Calling" toggle.
    const editClaimIdRef = useRef<string | null>(null);

    const eligibleIds = useMemo(
        () => buildCallQueueCandidates(candidates, {
            retryNoAnswer,
            includeCalledToday,
            scopedIds: callModeOpen ? scopedIds : null,
            todayIso,
            skippedIds: callModeOpen ? skippedIds : new Set(),
            otherClaimedIds: claims.otherClaimedIds,
        }),
        [candidates, retryNoAnswer, includeCalledToday, callModeOpen, scopedIds, todayIso, skippedIds, claims.otherClaimedIds],
    );

    const claimNextFromQueue = useCallback(async (options?: {
        excludeId?: string | null;
        overrideSkipped?: ReadonlySet<string>;
        overrideScoped?: ReadonlySet<string> | null;
        overrideIncludeCalledToday?: boolean;
    }) => {
        const nextIds = buildCallQueueCandidates(candidates, {
            retryNoAnswer,
            includeCalledToday: options?.overrideIncludeCalledToday ?? includeCalledToday,
            scopedIds: options?.overrideScoped !== undefined ? options.overrideScoped : scopedIds,
            todayIso,
            skippedIds: options?.overrideSkipped ?? skippedIds,
            otherClaimedIds: claims.otherClaimedIds,
            excludeId: options?.excludeId,
        });
        const res = await claims.claimNext(nextIds);
        if (res.status === 'claimed') {
            setCurrentCallId(res.target_id);
            return res.target_id;
        }
        setCurrentCallId(null);
        return null;
    }, [candidates, retryNoAnswer, includeCalledToday, scopedIds, todayIso, skippedIds, claims]);

    const launchCallMode = useCallback(async (explicitIds?: readonly string[] | null) => {
        if (startingCallMode) return;
        const freshSkipped = new Set<string>();
        const nextScoped = explicitIds && explicitIds.length > 0 ? new Set(explicitIds) : null;
        setSkippedIds(freshSkipped);
        setScopedIds(nextScoped);
        setHistory([]);
        setSessionStats({ answered: 0, noAnswer: 0, skipped: 0 });
        setStartingCallMode(true);
        try {
            const firstId = await claimNextFromQueue({
                overrideSkipped: freshSkipped,
                overrideScoped: nextScoped,
            });
            if (!firstId) {
                setScopedIds(null);
                showToast(
                    claims.activeColleagues.length > 0
                        ? 'All remaining contacts are currently being called by colleagues.'
                        : 'No eligible contacts with a phone number left to call.',
                    'info',
                );
                return;
            }
            setCallModeOpen(true);
        } catch (err) {
            setScopedIds(null);
            console.error('[useOutcomeCallSession] Could not start call mode:', err);
            showToast('Could not start Call Mode. Try again.', 'error');
        } finally {
            setStartingCallMode(false);
        }
    }, [startingCallMode, claimNextFromQueue, claims.activeColleagues.length]);

    const startCallMode = useCallback(async () => {
        await launchCallMode(null);
    }, [launchCallMode]);

    const startCallModeForIds = useCallback(async (ids: readonly string[]) => {
        await launchCallMode(ids);
    }, [launchCallMode]);

    const closeCallMode = useCallback(() => {
        const activeId = currentCallId;
        setCallModeOpen(false);
        setCurrentCallId(null);
        setLoadingNext(false);
        setScopedIds(null);
        setHistory([]);
        if (activeId) {
            void claims.release(activeId);
        }
    }, [currentCallId, claims]);

    const advanceAfterAction = useCallback(async (
        handledId: string,
        kind: 'answered' | 'noAnswer' | 'skipped',
    ) => {
        let nextSkipped = skippedIds;
        if (kind === 'skipped') {
            nextSkipped = new Set(skippedIds);
            nextSkipped.add(handledId);
            setSkippedIds(nextSkipped);
        }
        setHistory(prev => [...prev, { id: handledId, kind }]);
        setSessionStats(prev => ({ ...prev, [kind]: prev[kind] + 1 }));
        setLoadingNext(true);
        try {
            await claimNextFromQueue({ excludeId: handledId, overrideSkipped: nextSkipped });
        } catch (err) {
            console.error('[useOutcomeCallSession] Could not claim next contact:', err);
            showToast('Could not load the next contact.', 'error');
        } finally {
            setLoadingNext(false);
        }
    }, [skippedIds, claimNextFromQueue]);

    const goBack = useCallback(async (onRestore?: (entry: CallHistoryEntry) => Promise<void>) => {
        if (history.length === 0) return;
        const last = history[history.length - 1];
        setLoadingNext(true);
        try {
            if (onRestore) {
                await onRestore(last);
            }
            setHistory(prev => prev.slice(0, -1));
            setSessionStats(prev => ({
                ...prev,
                [last.kind]: Math.max(0, prev[last.kind] - 1),
            }));
            if (last.kind === 'skipped') {
                setSkippedIds(prev => {
                    const next = new Set(prev);
                    next.delete(last.id);
                    return next;
                });
            }
            await claims.claim(last.id, { force: true });
            setCurrentCallId(last.id);
        } catch (err) {
            console.error('[useOutcomeCallSession] Could not go back:', err);
            showToast('Could not undo the previous action.', 'error');
        } finally {
            setLoadingNext(false);
        }
    }, [history, claims]);

    const toggleIncludeCalledToday = useCallback(async (next: boolean) => {
        setIncludeCalledToday(next);
        if (callModeOpen && !currentCallId) {
            setLoadingNext(true);
            try {
                await claimNextFromQueue({ overrideIncludeCalledToday: next });
            } finally {
                setLoadingNext(false);
            }
        }
    }, [callModeOpen, currentCallId, claimNextFromQueue]);

    const callSkippedContacts = useCallback(async () => {
        const emptySkipped = new Set<string>();
        setSkippedIds(emptySkipped);
        setLoadingNext(true);
        try {
            await claimNextFromQueue({ overrideSkipped: emptySkipped });
        } catch (err) {
            console.error('[useOutcomeCallSession] Could not revisit skipped contacts:', err);
            showToast('Could not load skipped contacts.', 'error');
        } finally {
            setLoadingNext(false);
        }
    }, [claimNextFromQueue]);

    /**
     * Claims a row for a table action (Copy phone, Dial, Calling button, Edit Status).
     * If a colleague holds an active claim, opens the soft-lock confirmation dialog instead.
     */
    const requestRowClaim = useCallback(async (
        targetId: string,
        personName: string,
        options?: { onProceed?: () => void; trackAsEditClaim?: boolean },
    ) => {
        const current = claims.getTargetClaim(targetId);
        if (current.isOther && current.claim) {
            setConflictPrompt({
                targetId,
                personName,
                claim: current.claim,
                onProceed: options?.onProceed,
            });
            return;
        }
        if (current.isMine) {
            options?.onProceed?.();
            return;
        }

        // Open/act immediately with zero network lag when no colleague holds a known claim;
        // if a concurrent server-side claim won the race, surface the takeover prompt.
        if (options?.trackAsEditClaim) {
            editClaimIdRef.current = targetId;
        } else if (editClaimIdRef.current === targetId) {
            editClaimIdRef.current = null;
        }
        options?.onProceed?.();

        setClaimBusyId(targetId);
        try {
            const res = await claims.claim(targetId);
            if (res.status === 'conflict') {
                if (editClaimIdRef.current === targetId) {
                    editClaimIdRef.current = null;
                }
                setConflictPrompt({
                    targetId,
                    personName,
                    claim: res.claim,
                    onProceed: options?.onProceed,
                });
                return;
            }
        } catch (err) {
            console.error('[useOutcomeCallSession] Could not claim row:', err);
        } finally {
            setClaimBusyId(prev => (prev === targetId ? null : prev));
        }
    }, [claims]);

    const toggleRowCalling = useCallback(async (targetId: string, personName: string) => {
        const current = claims.getTargetClaim(targetId);
        if (current.isMine) {
            setClaimBusyId(targetId);
            editClaimIdRef.current = null;
            try {
                await claims.release(targetId);
            } finally {
                setClaimBusyId(prev => (prev === targetId ? null : prev));
            }
            return;
        }
        await requestRowClaim(targetId, personName);
    }, [claims, requestRowClaim]);

    const confirmTakeOver = useCallback(async () => {
        const pending = conflictPrompt;
        if (!pending) return;
        setConflictPrompt(null);
        setClaimBusyId(pending.targetId);
        try {
            await claims.claim(pending.targetId, { force: true });
            pending.onProceed?.();
        } catch (err) {
            console.error('[useOutcomeCallSession] Takeover failed:', err);
            showToast('Could not take over the call.', 'error');
        } finally {
            setClaimBusyId(prev => (prev === pending.targetId ? null : prev));
        }
    }, [conflictPrompt, claims]);

    const cancelTakeOver = useCallback(() => {
        setConflictPrompt(null);
    }, []);

    const releaseIfEditClaim = useCallback((targetId: string | null | undefined) => {
        if (!targetId) return;
        if (editClaimIdRef.current === targetId) {
            editClaimIdRef.current = null;
            void claims.release(targetId);
        }
    }, [claims]);

    const releaseOnComplete = useCallback((targetId: string) => {
        if (editClaimIdRef.current === targetId) {
            editClaimIdRef.current = null;
        }
        const current = claims.getTargetClaim(targetId);
        if (current.isMine) {
            void claims.release(targetId);
        }
    }, [claims]);

    const conflictDialogMessage = useMemo(() => {
        if (!conflictPrompt) return '';
        const who = formatClaimerShortName(conflictPrompt.claim.claimer_name);
        const age = formatClaimAge(conflictPrompt.claim.claimed_at, claims.nowMs);
        return `${who} started calling ${conflictPrompt.personName} (${age}). Take over this call so they see you're handling it instead?`;
    }, [conflictPrompt, claims.nowMs]);

    const conflictDialogTitle = useMemo(() => {
        if (!conflictPrompt) return '';
        const who = formatClaimerShortName(conflictPrompt.claim.claimer_name);
        return `${who} is currently calling`;
    }, [conflictPrompt]);

    return {
        claims,
        eligibleIds,
        callModeOpen,
        startingCallMode,
        loadingNext,
        currentCallId,
        skippedIds,
        sessionStats,
        claimBusyId,
        conflictPrompt,
        conflictDialogTitle,
        conflictDialogMessage,
        canGoBack: history.length > 0,
        includeCalledToday,
        isScopedSelection: scopedIds !== null,
        startCallMode,
        startCallModeForIds,
        closeCallMode,
        advanceAfterAction,
        goBack,
        toggleIncludeCalledToday,
        callSkippedContacts,
        requestRowClaim,
        toggleRowCalling,
        confirmTakeOver,
        cancelTakeOver,
        releaseIfEditClaim,
        releaseOnComplete,
    };
}

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { useCallClaims } from './useCallClaims';
import type { OutcomeCallClaim } from '../lib/callClaims';

type ChannelCallback = (payload?: unknown) => void;

const mockState = vi.hoisted(() => ({
    rows: [] as OutcomeCallClaim[],
    fetchCount: 0,
    realtimeConnected: true,
    broadcastHandlers: {} as Record<string, ChannelCallback>,
    postgresHandlers: {} as Record<string, ChannelCallback>,
    sendCalls: [] as unknown[],
    subscribeCalls: 0,
    removeChannelCalls: 0,
}));

vi.mock('../contexts/AuthContext', () => ({
    useOptionalAuth: () => ({
        user: {
            id: 'user-a',
            email: 'ihor@example.com',
            user_metadata: { full_name: 'Ihor Vasyliev' },
        },
        session: { access_token: 'tok-test' },
    }),
}));

vi.mock('../contexts/NetworkStatusContext', () => ({
    useSharedNetworkStatus: () => ({
        isOnline: true,
        realtimeConnected: mockState.realtimeConnected,
        lastSyncTime: null,
        pendingUpdates: 0,
    }),
}));

vi.mock('../lib/supabase', () => {
    const buildChannel = () => {
        const ch = {
            on: vi.fn((type: string, filter: { event?: string; table?: string }, cb: ChannelCallback) => {
                if (type === 'broadcast' && filter.event) {
                    mockState.broadcastHandlers[filter.event] = cb;
                } else if (type === 'postgres_changes' && filter.table) {
                    mockState.postgresHandlers[filter.table] = cb;
                }
                return ch;
            }),
            subscribe: vi.fn((cb?: (status: string) => void) => {
                mockState.subscribeCalls += 1;
                cb?.('SUBSCRIBED');
                return ch;
            }),
            send: vi.fn((msg: unknown) => {
                mockState.sendCalls.push(msg);
                return Promise.resolve('ok');
            }),
        };
        return ch;
    };

    return {
        supabase: {
            channel: vi.fn(() => buildChannel()),
            removeChannel: vi.fn(() => {
                mockState.removeChannelCalls += 1;
            }),
            from: vi.fn(() => ({
                select: vi.fn(() => ({
                    eq: vi.fn(() => ({
                        gt: vi.fn(async () => {
                            mockState.fetchCount += 1;
                            return { data: mockState.rows, error: null };
                        }),
                    })),
                })),
            })),
            rpc: vi.fn(async (fn: string, params: Record<string, unknown>) => {
                const now = Date.now();
                const claim: OutcomeCallClaim = {
                    target_type: (params.p_target_type as 'graduate' | 'outreach') ?? 'graduate',
                    target_id: (params.p_target_id as string) ?? (params.p_candidate_ids as string[])?.[0] ?? 's1',
                    user_id: 'user-a',
                    session_id: String(params.p_session_id ?? 'sess'),
                    claimer_name: 'Ihor Vasyliev',
                    claimed_at: new Date(now).toISOString(),
                    expires_at: new Date(now + 600_000).toISOString(),
                };
                if (fn === 'claim_outcome_call') {
                    mockState.rows = [claim];
                    return { data: { status: 'claimed', claim }, error: null };
                }
                if (fn === 'claim_next_outcome_call') {
                    mockState.rows = [claim];
                    return { data: { status: 'claimed', target_id: claim.target_id, claim }, error: null };
                }
                if (fn === 'release_outcome_call') {
                    mockState.rows = [];
                    return { data: 1, error: null };
                }
                return { data: null, error: null };
            }),
        },
    };
});

function renderUseCallClaims() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return { queryClient, ...renderHook(() => useCallClaims('graduate'), { wrapper }) };
}

describe('useCallClaims realtime sync', () => {
    beforeEach(() => {
        mockState.rows = [];
        mockState.fetchCount = 0;
        mockState.realtimeConnected = true;
        mockState.broadcastHandlers = {};
        mockState.postgresHandlers = {};
        mockState.sendCalls = [];
        mockState.subscribeCalls = 0;
        mockState.removeChannelCalls = 0;
    });

    it('broadcasts claim_changed on claim and release, and refreshes on colleague broadcast or postgres_changes', async () => {
        const { result, unmount } = renderUseCallClaims();

        await waitFor(() => expect(result.current.available).toBe(true));
        expect(mockState.subscribeCalls).toBe(1);

        // Claiming broadcasts to other callers
        await act(async () => {
            await result.current.claim('s1');
        });
        expect(mockState.sendCalls).toContainEqual(
            expect.objectContaining({
                type: 'broadcast',
                event: 'claim_changed',
            }),
        );

        // Releasing also broadcasts to other callers
        mockState.sendCalls = [];
        await act(async () => {
            await result.current.release('s1');
        });
        expect(mockState.sendCalls).toContainEqual(
            expect.objectContaining({
                type: 'broadcast',
                event: 'claim_changed',
            }),
        );

        // Simulate a colleague inserting a claim and sending a broadcast ping
        const now = Date.now();
        mockState.rows = [{
            target_type: 'graduate',
            target_id: 's2',
            user_id: 'user-b',
            session_id: 'other-tab',
            claimer_name: 'Anna Ivanova',
            claimed_at: new Date(now).toISOString(),
            expires_at: new Date(now + 600_000).toISOString(),
        }];

        act(() => {
            mockState.broadcastHandlers.claim_changed?.();
        });

        await waitFor(() => {
            expect(result.current.activeColleagues).toEqual(['Anna']);
            expect(result.current.otherClaimedIds.has('s2')).toBe(true);
        });

        // Simulate a postgres_changes event clearing the colleague's claim
        mockState.rows = [];
        act(() => {
            mockState.postgresHandlers.outcome_call_claims?.();
        });

        await waitFor(() => {
            expect(result.current.activeColleagues).toEqual([]);
            expect(result.current.otherClaimedIds.size).toBe(0);
        });

        unmount();
        expect(mockState.removeChannelCalls).toBe(1);
    });

    it('keeps referentially stable empty collections across refetches when idle', async () => {
        const { result, queryClient } = renderUseCallClaims();

        await waitFor(() => expect(result.current.available).toBe(true));
        expect(mockState.fetchCount).toBe(1);

        const initialClaimsById = result.current.claimsById;
        const initialOtherIds = result.current.otherClaimedIds;
        const initialColleagues = result.current.activeColleagues;

        await act(async () => {
            await queryClient.invalidateQueries({ queryKey: ['outcome_call_claims', 'graduate'] });
        });
        await waitFor(() => expect(mockState.fetchCount).toBe(2));

        expect(result.current.claimsById).toBe(initialClaimsById);
        expect(result.current.otherClaimedIds).toBe(initialOtherIds);
        expect(result.current.activeColleagues).toBe(initialColleagues);
    });

    it('coalesces simultaneous broadcast + postgres_changes into a single refetch and ignores own-session echo', async () => {
        const { result } = renderUseCallClaims();

        await waitFor(() => expect(result.current.available).toBe(true));
        const baselineFetches = mockState.fetchCount;

        // Simultaneous broadcast + postgres_changes from a colleague should coalesce to 1 fetch
        const now = Date.now();
        mockState.rows = [{
            target_type: 'graduate',
            target_id: 's3',
            user_id: 'user-b',
            session_id: 'colleague-session',
            claimer_name: 'Niamh Walsh',
            claimed_at: new Date(now).toISOString(),
            expires_at: new Date(now + 600_000).toISOString(),
        }];

        act(() => {
            mockState.broadcastHandlers.claim_changed?.();
            mockState.postgresHandlers.outcome_call_claims?.({
                eventType: 'INSERT',
                new: { session_id: 'colleague-session', target_id: 's3' },
            });
        });

        await waitFor(() => expect(result.current.otherClaimedIds.has('s3')).toBe(true));
        expect(mockState.fetchCount).toBe(baselineFetches + 1);

        // Claiming locally and receiving our own postgres_changes echo should not trigger an extra fetch
        await act(async () => {
            await result.current.claim('s4');
        });
        const ownSessionId = result.current.myClaim?.session_id;
        expect(ownSessionId).toBeTruthy();

        const fetchesAfterClaim = mockState.fetchCount;
        act(() => {
            mockState.postgresHandlers.outcome_call_claims?.({
                eventType: 'INSERT',
                new: { session_id: ownSessionId, target_id: 's4' },
            });
        });
        await new Promise(resolve => setTimeout(resolve, 130));
        expect(mockState.fetchCount).toBe(fetchesAfterClaim);
    });

    it('disables idle background polling when Realtime is connected', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { result } = renderUseCallClaims();

            await waitFor(() => expect(result.current.available).toBe(true));
            expect(mockState.fetchCount).toBe(1);

            await act(async () => {
                await vi.advanceTimersByTimeAsync(120_000);
            });
            expect(mockState.fetchCount).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });
});

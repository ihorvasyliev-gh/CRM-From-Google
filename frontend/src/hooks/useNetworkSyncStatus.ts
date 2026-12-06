import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { setupSleepAndWakeListener, reconnectSupabaseRealtime } from '../lib/realtimeSync';
import {
    getGlobalRealtimeStatus,
    subscribeGlobalRealtimeStatus,
    type GlobalRealtimeStatus,
} from '../lib/realtimeBus';

export type NetworkSyncState = 'online' | 'reconnecting' | 'offline';

export interface NetworkSyncStatus {
    status: NetworkSyncState;
    isOnline: boolean;
    realtimeConnected: boolean;
    statusText: string;
    reconnect: () => Promise<void>;
    isReconnecting: boolean;
}

export interface UseNetworkSyncStatusOptions {
    /**
     * When true (used by `NetworkStatusProvider` inside `App`), mirrors the single root
     * `global_sync` channel status via `realtimeBus` instead of opening a second
     * `system_health` WebSocket channel and a second sleep/wake timer.
     */
    useGlobalChannel?: boolean;
}

export function useNetworkSyncStatus(options: UseNetworkSyncStatusOptions = {}): NetworkSyncStatus {
    const useGlobalChannel = options.useGlobalChannel ?? false;
    const { user } = useAuth();
    const [isOnline, setIsOnline] = useState<boolean>(() => typeof navigator !== 'undefined' ? navigator.onLine : true);
    const [realtimeConnected, setRealtimeConnected] = useState<boolean>(() => {
        if (!useGlobalChannel) return true;
        const current = getGlobalRealtimeStatus();
        return current === 'IDLE' || current === 'SUBSCRIBED';
    });
    const [isReconnecting, setIsReconnecting] = useState<boolean>(false);

    // Track active channel and retry timer references (standalone fallback mode only)
    const activeChannelRef = useRef<RealtimeChannel | null>(null);
    const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const retryAttemptRef = useRef<number>(0);
    const isMountedRef = useRef<boolean>(true);
    const reconnectRef = useRef<() => Promise<void>>(() => Promise.resolve());
    const realtimeConnectedRef = useRef<boolean>(realtimeConnected);
    // Read synchronously by handlers and channel callbacks (state only updates on the next render)
    const reconnectingRef = useRef<boolean>(false);
    const isOnlineRef = useRef<boolean>(isOnline);

    useEffect(() => {
        realtimeConnectedRef.current = realtimeConnected;
    }, [realtimeConnected]);

    useEffect(() => {
        isOnlineRef.current = isOnline;
    }, [isOnline]);

    // Clean up channel safely (standalone mode)
    const cleanupChannel = useCallback(() => {
        if (activeChannelRef.current) {
            const chan = activeChannelRef.current;
            activeChannelRef.current = null;
            try {
                supabase.removeChannel(chan);
            } catch (err) {
                console.warn('[useNetworkSyncStatus] removeChannel error:', err);
            }
        }
    }, []);

    // Core subscription function (standalone fallback when mounted without useGlobalRealtimeSync)
    const subscribeHealthChannel = useCallback(() => {
        if (useGlobalChannel) return;
        if (!user || !isOnlineRef.current || !isMountedRef.current) {
            setRealtimeConnected(false);
            return;
        }

        // Clean up previous channel first to prevent duplicate/orphaned subscriptions
        cleanupChannel();

        try {
            const channel = supabase.channel('system_health');
            // Assign before subscribing so status callbacks can tell current vs. replaced channels apart
            activeChannelRef.current = channel;
            channel.subscribe((status, err) => {
                if (!isMountedRef.current) return;
                if (activeChannelRef.current !== channel) return;

                if (status === 'SUBSCRIBED') {
                    setRealtimeConnected(true);
                    setIsReconnecting(false);
                    retryAttemptRef.current = 0;
                    if (retryTimeoutRef.current) {
                        clearTimeout(retryTimeoutRef.current);
                        retryTimeoutRef.current = null;
                    }
                } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR' || status === 'CLOSED') {
                    setRealtimeConnected(false);
                    if (err) {
                        console.warn(`[useNetworkSyncStatus] system_health channel error (${status}):`, err);
                    }

                    // Schedule automated reconnect with exponential backoff if online
                    if (isOnlineRef.current && isMountedRef.current && !retryTimeoutRef.current) {
                        const delayMs = Math.min(3000 * Math.pow(1.5, retryAttemptRef.current), 30000);
                        retryAttemptRef.current += 1;
                        retryTimeoutRef.current = setTimeout(() => {
                            retryTimeoutRef.current = null;
                            if (isMountedRef.current && isOnlineRef.current) {
                                reconnectRef.current?.();
                            }
                        }, delayMs);
                    }
                }
            });
        } catch (err) {
            console.error('[useNetworkSyncStatus] Failed to subscribe system_health:', err);
            if (isMountedRef.current) {
                setRealtimeConnected(false);
            }
        }
    }, [useGlobalChannel, user, cleanupChannel]);

    // Manual or programmatic reconnect action. Guarded by a ref, so two calls in the same tick
    // (online + focus events, a double click) start one reconnect, not two.
    const reconnect = useCallback(async () => {
        if (reconnectingRef.current) return;
        reconnectingRef.current = true;
        setIsReconnecting(true);
        if (retryTimeoutRef.current) {
            clearTimeout(retryTimeoutRef.current);
            retryTimeoutRef.current = null;
        }

        try {
            await reconnectSupabaseRealtime();
            if (!useGlobalChannel) {
                subscribeHealthChannel();
            }
        } finally {
            reconnectingRef.current = false;
            if (isMountedRef.current) {
                setIsReconnecting(false);
            }
        }
    }, [useGlobalChannel, subscribeHealthChannel]);

    useEffect(() => {
        reconnectRef.current = reconnect;
    }, [reconnect]);

    // 1. Browser online/offline event listeners. Attached once: they call the latest reconnect
    // through its ref, so reconnecting doesn't re-attach them (or reset the sleep detector below).
    useEffect(() => {
        isMountedRef.current = true;

        const handleOnline = () => {
            isOnlineRef.current = true;
            setIsOnline(true);
            // Immediately attempt re-sync when network returns
            reconnectRef.current();
        };

        const handleOffline = () => {
            isOnlineRef.current = false;
            setIsOnline(false);
            setRealtimeConnected(false);
        };

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        return () => {
            isMountedRef.current = false;
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    // 2A. Global-channel mode: mirror the single root `global_sync` channel status via realtimeBus
    useEffect(() => {
        if (!useGlobalChannel) return;
        if (!user || !isOnline) {
            setRealtimeConnected(false);
            return;
        }
        const applyStatus = (next: GlobalRealtimeStatus) => {
            if (!isMountedRef.current) return;
            if (next === 'SUBSCRIBED') {
                setRealtimeConnected(true);
                setIsReconnecting(false);
            } else if (next === 'TIMED_OUT' || next === 'CHANNEL_ERROR' || next === 'CLOSED' || next === 'REJECTED') {
                setRealtimeConnected(false);
            }
        };
        applyStatus(getGlobalRealtimeStatus());
        return subscribeGlobalRealtimeStatus(applyStatus);
    }, [useGlobalChannel, user, isOnline]);

    // 2B. Standalone fallback: sleep/wake listener + dedicated health channel
    useEffect(() => {
        if (useGlobalChannel) return;
        const cleanupWakeListener = setupSleepAndWakeListener(
            (reason) => {
                // A healthy connection doesn't need to be torn down on every focus / tab switch
                if ((reason === 'focus' || reason === 'visibility') && realtimeConnectedRef.current) return;
                console.info(`[useNetworkSyncStatus] Resuming from ${reason}. Re-establishing connection...`);
                reconnectRef.current();
            },
            { sleepThresholdMs: 20_000, checkIntervalMs: 5_000 }
        );

        return () => {
            cleanupWakeListener();
        };
    }, [useGlobalChannel]);

    useEffect(() => {
        if (useGlobalChannel) return;
        if (user && isOnline) {
            subscribeHealthChannel();
        } else {
            setRealtimeConnected(false);
        }

        return () => {
            if (retryTimeoutRef.current) {
                clearTimeout(retryTimeoutRef.current);
                retryTimeoutRef.current = null;
            }
            cleanupChannel();
        };
    }, [useGlobalChannel, user, isOnline, subscribeHealthChannel, cleanupChannel]);

    // Determine user-friendly status and tooltip (memoized so NetworkStatusContext stays referentially stable)
    return useMemo<NetworkSyncStatus>(() => {
        let status: NetworkSyncState = 'online';
        let statusText = 'System Online • Realtime Sync Active';

        if (!isOnline) {
            status = 'offline';
            statusText = 'You are offline • Edits require a connection (Click to retry)';
        } else if (!realtimeConnected || isReconnecting) {
            status = 'reconnecting';
            statusText = 'Reconnecting to realtime sync... (Click to reconnect now)';
        }

        return {
            status,
            isOnline,
            realtimeConnected,
            statusText,
            reconnect,
            isReconnecting,
        };
    }, [isOnline, realtimeConnected, isReconnecting, reconnect]);
}

import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';

export interface SleepWakeOptions {
    /** Sleep gap detection threshold in milliseconds (default: 20000ms = 20s) */
    sleepThresholdMs?: number;
    /** Heartbeat check interval in milliseconds (default: 5000ms) */
    checkIntervalMs?: number;
}

/**
 * Registers listeners for window/tab resumption:
 * 1. document visibilitychange (hidden -> visible, e.g. unlocking PC or switching back to tab)
 * 2. window focus (clicking into the window)
 * 3. window online (network reconnects)
 * 4. Sleep gap detector (system standby/sleep where JS timer was frozen for > threshold)
 */
export function setupSleepAndWakeListener(
    onWake: (reason: 'visibility' | 'focus' | 'online' | 'sleep_gap') => void,
    options: SleepWakeOptions = {}
): () => void {
    const sleepThresholdMs = options.sleepThresholdMs ?? 20_000;
    const checkIntervalMs = options.checkIntervalMs ?? 5_000;

    let lastTick = Date.now();
    let isCleanedUp = false;

    // 1. Visibility change listener
    const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && !isCleanedUp) {
            // The return is reported here; the slow ticks of the hidden time are no sleep (see 4.)
            lastTick = Date.now();
            onWake('visibility');
        }
    };

    // 2. Focus listener
    const handleFocus = () => {
        if (!isCleanedUp) {
            onWake('focus');
        }
    };

    // 3. Online listener
    const handleOnline = () => {
        if (!isCleanedUp) {
            onWake('online');
        }
    };

    // 4. Timer freeze / sleep gap detector. Only while the page is shown: browsers run the timers
    // of a hidden tab as rarely as once a minute (Chrome, after 5 minutes hidden), which looked
    // like a sleep every minute and reloaded everything all day long in a tab left in the background
    const intervalId = setInterval(() => {
        if (isCleanedUp) return;
        const now = Date.now();
        const delta = now - lastTick;
        lastTick = now;

        if (document.visibilityState === 'hidden') return;
        if (delta > sleepThresholdMs) {
            console.log(`[realtimeSync] System sleep / suspension detected (gap: ${Math.round(delta / 1000)}s). Triggering wake recovery.`);
            onWake('sleep_gap');
        }
    }, checkIntervalMs);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    return () => {
        isCleanedUp = true;
        clearInterval(intervalId);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('focus', handleFocus);
        window.removeEventListener('online', handleOnline);
    };
}

/**
 * Validates the current auth session and refreshes it if missing or expired.
 * Also synchronizes the access token with supabase.realtime.
 */
export async function ensureFreshSession(): Promise<string | null> {
    try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
            console.warn('[realtimeSync] Failed to get session:', sessionError.message);
        }

        let session = sessionData?.session;

        // If no session, return null
        if (!session) {
            return null;
        }

        // Check if token is expired or about to expire in the next 60 seconds
        const expiresAt = session.expires_at ? session.expires_at * 1000 : 0;
        const isExpiringSoon = expiresAt > 0 && expiresAt - Date.now() < 60000;

        if (isExpiringSoon) {
            console.log('[realtimeSync] Token is expired or expiring soon. Refreshing session...');
            const { data: refreshData, error: refreshError } = await supabase.auth.refreshSession();
            if (!refreshError && refreshData.session) {
                session = refreshData.session;
            } else if (refreshError) {
                console.warn('[realtimeSync] refreshSession error:', refreshError.message);
            }
        }

        const token = session.access_token;
        if (token && supabase.realtime) {
            try {
                await supabase.realtime.setAuth(token);
            } catch (err) {
                console.warn('[realtimeSync] Error setting realtime auth:', err);
            }
        }

        return token ?? null;
    } catch (err) {
        console.error('[realtimeSync] ensureFreshSession error:', err);
        return null;
    }
}

/**
 * Force reconnects Supabase Realtime client.
 * Refreshes auth token and triggers websocket connection.
 */
export async function reconnectSupabaseRealtime(): Promise<void> {
    try {
        await ensureFreshSession();

        if (supabase.realtime) {
            // If the connection is currently closed or disconnected, establish it
            if (!supabase.realtime.isConnected()) {
                supabase.realtime.connect();
            }
        }

        // Broadcast a custom event for any listeners (e.g. queries or channels) to resync
        window.dispatchEvent(new CustomEvent('crm:realtime-reconnect'));
    } catch (err) {
        console.error('[realtimeSync] reconnectSupabaseRealtime error:', err);
    }
}

/**
 * Subscribes a channel and keeps it subscribed: after an error, a timeout or an unexpected close
 * it is rebuilt `retryMs` later, and again whenever the app reconnects (crm:realtime-reconnect,
 * sent after a sleep or a network drop). `build` creates the channel with its listeners, not yet
 * subscribed. Returns the cleanup that removes it for good.
 */
export function subscribeWithRetry(build: () => RealtimeChannel, label: string, retryMs = 5000): () => void {
    let channel: RealtimeChannel | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    const removeCurrent = () => {
        const old = channel;
        channel = null; // before removing: its "CLOSED" callback must not schedule a retry
        if (old) supabase.removeChannel(old);
    };

    const start = () => {
        if (stopped) return;
        if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }
        removeCurrent();
        const current = build();
        channel = current;
        current.subscribe((status, err) => {
            if (stopped || channel !== current) return; // a late callback from a replaced channel
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
                console.warn(`[${label}] channel ${status}`, err ?? '');
                if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; start(); }, retryMs);
            }
        });
    };

    window.addEventListener('crm:realtime-reconnect', start);
    start();

    return () => {
        stopped = true;
        window.removeEventListener('crm:realtime-reconnect', start);
        if (retryTimer) clearTimeout(retryTimer);
        removeCurrent();
    };
}

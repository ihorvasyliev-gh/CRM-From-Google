/**
 * Lightweight in-memory event bus so the single root `global_sync` Realtime channel
 * (owned by `useGlobalRealtimeSync`) can feed connection health (`useNetworkSyncStatus`)
 * and notification hooks (`useConfirmationNotifier`, `useTodoRealtimeNotifier`) without
 * opening redundant Supabase WebSocket channels or duplicate sleep/wake timers.
 */

export type GlobalRealtimeStatus = 'IDLE' | 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED' | 'REJECTED';

export type GlobalRealtimeTable = 'enrollments' | 'admin_todos' | 'admin_todo_comments';

export interface RealtimeTablePayload {
    eventType?: 'INSERT' | 'UPDATE' | 'DELETE' | string;
    commit_timestamp?: string;
    new?: Record<string, unknown>;
    old?: Record<string, unknown>;
}

type StatusListener = (status: GlobalRealtimeStatus) => void;
type OwnerListener = () => void;
type TableListener = (payload: RealtimeTablePayload) => void;

let ownerCount = 0;
let currentStatus: GlobalRealtimeStatus = 'IDLE';

const statusListeners = new Set<StatusListener>();
const ownerListeners = new Set<OwnerListener>();
const tableListeners: Record<GlobalRealtimeTable, Set<TableListener>> = {
    enrollments: new Set(),
    admin_todos: new Set(),
    admin_todo_comments: new Set(),
};

/** Called by `useGlobalRealtimeSync` on mount; returns release function for unmount. */
export function acquireGlobalRealtimeOwner(): () => void {
    ownerCount += 1;
    if (ownerCount === 1) {
        ownerListeners.forEach(fn => fn());
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        ownerCount = Math.max(0, ownerCount - 1);
        if (ownerCount === 0) {
            currentStatus = 'IDLE';
            ownerListeners.forEach(fn => fn());
        }
    };
}

export function isGlobalRealtimeActive(): boolean {
    return ownerCount > 0;
}

export function subscribeGlobalRealtimeOwner(listener: OwnerListener): () => void {
    ownerListeners.add(listener);
    return () => {
        ownerListeners.delete(listener);
    };
}

export function getGlobalRealtimeStatus(): GlobalRealtimeStatus {
    return currentStatus;
}

export function emitGlobalRealtimeStatus(status: GlobalRealtimeStatus): void {
    currentStatus = status;
    statusListeners.forEach(fn => fn(status));
}

export function subscribeGlobalRealtimeStatus(listener: StatusListener): () => void {
    statusListeners.add(listener);
    return () => {
        statusListeners.delete(listener);
    };
}

export function emitGlobalRealtimeTable(table: GlobalRealtimeTable, payload: RealtimeTablePayload): void {
    const listeners = tableListeners[table];
    if (!listeners || listeners.size === 0) return;
    listeners.forEach(fn => {
        try {
            fn(payload);
        } catch (err) {
            console.warn(`[realtimeBus] listener error on ${table}:`, err);
        }
    });
}

export function subscribeGlobalRealtimeTable(table: GlobalRealtimeTable, listener: TableListener): () => void {
    tableListeners[table].add(listener);
    return () => {
        tableListeners[table].delete(listener);
    };
}

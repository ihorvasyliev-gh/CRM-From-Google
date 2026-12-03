import { useSyncExternalStore } from 'react';
import type { NavState } from './navigation';

export type NotificationEventKind = 'confirmation' | 'cohort_full' | 'todo_assigned' | 'todo_comment';

export interface NotificationEvent {
    id: string;
    kind: NotificationEventKind;
    title: string;
    body: string;
    createdAt: string;
    read: boolean;
    navTab?: string;
    navState?: NavState;
    studentId?: string;
}

const STORAGE_KEY = 'crm_notification_events_v1';
const MAX_EVENTS = 30;
const LOCAL_CONFIRM_TTL_MS = 15_000;

// ─── Self-write suppression for manual confirmations on the board ────────
const recentLocalConfirmations = new Map<string, number>();

/** Record enrollment IDs manually confirmed in this tab so Realtime does not push to the same admin. */
export function markLocalConfirmations(ids: readonly string[]): void {
    const now = Date.now();
    for (const id of ids) {
        if (id) recentLocalConfirmations.set(id, now);
    }
    if (recentLocalConfirmations.size > 200) {
        for (const [key, ts] of recentLocalConfirmations) {
            if (now - ts > LOCAL_CONFIRM_TTL_MS) recentLocalConfirmations.delete(key);
        }
    }
}

/** True when this browser tab manually confirmed `enrollmentId` within the last few seconds. */
export function isRecentLocalConfirmation(enrollmentId: string): boolean {
    const ts = recentLocalConfirmations.get(enrollmentId);
    if (ts === undefined) return false;
    if (Date.now() - ts > LOCAL_CONFIRM_TTL_MS) {
        recentLocalConfirmations.delete(enrollmentId);
        return false;
    }
    return true;
}

// ─── Persistent in-app notification feed (Header Bell) ───────────────────
function loadInitial(): NotificationEvent[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((x): x is NotificationEvent => Boolean(x && typeof x.id === 'string' && typeof x.title === 'string'))
            .slice(0, MAX_EVENTS);
    } catch {
        return [];
    }
}

let events: NotificationEvent[] = typeof window !== 'undefined' ? loadInitial() : [];
const listeners = new Set<() => void>();

function emit() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
    } catch {
        // ignore storage quota errors
    }
    listeners.forEach(fn => fn());
}

export function pushNotificationEvent(input: Omit<NotificationEvent, 'createdAt' | 'read'> & { createdAt?: string }): void {
    if (events.some(e => e.id === input.id)) return;
    const next: NotificationEvent = {
        ...input,
        createdAt: input.createdAt ?? new Date().toISOString(),
        read: false,
    };
    events = [next, ...events].slice(0, MAX_EVENTS);
    emit();
}

export function markNotificationRead(id: string): void {
    let changed = false;
    events = events.map(e => {
        if (e.id === id && !e.read) {
            changed = true;
            return { ...e, read: true };
        }
        return e;
    });
    if (changed) emit();
}

export function markAllNotificationsRead(): void {
    if (!events.some(e => !e.read)) return;
    events = events.map(e => (e.read ? e : { ...e, read: true }));
    emit();
}

export function clearNotificationEvents(): void {
    if (events.length === 0) return;
    events = [];
    emit();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): NotificationEvent[] {
    return events;
}

export function useNotificationEvents(): NotificationEvent[] {
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

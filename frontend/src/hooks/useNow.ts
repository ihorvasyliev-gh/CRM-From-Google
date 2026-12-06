import { useSyncExternalStore } from 'react';

let currentMinute = Date.now();
const listeners = new Set<() => void>();
let intervalId: ReturnType<typeof setInterval> | null = null;
let visibilityBound = false;

function tick() {
    currentMinute = Date.now();
    listeners.forEach(cb => cb());
}

function startTimer() {
    if (intervalId !== null) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    intervalId = setInterval(tick, 60_000);
}

function stopTimer() {
    if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
    }
}

function handleVisibilityChange() {
    if (listeners.size === 0) return;
    if (document.visibilityState === 'hidden') {
        stopTimer();
    } else {
        tick();
        startTimer();
    }
}

function subscribe(callback: () => void) {
    listeners.add(callback);
    if (listeners.size === 1) {
        currentMinute = Date.now();
        startTimer();
        if (!visibilityBound && typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibilityChange);
            visibilityBound = true;
        }
    }
    return () => {
        listeners.delete(callback);
        if (listeners.size === 0) {
            stopTimer();
            if (visibilityBound && typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibilityChange);
                visibilityBound = false;
            }
        }
    };
}

const noopSubscribe = () => () => {};

export function useNowMinute(enabled: boolean = true): number {
    return useSyncExternalStore(
        enabled ? subscribe : noopSubscribe,
        () => (enabled ? currentMinute : 0),
        () => 0
    );
}

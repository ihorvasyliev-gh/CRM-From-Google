type YieldScheduler = { yield?: () => Promise<void> };

/**
 * Yield control back to the browser event loop so painting and input stay responsive
 * during long main-thread work. Prefers `scheduler.yield()`, falls back to `MessageChannel`
 * (which browsers do not throttle to >= 1 s in background tabs like `setTimeout(0)`), and
 * finally `setTimeout(0)`.
 */
export function yieldToMain(): Promise<void> {
    const sched = (globalThis as { scheduler?: YieldScheduler }).scheduler;
    if (sched && typeof sched.yield === 'function') {
        return sched.yield();
    }
    if (typeof MessageChannel !== 'undefined') {
        return new Promise<void>(resolve => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                channel.port2.close();
                resolve();
            };
            channel.port2.postMessage(undefined);
        });
    }
    return new Promise<void>(resolve => setTimeout(resolve, 0));
}

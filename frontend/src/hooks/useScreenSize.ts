import { useSyncExternalStore } from 'react';

// matchMedia fires 'change' only when the breakpoint is crossed, so the hundreds of Kanban
// cards using these hooks cost nothing on ordinary resize events.
function mediaStore(query: string, fallback = false) {
    let cachedFn: typeof window.matchMedia | undefined;
    let cachedMql: MediaQueryList | null = null;
    const resolve = (): MediaQueryList | null => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
        if (cachedFn !== window.matchMedia) {
            cachedFn = window.matchMedia;
            cachedMql = cachedFn(query);
        }
        return cachedMql;
    };
    return {
        subscribe: (cb: () => void) => {
            const mql = resolve();
            if (!mql || typeof mql.addEventListener !== 'function') return () => {};
            mql.addEventListener('change', cb);
            return () => mql.removeEventListener('change', cb);
        },
        get: () => resolve()?.matches ?? fallback,
    };
}

const mobile = mediaStore('(max-width: 1023px)', false);
const small = mediaStore('(max-width: 767px)', false);
const phone = mediaStore('(max-width: 639px)', false);
const finePointer = mediaStore('(hover: hover) and (pointer: fine)', true);

export const useIsMobile = () => useSyncExternalStore(mobile.subscribe, mobile.get, () => false);
export const useIsSmallScreen = () => useSyncExternalStore(small.subscribe, small.get, () => false);
export const useIsPhone = () => useSyncExternalStore(phone.subscribe, phone.get, () => false);
export const useHasMouse = () => useSyncExternalStore(finePointer.subscribe, finePointer.get, () => true);

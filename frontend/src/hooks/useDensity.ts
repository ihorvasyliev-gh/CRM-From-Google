import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { readStorage, writeStorage } from '../lib/storage';

export type Density = 'comfortable' | 'compact';

const compactListeners = new Set<() => void>();
let classObserver: MutationObserver | null = null;

function notifyCompactListeners() {
    compactListeners.forEach(cb => cb());
}

function subscribeCompactDensity(cb: () => void) {
    compactListeners.add(cb);
    if (!classObserver && typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
        classObserver = new MutationObserver(notifyCompactListeners);
        classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
    return () => {
        compactListeners.delete(cb);
        if (compactListeners.size === 0 && classObserver) {
            classObserver.disconnect();
            classObserver = null;
        }
    };
}

function getCompactSnapshot(): boolean {
    if (typeof document === 'undefined') return false;
    return document.documentElement.classList.contains('density-compact');
}

/** Reactive read of whether `density-compact` is active on <html> (used by virtualized lists). */
export function useIsCompactDensity(): boolean {
    return useSyncExternalStore(subscribeCompactDensity, getCompactSnapshot, () => false);
}

/** Comfortable / compact layout, remembered in this browser and applied as a class on <html>. */
export function useDensity() {
    const [density, setDensity] = useState<Density>(() =>
        readStorage('view_density') === 'compact' ? 'compact' : 'comfortable'
    );

    useEffect(() => {
        document.documentElement.classList.toggle('density-compact', density === 'compact');
        writeStorage('view_density', density);
        notifyCompactListeners();
    }, [density]);

    const toggleDensity = useCallback(() => {
        setDensity(prev => prev === 'comfortable' ? 'compact' : 'comfortable');
    }, []);

    return { density, setDensity, toggleDensity };
}

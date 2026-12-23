import { lazy, ComponentType, LazyExoticComponent } from 'react';
import { failedChunkUrl, isChunkLoadError, recoverStaleAssets } from './deployRecovery';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same signature as React.lazy: any component
type AnyComponent = ComponentType<any>;

/** A lazy component whose code can be downloaded before it is shown. */
export type PreloadableComponent<T extends AnyComponent> = LazyExoticComponent<T> & {
    /** Rejects when the code can't be loaded; showing the component then tries again, with recovery */
    preload: () => Promise<unknown>;
};

/**
 * React.lazy that survives deploys: when a page's code can't be loaded (a new version replaced
 * it, or it hasn't reached this data centre yet), download the code again past the browser cache
 * and reload, retrying a few times with a back-off. After that the error reaches ErrorBoundary.
 *
 * With `preload()` done first, the component shows at once. Plain React.lazy always suspends the
 * first time, even when the code is already here, and once a fallback is on the screen React keeps
 * it there for 300 ms: that was a spinner on every start and every first visit to a page.
 */
export function lazyWithRetry<T extends AnyComponent>(
    componentImport: () => Promise<{ default: T }>
): PreloadableComponent<T> {
    let loaded: { default: T } | null = null;
    let loading: Promise<{ default: T }> | null = null;
    const load = () => (loading ??= componentImport().then(
        module => (loaded = module),
        error => {
            loading = null;
            throw error;
        },
    ));

    const loadOrRecover = async () => {
        try {
            return await load();
        } catch (error: unknown) {
            if (isChunkLoadError(error) && await recoverStaleAssets(failedChunkUrl(error))) {
                return new Promise<never>(() => {}); // pause while the browser reloads
            }
            throw error;
        }
    };

    const component = lazy(() => (loaded ? alreadyLoaded(loaded) : loadOrRecover()));
    return Object.assign(component, { preload: load });
}

/** A promise-like that answers in the same tick, so React.lazy has the component without suspending. */
function alreadyLoaded<M>(module: M): Promise<M> {
    return { then: (resolve: (module: M) => void) => resolve(module) } as unknown as Promise<M>;
}

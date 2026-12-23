import { ADMIN_PAGES, OutreachShell, VIEWER_PAGES } from '../components/lazyComponents';
import { normalizeRole } from './roles';

/** Role in the sign-in kept by Supabase; undefined when nobody is signed in on this device. */
function storedRole(): string | null | undefined {
    try {
        const key = Object.keys(localStorage).find(k => /^sb-.+-auth-token$/.test(k));
        if (!key) return undefined;
        const session = JSON.parse(localStorage.getItem(key) ?? 'null') as { user?: { app_metadata?: { role?: string } } } | null;
        return session?.user ? session.user.app_metadata?.role ?? null : undefined;
    } catch {
        return undefined; // storage unavailable, or not a session: the app finds out by itself
    }
}

/**
 * Downloads the page this address opens on, for someone already signed in. The app is drawn once it
 * is here, so it comes up whole under the boot splash instead of spinner by spinner.
 */
export async function preloadStartPage(pathname: string): Promise<void> {
    const stored = storedRole();
    if (stored === undefined) return; // the sign-in form comes with the app itself
    const page = pathname.split('/')[1] ?? '';
    const role = normalizeRole(stored);
    const start = role === 'admin' ? ADMIN_PAGES[page] ?? ADMIN_PAGES.dashboard
        : role === 'viewer' ? VIEWER_PAGES[page] ?? VIEWER_PAGES.home
            : OutreachShell;
    try {
        await start.preload();
    } catch {
        // Loaded again, with recovery, when the page is drawn
    }
}

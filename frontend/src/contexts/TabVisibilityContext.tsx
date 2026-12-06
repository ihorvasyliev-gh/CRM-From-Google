import { createContext, useContext } from 'react';

/**
 * Tracks whether the current React `<Activity>` page subtree is visible.
 * Defaults to `true` outside `<Activity>` (standalone pages, modals, unit tests).
 */
export const TabVisibilityContext = createContext(true);

export function useTabVisible(): boolean {
    return useContext(TabVisibilityContext);
}

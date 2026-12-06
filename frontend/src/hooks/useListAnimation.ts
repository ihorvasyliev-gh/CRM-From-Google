import { useLayoutEffect, useState } from 'react';
import autoAnimate, { type AutoAnimationPlugin } from '@formkit/auto-animate';
import { useTabVisible } from '../contexts/TabVisibilityContext';

const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
const LIST_CONFIG = { duration: 220, easing: EASE_OUT } as const;

/**
 * Put the returned ref on a list's parent: new items fade in, removed ones fade out and the
 * rest slide into their new place instead of jumping. Off with reduced motion (and in jsdom).
 *
 * Detaches cleanly when `enabled` is false, when `resetKey` changes (filter/search switch), or
 * when the surrounding `<Activity>` tab is hidden (avoiding 0×0 FLIP jumps on return).
 */
export function useListAnimation<T extends HTMLElement>(enabled = true, resetKey?: unknown) {
    const tabVisible = useTabVisible();
    const active = enabled && tabVisible;
    const [list, setList] = useState<T | null>(null);

    useLayoutEffect(() => {
        if (!list || !active) return;
        const ctl = autoAnimate(list, LIST_CONFIG);
        return () => {
            ctl.destroy?.();
        };
    }, [list, active, resetKey]);

    return setList;
}

/**
 * Board cards: the others slide into place and a removed card fades out. A card that arrives
 * plays its own drop-in animation (animate-card-drop-in), so it gets none here.
 */
const boardCardMotion: AutoAnimationPlugin = (el, action, oldCoords, newCoords) => {
    let keyframes: Keyframe[] = [];
    if (action === 'remain' && oldCoords && newCoords) {
        const dx = oldCoords.left - newCoords.left;
        const dy = oldCoords.top - newCoords.top;
        if (dx || dy) keyframes = [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }];
    } else if (action === 'remove') {
        keyframes = [{ opacity: 1 }, { opacity: 0 }];
    }
    return new KeyframeEffect(el, keyframes, { duration: action === 'remove' ? 150 : 220, easing: EASE_OUT });
};

/**
 * useListAnimation for a board column, with the board's own card motion; never attaches
 * auto-animate observers while `enabled` is false (virtualized/collapsed/large columns) or
 * while the board `<Activity>` tab is hidden. A new `resetKey` (other filters, a new search)
 * detaches and re-attaches cleanly so filter results arrive without stale-element stalls.
 */
export function useCardsAnimation<T extends HTMLElement>(enabled: boolean, resetKey?: unknown) {
    const tabVisible = useTabVisible();
    const active = enabled && tabVisible;
    // Cards fading out. Destroying the controller cancels their fade, and a card whose fade was
    // cancelled is never taken out by auto-animate — clean them up explicitly on teardown.
    const [{ motion, leaving }] = useState(() => {
        const leaving = new Set<Element>();
        const motion: AutoAnimationPlugin = (el, action, oldCoords, newCoords) => {
            if (action === 'remove') {
                leaving.forEach(card => { if (!card.isConnected) leaving.delete(card); });
                leaving.add(el);
            }
            return boardCardMotion(el, action, oldCoords, newCoords);
        };
        return { motion, leaving };
    });
    const [list, setList] = useState<T | null>(null);

    // Layout effects run before auto-animate hears of the rendered changes (a microtask later).
    // When `active` turns false or `resetKey` changes, cleanup detaches observers and removes
    // any mid-fade clones immediately so nothing lingers or stalls.
    useLayoutEffect(() => {
        if (!list || !active) return;
        const ctl = autoAnimate(list, motion);
        return () => {
            ctl.destroy?.();
            leaving.forEach(card => card.remove());
            leaving.clear();
        };
    }, [list, active, motion, leaving, resetKey]);

    return setList;
}

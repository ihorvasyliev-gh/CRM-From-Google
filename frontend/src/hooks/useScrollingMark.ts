import { useCallback, useEffect, useRef } from 'react';

/** The mark stays this long after the last scroll event */
const SCROLL_END_MS = 120;

/**
 * Marks an element with `data-scrolling` while it scrolls, for CSS to drop what is only worth
 * showing at rest. Set on the element itself: no React render on the way.
 */
export function useScrollingMark(): (element: HTMLElement) => void {
    const scrolling = useRef<{ element: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);

    const stop = useCallback(() => {
        if (!scrolling.current) return;
        clearTimeout(scrolling.current.timer);
        delete scrolling.current.element.dataset.scrolling;
        scrolling.current = null;
    }, []);
    useEffect(() => stop, [stop]);

    return useCallback((element: HTMLElement) => {
        if (scrolling.current?.element === element) {
            clearTimeout(scrolling.current.timer);
        } else {
            stop();
            element.dataset.scrolling = '';
        }
        scrolling.current = { element, timer: setTimeout(stop, SCROLL_END_MS) };
    }, [stop]);
}

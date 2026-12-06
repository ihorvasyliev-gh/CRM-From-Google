import { useCallback, useLayoutEffect, useState } from 'react';
import { useVirtualizer, useWindowVirtualizer, type VirtualItem } from '@tanstack/react-virtual';

export const DEFAULT_VIRTUALIZE_THRESHOLD = 30;
const DEFAULT_VIEWPORT_RECT = { width: 1024, height: 800 };

/**
 * Measures a virtualized item's height while guarding against 0px reads in jsdom
 * or hidden React `<Activity mode="hidden">` tabs (`display: none`), where caching
 * 0px collapses measurements and shifts binary search into the middle of the list.
 */
export function safeMeasureElement(
    element: Element,
    entry: ResizeObserverEntry | undefined,
    instance: { options: { estimateSize: (index: number) => number }; indexFromElement: (el: Element) => number },
): number {
    const raw = entry?.borderBoxSize?.[0]?.blockSize
        ?? (element as HTMLElement).offsetHeight
        ?? element.getBoundingClientRect().height;
    const size = Math.round(raw);
    if (size > 0) return size;
    return instance.options.estimateSize(instance.indexFromElement(element));
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
    if (!el || typeof window === 'undefined') return null;
    const tagged = el.closest<HTMLElement>('[data-scroll-container]');
    if (tagged && tagged !== el) return tagged;

    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
        const overflowY = window.getComputedStyle(parent).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll') return parent;
        parent = parent.parentElement;
    }
    return null;
}

export interface UsePageVirtualizerOptions {
    count: number;
    estimateSize: () => number;
    getItemKey?: (index: number) => string | number;
    /** Lists with `<= threshold` items render directly without virtualization overhead. */
    threshold?: number;
    overscan?: number;
}

export interface UsePageVirtualizerResult {
    listRef: (node: HTMLElement | null) => void;
    virtualized: boolean;
    virtualItems: VirtualItem[];
    paddingTop: number;
    paddingBottom: number;
    totalSize: number;
    measureElement: (node: Element | null) => void;
}

/**
 * Virtualizes long tables and lists that scroll inside either App's `<div data-scroll-container="main">`
 * column or the browser `window` (standalone shells & tests).
 *
 * Returns `paddingTop` and `paddingBottom` spacer heights so standard HTML `<table>` / `<ul>`
 * layouts keep native column alignment, sticky headers, and variable-height rows without overlap.
 */
export function usePageVirtualizer({
    count,
    estimateSize,
    getItemKey,
    threshold = DEFAULT_VIRTUALIZE_THRESHOLD,
    overscan = 6,
}: UsePageVirtualizerOptions): UsePageVirtualizerResult {
    const virtualized = count > threshold;
    const [listEl, setListEl] = useState<HTMLElement | null>(null);
    const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
    const [scrollMargin, setScrollMargin] = useState(0);

    const listRef = useCallback((node: HTMLElement | null) => {
        setListEl(node);
    }, []);

    useLayoutEffect(() => {
        if (!virtualized || !listEl) return;
        const container = findScrollContainer(listEl);
        setScrollContainer(container);

        const updateMargin = () => {
            if (!listEl.isConnected) return;
            if (container) {
                const margin = Math.max(
                    0,
                    Math.round(listEl.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop),
                );
                setScrollMargin(prev => (Math.abs(prev - margin) > 1 ? margin : prev));
            } else {
                const margin = Math.max(0, Math.round(listEl.getBoundingClientRect().top + window.scrollY));
                setScrollMargin(prev => (Math.abs(prev - margin) > 1 ? margin : prev));
            }
        };

        updateMargin();
        window.addEventListener('resize', updateMargin, { passive: true });
        return () => {
            window.removeEventListener('resize', updateMargin);
        };
    }, [virtualized, listEl]);

    // @tanstack/react-virtual returns non-memoizable imperative getters by design
    // eslint-disable-next-line react-hooks/incompatible-library
    const containerVirtualizer = useVirtualizer({
        count: virtualized && scrollContainer ? count : 0,
        getScrollElement: () => scrollContainer,
        estimateSize,
        getItemKey,
        measureElement: safeMeasureElement,
        overscan,
        scrollMargin,
        initialRect: DEFAULT_VIEWPORT_RECT,
    });

    const windowVirtualizer = useWindowVirtualizer({
        count: virtualized && !scrollContainer ? count : 0,
        estimateSize,
        getItemKey,
        measureElement: safeMeasureElement,
        overscan,
        scrollMargin,
        initialRect: DEFAULT_VIEWPORT_RECT,
    });

    const active = scrollContainer ? containerVirtualizer : windowVirtualizer;

    if (!virtualized) {
        return {
            listRef,
            virtualized: false,
            virtualItems: [],
            paddingTop: 0,
            paddingBottom: 0,
            totalSize: 0,
            measureElement: () => {},
        };
    }

    const virtualItems = active.getVirtualItems();
    const totalSize = active.getTotalSize();
    const effectiveMargin = active.options.scrollMargin;
    const paddingTop = virtualItems.length > 0
        ? Math.max(0, virtualItems[0].start - effectiveMargin)
        : 0;
    const paddingBottom = virtualItems.length > 0
        ? Math.max(0, totalSize - (virtualItems[virtualItems.length - 1].end - effectiveMargin))
        : 0;

    return {
        listRef,
        virtualized: true,
        virtualItems,
        paddingTop,
        paddingBottom,
        totalSize,
        measureElement: active.measureElement,
    };
}

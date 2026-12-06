import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Longest an exit may hold a layer on screen (background tabs may never finish the animation). */
const EXIT_TIMEOUT_MS = 500;
/** Delay before unmounting a closed dialog wrapper (covers DialogLayer's 150–200ms exit animations). */
const DIALOG_UNMOUNT_MS = 320;

/**
 * Keeps a layer (dialog, sheet) mounted while it animates out, instead of vanishing on close.
 *
 * Put `ref` on the element whose exit animation sets the pace, and give it that animation while
 * `closing` (e.g. `animate-fadeOut`). The layer unmounts when that animation ends — at once when
 * none applies (jsdom, a layer without an exit animation).
 */
export function usePresence<T extends HTMLElement = HTMLDivElement>(open: boolean) {
    const ref = useRef<T>(null);
    const [shown, setShown] = useState(open);
    // Opening shows the layer in the same render, without an effect round trip
    if (open && !shown) setShown(true);

    useLayoutEffect(() => {
        if (open || !shown) return;
        const el = ref.current;
        const animation = el ? getComputedStyle(el).animationName : '';
        if (!el || !animation || animation === 'none') {
            setShown(false);
            return;
        }
        // Only the exit animation counts: closing mid-entry cancels the entry animation too
        const finish = (e?: AnimationEvent) => {
            if (!e || (e.target === el && e.animationName === animation)) setShown(false);
        };
        const timeout = setTimeout(finish, EXIT_TIMEOUT_MS);
        el.addEventListener('animationend', finish);
        el.addEventListener('animationcancel', finish);
        return () => {
            clearTimeout(timeout);
            el.removeEventListener('animationend', finish);
            el.removeEventListener('animationcancel', finish);
        };
    }, [open, shown]);

    return { mounted: open || shown, closing: !open && shown, ref };
}

/**
 * For a dialog its parent mounts only while it is open (`{open && <Dialog open />}`, often lazy):
 * keeps it mounted across its exit animation after closing, then unmounts it cleanly to free
 * hooks/DOM, and gives every opening a fresh `key`.
 */
export function useDialogMount(open: boolean): { mounted: boolean; key: number } {
    const [openings, setOpenings] = useState(open ? 1 : 0);
    const [kept, setKept] = useState(open);
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setOpenings(n => n + 1);
            setKept(true);
        }
    }

    useEffect(() => {
        if (open || !kept) return;
        const timer = setTimeout(() => setKept(false), DIALOG_UNMOUNT_MS);
        return () => clearTimeout(timer);
    }, [open, kept]);

    return { mounted: open || kept, key: openings };
}

/**
 * The value, or while it is empty the last one it had: what a closing dialog keeps showing when
 * its parent clears the data together with `open`. Pass state or props, not an object built
 * during render.
 */
export function useLastPresent<T>(value: T | null | undefined): T | null | undefined {
    const [last, setLast] = useState(value);
    if (value != null && value !== last) setLast(value);
    return value ?? last;
}

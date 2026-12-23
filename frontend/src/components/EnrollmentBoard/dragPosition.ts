import type { Modifier } from '@dnd-kit/core';

/** Size of the drag preview: narrower than a card, so the columns stay visible around it */
export const PREVIEW_WIDTH = 260;
const PREVIEW_HEIGHT = 53;
/** The pointer stays at least this far inside the preview */
const EDGE = 16;

/** How far to move the preview so the pointer, at (x, y) inside the card it took, is inside the preview too. */
export function previewShift(x: number, y: number): { x: number; y: number } {
    return {
        x: Math.max(0, x - (PREVIEW_WIDTH - EDGE)),
        y: Math.max(0, y - (PREVIEW_HEIGHT - EDGE)),
    };
}

/** Moves the preview under the pointer: a row of a wide column can be taken far right of it. */
export const keepUnderPointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
    if (!activeNodeRect || !(activatorEvent instanceof MouseEvent)) return transform;
    const shift = previewShift(activatorEvent.clientX - activeNodeRect.left, activatorEvent.clientY - activeNodeRect.top);
    return { ...transform, x: transform.x + shift.x, y: transform.y + shift.y };
};

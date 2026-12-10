import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { docxForPreview, finishPages, waitForDocxLayout } from '../../lib/chequeReq/docxPreview';
import { loadChunk } from '../../lib/deployRecovery';
import { useElementWidth } from './pdfHooks';

const DOCX_OPTIONS = {
    className: 'word-form-preview-page',
    inWrapper: false,
    experimental: true,
    useBase64URL: true,
    ignoreLastRenderedPageBreak: false,
    renderComments: false,
    renderChanges: false,
};

const PAGE_GAP = 14;

export interface DocxPreviewCanvasProps {
    bytes: Uint8Array | null;
    /** 'fit' scales pages to container width; numeric values are zoom percentages (e.g. 100, 125) */
    zoom?: 'fit' | number;
    /** Optional max number of pages to render (e.g. 1 for thumbnail previews) */
    maxPages?: number;
    className?: string;
    onPages?: (count: number) => void;
}

/** Visual Word (.docx) page preview powered by docx-preview + chequeReq/docxPreview layout fixes. */
export default function DocxPreviewCanvas({
    bytes,
    zoom = 'fit',
    maxPages,
    className = '',
    onPages,
}: DocxPreviewCanvasProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [measureRef, containerWidth] = useElementWidth<HTMLDivElement>();
    const [state, setState] = useState<'idle' | 'rendering' | 'ready' | 'error'>('idle');
    const [error, setError] = useState<string | null>(null);
    const [pageWidth, setPageWidth] = useState<number | null>(null);
    const onPagesRef = useRef(onPages);
    useEffect(() => {
        onPagesRef.current = onPages;
    }, [onPages]);

    useEffect(() => {
        const host = hostRef.current;
        if (!host || !bytes) {
            host?.replaceChildren();
            setState('idle');
            setError(null);
            setPageWidth(null);
            return;
        }

        let live = true;
        setState('rendering');
        setError(null);

        (async () => {
            const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
                ? bytes.buffer
                : bytes.slice().buffer;
            const [{ renderAsync }, prepared] = await Promise.all([
                loadChunk(() => import('docx-preview')),
                docxForPreview(buf),
            ]);
            if (!live) return;

            const drawn = document.createElement('div');
            await renderAsync(prepared.bytes, drawn, undefined, DOCX_OPTIONS);
            if (!live) return;

            host.replaceChildren(...Array.from(drawn.childNodes));
            const pages = finishPages(host, DOCX_OPTIONS.className, prepared);
            onPagesRef.current?.(pages.length);

            if (maxPages && pages.length > maxPages) {
                pages.slice(maxPages).forEach(p => p.remove());
            }

            await waitForDocxLayout(host.ownerDocument);
            if (!live) return;

            const shown = maxPages ? pages.slice(0, maxPages) : pages;
            const widest = Math.max(
                0,
                ...shown
                    .map(s => (parseFloat(s.style.width) * 4) / 3)
                    .filter(w => Number.isFinite(w) && w > 0),
            );
            setPageWidth(widest || null);
            setState('ready');
        })().catch((err: unknown) => {
            if (!live) return;
            setError(err instanceof Error ? err.message : String(err));
            setState('error');
        });

        return () => {
            live = false;
            host.replaceChildren();
        };
    }, [bytes, maxPages]);

    const scale = zoom === 'fit'
        ? (pageWidth && containerWidth > 0 ? Math.min(1, containerWidth / pageWidth) : 1)
        : zoom / 100;

    return (
        <div ref={measureRef} className={`w-full min-w-0 ${className}`}>
            {state === 'rendering' && (
                <div className="flex items-center justify-center gap-2 text-xs text-muted py-16">
                    <Loader2 size={16} className="animate-spin" /> Rendering Word preview…
                </div>
            )}
            {state === 'error' && (
                <div className="rounded-xl bg-surface border border-border-subtle p-5 text-center space-y-2">
                    <div className="w-9 h-9 rounded-xl bg-warning/15 text-status-requested mx-auto flex items-center justify-center">
                        <FileText size={18} />
                    </div>
                    <p className="text-sm font-semibold text-primary">Visual Word preview unavailable</p>
                    <p className="text-xs text-muted max-w-sm mx-auto">
                        {error || 'This browser could not draw the Word pages, but the file itself is filled cleanly.'}
                    </p>
                </div>
            )}
            <div className={`${zoom === 'fit' ? '[contain:inline-size]' : ''} ${state !== 'ready' ? 'h-0 overflow-hidden invisible' : ''}`}>
                <div
                    ref={hostRef}
                    className="w-max mx-auto flex flex-col items-center text-neutral-900 [&_section.word-form-preview-page]:bg-white [&_section.word-form-preview-page]:rounded-sm [&_section.word-form-preview-page]:shadow-card [&_section.word-form-preview-page]:ring-1 [&_section.word-form-preview-page]:ring-black/5"
                    style={{ zoom: scale, gap: PAGE_GAP / Math.max(0.2, scale) }}
                />
            </div>
        </div>
    );
}

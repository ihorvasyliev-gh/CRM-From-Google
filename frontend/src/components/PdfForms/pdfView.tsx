import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { Loader2 } from 'lucide-react';
import { loadPdfJs } from '../../lib/pdfForms/pdfjs';

interface PdfPageProps {
    doc: PDFDocumentProxy;
    page: number;
    size: { w: number; h: number };
    /** CSS width to draw at */
    width: number;
    /** Overlay drawn on top, in CSS pixels (`scale` = CSS px per PDF point) */
    overlay?: (scale: number) => ReactNode;
    /** Lay the page's text over the canvas, invisible, so it can be selected and copied */
    selectableText?: boolean;
    /** Suspend rendering & release GPU canvas while hidden (e.g. behind a fullscreen modal) */
    paused?: boolean;
    /** Skip IntersectionObserver lazy mounting (e.g. single-page thumbnail) */
    eager?: boolean;
    className?: string;
}

function releaseCanvas(canvas: HTMLCanvasElement | null): void {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
}

/** One PDF page on a canvas, sharp on high-DPI screens, with an overlay on top */
export function PdfPage({
    doc,
    page,
    size,
    width,
    overlay,
    selectableText = false,
    paused = false,
    eager = false,
    className = '',
}: PdfPageProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textRef = useRef<HTMLDivElement>(null);
    const pageProxyRef = useRef<PDFPageProxy | null>(null);
    const [inView, setInView] = useState(() => eager || typeof IntersectionObserver === 'undefined');
    const [rendering, setRendering] = useState(true);
    const scale = width > 0 ? width / size.w : 0;
    const active = !paused && (eager || inView);

    // Only render pages near the viewport (600px margin) and release GPU surfaces when scrolled far away
    useEffect(() => {
        if (eager || typeof IntersectionObserver === 'undefined') {
            setInView(true);
            return;
        }
        const node = containerRef.current;
        if (!node) return;
        const observer = new IntersectionObserver(
            entries => {
                const visible = entries.some(entry => entry.isIntersecting);
                setInView(prev => (prev === visible ? prev : visible));
            },
            { rootMargin: '600px 0px' },
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [eager]);

    // Release GPU canvas & pdf.js page cache on unmount
    useEffect(() => {
        const canvas = canvasRef.current;
        return () => {
            releaseCanvas(canvas);
            pageProxyRef.current?.cleanup();
            pageProxyRef.current = null;
        };
    }, []);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || scale <= 0) return;

        if (!active) {
            releaseCanvas(canvas);
            pageProxyRef.current?.cleanup();
            pageProxyRef.current = null;
            setRendering(true);
            return;
        }

        let cancelled = false;
        let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
        let bufferCanvas: HTMLCanvasElement | null = null;
        // If canvas already holds a painted frame (resize/zoom), render into an offscreen buffer
        // first and swap atomically so the page never flashes white during resize.
        const hasPaintedFrame = canvas.width > 0 && canvas.height > 0;
        if (!hasPaintedFrame) setRendering(true);

        doc.getPage(page + 1)
            .then(p => {
                if (cancelled) return;
                pageProxyRef.current = p;
                const dpr = Math.min(window.devicePixelRatio || 1, 2);
                const viewport = p.getViewport({ scale: scale * dpr });
                const targetW = Math.floor(viewport.width);
                const targetH = Math.floor(viewport.height);

                if (hasPaintedFrame) {
                    bufferCanvas = document.createElement('canvas');
                    bufferCanvas.width = targetW;
                    bufferCanvas.height = targetH;
                    const bufCtx = bufferCanvas.getContext('2d');
                    if (!bufCtx) return;
                    task = p.render({ canvasContext: bufCtx, viewport, canvas: bufferCanvas });
                    return task.promise.then(() => {
                        if (cancelled || !bufferCanvas) return;
                        canvas.width = targetW;
                        canvas.height = targetH;
                        const ctx = canvas.getContext('2d');
                        ctx?.drawImage(bufferCanvas, 0, 0);
                        releaseCanvas(bufferCanvas);
                        bufferCanvas = null;
                    });
                }

                canvas.width = targetW;
                canvas.height = targetH;
                const ctx = canvas.getContext('2d');
                if (!ctx) return;
                task = p.render({ canvasContext: ctx, viewport, canvas });
                return task.promise;
            })
            .then(() => {
                if (!cancelled) setRendering(false);
            })
            .catch(() => {
                // Cancelled renders reject; a real failure just leaves the page blank
                if (!cancelled) setRendering(false);
            })
            .finally(() => {
                if (bufferCanvas) {
                    releaseCanvas(bufferCanvas);
                    bufferCanvas = null;
                }
            });
        return () => {
            cancelled = true;
            task?.cancel();
            if (bufferCanvas) {
                releaseCanvas(bufferCanvas);
                bufferCanvas = null;
            }
        };
    }, [doc, page, scale, active]);

    // pdf.js's text layer: a transparent span over each run of text, sized to match the canvas
    useEffect(() => {
        const box = textRef.current;
        if (!selectableText || !box || scale <= 0) return;
        if (!active) {
            box.replaceChildren();
            return;
        }
        let cancelled = false;
        let layer: { cancel: () => void } | null = null;
        Promise.all([doc.getPage(page + 1), loadPdfJs()])
            .then(([p, pdfjs]) => {
                if (cancelled) return;
                box.replaceChildren();
                box.style.setProperty('--total-scale-factor', String(scale));
                const textLayer = new pdfjs.TextLayer({ textContentSource: p.streamTextContent(), container: box, viewport: p.getViewport({ scale }) });
                layer = textLayer;
                return textLayer.render().then(() => {
                    // Dragging past the last line keeps selecting to the end instead of jumping back
                    const end = document.createElement('div');
                    end.className = 'endOfContent';
                    box.append(end);
                });
            })
            .catch(() => {
                // Cancelled layers reject; a real failure just leaves the text unselectable
            });
        const selecting = () => box.classList.add('selecting');
        const done = () => box.classList.remove('selecting');
        box.addEventListener('pointerdown', selecting);
        document.addEventListener('pointerup', done);
        return () => {
            cancelled = true;
            layer?.cancel();
            box.removeEventListener('pointerdown', selecting);
            document.removeEventListener('pointerup', done);
        };
    }, [doc, page, scale, selectableText, active]);

    return (
        <div
            ref={containerRef}
            className={`relative bg-white shadow-card rounded-sm ${selectableText ? '' : 'select-none'} ${className}`}
            style={{ width, height: size.h * scale }}
        >
            <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" aria-label={`Page ${page + 1}`} />
            {selectableText && <div ref={textRef} className="textLayer" />}
            {rendering && active && (
                <div className="absolute inset-0 flex items-center justify-center">
                    <Loader2 size={20} className="animate-spin text-brand-500/60" />
                </div>
            )}
            {scale > 0 && overlay?.(scale)}
        </div>
    );
}

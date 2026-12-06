import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Loader2, Maximize2, Printer } from 'lucide-react';
import Card from '../ui/Card';
import { IconButton } from '../ui/Button';
import Modal from '../ui/Modal';
import { fieldCls } from '../ui/styles';
import { fillTemplate } from '../../lib/documentRender';
import { drawDocxPages } from '../../lib/certificates/pages';

/** Dots to the inch of the preview: enough for the screen, quick to redraw while typing */
const PREVIEW_DPI = 110;
const REDRAW_AFTER_MS = 350;

interface Props {
    template: ArrayBuffer;
    /** The certificates that can be shown: a name to pick by, and the values */
    people: { label: string; data: Record<string, string> }[];
}

function canvasUrl(canvas: HTMLCanvasElement): Promise<string> {
    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('No picture'))), 'image/png'));
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
    canvas.width = 0;
    canvas.height = 0;
}

function printImageUrls(urls: string[]) {
    if (urls.length === 0) return;
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) {
        iframe.remove();
        return;
    }
    doc.open();
    doc.write(`<!doctype html><html><head><style>@page{margin:0}body{margin:0;padding:0}img{display:block;width:100%;height:auto;page-break-after:always}img:last-child{page-break-after:auto}</style></head><body>${urls.map(u => `<img src="${u}" />`).join('')}</body></html>`);
    doc.close();
    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        win.removeEventListener('afterprint', cleanup);
        window.removeEventListener('afterprint', cleanup);
        clearTimeout(fallbackTimer);
        iframe.remove();
    };
    // Remove on afterprint (with 60s safety net if a browser never fires afterprint)
    const fallbackTimer = setTimeout(cleanup, 60_000);
    win.addEventListener('afterprint', cleanup);
    window.addEventListener('afterprint', cleanup);
    const images = Array.from(doc.images);
    Promise.all(
        images.map(img => (img.complete ? Promise.resolve() : new Promise<void>(res => { img.onload = () => res(); img.onerror = () => res(); }))),
    ).then(() => {
        win.focus();
        win.print();
    });
}

/**
 * A certificate as the PDF draws it, redrawn a moment after typing stops. A value not filled in
 * shows its {placeholder}, to see where it goes.
 */
export default function CertificatePreview({ template, people }: Props) {
    const [index, setIndex] = useState(0);
    const [pages, setPages] = useState<string[]>([]);
    const [drawing, setDrawing] = useState(true);
    const [failed, setFailed] = useState<string | null>(null);
    const [fullscreen, setFullscreen] = useState(false);
    const safeIndex = Math.max(0, Math.min(index, people.length - 1));
    const shown = people[safeIndex];
    const data = shown?.data;
    const key = JSON.stringify(data ?? {});
    // The pictures on show, let go of once replaced or the page closes
    const shownUrls = useRef<string[]>([]);
    // Serialize drawDocxPages runs and skip superseded intermediate jobs
    const drawChainRef = useRef<Promise<void>>(Promise.resolve());
    const latestJobRef = useRef(0);
    useEffect(() => () => shownUrls.current.forEach(u => URL.revokeObjectURL(u)), []);

    useEffect(() => {
        let live = true;
        const jobId = ++latestJobRef.current;
        setDrawing(true);
        const timer = setTimeout(() => {
            drawChainRef.current = drawChainRef.current.then(async () => {
                // Skip stale queued jobs superseded by newer edits
                if (!live || jobId !== latestJobRef.current) return;
                let drawn: Awaited<ReturnType<typeof drawDocxPages>> = [];
                try {
                    const values = Object.fromEntries(Object.entries(JSON.parse(key) as Record<string, string>).map(([k, v]) => [k, v || `{${k}}`]));
                    drawn = await drawDocxPages(await fillTemplate(template, values), PREVIEW_DPI);
                    const urls = await Promise.all(drawn.map(p => canvasUrl(p.canvas)));
                    if (!live || jobId !== latestJobRef.current) {
                        urls.forEach(u => URL.revokeObjectURL(u));
                        return;
                    }
                    shownUrls.current.forEach(u => URL.revokeObjectURL(u));
                    shownUrls.current = urls;
                    setPages(urls);
                    setFailed(null);
                } catch (err) {
                    if (live && jobId === latestJobRef.current) {
                        setFailed(err instanceof Error ? err.message : String(err));
                    }
                } finally {
                    for (const p of drawn) releaseCanvas(p.canvas);
                    if (live && jobId === latestJobRef.current) setDrawing(false);
                }
            });
        }, REDRAW_AFTER_MS);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [template, key]);

    return (
        <>
            <Card
                title="Preview"
                icon={Eye}
                subtitle="As the PDF will look. Empty fields show their {placeholder}."
                divided
                action={
                    <div className="flex items-center gap-1">
                        {drawing && <Loader2 size={15} className="animate-spin text-muted mr-1" aria-label="Drawing the preview" />}
                        {pages.length > 0 && (
                            <>
                                <IconButton
                                    size="sm"
                                    label="Print preview"
                                    title="Print this certificate"
                                    onClick={() => printImageUrls(pages)}
                                >
                                    <Printer size={14} />
                                </IconButton>
                                <IconButton
                                    size="sm"
                                    label="Fullscreen preview"
                                    title="Expand preview"
                                    onClick={() => setFullscreen(true)}
                                >
                                    <Maximize2 size={14} />
                                </IconButton>
                            </>
                        )}
                    </div>
                }
            >
                {people.length > 1 && (
                    <div className="mb-3 flex items-center gap-1.5">
                        <IconButton
                            size="sm"
                            label="Previous person"
                            disabled={safeIndex <= 0}
                            onClick={() => setIndex(Math.max(0, safeIndex - 1))}
                        >
                            <ChevronLeft size={15} />
                        </IconButton>
                        <div className="flex-1 min-w-0">
                            <label htmlFor="cert-preview-person" className="sr-only">Certificate shown</label>
                            <select id="cert-preview-person" value={safeIndex} onChange={e => setIndex(Number(e.target.value))} className={fieldCls}>
                                {people.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
                            </select>
                        </div>
                        <IconButton
                            size="sm"
                            label="Next person"
                            disabled={safeIndex >= people.length - 1}
                            onClick={() => setIndex(Math.min(people.length - 1, safeIndex + 1))}
                        >
                            <ChevronRight size={15} />
                        </IconButton>
                        <span className="text-xs text-muted tabular-nums shrink-0 pl-0.5">
                            {safeIndex + 1}/{people.length}
                        </span>
                    </div>
                )}
                {failed ? (
                    <p className="text-sm text-status-rejected">The preview could not be drawn: {failed}. The Word file is not affected.</p>
                ) : pages.length ? (
                    <div className={`space-y-3 transition-opacity ${drawing ? 'opacity-70' : ''}`}>
                        {pages.map((url, i) => (
                            <img key={url} src={url} alt={`Certificate preview${pages.length > 1 ? `, page ${i + 1}` : ''}`} className="w-full h-auto rounded-sm shadow-card bg-white ring-1 ring-black/5" />
                        ))}
                    </div>
                ) : (
                    <div className="aspect-[1.414] w-full rounded-sm bg-surface-elevated animate-pulse" aria-hidden="true" />
                )}
            </Card>

            <Modal
                open={fullscreen}
                onClose={() => setFullscreen(false)}
                title={shown?.label ? `Certificate preview · ${shown.label}` : 'Certificate preview'}
                icon={Eye}
                size="2xl"
                footer={
                    <div className="flex items-center justify-between gap-2 w-full">
                        {people.length > 1 ? (
                            <div className="flex items-center gap-1.5">
                                <IconButton
                                    size="sm"
                                    label="Previous certificate"
                                    disabled={safeIndex <= 0}
                                    onClick={() => setIndex(Math.max(0, safeIndex - 1))}
                                >
                                    <ChevronLeft size={15} />
                                </IconButton>
                                <span className="text-xs text-muted tabular-nums">
                                    {safeIndex + 1} / {people.length}
                                </span>
                                <IconButton
                                    size="sm"
                                    label="Next certificate"
                                    disabled={safeIndex >= people.length - 1}
                                    onClick={() => setIndex(Math.min(people.length - 1, safeIndex + 1))}
                                >
                                    <ChevronRight size={15} />
                                </IconButton>
                            </div>
                        ) : <span />}
                        <div className="flex items-center gap-2">
                            <IconButton size="sm" label="Print" onClick={() => printImageUrls(pages)}>
                                <Printer size={15} />
                            </IconButton>
                        </div>
                    </div>
                }
            >
                <div className="space-y-4">
                    {pages.map((url, i) => (
                        <img
                            key={url}
                            src={url}
                            alt={`Full certificate preview${pages.length > 1 ? `, page ${i + 1}` : ''}`}
                            className="w-full h-auto rounded-lg shadow-card bg-white ring-1 ring-black/10"
                        />
                    ))}
                </div>
            </Modal>
        </>
    );
}

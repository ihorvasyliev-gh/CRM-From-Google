// ─── Cheque requisitions: reading scans and photos (OCR) ───────
// Tesseract (WebAssembly) reads the picture in a worker in the browser, so nothing is
// uploaded. Its words become text items with positions, as pdf.js gives them for a PDF with
// text, and the invoice is then read the same way.

import { buildLayout, type RawTextItem } from '../pdfForms/layout';
import type { Phrase, Rect } from '../pdfForms/types';
import { loadChunk } from '../deployRecovery';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { evenLighting } from './evenLighting';
import type { OcrPreprocessRequest, OcrPreprocessResponse } from './ocrPreprocessWorker';

export { evenLighting };

interface Box {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

/** The parts of Tesseract's result that are used (its "blocks" output) */
export interface OcrBlock {
    paragraphs: {
        lines: {
            baseline: Box;
            rowAttributes: { rowHeight: number };
            words: { text: string; confidence: number; bbox: Box }[];
        }[];
    }[];
}

/** One picture to read: a page of a scanned PDF or a photo, `scale` pixels to one unit of the page */
export interface OcrPage {
    canvas: HTMLCanvasElement;
    scale: number;
}

/** Clockwise rotation applied before OCR for sideways or upside-down scans/photos */
export type Rotation = 0 | 90 | 180 | 270;

/** Default number of pages read by OCR for a scanned PDF */
export const DEFAULT_OCR_MAX_PAGES = 4;

const ASCENDER = /[A-Z0-9bdfhklt!?#%&/()[\]{}|]/;
const DESCENDER = /[gjpqy,;()[\]{}|]/;
/** Marks the reader makes of table rules, stamps and specks */
const NOISE = /^[\s|_—–\-=~.,:;'"`^*•°]+$/;

function median(values: number[]): number {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

/** Font size (px) a word's box suggests: capitals and ascenders reach ~0.72 em, descenders go ~0.21 em below */
function wordSize(text: string, height: number): number {
    const reach = (ASCENDER.test(text) ? 0.72 : 0.5) + (DESCENDER.test(text) ? 0.21 : 0);
    return height / reach;
}

/** How far (radians, clockwise) the text of a picture is off level: the usual slope of its lines */
export function pageAngle(blocks: OcrBlock[]): number {
    const lines = blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines));
    return median(lines.filter(l => l.baseline.x1 - l.baseline.x0 > 100).map(l => Math.atan2(l.baseline.y1 - l.baseline.y0, l.baseline.x1 - l.baseline.x0)));
}

/**
 * Words of a page read by Tesseract → text items in page units, with y going up from the
 * bottom as pdf.js gives them. A photo taken at a slight angle is turned level first (by
 * the slope of its text lines, about the middle of the page), so each line of the invoice
 * stays one line; `unlevelRect` turns a place back onto the picture.
 */
export function ocrItems(
    blocks: OcrBlock[],
    page: number,
    scale: number,
    size: { w: number; h: number },
    precomputedAngle?: number,
): RawTextItem[] {
    const lines = blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines));
    const angle = precomputedAngle ?? pageAngle(blocks);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // Rotate by -angle about the middle: text lines become level
    const cx = (size.w * scale) / 2;
    const cy = (size.h * scale) / 2;
    const level = (x: number, y: number) => ({ x: cx + (x - cx) * cos + (y - cy) * sin, y: cy - (x - cx) * sin + (y - cy) * cos });

    const items: RawTextItem[] = [];
    for (const line of lines) {
        const words = line.words.filter(w => w.text.trim() && !(NOISE.test(w.text) && w.confidence < 60) && w.confidence >= 15);
        if (!words.length) continue;
        const { baseline } = line;
        const slope = baseline.x1 !== baseline.x0 ? (baseline.y1 - baseline.y0) / (baseline.x1 - baseline.x0) : 0;
        // Words of the line's usual size take its median size; headings keep their own
        const sizes = words.map(w => wordSize(w.text, w.bbox.y1 - w.bbox.y0));
        const usual = median(sizes) || line.rowAttributes.rowHeight;
        for (const [i, w] of words.entries()) {
            const fontSize = Math.abs(sizes[i] - usual) <= usual * 0.3 ? usual : sizes[i];
            // A word much bigger than the line (a heading beside small print) sits on its own bottom
            const onLine = baseline.y0 + slope * (w.bbox.x0 - baseline.x0);
            const own = w.bbox.y1 - (DESCENDER.test(w.text) ? 0.21 * fontSize : 0);
            const start = level(w.bbox.x0, fontSize > usual * 1.3 ? own : onLine);
            items.push({
                page,
                str: w.text,
                x: start.x / scale,
                y: size.h - start.y / scale,
                w: (w.bbox.x1 - w.bbox.x0) / cos / scale,
                h: fontSize / scale,
            });
        }
    }
    return items;
}

/** A place on a levelled page (see `ocrItems`) → where it shows on the picture, which is `angle` off level */
export function unlevelRect(r: Rect, angle: number, size: { w: number; h: number }): Rect {
    if (!angle) return r;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const cx = size.w / 2;
    const cy = size.h / 2;
    // Corners with y going down the picture, turned back by the angle
    const corners = [
        [r.x, size.h - r.y - r.h],
        [r.x + r.w, size.h - r.y - r.h],
        [r.x, size.h - r.y],
        [r.x + r.w, size.h - r.y],
    ].map(([x, y]) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos]);
    const xs = corners.map(c => c[0]);
    const ys = corners.map(c => c[1]);
    return { page: r.page, x: Math.min(...xs), y: size.h - Math.max(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/** The words of OCR'd pages as phrases, as for a PDF with text */
export function ocrPhrases(pages: { w: number; h: number }[], items: RawTextItem[]): Phrase[] {
    return buildLayout(pages, items, []).phrases;
}

// ─── Running Tesseract & preprocessing in warm Web Workers ──────

/** A WebAssembly module using a SIMD instruction: validates only where SIMD is supported */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

function hasSimd(): boolean {
    try {
        return WebAssembly.validate(SIMD_PROBE);
    } catch {
        return false;
    }
}

function abortError(): DOMException {
    return new DOMException('Reading cancelled', 'AbortError');
}

/** Time allowed to load the reader, and to read each page */
const READ_TIMEOUT = 60_000;
const PAGE_TIMEOUT = 60_000;
/** Keep OCR workers warm across back-to-back files & rotations, then free WASM/RAM when idle */
const WARM_WORKER_IDLE_MS = 75_000;

type TesseractWorker = import('tesseract.js').Worker;

let warmWorker: TesseractWorker | null = null;
let warmWorkerPromise: Promise<TesseractWorker> | null = null;
let warmIdleTimer: ReturnType<typeof setTimeout> | null = null;
let activeProgressLogger: ((m: { status?: string; progress?: number }) => void) | null = null;
let activeErrorLogger: ((err: unknown) => void) | null = null;
let ocrQueue: Promise<unknown> = Promise.resolve();

interface PendingPreprocess {
    resolve: (even: Uint8ClampedArray) => void;
    reject: (err: unknown) => void;
    fallback?: { grey: Uint8ClampedArray; width: number; height: number };
    cleanupAbort?: () => void;
}

let preprocessWorker: Worker | null = null;
let preprocessWorkerReady = false;
let preprocessWorkerBroken = false;
let preprocessIdleTimer: ReturnType<typeof setTimeout> | null = null;
let preprocessNextId = 1;
const preprocessPending = new Map<number, PendingPreprocess>();

function clearWarmIdleTimer(): void {
    if (warmIdleTimer !== null) {
        clearTimeout(warmIdleTimer);
        warmIdleTimer = null;
    }
}

function clearPreprocessIdleTimer(): void {
    if (preprocessIdleTimer !== null) {
        clearTimeout(preprocessIdleTimer);
        preprocessIdleTimer = null;
    }
}

function schedulePreprocessIdleTeardown(): void {
    clearPreprocessIdleTimer();
    if (!preprocessWorker || preprocessPending.size > 0) return;
    preprocessIdleTimer = setTimeout(() => {
        preprocessIdleTimer = null;
        if (preprocessPending.size === 0) {
            terminatePreprocessWorker();
        }
    }, WARM_WORKER_IDLE_MS);
}

function terminatePreprocessWorker(rejectError?: unknown): void {
    clearPreprocessIdleTimer();
    const worker = preprocessWorker;
    preprocessWorker = null;
    if (worker) worker.terminate();
    if (preprocessPending.size > 0) {
        const entries = [...preprocessPending.values()];
        preprocessPending.clear();
        for (const pending of entries) {
            pending.cleanupAbort?.();
            if (rejectError) {
                pending.reject(rejectError);
            } else if (pending.fallback) {
                const { grey, width, height } = pending.fallback;
                pending.resolve(evenLighting(grey, width, height));
            } else {
                pending.reject(new Error('OCR preprocessing worker stopped'));
            }
        }
    }
}

function ensurePreprocessWorker(): Worker | null {
    if (preprocessWorkerBroken || typeof Worker === 'undefined') return null;
    if (preprocessWorker) return preprocessWorker;
    try {
        const worker = new Worker(new URL('./ocrPreprocessWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<OcrPreprocessResponse>) => {
            const pending = preprocessPending.get(data.id);
            if (!pending) return;
            preprocessPending.delete(data.id);
            pending.cleanupAbort?.();
            if (data.ok) {
                preprocessWorkerReady = true;
                pending.resolve(new Uint8ClampedArray(data.even));
            } else {
                pending.reject(new Error(data.message));
            }
            schedulePreprocessIdleTeardown();
        };
        worker.onerror = event => {
            event.preventDefault();
            if (!preprocessWorkerReady) {
                preprocessWorkerBroken = true;
                terminatePreprocessWorker();
            } else {
                terminatePreprocessWorker(new Error(event.message || 'OCR preprocessing failed'));
            }
        };
        preprocessWorker = worker;
        return worker;
    } catch {
        preprocessWorkerBroken = true;
        return null;
    }
}

async function runEvenLighting(
    grey: Uint8ClampedArray,
    width: number,
    height: number,
    signal?: AbortSignal,
): Promise<Uint8ClampedArray> {
    if (signal?.aborted) throw abortError();
    const worker = ensurePreprocessWorker();
    if (!worker) return evenLighting(grey, width, height);

    clearPreprocessIdleTimer();
    const id = preprocessNextId++;

    return new Promise<Uint8ClampedArray>((resolve, reject) => {
        const onAbort = () => {
            const pending = preprocessPending.get(id);
            if (!pending) return;
            preprocessPending.delete(id);
            pending.cleanupAbort?.();
            // Terminate the worker so heavy pixel work halts immediately on user cancel
            terminatePreprocessWorker(abortError());
            reject(abortError());
        };
        const cleanupAbort = signal
            ? () => signal.removeEventListener('abort', onAbort)
            : undefined;
        signal?.addEventListener('abort', onAbort, { once: true });

        // Before the worker completes its first job, send a copy so boot failures fall back cleanly.
        const useCopy = !preprocessWorkerReady;
        const transferBuf = useCopy
            ? grey.slice().buffer
            : grey.byteOffset === 0 && grey.byteLength === grey.buffer.byteLength && grey.buffer instanceof ArrayBuffer
                ? grey.buffer
                : grey.slice().buffer;

        preprocessPending.set(id, {
            resolve,
            reject,
            fallback: useCopy ? { grey, width, height } : undefined,
            cleanupAbort,
        });

        const msg: OcrPreprocessRequest = { id, grey: transferBuf, width, height };
        worker.postMessage(msg, [transferBuf]);
    });
}

async function terminateTesseractWorker(): Promise<void> {
    clearWarmIdleTimer();
    const worker = warmWorker;
    const pending = warmWorkerPromise;
    warmWorker = null;
    warmWorkerPromise = null;
    if (worker) {
        await worker.terminate().catch(() => {});
    } else if (pending) {
        await pending.then(w => w.terminate()).catch(() => {});
    }
}

/** Terminate any cached warm OCR & preprocessing workers immediately (page unload / tests). */
export async function terminateOcrWorker(): Promise<void> {
    terminatePreprocessWorker(abortError());
    await terminateTesseractWorker();
}

let pagehideBound = false;
function bindPagehideCleanup(): void {
    if (pagehideBound || typeof window === 'undefined') return;
    pagehideBound = true;
    window.addEventListener('pagehide', () => {
        void terminateOcrWorker();
    });
}

async function acquireTesseractWorker(signal?: AbortSignal): Promise<TesseractWorker> {
    if (signal?.aborted) throw abortError();
    bindPagehideCleanup();
    clearWarmIdleTimer();
    if (warmWorker) return warmWorker;

    if (!warmWorkerPromise) {
        warmWorkerPromise = (async () => {
            const [{ default: tesseract }, workerUrl, simdCoreUrl, coreUrl, englishUrl] = await loadChunk(() =>
                Promise.all([
                    import('tesseract.js'),
                    import('tesseract.js/dist/worker.min.js?url'),
                    import('tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'),
                    import('tesseract.js-core/tesseract-core-lstm.wasm.js?url'),
                    import('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url'),
                ]),
            );
            // Tesseract fetches its model by name from a folder: the build keeps this one's name (vite.config.ts)
            const englishDir = englishUrl.default.slice(0, englishUrl.default.lastIndexOf('/'));
            const worker = await tesseract.createWorker('eng', tesseract.OEM.LSTM_ONLY, {
                workerPath: workerUrl.default,
                corePath: hasSimd() ? simdCoreUrl.default : coreUrl.default,
                langPath: englishDir,
                workerBlobURL: false,
                // The browser's HTTP cache keeps the model; Tesseract's own cache would never notice a new one
                cacheMethod: 'none',
                logger: m => activeProgressLogger?.(m),
                errorHandler: err => activeErrorLogger?.(err),
            });
            // Find the page's own blocks (columns, address boxes) and keep the gaps between them;
            // the pictures have even lighting by now, so one threshold suits the whole page
            await worker.setParameters({
                tessedit_pageseg_mode: tesseract.PSM.AUTO,
                preserve_interword_spaces: '1',
                thresholding_method: '0',
            } as Record<string, string>);
            return worker;
        })().then(
            worker => {
                warmWorker = worker;
                warmWorkerPromise = null;
                return worker;
            },
            err => {
                warmWorkerPromise = null;
                throw err;
            },
        );
    }

    const worker = await warmWorkerPromise;
    if (signal?.aborted) {
        await terminateTesseractWorker();
        throw abortError();
    }
    return worker;
}

function releaseTesseractWorker(healthy: boolean): void {
    activeProgressLogger = null;
    activeErrorLogger = null;
    if (!healthy) {
        void terminateTesseractWorker();
        return;
    }
    clearWarmIdleTimer();
    warmIdleTimer = setTimeout(() => {
        warmIdleTimer = null;
        void terminateTesseractWorker();
    }, WARM_WORKER_IDLE_MS);
}

function waitForQueue(prev: Promise<unknown>, signal?: AbortSignal): Promise<void> {
    if (!signal) return prev.then(() => undefined, () => undefined);
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        prev.finally(() => {
            signal.removeEventListener('abort', onAbort);
            if (signal.aborted) reject(abortError());
            else resolve();
        });
    });
}

/** What was read off the pictures: text items, each page's size and how far it is off level */
export interface ScanText {
    items: RawTextItem[];
    pageSizes: { w: number; h: number }[];
    angles: number[];
}

interface StreamedOcrPage {
    page: OcrPage;
    release?: () => void;
}

async function runOcrStream(
    totalPages: number,
    getPage: (index: number) => Promise<StreamedOcrPage>,
    onProgress?: (done: number) => void,
    signal?: AbortSignal,
): Promise<ScanText> {
    if (signal?.aborted) throw abortError();
    if (totalPages <= 0) return { items: [], pageSizes: [], angles: [] };

    const prev = ocrQueue;
    let releaseQueue!: () => void;
    const gate = new Promise<void>(resolve => {
        releaseQueue = resolve;
    });
    ocrQueue = prev.then(() => gate, () => gate);

    try {
        await waitForQueue(prev, signal);

        // A reader that fails inside its worker may never answer: give up rather than wait forever
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        let healthy = true;

        const abortWorkers = () => {
            healthy = false;
            terminatePreprocessWorker(abortError());
            void terminateTesseractWorker();
        };

        const tooLong = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                abortWorkers();
                reject(new Error('reading took too long'));
            }, READ_TIMEOUT + totalPages * PAGE_TIMEOUT);
        });

        const aborted = signal
            ? new Promise<never>((_, reject) => {
                onAbort = () => {
                    abortWorkers();
                    reject(abortError());
                };
                signal.addEventListener('abort', onAbort, { once: true });
            })
            : null;

        const work = (async (): Promise<ScanText> => {
            let current = 0;
            activeProgressLogger = m => {
                if (!signal?.aborted && m.status === 'recognizing text' && typeof m.progress === 'number') {
                    onProgress?.((current + m.progress) / totalPages);
                }
            };
            activeErrorLogger = err => {
                if (!signal?.aborted) console.error('Text reader:', err);
            };
            try {
                const worker = await acquireTesseractWorker(signal);
                const result: ScanText = { items: [], pageSizes: [], angles: [] };
                for (let i = 0; i < totalPages; i++) {
                    if (signal?.aborted) throw abortError();
                    current = i;
                    const { page, release } = await getPage(i);
                    try {
                        if (signal?.aborted) throw abortError();
                        const { canvas, scale } = page;
                        const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
                        if (signal?.aborted) throw abortError();
                        const blocks = (data.blocks ?? []) as unknown as OcrBlock[];
                        const size = { w: canvas.width / scale, h: canvas.height / scale };
                        const angle = pageAngle(blocks);
                        result.pageSizes.push(size);
                        result.angles.push(angle);
                        result.items.push(...ocrItems(blocks, i, scale, size, angle));
                        onProgress?.((i + 1) / totalPages);
                    } finally {
                        release?.();
                    }
                }
                return result;
            } catch (err) {
                healthy = false;
                throw err;
            }
        })();

        // Suppress unhandled rejection if timeout/abort wins the race before worker settles
        work.catch(() => {});

        try {
            return await Promise.race(aborted ? [work, tooLong, aborted] : [work, tooLong]);
        } finally {
            clearTimeout(timer);
            if (signal && onAbort) signal.removeEventListener('abort', onAbort);
            releaseTesseractWorker(healthy);
        }
    } finally {
        releaseQueue();
    }
}

/**
 * Read pictures of an invoice; `onProgress` gets 0…1 over all of them. Everything Tesseract
 * needs ships with the app (its worker, the WebAssembly core and the English model), so it
 * works under the site's content security policy, which allows no other hosts (it does allow
 * WebAssembly: 'wasm-unsafe-eval').
 */
export async function readScan(pages: OcrPage[], onProgress?: (done: number) => void, signal?: AbortSignal): Promise<ScanText> {
    return runOcrStream(
        pages.length,
        async index => ({ page: pages[index] }),
        onProgress,
        signal,
    );
}

/** Longest side, in pixels, a page is read at: about 260 dpi for an A4 page */
const READ_SIDE = 3000;
/** Small pictures are enlarged up to this much, so their letters are tall enough to read */
const MAX_ENLARGE = 2;

/** Turn a drawn page grey, with even lighting (off main thread when Workers exist), ready for reading */
async function prepare(canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortError();
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot draw the picture');
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = image.data;
    const grey = new Uint8ClampedArray(canvas.width * canvas.height);
    for (let i = 0; i < grey.length; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const even = await runEvenLighting(grey, canvas.width, canvas.height, signal);
    if (signal?.aborted) throw abortError();
    for (let i = 0; i < even.length; i++) {
        px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = even[i];
        px[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
}

function blankCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot draw the picture');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    return { canvas, ctx };
}

/** Rotate a canvas clockwise by `rotation` degrees (returns `source` untouched for 0°) */
export function rotateCanvas(source: HTMLCanvasElement, rotation: Rotation): HTMLCanvasElement {
    if (rotation === 0) return source;
    const swapped = rotation === 90 || rotation === 270;
    const { canvas, ctx } = blankCanvas(swapped ? source.height : source.width, swapped ? source.width : source.height);
    ctx.save();
    if (rotation === 90) {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
    } else if (rotation === 180) {
        ctx.translate(canvas.width, canvas.height);
        ctx.rotate(Math.PI);
    } else {
        ctx.translate(0, canvas.height);
        ctx.rotate((3 * Math.PI) / 2);
    }
    ctx.drawImage(source, 0, 0);
    ctx.restore();
    return canvas;
}

/** A photo of an invoice, drawn for reading; its page units are the photo's own pixels */
export async function photoPage(file: Blob, rotation: Rotation = 0, signal?: AbortSignal): Promise<OcrPage & { width: number; height: number }> {
    if (signal?.aborted) throw abortError();
    // Phone photos come the right way up (browsers apply their EXIF orientation, as <img> does)
    const bitmap = await createImageBitmap(file);
    let canvas: HTMLCanvasElement | null = null;
    try {
        if (signal?.aborted) throw abortError();
        const scale = Math.min(READ_SIDE / Math.max(bitmap.width, bitmap.height), MAX_ENLARGE);
        const { canvas: drawn, ctx } = blankCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, drawn.width, drawn.height);
        canvas = rotateCanvas(drawn, rotation);
        if (canvas !== drawn) drawn.width = drawn.height = 0;
        await prepare(canvas, signal);
        const swapped = rotation === 90 || rotation === 270;
        const ready = canvas;
        canvas = null;
        return {
            canvas: ready,
            scale,
            width: swapped ? bitmap.height : bitmap.width,
            height: swapped ? bitmap.width : bitmap.height,
        };
    } catch (err) {
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
        }
        throw err;
    } finally {
        bitmap.close();
    }
}

export interface ScannedPdfPagesOptions {
    maxPages?: number;
    rotation?: Rotation;
    startPage?: number;
}

export interface ReadScannedPdfOptions extends ScannedPdfPagesOptions {
    onProgress?: (done: number) => void;
    signal?: AbortSignal;
}

async function renderScannedPdfPage(
    doc: PDFDocumentProxy,
    pageNumber: number,
    rotation: Rotation,
    signal?: AbortSignal,
): Promise<OcrPage> {
    if (signal?.aborted) throw abortError();
    const page = await doc.getPage(pageNumber);
    let canvas: HTMLCanvasElement | null = null;
    try {
        if (signal?.aborted) throw abortError();
        const base = page.getViewport({ scale: 1 });
        const scale = READ_SIDE / Math.max(base.width, base.height);
        const viewport = page.getViewport({ scale });
        const { canvas: drawn, ctx } = blankCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
        canvas = drawn;
        await page.render({ canvasContext: ctx, viewport, canvas: drawn }).promise;
        page.cleanup();
        if (signal?.aborted) throw abortError();
        const rotated = rotateCanvas(drawn, rotation);
        if (rotated !== drawn) drawn.width = drawn.height = 0;
        canvas = rotated;
        await prepare(rotated, signal);
        canvas = null;
        return { canvas: rotated, scale };
    } catch (err) {
        page.cleanup();
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
        }
        throw err;
    }
}

/**
 * Stream a scanned PDF through OCR one page at a time: render → evenLighting (worker) →
 * Tesseract → release canvas. Peak RAM stays at ~1 rendered page instead of holding every
 * page in memory concurrently.
 */
export async function readScannedPdf(doc: PDFDocumentProxy, options: ReadScannedPdfOptions = {}): Promise<ScanText> {
    const maxPages = options.maxPages ?? DEFAULT_OCR_MAX_PAGES;
    const rotation: Rotation = options.rotation ?? 0;
    const startPage = Math.max(1, options.startPage ?? 1);
    const endPage = Math.min(doc.numPages, startPage + maxPages - 1);
    const total = Math.max(0, endPage - startPage + 1);

    return runOcrStream(
        total,
        async index => {
            const page = await renderScannedPdfPage(doc, startPage + index, rotation, options.signal);
            return {
                page,
                release: () => {
                    page.canvas.width = 0;
                    page.canvas.height = 0;
                },
            };
        },
        options.onProgress,
        options.signal,
    );
}

/** Pages of a scanned PDF drawn for reading; page units stay PDF points */
export async function scannedPdfPages(doc: PDFDocumentProxy, options?: ScannedPdfPagesOptions): Promise<OcrPage[]>;
export async function scannedPdfPages(doc: PDFDocumentProxy, maxPages?: number, rotation?: Rotation, startPage?: number): Promise<OcrPage[]>;
export async function scannedPdfPages(
    doc: PDFDocumentProxy,
    maxPagesOrOptions: number | ScannedPdfPagesOptions = DEFAULT_OCR_MAX_PAGES,
    rotationArg: Rotation = 0,
    startPageArg = 1,
): Promise<OcrPage[]> {
    const opts = typeof maxPagesOrOptions === 'object' && maxPagesOrOptions !== null ? maxPagesOrOptions : null;
    const maxPages = typeof maxPagesOrOptions === 'number' ? maxPagesOrOptions : (opts?.maxPages ?? DEFAULT_OCR_MAX_PAGES);
    const rotation: Rotation = opts ? (opts.rotation ?? 0) : rotationArg;
    const startPage = Math.max(1, opts ? (opts.startPage ?? 1) : startPageArg);
    const endPage = Math.min(doc.numPages, startPage + maxPages - 1);
    const pages: OcrPage[] = [];
    for (let i = startPage; i <= endPage; i++) {
        pages.push(await renderScannedPdfPage(doc, i, rotation));
    }
    return pages;
}

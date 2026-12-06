// ─── Client-side .docx → .pdf conversion for Documents Studio & StudentDetail ───
// Reuses the same docx-preview + Canvas + pdf-lib pipeline as /certificates (pages.ts),
// keeping pdf-lib and docx-preview dynamically loaded so they stay out of the main bundle.

import { abortError, loadDocxLibs } from './documentRender';
import { loadChunk } from './deployRecovery';
import { drawDocxPages } from './certificates/pages';
import { PDF_DPI } from './certificates/output';
import { yieldToMain } from './yieldToMain';

export type DocumentOutputFormat = 'docx' | 'pdf';

function canvasJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            blob => {
                if (!blob) reject(new Error('The document page could not be rendered'));
                else blob.arrayBuffer().then(buf => resolve(new Uint8Array(buf)), reject);
            },
            'image/jpeg',
            0.92,
        );
    });
}

/** Convert a single filled `.docx` ArrayBuffer into PDF bytes in the browser. */
export async function docxBufferToPdfBytes(
    docxBuffer: ArrayBuffer,
    title?: string,
    signal?: AbortSignal,
): Promise<Uint8Array> {
    if (signal?.aborted) throw abortError();
    const lib = await loadChunk(() => import('pdf-lib'));
    if (signal?.aborted) throw abortError();

    const pdf = await lib.PDFDocument.create();
    const pages = await drawDocxPages(docxBuffer, PDF_DPI);
    if (signal?.aborted) {
        for (const p of pages) p.canvas.width = p.canvas.height = 0;
        throw abortError();
    }
    try {
        for (const page of pages) {
            if (signal?.aborted) throw abortError();
            const image = await pdf.embedJpg(await canvasJpeg(page.canvas));
            pdf.addPage([page.width, page.height]).drawImage(image, {
                x: 0,
                y: 0,
                width: page.width,
                height: page.height,
            });
            page.canvas.width = page.canvas.height = 0;
        }
    } finally {
        for (const p of pages) {
            if (p.canvas.width || p.canvas.height) p.canvas.width = p.canvas.height = 0;
        }
    }
    if (title) pdf.setTitle(title);
    return pdf.save();
}

/**
 * Convert every `.docx` entry inside a generated archive ZIP to `.pdf` (preserving folders
 * and leaving non-.docx extras like `Participants.xlsx` untouched).
 */
export async function convertZipDocxToPdf(
    zipBytes: ArrayBuffer,
    options: {
        onProgress?: (done: number, total: number) => void;
        signal?: AbortSignal;
    } = {},
): Promise<ArrayBuffer> {
    const { onProgress, signal } = options;
    if (signal?.aborted) throw abortError();

    const { PizZip } = await loadDocxLibs();
    if (signal?.aborted) throw abortError();

    const sourceZip = new PizZip(zipBytes);
    const outZip = new PizZip();
    const entries = Object.values(sourceZip.files).filter(entry => !entry.dir);
    const docxEntries = entries.filter(entry => /\.docx$/i.test(entry.name));
    const total = docxEntries.length;
    let done = 0;
    onProgress?.(0, total);

    for (const entry of entries) {
        if (signal?.aborted) throw abortError();
        if (/\.docx$/i.test(entry.name)) {
            const pdfName = entry.name.replace(/\.docx$/i, '.pdf');
            const title = pdfName.split('/').pop()?.replace(/\.pdf$/i, '').replace(/_/g, ' ');
            const pdfBytes = await docxBufferToPdfBytes(entry.asArrayBuffer(), title, signal);
            outZip.file(pdfName, pdfBytes);
            done += 1;
            onProgress?.(done, total);
            if (done < total) await yieldToMain();
        } else {
            outZip.file(entry.name, entry.asArrayBuffer());
        }
    }

    if (signal?.aborted) throw abortError();
    // PDF pages embed already-compressed JPEG images: STORE avoids a synchronous DEFLATE stall
    return outZip.generate({ type: 'arraybuffer', compression: 'STORE' });
}

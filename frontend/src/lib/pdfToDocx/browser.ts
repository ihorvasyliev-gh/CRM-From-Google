// ─── PDF → Word in the browser ─────────────────────────────────
// Opens the PDF with pdf.js, copies every page, finds the fields, and writes the
// Word file. Nothing is uploaded: the file never leaves the page.

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfJs, openPdf, rectsFromOperators, textItemsFromContent } from '../pdfForms/pdfjs';
import { buildLayout, guessTitle, type RawRect, type RawTextItem } from '../pdfForms/layout';
import { safeFileName } from '../pdfForms/plan';
import type { PdfLayout } from '../pdfForms/types';
import { convertPage, type ConvertedPage } from './convert';
import { detectFields, type FieldDef, type FieldValues } from './fields';
import { filledDocx } from './fill';
import { imageToPng } from './images';
import type { DocxOptions } from './docx';

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface ConvertedForm {
    fileName: string;
    /** The form's printed title, else the file name */
    title: string;
    doc: PDFDocumentProxy;
    layout: PdfLayout;
    pages: ConvertedPage[];
    fields: FieldDef[];
}

/** Read a PDF and get it ready to fill in. `onProgress` gets pages done / total. */
export async function convertForm(bytes: Uint8Array, fileName: string, onProgress?: (done: number, total: number) => void): Promise<ConvertedForm> {
    const pdfjs = await loadPdfJs();
    const doc = await openPdf(bytes);
    try {
        // Single pass per page: reuse getOperatorList() for both layout rects and page graphics
        const pageSizes: { w: number; h: number }[] = [];
        const items: RawTextItem[] = [];
        const rects: RawRect[] = [];
        const pages: ConvertedPage[] = [];
        const pngCache = new Map<string, Uint8Array | null>();

        for (let p = 0; p < doc.numPages; p++) {
            const page = await doc.getPage(p + 1);
            try {
                const [x0, y0, x1, y1] = page.view;
                pageSizes.push({ w: x1 - x0, h: y1 - y0 });
                const [content, ops] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
                items.push(...textItemsFromContent(content, p, x0, y0));
                for (const r of rectsFromOperators(pdfjs, ops, p)) rects.push({ ...r, x: r.x - x0, y: r.y - y0 });
                pages.push(await convertPage(pdfjs, page, p, imageToPng, pngCache, ops));
            } finally {
                page.cleanup();
            }
            onProgress?.(p + 1, doc.numPages);
        }

        const layout = buildLayout(pageSizes, items, rects);
        const fields = detectFields({
            layout,
            boxes: pages.flatMap(p => p.boxes),
            shapes: pages.map(p => p.base.shapes),
            images: pages.map(p => p.base.pictures.map(pic => pic.placement)),
        });
        const title = guessTitle(layout) || fileName.replace(/\.pdf$/i, '');
        return { fileName, title, doc, layout, pages, fields };
    } catch (err) {
        void doc.loadingTask.destroy();
        throw err;
    }
}

/** The form with these values, as a Word file */
export function formDocx(form: Pick<ConvertedForm, 'pages' | 'title'>, fields: FieldDef[], values: FieldValues, opts: DocxOptions = {}): Blob {
    const bytes = filledDocx(form.pages, fields, values, { title: form.title, ...opts });
    return new Blob([bytes as BlobPart], { type: DOCX_TYPE });
}

/** "SICAP Individual Registration Form.docx" */
export function docxFileName(title: string): string {
    return `${safeFileName(title) || 'Form'}.docx`;
}

// ─── Pure PDF batch generation engine (shared by pdfWorker.ts and main-thread fallback) ───

import { FormFiller } from './fill';
import type { RowPlan } from './plan';
import type { FormField, TemplateSettings } from './types';
import { loadChunk } from '../deployRecovery';
import { yieldToMain } from '../yieldToMain';

export interface GeneratedFileBytes {
    name: string;
    type: string;
    buffer: ArrayBuffer;
}

export interface GenerateWarning {
    fileName: string;
    messages: string[];
}

export interface GenerateBytesResult {
    files: GeneratedFileBytes[];
    warnings: GenerateWarning[];
}

export interface GenerateJobInput {
    template: Uint8Array;
    fields: FormField[];
    settings: TemplateSettings;
    rows: RowPlan[];
    separate: boolean;
    combined: boolean;
    baseName: string;
}

export interface GenerateRunHooks {
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    /** Yield between forms on the main thread so painting and Cancel stay responsive; false inside a Worker. */
    yieldBetweenSteps?: boolean;
}

export function pdfAbortError(): DOMException {
    return new DOMException('Cancelled', 'AbortError');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
        return bytes.buffer;
    }
    return bytes.slice().buffer;
}

export async function generateFormsBytes(input: GenerateJobInput, hooks: GenerateRunHooks = {}): Promise<GenerateBytesResult> {
    const { template, fields, settings, rows, separate, combined, baseName } = input;
    const { onProgress, signal, yieldBetweenSteps = true } = hooks;
    if (signal?.aborted) throw pdfAbortError();

    const filler = await FormFiller.create(template);
    if (signal?.aborted) throw pdfAbortError();

    const files: GeneratedFileBytes[] = [];
    const warnings: GenerateWarning[] = [];
    // A single form needs no combined copy of itself
    const combine = combined && !(separate && rows.length === 1);
    const steps = (separate ? rows.length : 0) + (combine ? rows.length : 0);
    let done = 0;
    const step = async () => {
        done++;
        onProgress?.(done, steps);
        if (signal?.aborted) throw pdfAbortError();
        // Let the page repaint (progress bar, cancel button) between forms when running on the main thread
        if (yieldBetweenSteps) await yieldToMain();
    };

    if (separate) {
        const parts: { name: string; bytes: Uint8Array }[] = [];
        for (const row of rows) {
            const filled = await filler.fill(fields, row.values, settings);
            parts.push({ name: row.fileName, bytes: filled.bytes });
            if (filled.warnings.length) warnings.push({ fileName: row.fileName, messages: filled.warnings });
            await step();
        }
        if (parts.length === 1) {
            files.push({ name: parts[0].name, type: 'application/pdf', buffer: toArrayBuffer(parts[0].bytes) });
        } else {
            const PizZipModule = await loadChunk(() => import('pizzip'));
            const PizZip = PizZipModule.default || PizZipModule;
            const zip = new PizZip();
            // PDFs are already compressed: store them as they are
            parts.forEach(p => zip.file(p.name, p.bytes));
            const buffer = zip.generate({ type: 'arraybuffer', compression: 'STORE' }) as ArrayBuffer;
            files.push({ name: `${baseName}.zip`, type: 'application/zip', buffer });
        }
    }

    if (combine) {
        const combinedPdf = await filler.combine(
            rows.map(r => r.values),
            fields,
            settings,
            () => step(),
        );
        if (!separate) {
            rows.forEach((row, i) => {
                if (combinedPdf.warnings[i]?.length) warnings.push({ fileName: row.fileName, messages: combinedPdf.warnings[i] });
            });
        }
        files.push({
            name: `${baseName} (all ${rows.length}).pdf`,
            type: 'application/pdf',
            buffer: toArrayBuffer(combinedPdf.bytes),
        });
    }

    return { files, warnings };
}

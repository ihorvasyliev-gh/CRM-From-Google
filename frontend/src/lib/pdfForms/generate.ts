// ─── Filling many forms: one PDF per row (zipped) and/or one combined file ───
// Runs pdf-lib in a dedicated ES module Web Worker so the main thread stays smooth and
// large batches run at full speed even in background tabs; falls back to the main thread
// when Workers are unavailable (e.g. tests) or fail to start.

import type { RowPlan } from './plan';
import type { FormField, TemplateSettings } from './types';
import {
    generateFormsBytes,
    pdfAbortError,
    type GenerateBytesResult,
    type GenerateJobInput,
    type GenerateWarning,
} from './generateCore';
import type { PdfWorkerMessage } from './pdfWorker';

export interface GenerateOptions {
    separate: boolean;
    combined: boolean;
    /** Base name for the zip / combined file (no extension) */
    baseName: string;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
}

export interface GeneratedFile {
    name: string;
    blob: Blob;
}

export interface GenerateResult {
    files: GeneratedFile[];
    /** Per form: warnings raised while drawing (text shortened, characters replaced) */
    warnings: GenerateWarning[];
}

function toGenerateResult(result: GenerateBytesResult): GenerateResult {
    return {
        files: result.files.map(file => ({
            name: file.name,
            blob: new Blob([file.buffer], { type: file.type }),
        })),
        warnings: result.warnings,
    };
}

export async function generateForms(
    template: Uint8Array,
    fields: FormField[],
    settings: TemplateSettings,
    rows: RowPlan[],
    opts: GenerateOptions,
): Promise<GenerateResult> {
    if (opts.signal?.aborted) throw pdfAbortError();

    const input: GenerateJobInput = {
        template,
        fields,
        settings,
        rows,
        separate: opts.separate,
        combined: opts.combined,
        baseName: opts.baseName,
    };

    const runInMainThread = () =>
        generateFormsBytes(input, {
            onProgress: opts.onProgress,
            signal: opts.signal,
            yieldBetweenSteps: true,
        }).then(toGenerateResult);

    if (typeof Worker === 'undefined') {
        return runInMainThread();
    }

    let worker: Worker;
    try {
        worker = new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' });
    } catch {
        return runInMainThread();
    }

    return new Promise<GenerateResult>((resolve, reject) => {
        let started = false;
        const finish = () => {
            worker.terminate();
            opts.signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
            finish();
            reject(pdfAbortError());
        };
        opts.signal?.addEventListener('abort', onAbort);

        worker.onmessage = ({ data }: MessageEvent<PdfWorkerMessage>) => {
            if (data.type === 'started') {
                started = true;
            } else if (data.type === 'progress') {
                opts.onProgress?.(data.done, data.total);
            } else if (data.type === 'done') {
                finish();
                resolve(toGenerateResult({ files: data.files, warnings: data.warnings }));
            } else {
                finish();
                reject(new Error(data.message));
            }
        };

        worker.onerror = event => {
            event.preventDefault();
            finish();
            if (started) {
                reject(new Error(event.message || 'PDF generation stopped unexpectedly'));
            } else {
                runInMainThread().then(resolve, reject);
            }
        };

        // Copy template (not transfer) so main-thread fallback remains intact if the worker fails to boot
        worker.postMessage(input);
    });
}

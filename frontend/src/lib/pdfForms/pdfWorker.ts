// Runs pdf-lib form filling & ZIP assembly off the main thread so the UI stays responsive
// and large batches keep full speed when the tab is in the background. See generate.ts.
import { generateFormsBytes, type GenerateBytesResult, type GenerateJobInput } from './generateCore';

export type PdfWorkerMessage =
    | { type: 'started' }
    | { type: 'progress'; done: number; total: number }
    | { type: 'done'; files: GenerateBytesResult['files']; warnings: GenerateBytesResult['warnings'] }
    | { type: 'error'; message: string };

const post = (message: PdfWorkerMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

/** Progress is posted at most this often; the last step is always reported. */
const PROGRESS_EVERY_MS = 50;

self.onmessage = async (event: MessageEvent<GenerateJobInput>) => {
    post({ type: 'started' });
    let lastPost = 0;
    try {
        const { files, warnings } = await generateFormsBytes(event.data, {
            yieldBetweenSteps: false,
            onProgress: (done, total) => {
                const now = performance.now();
                if (done === total || now - lastPost >= PROGRESS_EVERY_MS) {
                    lastPost = now;
                    post({ type: 'progress', done, total });
                }
            },
        });
        post(
            { type: 'done', files, warnings },
            files.map(file => file.buffer),
        );
    } catch (err) {
        post({ type: 'error', message: err instanceof Error ? err.message : 'PDF generation failed' });
    }
};

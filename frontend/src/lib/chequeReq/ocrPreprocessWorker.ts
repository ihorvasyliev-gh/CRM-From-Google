// Runs OCR lighting normalization (`evenLighting`) off the main thread so preparing
// 3000px (~6.3M pixel) scans and phone photos never causes UI freezes. See ocr.ts.
import { evenLighting } from './evenLighting';

export interface OcrPreprocessRequest {
    id: number;
    grey: ArrayBuffer;
    width: number;
    height: number;
}

export type OcrPreprocessResponse =
    | { id: number; ok: true; even: ArrayBuffer }
    | { id: number; ok: false; message: string };

self.onmessage = (event: MessageEvent<OcrPreprocessRequest>) => {
    const { id, grey, width, height } = event.data;
    try {
        const even = evenLighting(new Uint8ClampedArray(grey), width, height);
        const buf =
            even.byteOffset === 0 && even.byteLength === even.buffer.byteLength && even.buffer instanceof ArrayBuffer
                ? even.buffer
                : even.slice().buffer;
        const msg: OcrPreprocessResponse = { id, ok: true, even: buf };
        self.postMessage(msg, { transfer: [buf] });
    } catch (err) {
        const msg: OcrPreprocessResponse = {
            id,
            ok: false,
            message: err instanceof Error ? err.message : 'OCR preprocessing failed',
        };
        self.postMessage(msg);
    }
};

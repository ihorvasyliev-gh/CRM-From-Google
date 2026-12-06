/** Side, in pixels, of the squares the paper's brightness is measured over */
const LIGHT_CELL = 24;

/**
 * Grey levels with the lighting evened out: each pixel is divided by the brightness of the
 * paper around it (a shadow across a photo, a yellowed scan), then the contrast is stretched
 * so the ink is black. Returns the new grey levels.
 *
 * Pure typed-array algorithm with no DOM dependencies so it runs in `ocrPreprocessWorker.ts`
 * off the main thread (and directly on the main thread as fallback / in unit tests).
 */
export function evenLighting(grey: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
    // Paper brightness on a coarse grid: the mean of each cell, then the brightest of each 3×3
    // (so text doesn't darken it) and a light blur
    const cw = Math.max(1, Math.ceil(width / LIGHT_CELL));
    const ch = Math.max(1, Math.ceil(height / LIGHT_CELL));
    const mean = new Float32Array(cw * ch);
    const count = new Float32Array(cw * ch);
    for (let y = 0; y < height; y++) {
        const row = Math.floor(y / LIGHT_CELL) * cw;
        for (let x = 0; x < width; x++) {
            const c = row + Math.floor(x / LIGHT_CELL);
            mean[c] += grey[y * width + x];
            count[c]++;
        }
    }
    for (let c = 0; c < mean.length; c++) mean[c] /= count[c] || 1;
    const around = (src: Float32Array, pick: (values: number[]) => number) => {
        const out = new Float32Array(src.length);
        for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
                const values: number[] = [];
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const yy = y + dy;
                        const xx = x + dx;
                        if (yy >= 0 && yy < ch && xx >= 0 && xx < cw) values.push(src[yy * cw + xx]);
                    }
                }
                out[y * cw + x] = pick(values);
            }
        }
        return out;
    };
    const paper = around(
        around(mean, v => Math.max(...v)),
        v => v.reduce((a, b) => a + b, 0) / v.length,
    );

    // Divide by the paper (interpolated between cell centres), and count the result's levels
    const flat = new Uint8ClampedArray(grey.length);
    const histogram = new Uint32Array(256);
    for (let y = 0; y < height; y++) {
        const gy = Math.min(Math.max((y + 0.5) / LIGHT_CELL - 0.5, 0), ch - 1);
        const y0 = Math.floor(gy);
        const y1 = Math.min(y0 + 1, ch - 1);
        const fy = gy - y0;
        for (let x = 0; x < width; x++) {
            const gx = Math.min(Math.max((x + 0.5) / LIGHT_CELL - 0.5, 0), cw - 1);
            const x0 = Math.floor(gx);
            const x1 = Math.min(x0 + 1, cw - 1);
            const fx = gx - x0;
            const top = paper[y0 * cw + x0] * (1 - fx) + paper[y0 * cw + x1] * fx;
            const bottom = paper[y1 * cw + x0] * (1 - fx) + paper[y1 * cw + x1] * fx;
            const v = (grey[y * width + x] / Math.max(1, top * (1 - fy) + bottom * fy)) * 255;
            flat[y * width + x] = v;
            histogram[flat[y * width + x]]++;
        }
    }
    // Stretch: the darkest 1% becomes black, near-white paper becomes white
    let dark = 0;
    for (let seen = 0; dark < 255 && seen + histogram[dark] < grey.length * 0.01; dark++) seen += histogram[dark];
    const span = Math.max(1, 235 - dark);
    for (let i = 0; i < flat.length; i++) flat[i] = ((flat[i] - dark) / span) * 255;
    return flat;
}

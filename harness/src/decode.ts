// Finds the QR payload in one tile of a screenshot. Deterministic; jsQR is the only dependency.
import jsQRModule from 'jsqr';
import type { PNG } from 'pngjs';
import { cropRgba, qrCrop, type Rect } from './crop.js';

// jsqr is CommonJS with a TypeScript `export default`; under NodeNext the function is on .default.
const jsQR = jsQRModule.default;

/** jsQR's payload for the QR code in `rect` of the screenshot, or null if it finds none. */
export function decodeQr(png: Pick<PNG, 'width' | 'data'>, rect: Rect): string | null {
  return jsQR(cropRgba(png, rect), rect.width, rect.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/** Crop and decode one tile: the step every Tick repeats for every arm. */
export function decodeTile(png: Pick<PNG, 'width' | 'height' | 'data'>, tile: Rect): string | null {
  return decodeQr(png, qrCrop(tile, png));
}

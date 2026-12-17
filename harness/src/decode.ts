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

/** The page's reference clock: its canvas rect plus a margin, clamped to the image. */
export function decodeRef(png: Pick<PNG, 'width' | 'height' | 'data'>, ref: Rect, margin = 8): string | null {
  const x0 = Math.max(0, Math.floor(ref.x) - margin);
  const y0 = Math.max(0, Math.floor(ref.y) - margin);
  const x1 = Math.min(png.width, Math.ceil(ref.x + ref.width) + margin);
  const y1 = Math.min(png.height, Math.ceil(ref.y + ref.height) + margin);
  return decodeQr(png, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
}

/** Crop and decode one tile: the step every Tick repeats for every arm. */
export function decodeTile(png: Pick<PNG, 'width' | 'height' | 'data'>, tile: Rect): string | null {
  return decodeQr(png, qrCrop(tile, png));
}

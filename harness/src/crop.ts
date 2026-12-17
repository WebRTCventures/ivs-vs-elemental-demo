// Where a tile's QR code is in a screenshot, and the pixels to hand to jsQR. Pure functions.
import { FRAME, QR_BOX } from '../../source/src/layout.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CROP_MARGIN = 8; // tile pixels around the scaled QR box

/** QR_BOX scaled from the 1920-wide frame to the tile, plus a margin, clamped to the image. */
export function qrCrop(tile: Rect, image: { width: number; height: number }, margin = CROP_MARGIN): Rect {
  const s = tile.width / FRAME.width;
  const x0 = Math.max(0, Math.floor(tile.x + QR_BOX.x * s) - margin);
  const y0 = Math.max(0, Math.floor(tile.y + QR_BOX.y * s) - margin);
  const x1 = Math.min(image.width, Math.ceil(tile.x + (QR_BOX.x + QR_BOX.size) * s) + margin);
  const y1 = Math.min(image.height, Math.ceil(tile.y + (QR_BOX.y + QR_BOX.size) * s) + margin);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Copies an RGBA region out of a decoded PNG, row by row, for jsQR. */
export function cropRgba(img: { width: number; data: Uint8Array }, r: Rect): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.width * r.height * 4);
  for (let row = 0; row < r.height; row++) {
    const from = ((r.y + row) * img.width + r.x) * 4;
    out.set(img.data.subarray(from, from + r.width * 4), row * r.width * 4);
  }
  return out;
}

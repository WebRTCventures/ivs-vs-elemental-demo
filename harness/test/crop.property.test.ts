import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FRAME, QR_BOX } from '../../source/src/layout.js';
import { qrCrop } from '../src/crop.js';
import { RUNS } from './generators.js';

describe('QR crop', () => {
  // Feature: latency-harness, Property 7: The crop holds the whole scaled QR box and stays in the image
  it('Property 7: the crop holds the whole scaled QR box and stays in the image', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 1920 }),
        fc.integer({ min: 0, max: 2000 }),
        fc.integer({ min: 0, max: 2000 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (w, x, y, padW, padH) => {
          const tile = { x, y, width: w, height: (w * 9) / 16 };
          const image = { width: Math.ceil(x + w) + padW, height: Math.ceil(y + tile.height) + padH };
          const r = qrCrop(tile, image);
          const s = w / FRAME.width;
          const box = { x0: x + QR_BOX.x * s, y0: y + QR_BOX.y * s, x1: x + (QR_BOX.x + QR_BOX.size) * s, y1: y + (QR_BOX.y + QR_BOX.size) * s };
          expect(r.x).toBeGreaterThanOrEqual(0);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.width).toBeLessThanOrEqual(image.width);
          expect(r.y + r.height).toBeLessThanOrEqual(image.height);
          expect(r.x).toBeLessThanOrEqual(box.x0);
          expect(r.y).toBeLessThanOrEqual(box.y0);
          expect(r.x + r.width).toBeGreaterThanOrEqual(box.x1);
          expect(r.y + r.height).toBeGreaterThanOrEqual(box.y1);
          for (const v of [r.x, r.y, r.width, r.height]) expect(Number.isInteger(v)).toBe(true);
        },
      ),
      RUNS,
    );
  });
});

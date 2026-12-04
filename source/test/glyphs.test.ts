import { describe, expect, it } from 'vitest';
import { type GrayImage, buildTemplates, crop, readClock } from '../src/glyphs.js';

// Synthetic "font": each digit d is a 6x10 cell with a distinct pattern of lit pixels.
const CELL_W = 6, CELL_H = 10, X0 = 4, Y0 = 3, W = 4 + 12 * CELL_W + 4, H = CELL_H + 6;
const glyph = (d: number, x: number, y: number) => (x * 7 + y * 3 + d * 11) % 10 < 5 || d === 8;

function frame(text: string): GrayImage {
  const data = new Uint8Array(W * H);
  [...text].forEach((ch, i) => {
    for (let y = 0; y < CELL_H; y++) {
      for (let x = 0; x < CELL_W; x++) {
        const lit = /[0-9]/.test(ch) ? glyph(Number(ch), x, y) : (x === 2 && (y === 3 || y === 7));
        if (lit) data[(Y0 + y) * W + X0 + i * CELL_W + x] = 255;
      }
    }
  });
  return { width: W, height: H, data };
}

const templates = buildTemplates(
  [...Array(10).keys()].map((d) => frame(`${d}${d}:${d}${d}:${d}${d}.${d}${d}${d}`)),
);

describe('clock glyph reader', () => {
  it('finds the band and the cell advance from the 8 template', () => {
    expect(templates.band).toEqual({ x0: X0, x1: X0 + 12 * CELL_W, y0: Y0, y1: Y0 + CELL_H });
    expect(templates.advance).toBe(CELL_W);
  });

  it('reads a clock exactly', () => {
    for (const text of ['22:17:47.447', '00:00:00.000', '19:58:36.120']) {
      const r = readClock(crop(frame(text), templates.band), templates);
      expect(r).toMatchObject({ ok: true, text });
    }
  });

  it('refuses to guess when a cell matches no digit well', () => {
    const img = crop(frame('22:17:47.447'), templates.band);
    // Blank out cell 4 (the second minute digit).
    for (let y = 0; y < img.height; y++) img.data.fill(128, y * img.width + 4 * CELL_W, y * img.width + 5 * CELL_W);
    expect(readClock(img, templates)).toEqual({ ok: false, reason: 'clock-unreadable', cell: 4 });
  });
});

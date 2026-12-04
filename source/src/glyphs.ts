// Reads the burned-in clock digits by comparing them with reference glyphs rendered by the same
// drawtext filter. The font, size and position are fixed, so this is exact where OCR guesses.
// Pure functions on grayscale images.

export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array; // one byte per pixel, row-major
}

export interface Band {
  x0: number; // inclusive
  x1: number; // exclusive
  y0: number;
  y1: number;
}

export interface ClockTemplates {
  /** Where the clock text sits in the full frame. */
  band: Band;
  /** Width of one character cell in pixels (monospaced font). */
  advance: number;
  /** digits[d] = the band, cropped from a frame showing "dd:dd:dd.ddd". */
  digits: GrayImage[];
}

export type ClockRead =
  | { ok: true; text: string; minMargin: number }
  | { ok: false; reason: 'clock-unreadable'; cell: number };

const CHARS = 12; // HH:MM:SS.mmm
const DIGIT_CELLS = [0, 1, 3, 4, 6, 7, 9, 10, 11];
const TEXT_THRESHOLD = 128; // the clock is white on black

export function crop(img: GrayImage, b: Band): GrayImage {
  const width = b.x1 - b.x0;
  const height = b.y1 - b.y0;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    data.set(img.data.subarray((b.y0 + y) * img.width + b.x0, (b.y0 + y) * img.width + b.x1), y * width);
  }
  return { width, height, data };
}

/** Bounding box of the bright pixels in the "8" template (8 lights up the most of every cell). */
export function textBand(eight: GrayImage): Band {
  let x0 = eight.width, x1 = -1, y0 = eight.height, y1 = -1;
  for (let y = 0; y < eight.height; y++) {
    for (let x = 0; x < eight.width; x++) {
      if (eight.data[y * eight.width + x] > TEXT_THRESHOLD) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('clock template is blank: drawtext rendered nothing');
  return { x0, x1: x1 + 1, y0, y1: y1 + 1 };
}

/** Full-frame templates for digits 0-9 -> band-cropped templates. */
export function buildTemplates(fullFrames: GrayImage[]): ClockTemplates {
  if (fullFrames.length !== 10) throw new Error('need one template per digit 0-9');
  const band = textBand(fullFrames[8]);
  return { band, advance: (band.x1 - band.x0) / CHARS, digits: fullFrames.map((f) => crop(f, band)) };
}

function cellSad(a: GrayImage, b: GrayImage, x0: number, x1: number): number {
  let sum = 0;
  for (let y = 0; y < a.height; y++) {
    const row = y * a.width;
    for (let x = x0; x < x1; x++) sum += Math.abs(a.data[row + x] - b.data[row + x]);
  }
  return sum;
}

/**
 * Reads "HH:MM:SS.mmm" from a band-cropped frame. For each digit cell, the template with the
 * lowest sum of absolute differences wins. If the runner-up isn't at least minMargin times worse,
 * the cell is ambiguous and the read fails rather than guessing.
 */
export function readClock(band: GrayImage, t: ClockTemplates, minMargin = 1.5): ClockRead {
  const chars = '00:00:00.000'.split('');
  let worst = Infinity;
  for (const cell of DIGIT_CELLS) {
    const x0 = Math.round(cell * t.advance);
    const x1 = Math.min(band.width, Math.round((cell + 1) * t.advance));
    const scores = t.digits.map((d) => cellSad(band, d, x0, x1));
    const best = scores.indexOf(Math.min(...scores));
    const runnerUp = Math.min(...scores.filter((_, i) => i !== best));
    const margin = scores[best] === 0 ? Infinity : runnerUp / scores[best];
    if (!(margin >= minMargin)) return { ok: false, reason: 'clock-unreadable', cell };
    worst = Math.min(worst, margin);
    chars[cell] = String(best);
  }
  return { ok: true, text: chars.join(''), minMargin: worst };
}

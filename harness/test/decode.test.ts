// Crop and decode each tile of two fixture screenshots, exactly as a Tick does.
//   synthetic-grid.png     made by make-synthetic.ts: full resolution, a 480p downscale, no QR code, a 720p downscale
//   synthetic-invalid.png  made by make-synthetic.ts: one tile with a QR code reading "hello"
//   live-grid.png          a real npm run probe screenshot from a live run (A 1080p, B 1080p, C 720p), status line cropped
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { describe, expect, test } from 'vitest';
import { decodeRef, decodeTile } from '../src/decode.js';
import { REF_SIZE } from '../src/refclock.js';
import { failReason, makeSample, refTime } from '../src/sample.js';

const fixture = (name: string) => PNG.sync.read(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
/** Where index.html puts the tiles (8 px padding, 20 px label, 12 px gap). */
const TILE = { A: { x: 8, y: 28 }, B: { x: 660, y: 28 }, C: { x: 8, y: 420 }, D: { x: 660, y: 420 } };
const tile = (k: keyof typeof TILE) => ({ ...TILE[k], width: 640, height: 360 });
const REF = { x: 1312, y: 28, width: REF_SIZE, height: REF_SIZE }; // the #ref canvas, in the third column
const T_CAPTURE = 1797600660040; // 60 ms before the fixture's reference clock
const sample = (qrText: string | null, tRef: number | null) =>
  makeSample({ runId: '20261218T153000Z', arm: 'A', tCapture: T_CAPTURE, tRef, qrText, playerReportedMs: null, renditionHeight: null });

describe('synthetic grid', () => {
  const png = fixture('synthetic-grid.png');

  test('the fixture has the measure script viewport size', () => {
    expect([png.width, png.height]).toEqual([1428, 820]);
  });

  test('the reference clock decodes, and is accepted 60 ms after t_capture', () => {
    expect(decodeRef(png, REF)).toBe('1797600660100');
    expect(refTime(decodeRef(png, REF), T_CAPTURE)).toBe(1797600660100);
  });

  test('tile A decodes to its payload at full resolution', () => {
    expect(decodeTile(png, tile('A'))).toBe('1797600657001');
  });

  test('tile B decodes to its payload after a 480p downscale', () => {
    const text = decodeTile(png, tile('B'));
    expect(text).toBe('1797600655410');
    // latency = reference clock - frame = 1797600660100 - 1797600655410, not t_capture - frame
    expect(sample(text, 1797600660100)).toMatchObject({ decodeOk: true, latencyMs: 4690 });
    expect(sample(text, null)).toMatchObject({ decodeOk: false, latencyMs: null }); // no reference clock
  });

  test('tile C has no QR code: a failed sample, kept', () => {
    const text = decodeTile(png, tile('C'));
    expect(text).toBeNull();
    expect(sample(text, 1797600660100)).toMatchObject({ decodeOk: false, tFrame: null, latencyMs: null });
  });

  test('tile D decodes to its payload after the stage\'s 720p downscale', () => {
    const text = decodeTile(png, tile('D'));
    expect(text).toBe('1797600659850');
    expect(sample(text, 1797600660100)).toMatchObject({ decodeOk: true, latencyMs: 250 });
  });
});

describe('synthetic invalid', () => {
  const png = fixture('synthetic-invalid.png');

  test('a QR code that isn\'t a payload is rejected as not-a-number', () => {
    const text = decodeTile(png, tile('A'));
    expect(text).toBe('hello');
    expect(failReason(text, 1797600660100)).toMatch(/not-a-number/);
    expect(sample(text, 1797600660100)).toMatchObject({ decodeOk: false, latencyMs: null });
  });

  test('its clock decodes too', () => {
    expect(decodeRef(png, REF)).toBe('1797600660100');
  });
});

describe('live grid (captured before the reference clock existed)', () => {
  const png = fixture('live-grid.png');
  // The payloads read from the tiles when the screenshot was taken. Their clocks read 18:22:15.640,
  // 18:22:11.873 and 18:21:52.640 UTC.
  const expected = { A: '1797531735640', B: '1797531731874', C: '1797531712640' } as const;

  test.each(Object.entries(expected))('tile %s decodes to its recorded payload', (arm, payload) => {
    expect(decodeTile(png, tile(arm as keyof typeof TILE))).toBe(payload);
  });

  test('all three came from one screenshot: frame times within the arms\' latency range of each other', () => {
    const frames = Object.values(expected).map(Number);
    expect(Math.max(...frames) - Math.min(...frames)).toBeLessThan(60_000);
  });
});

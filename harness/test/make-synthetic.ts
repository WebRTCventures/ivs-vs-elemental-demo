// Regenerates test/fixtures/synthetic-grid.png: a 1320x820 screenshot of the 2x2 tile layout, drawn
// on a canvas instead of from video. Run by hand in the dev shell: npx tsx test/make-synthetic.ts
//   A (8, 28)     full-resolution frame, QR code with SYNTHETIC.A
//   B (660, 28)   the same frame through a 854x480 downscale (the 480p rendition), SYNTHETIC.B
//   C (8, 420)    colour bars, no QR code
//   D (660, 420)  a QR code reading "hello" (decodes, but isn't a payload). The page leaves this cell for
//                 the reference clock; D exists only in the fixture, and its QR code is at the far right
//   ref (660, 420) the page's reference clock, drawn by refclock.ts, on top of D's left corner
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import QRCode from 'qrcode';
import { FRAME, QR_BOX } from '../../source/src/layout.js';
import { REF_MODULE_PX, REF_SIZE, refModules } from '../src/refclock.js';
import { VIEWPORT } from '../src/session.js';

export const SYNTHETIC = { A: '1797600657001', B: '1797600655410', D: 'hello', REF: '1797600660100' } as const;
export const REF_AT = { x: 660, y: 420 } as const; // where index.html puts the #ref canvas with three arms
export const TILES = { A: { x: 8, y: 28 }, B: { x: 660, y: 28 }, C: { x: 8, y: 420 }, D: { x: 660, y: 420 } } as const;
const OUT = fileURLToPath(new URL('./fixtures/synthetic-grid.png', import.meta.url));

/** The QR module matrix at level H, as the source's qrencode filter uses. */
function modules(text: string): boolean[][] {
  const { modules: m } = QRCode.create(text, { errorCorrectionLevel: 'H' });
  return Array.from({ length: m.size }, (_, r) => Array.from({ length: m.size }, (_, c) => !!m.get(r, c)));
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
// tsx (esbuild) wraps named functions in __name(), which the page doesn't have: make it a no-op.
await page.setContent('<body style="margin:0;background:#111"><canvas id="c"></canvas></body>');
await page.evaluate('window.__name = (f) => f');
await page.evaluate(
  ({ frame, box, tiles, qr, viewport, ref }) => {
    const make = (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: w, height: h });
    /** A 1920x1080 frame: seven colour bars, and the QR box (white quiet zone, black modules) if given. */
    const drawFrame = (code: boolean[][] | null) => {
      const f = make(frame.width, frame.height);
      const g = f.getContext('2d')!;
      ['#ff2000', '#00d800', '#ffee00', '#0020ff', '#ff20ff', '#00e8ff', '#808080'].forEach((col, i, all) => {
        g.fillStyle = col;
        g.fillRect((i * frame.width) / all.length, 0, frame.width / all.length + 1, frame.height);
      });
      if (code) {
        g.fillStyle = '#fff';
        g.fillRect(box.x, box.y, box.size, box.size);
        const px = box.size / (code.length + 8); // 4-module quiet zone on each side
        g.fillStyle = '#000';
        code.forEach((row, r) => row.forEach((on, c) => on && g.fillRect(box.x + (c + 4) * px, box.y + (r + 4) * px, px, px)));
      }
      return f;
    };
    const out = document.getElementById('c') as HTMLCanvasElement;
    Object.assign(out, { width: viewport.width, height: viewport.height });
    const g = out.getContext('2d')!;
    g.fillStyle = '#111';
    g.fillRect(0, 0, out.width, out.height);
    g.imageSmoothingEnabled = true; // as a video element scales a frame
    g.drawImage(drawFrame(qr.A), tiles.A.x, tiles.A.y, 640, 360);
    const r480 = make(854, 480);
    r480.getContext('2d')!.drawImage(drawFrame(qr.B), 0, 0, 854, 480);
    g.drawImage(r480, tiles.B.x, tiles.B.y, 640, 360);
    g.drawImage(drawFrame(null), tiles.C.x, tiles.C.y, 640, 360);
    g.drawImage(drawFrame(qr.D), tiles.D.x, tiles.D.y, 640, 360);
    // The reference clock exactly as refclock.ts draws it (drawRef isn't importable into the page).
    g.fillStyle = '#fff';
    g.fillRect(ref.at.x, ref.at.y, ref.size, ref.size);
    g.fillStyle = '#000';
    ref.modules.forEach((row, r) =>
      row.forEach((on, c) => on && g.fillRect(ref.at.x + (c + 4) * ref.px, ref.at.y + (r + 4) * ref.px, ref.px, ref.px)),
    );
  },
  { frame: FRAME, box: QR_BOX, tiles: TILES, qr: { A: modules(SYNTHETIC.A), B: modules(SYNTHETIC.B), D: modules(SYNTHETIC.D) }, viewport: VIEWPORT,
    ref: { at: REF_AT, size: REF_SIZE, px: REF_MODULE_PX, modules: refModules(SYNTHETIC.REF) } },
);
await page.screenshot({ path: OUT, type: 'png' });
await browser.close();
console.log(`wrote ${OUT}`);

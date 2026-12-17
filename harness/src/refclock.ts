// The page's own clock: a QR code of Date.now(), redrawn every frame, next to the tiles. One
// screenshot holds it and every tile from the same composited frame, so the subtraction doesn't
// depend on when the screenshot was taken.
import QRCode from 'qrcode';

export const REF_MODULE_PX = 4;
/** QR version 1 (21 modules, room for 34 digits at level M) plus a 4-module quiet zone on each side. */
export const REF_SIZE = (21 + 8) * REF_MODULE_PX; // 116 px

/** The modules of the reference clock's QR code for one value. */
export function refModules(text: string): boolean[][] {
  const { modules: m } = QRCode.create(text, { errorCorrectionLevel: 'M', version: 1 });
  return Array.from({ length: m.size }, (_, r) => Array.from({ length: m.size }, (_, c) => !!m.get(r, c)));
}

/** Draws a QR code at (x, y): white square, black modules, REF_MODULE_PX per module. */
export function drawRef(g: CanvasRenderingContext2D, modules: boolean[][], x = 0, y = 0) {
  g.fillStyle = '#fff';
  g.fillRect(x, y, REF_SIZE, REF_SIZE);
  g.fillStyle = '#000';
  modules.forEach((row, r) =>
    row.forEach((on, c) => on && g.fillRect(x + (c + 4) * REF_MODULE_PX, y + (r + 4) * REF_MODULE_PX, REF_MODULE_PX, REF_MODULE_PX)),
  );
}

/** Redraws the canvas with the current time before every frame the browser paints. */
export function startRefClock(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = REF_SIZE;
  const g = canvas.getContext('2d')!;
  const tick = () => {
    drawRef(g, refModules(String(Date.now())));
    requestAnimationFrame(tick);
  };
  tick();
}

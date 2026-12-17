// A 30-second setup check before a Run, and the tool for the spikes: codecs, playing state,
// screenshot time, one decode per tile, one saved screenshot. Usage: npm run probe
// It does the Measure_Script's preflight, browser and start steps, then measures nothing over time.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import jsQRModule from 'jsqr';
import { chromium, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { parsePayload } from '../../source/src/payload.js';
import type { PlayersConfig } from './arms.js';
import { cropRgba, qrCrop, type Rect } from './crop.js';
import type { ArmState, HarnessApi } from './players.js';
import { startServer } from './server.js';

const START_TIMEOUT_S = 60;
const MAX_SKEW_MS = 600_000; // as sample.ts will use: rejects garbage, keeps multi-minute delays
const VIEWPORT = { width: 1320, height: 820 };
const SHOTS = 20;
const CODECS = ['video/mp4; codecs="avc1.4D401F"', 'video/mp4; codecs="avc1.4D4028"', 'audio/mp4; codecs="mp4a.40.2"'];
const HARNESS = fileURLToPath(new URL('../', import.meta.url));
// jsqr is CommonJS with a TypeScript `export default`; under NodeNext the function is on .default.
const jsQR = jsQRModule.default;

function fail(message: string): never {
  console.error(`probe: ${message}`);
  process.exit(1);
}

// --- Preflight -------------------------------------------------------------------------------------

/** The npm playwright package looks for exactly one browser revision: the Nix one must match it. */
function checkPlaywrightVersion(): string {
  const installed: string = createRequire(import.meta.url)('playwright/package.json').version;
  const nix = process.env.PLAYWRIGHT_NIX_VERSION;
  if (!nix) console.warn("warning: PLAYWRIGHT_NIX_VERSION isn't set (not in the dev shell?); using Playwright's own browsers");
  else if (nix !== installed)
    fail(`playwright is ${installed} but the dev shell's browsers are for ${nix}: set "playwright": "${nix}" in harness/package.json and run npm install`);
  return installed;
}

function ffmpegVersion(): string {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const v = r.status === 0 ? r.stdout.split('\n')[0].split(' ')[2] : undefined;
  if (!v) console.warn('warning: ffmpeg not found on PATH; recording its version as unknown');
  return v ?? 'unknown';
}

async function bundle() {
  await build({
    entryPoints: [`${HARNESS}src/players.ts`],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    outfile: `${HARNESS}dist/players.js`,
    logLevel: 'warning',
  });
}

// --- Browser and start -----------------------------------------------------------------------------

type HarnessState = ReturnType<HarnessApi['state']>;
const readState = (page: Page) => page.evaluate(() => window.harness?.state() ?? { visibility: document.visibilityState, arms: [] });
const readError = (page: Page) => page.evaluate(() => window.harness?.error ?? null);

/** Every arm playing on two polls in a row, or the timeout: the arms that never played. */
async function waitForPlaying(page: Page, arms: string[], timeoutS: number): Promise<HarnessState> {
  const deadline = Date.now() + timeoutS * 1000;
  let streak = 0;
  let s: HarnessState = { visibility: 'visible', arms: [] };
  while (Date.now() < deadline) {
    await page.waitForTimeout(1000);
    s = await readState(page);
    const all = arms.every((a) => s.arms.find((x) => x.arm === a)?.playing);
    streak = all ? streak + 1 : 0;
    if (streak >= 2) return s;
  }
  const notPlaying = arms.filter((a) => !s.arms.find((x) => x.arm === a)?.playing);
  const error = await readError(page);
  throw new Error(`not playing after ${timeoutS} s: ${notPlaying.join(', ')}${error ? ` (${error})` : ''}`);
}

/** Each tile's video rect in CSS pixels, which equal screenshot pixels at a device scale factor of 1. */
const tileRects = (page: Page) =>
  page.$$eval('video[data-arm]', (vs) =>
    vs.map((v) => {
      const r = v.getBoundingClientRect();
      return { arm: (v as HTMLVideoElement).dataset.arm!, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
    }),
  );

// --- Decode ----------------------------------------------------------------------------------------

function decodeQr(png: PNG, rect: Rect): string | null {
  return jsQR(cropRgba(png, rect), rect.width, rect.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/** Share of pixels in the tile that aren't near-black: about 0 % means the screenshot has no video. */
function nonBlackShare(png: PNG, r: Rect): number {
  let lit = 0;
  for (let y = r.y; y < r.y + r.height; y++)
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * png.width + x) * 4;
      if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 48) lit++;
    }
  return lit / (r.width * r.height);
}

const pct = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
const runId = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

// --- Main ------------------------------------------------------------------------------------------

const playwrightVersion = checkPlaywrightVersion();
const configPath = `${HARNESS}players.json`;
if (!existsSync(configPath)) fail('no players.json: run npm run config first');
let config: PlayersConfig;
try {
  config = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (e) {
  fail(`players.json: ${(e as Error).message}`);
}
const ffmpeg = ffmpegVersion();
await bundle();

const server = await startServer(0, configPath);
const browser = await chromium.launch({ headless: false }).catch((e: Error) => {
  void server.close();
  fail(`${e.message.split('\n')[0]}\nThe harness needs a desktop session (X11, Wayland or macOS) for headed Chromium.`);
});
let ok = true;
// Why the page went away, if it did, so the error says that instead of Playwright's "Target closed".
let gone: string | null = null;
browser.on('disconnected', () => (gone ??= 'Chromium exited'));
try {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('crash', () => (gone ??= 'the page crashed'));
  page.on('close', () => (gone ??= 'the browser window was closed'));
  page.on('console', (m) => m.type() === 'error' && console.log(`page console error: ${m.text()}`));
  await page.goto(server.url);

  console.log(`run ${runId}  chromium ${browser.version()}  playwright ${playwrightVersion}  ffmpeg ${ffmpeg}`);
  const codecs = await page.evaluate((types) => types.map((t) => [t, MediaSource.isTypeSupported(t)] as const), CODECS);
  for (const [t, yes] of codecs) console.log(`isTypeSupported(${t}): ${yes}`);

  const arms = config.arms.map((a) => a.arm);
  let state: HarnessState;
  try {
    state = await waitForPlaying(page, arms, START_TIMEOUT_S);
  } catch (e) {
    if (gone) throw e;
    ok = false;
    console.log(`start: ${(e as Error).message}`);
    state = await readState(page);
  }
  const printArm = (a: ArmState) =>
    console.log(
      `arm ${a.arm}: playing ${a.playing}  player ${a.version}  reported latency ${a.latencyMs === null ? '?' : (a.latencyMs / 1000).toFixed(2) + ' s'}  rendition ${a.height ?? '?'}p`,
    );
  state.arms.forEach(printArm);
  console.log(`visibility ${state.visibility}  harness.error ${(await readError(page)) ?? 'none'}`);

  const times: number[] = [];
  let shot: { png: PNG; buffer: Buffer; tCapture: number } | undefined;
  for (let i = 0; i < SHOTS; i++) {
    const tCapture = Date.now();
    const buffer = await page.screenshot({ type: 'png' });
    times.push(Date.now() - tCapture);
    if (i === SHOTS - 1) shot = { png: PNG.sync.read(buffer), buffer, tCapture };
  }
  times.sort((a, b) => a - b);
  console.log(`screenshot time over ${SHOTS}: min ${times[0]} ms, p50 ${pct(times, 50)} ms, max ${times[SHOTS - 1]} ms`);

  for (const { arm, rect } of await tileRects(page)) {
    const crop = qrCrop(rect, shot!.png);
    const text = decodeQr(shot!.png, crop);
    const parsed = text === null ? null : parsePayload(text, shot!.tCapture, MAX_SKEW_MS);
    const result =
      parsed === null
        ? 'no QR code'
        : parsed.ok
          ? `t_frame ${parsed.epochMs}  latency ${shot!.tCapture - parsed.epochMs} ms`
          : `payload rejected: ${parsed.reason} (${JSON.stringify(text)})`;
    const tileBox = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    console.log(
      `tile ${arm} at ${tileBox.x},${tileBox.y} ${tileBox.width}x${tileBox.height}: crop ${crop.x},${crop.y} ${crop.width}x${crop.height}  ` +
        `non-black ${(100 * nonBlackShare(shot!.png, tileBox)).toFixed(1)} %  ${result}`,
    );
    if (!parsed?.ok) ok = false;
  }

  mkdirSync(`${HARNESS}results`, { recursive: true });
  const file = `${HARNESS}results/probe-${runId}.png`;
  writeFileSync(file, shot!.buffer);
  console.log(`saved ${file}`);
} catch (e) {
  ok = false;
  console.error(`probe: ${gone ? `stopped: ${gone}` : (e as Error).message}`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(ok ? 0 : 1);

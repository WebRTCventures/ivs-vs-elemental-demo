// What the Measure_Script and the Probe share: preflight, the browser, and waiting until every arm
// plays. Kept in one place so the two can't drift.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import type { PlayersConfig } from './arms.js';
import type { Rect } from './crop.js';
import type { HarnessApi } from './players.js';
import { startServer } from './server.js';

export const HARNESS = fileURLToPath(new URL('../', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
/** Two columns of tiles, then the page's clock: 8 + 640 + 12 + 640 + 12 + 116 px wide. */
export const VIEWPORT = { width: 1428, height: 820 };

export type HarnessState = ReturnType<HarnessApi['state']>;
export interface Tile {
  arm: string;
  rect: Rect;
}

/** Stops the script with one message. `tool` names it: measure or probe. */
export function failer(tool: string) {
  return (message: string): never => {
    console.error(`${tool}: ${message}`);
    process.exit(1);
  };
}

// --- Preflight -------------------------------------------------------------------------------------

/** The npm playwright package looks for exactly one browser revision: the Nix one must match it. */
export function checkPlaywrightVersion(fail: (m: string) => never): string {
  const installed: string = createRequire(import.meta.url)('playwright/package.json').version;
  const nix = process.env.PLAYWRIGHT_NIX_VERSION;
  if (!nix) console.warn("warning: PLAYWRIGHT_NIX_VERSION isn't set (not in the dev shell?); using Playwright's own browsers");
  else if (nix !== installed)
    fail(`playwright is ${installed} but the dev shell's browsers are for ${nix}: set "playwright": "${nix}" in harness/package.json and run npm install`);
  return installed;
}

/** FFmpeg on PATH (the source's encoder), or 'unknown' with a warning. */
export function ffmpegVersion(): string {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const v = r.status === 0 ? r.stdout.split('\n')[0].split(' ')[2] : undefined;
  if (!v) console.warn('warning: ffmpeg not found on PATH; recording its version as unknown');
  return v ?? 'unknown';
}

/** A Subscribe_Token from infra/scripts/stage-token.sh, kept in memory only. */
export function stageToken(minutes: number, fail: (m: string) => never): string {
  const r = spawnSync(`${REPO}infra/scripts/stage-token.sh`, [String(minutes)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'], // the script's messages go straight to the terminal
  });
  const token = r.stdout?.trim() ?? '';
  if (r.error || r.status !== 0 || !/^[A-Za-z0-9._-]+$/.test(token))
    fail('could not get a stage token (see above); to run without arm D, remove it from players.json');
  return token;
}

export function readConfig(path: string, fail: (m: string) => never): PlayersConfig {
  if (!existsSync(path)) fail(`no ${path}: run npm run config first`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return fail(`${path}: ${(e as Error).message}`);
  }
}

/** Bundles players.ts so a stale dist/players.js is never measured. */
export async function bundle() {
  await build({
    entryPoints: [`${HARNESS}src/players.ts`],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    outfile: `${HARNESS}dist/players.js`,
    logLevel: 'warning',
  });
}

// --- Browser ---------------------------------------------------------------------------------------

export interface Session {
  browser: Browser;
  page: Page;
  /** Why the page went away, if it did, so errors say that instead of Playwright's "Target closed". */
  gone(): string | null;
  /** Replaces the stage token in text taken from the page (errors, messages) before it's printed. */
  redact(text: string): string;
  close(): Promise<void>;
}

/** Pure: replaces every copy of the token, raw or URL-encoded, with <redacted>. No token: unchanged. */
export function redactor(token?: string): (text: string) => string {
  if (!token) return (text) => text;
  return (text) => text.replaceAll(token, '<redacted>').replaceAll(encodeURIComponent(token), '<redacted>');
}

/**
 * Server on a random loopback port, headed Chromium at a device scale factor of 1, the page open.
 * stageToken: handed to the page in the URL fragment (#stage-token=…), which the page reads and then
 * removes. A fragment never goes to the server, and the token is never printed.
 */
export async function openSession(
  configPath: string,
  fail: (m: string) => never,
  opts: { ownSignals?: boolean; stageToken?: string } = {},
): Promise<Session> {
  const server = await startServer(0, configPath);
  // ownSignals: the caller handles Ctrl-C itself (the Measure_Script finishes its Tick first), so
  // Playwright mustn't close the browser on SIGINT/SIGTERM.
  const own = opts.ownSignals ?? false;
  const browser = await chromium.launch({ headless: false, handleSIGINT: !own, handleSIGTERM: !own }).catch(async (e: Error) => {
    await server.close();
    return fail(`${e.message.split('\n')[0]}\nThe harness needs a desktop session (X11, Wayland or macOS) for headed Chromium.`);
  });
  let gone: string | null = null;
  browser.on('disconnected', () => (gone ??= 'Chromium exited'));
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('crash', () => (gone ??= 'the page crashed'));
  page.on('close', () => (gone ??= 'the browser window was closed'));
  const token = opts.stageToken;
  const redact = redactor(token);
  page.on('console', (m) => m.type() === 'error' && console.log(`page console error: ${redact(m.text())}`));
  // The URL isn't in the message: it holds the token.
  await page.goto(token ? `${server.url}#stage-token=${encodeURIComponent(token)}` : server.url).catch(async (e: Error) => {
    await browser.close().catch(() => {});
    await server.close();
    return fail(`could not open the harness page: ${redact(e.message.split('\n')[0])}`);
  });
  return {
    browser,
    page,
    gone: () => gone,
    redact,
    close: async () => {
      await browser.close().catch(() => {});
      await server.close();
    },
  };
}

export const readState = (page: Page): Promise<HarnessState> =>
  page.evaluate(() => window.harness?.state() ?? { visibility: document.visibilityState, arms: [] });
export const readError = (page: Page) => page.evaluate(() => window.harness?.error ?? null);

/** Every arm playing on two polls in a row, or the timeout: then it throws naming the arms that never played. */
export async function waitForPlaying(page: Page, arms: string[], timeoutS: number): Promise<HarnessState> {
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
export const tileRects = (page: Page): Promise<Tile[]> =>
  page.$$eval('video[data-arm]', (vs) =>
    vs.map((v) => {
      const r = v.getBoundingClientRect();
      return { arm: (v as HTMLVideoElement).dataset.arm!, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
    }),
  );

/** The reference clock's canvas rect, or null if the page has none (players.json failed to load). */
export const refRect = (page: Page): Promise<Rect | null> =>
  page.evaluate(() => {
    const r = document.getElementById('ref')?.getBoundingClientRect();
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
  });

/** Run_ID: the time in UTC as YYYYMMDDTHHMMSSZ. */
export const makeRunId = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

// A 30-second setup check before a Run, and the tool for the spikes: codecs, playing state,
// screenshot time, one decode per tile, one saved screenshot. Usage: npm run probe
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { ArmState } from './players.js';
import { failReason, makeSample } from './sample.js';
import { qrCrop } from './crop.js';
import { decodeQr } from './decode.js';
import { percentile } from './stats.js';
import {
  HARNESS, bundle, checkPlaywrightVersion, failer, ffmpegVersion, makeRunId, openSession, readConfig, readError, readState,
  tileRects, waitForPlaying, type HarnessState,
} from './session.js';

const START_TIMEOUT_S = 60;
const SHOTS = 20;
const CODECS = ['video/mp4; codecs="avc1.4D401F"', 'video/mp4; codecs="avc1.4D4028"', 'audio/mp4; codecs="mp4a.40.2"'];
const fail = failer('probe');

/** Share of pixels in the tile that aren't near-black: about 0 % means the screenshot has no video. */
function nonBlackShare(png: PNG, r: { x: number; y: number; width: number; height: number }): number {
  let lit = 0;
  for (let y = r.y; y < r.y + r.height; y++)
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * png.width + x) * 4;
      if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 48) lit++;
    }
  return lit / (r.width * r.height);
}

const runId = makeRunId();
const playwrightVersion = checkPlaywrightVersion(fail);
const configPath = `${HARNESS}players.json`;
const config = readConfig(configPath, fail);
const ffmpeg = ffmpegVersion();
await bundle();

const session = await openSession(configPath, fail);
const { page, browser } = session;
let ok = true;
try {
  console.log(`run ${runId}  chromium ${browser.version()}  playwright ${playwrightVersion}  ffmpeg ${ffmpeg}`);
  const codecs = await page.evaluate((types) => types.map((t) => [t, MediaSource.isTypeSupported(t)] as const), CODECS);
  for (const [t, yes] of codecs) console.log(`isTypeSupported(${t}): ${yes}`);

  let state: HarnessState;
  try {
    state = await waitForPlaying(page, config.arms.map((a) => a.arm), START_TIMEOUT_S);
  } catch (e) {
    if (session.gone()) throw e;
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
  console.log(`screenshot time over ${SHOTS}: min ${Math.min(...times)} ms, p50 ${percentile(times, 50)} ms, max ${Math.max(...times)} ms`);

  const { png, tCapture } = shot!;
  for (const { arm, rect } of await tileRects(page)) {
    const crop = qrCrop(rect, png);
    const qrText = decodeQr(png, crop);
    const s = makeSample({ runId, arm, tCapture, qrText, playerReportedMs: null, renditionHeight: null });
    const result = s.decodeOk
      ? `t_frame ${s.tFrame}  latency ${s.latencyMs} ms`
      : `${failReason(qrText, tCapture)}${qrText === null ? '' : ` (${JSON.stringify(qrText)})`}`;
    const box = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    console.log(
      `tile ${arm} at ${box.x},${box.y} ${box.width}x${box.height}: crop ${crop.x},${crop.y} ${crop.width}x${crop.height}  ` +
        `non-black ${(100 * nonBlackShare(png, box)).toFixed(1)} %  ${result}`,
    );
    if (!s.decodeOk) ok = false;
  }

  mkdirSync(`${HARNESS}results`, { recursive: true });
  const file = `${HARNESS}results/probe-${runId}.png`;
  writeFileSync(file, shot!.buffer);
  console.log(`saved ${file}`);
} catch (e) {
  ok = false;
  const gone = session.gone();
  console.error(`probe: ${gone ? `stopped: ${gone}` : (e as Error).message}`);
} finally {
  await session.close();
}
process.exit(ok ? 0 : 1);

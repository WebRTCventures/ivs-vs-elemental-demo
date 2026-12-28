// A 30-second setup check before a Run: codecs, playing state, screenshot time, one decode per
// tile, arm D's paint timing and the display refresh rate, one saved screenshot. Usage: npm run probe
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { ArmState } from './players.js';
import { failReason, makeSample, refTime } from './sample.js';
import { qrCrop } from './crop.js';
import { decodeQr, decodeRef } from './decode.js';
import { tokenMinutes } from './measure-args.js';
import { percentile } from './stats.js';
import {
  HARNESS, bundle, checkPlaywrightVersion, failer, ffmpegVersion, makeRunId, openSession, readConfig, readError, readState,
  refRect, stageToken, tileRects, waitForPlaying, type HarnessState,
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

// A stage arm needs a subscribe token: the start wait and a minute of probing, plus 5 minutes (7).
const stageArm = config.arms.find((a) => a.player === 'stage');
const token = stageArm ? stageToken(tokenMinutes(START_TIMEOUT_S, 0, 60)!, fail) : undefined;
const session = await openSession(configPath, fail, { stageToken: token });
const { page, browser } = session;
let ok = true;
try {
  console.log(`run ${runId}  chromium ${browser.version()}  playwright ${playwrightVersion}  ffmpeg ${ffmpeg}`);
  const codecs = await page.evaluate((types) => types.map((t) => [t, MediaSource.isTypeSupported(t)] as const), CODECS);
  for (const [t, yes] of codecs) console.log(`isTypeSupported(${t}): ${yes}`);
  // The stage tile plays over WebRTC, not MSE: list what this Chromium's WebRTC can decode.
  const rtc = await page.evaluate(() =>
    typeof RTCRtpReceiver === 'undefined'
      ? null
      : [...new Set((RTCRtpReceiver.getCapabilities('video')?.codecs ?? []).map((c) => c.mimeType))],
  );
  console.log(`RTCRtpReceiver video codecs: ${rtc === null ? 'no WebRTC' : rtc.join(' ') || 'none'}`);

  let state: HarnessState;
  try {
    state = await waitForPlaying(page, config.arms.map((a) => a.arm), START_TIMEOUT_S);
  } catch (e) {
    if (session.gone()) throw e;
    ok = false;
    console.log(`start: ${session.redact((e as Error).message)}`);
    state = await readState(page);
  }
  const printArm = (a: ArmState) =>
    console.log(
      `arm ${a.arm}: playing ${a.playing}  player ${a.version}  reported latency ${a.latencyMs === null ? '?' : (a.latencyMs / 1000).toFixed(2) + ' s'}  rendition ${a.height ?? '?'}p`,
    );
  state.arms.forEach(printArm);
  if (stageArm) {
    const v = state.arms.find((a) => a.arm === stageArm.arm)?.version;
    console.log(`IVS Web Broadcast SDK ${v ?? '? (arm ' + stageArm.arm + ' has no tile state)'}`);
  }
  console.log(`visibility ${state.visibility}  harness.error ${session.redact((await readError(page)) ?? 'none')}`);
  console.log(`page URL has a fragment: ${new URL(page.url()).hash !== ''}`); // the token must be gone
  if (stageArm) {
    // The playing rule on a MediaStream source: readyState should reach 4 and currentTime move.
    const read = () =>
      page.$eval(`video[data-arm="${stageArm.arm}"]`, (v) => [(v as HTMLVideoElement).readyState, (v as HTMLVideoElement).currentTime]);
    const [r1, t1] = await read();
    await page.waitForTimeout(1000);
    const [r2, t2] = await read();
    console.log(`arm ${stageArm.arm} video: readyState ${r1} then ${r2}, currentTime ${t1.toFixed(2)} then ${t2.toFixed(2)} s, 1 s apart`);
    // Arm D's error terms (REALTIME_ERROR_NOTE in table.ts): does Chromium paint a WebRTC frame as soon as it arrives?
    // presentationTime - receiveTime over 100 frames, from requestVideoFrameCallback. A string, so
    // tsx adds no helpers to code that runs in the page.
    const paint = (await page.evaluate(`new Promise((resolve) => {
      const v = document.querySelector('video[data-arm="${stageArm.arm}"]');
      if (!v || !('requestVideoFrameCallback' in v)) return resolve(null);
      const d = []; let keys = null;
      const done = () => resolve({ keys, d });
      const timer = setTimeout(done, 10000);
      const cb = (_, m) => {
        keys = keys || Object.keys(m);
        if (m.receiveTime === undefined) { clearTimeout(timer); return done(); }
        d.push(m.presentationTime - m.receiveTime);
        if (d.length < 100) v.requestVideoFrameCallback(cb); else { clearTimeout(timer); done(); }
      };
      v.requestVideoFrameCallback(cb);
    })`)) as { keys: string[] | null; d: number[] } | null;
    if (!paint) console.log(`arm ${stageArm.arm} paint: requestVideoFrameCallback not available`);
    else if (!paint.keys) console.log(`arm ${stageArm.arm} paint: no frame callback in 10 s`);
    else if (paint.d.length === 0) console.log(`arm ${stageArm.arm} paint: receiveTime not available (metadata: ${paint.keys.join(' ')})`);
    else {
      const ms = paint.d.map((x) => Math.round(x * 10) / 10);
      console.log(`arm ${stageArm.arm} paint: presentationTime - receiveTime over ${ms.length} frames: min ${Math.min(...ms)} ms, p50 ${percentile(ms, 50)} ms, max ${Math.max(...ms)} ms`);
    }
  }
  // The display refresh rate as this Chromium sees it: 120 requestAnimationFrame intervals.
  const hz = (await page.evaluate(`new Promise((resolve) => {
    const t = []; const f = (x) => { t.push(x); t.length > 120 ? resolve(1000 / ((t[120] - t[0]) / 120)) : requestAnimationFrame(f); };
    requestAnimationFrame(f);
  })`)) as number;
  console.log(`display refresh (requestAnimationFrame): ${hz.toFixed(1)} Hz`);

  const ref = await refRect(page);
  if (!ref) throw new Error('the page has no reference clock');
  const times: number[] = [];
  const offsets: number[] = []; // t_ref - t_capture: how late the screenshot caught the page
  let shot: { png: PNG; buffer: Buffer; tCapture: number; tRef: number | null } | undefined;
  for (let i = 0; i < SHOTS; i++) {
    const tCapture = Date.now();
    const buffer = await page.screenshot({ type: 'png' });
    times.push(Date.now() - tCapture);
    const png = PNG.sync.read(buffer);
    const tRef = refTime(decodeRef(png, ref), tCapture);
    if (tRef !== null) offsets.push(tRef - tCapture);
    if (i === SHOTS - 1) shot = { png, buffer, tCapture, tRef };
  }
  console.log(`screenshot time over ${SHOTS}: min ${Math.min(...times)} ms, p50 ${percentile(times, 50)} ms, max ${Math.max(...times)} ms`);
  console.log(
    offsets.length === 0
      ? `reference clock: not found in any of ${SHOTS} screenshots`
      : `reference clock - t_capture over ${offsets.length} of ${SHOTS}: min ${Math.min(...offsets)} ms, p50 ${percentile(offsets, 50)} ms, max ${Math.max(...offsets)} ms`,
  );
  if (offsets.length < SHOTS) ok = false;

  const { png, tCapture, tRef } = shot!;
  for (const { arm, rect } of await tileRects(page)) {
    const crop = qrCrop(rect, png);
    const qrText = decodeQr(png, crop);
    const s = makeSample({ runId, arm, tCapture, tRef, qrText, playerReportedMs: null, renditionHeight: null });
    const result = s.decodeOk
      ? `t_frame ${s.tFrame}  latency ${s.latencyMs} ms`
      : `${failReason(qrText, tRef)}${qrText === null ? '' : ` (${JSON.stringify(qrText)})`}`;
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
  console.error(`probe: ${gone ? `stopped: ${gone}` : session.redact((e as Error).message)}`);
} finally {
  await session.close();
}
process.exit(ok ? 0 : 1);

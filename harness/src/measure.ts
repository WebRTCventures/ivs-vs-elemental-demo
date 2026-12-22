// One measurement Run: every arm in players.json, one screenshot a second, one CSV row per arm per
// Tick. Usage: npm run measure -- [--duration 600] [--settle 60] [--note "<text>"]   (see measure-args.ts)
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PNG } from 'pngjs';
import { formatHeader, formatRows } from './csv.js';
import { decodeRef, decodeTile } from './decode.js';
import { USAGE, parseMeasureArgs, tokenMinutes } from './measure-args.js';
import { failReason, makeSample, refTime, type Sample } from './sample.js';
import { nextTick } from './schedule.js';
import {
  bundle, checkPlaywrightVersion, failer, ffmpegVersion, makeRunId, openSession, readConfig, readState, refRect, stageToken,
  tileRects, waitForPlaying,
} from './session.js';
import { percentile } from './stats.js';

const INTERVAL_MS = 1000;
const fail = failer('measure');

const args = parseMeasureArgs(process.argv.slice(2));
if (!args.ok) {
  console.error(`measure: ${args.error}\n${USAGE}`);
  process.exit(2);
}
const opt = args.options;

// --- 1. Preflight ----------------------------------------------------------------------------------
const runId = makeRunId();
const csvPath = resolve(opt.out, `${runId}.csv`);
const playwrightVersion = checkPlaywrightVersion(fail);
const config = readConfig(opt.config, fail);
// Arm D joins the stage with a Subscribe_Token that has to outlive the whole Run.
const hasStage = config.arms.some((a) => a.player === 'stage');
const minutes = tokenMinutes(opt.startTimeoutS, opt.settleS, opt.durationS);
if (hasStage && minutes === null) {
  console.error(`measure: a Run with arm D can last at most 715 minutes in total (the stage token's limit)\n${USAGE}`);
  process.exit(2);
}
const ffmpeg = ffmpegVersion();
await bundle();
console.log(`run ${runId}  csv ${csvPath}`);

// Ctrl-C (or SIGTERM): the first one lets the current Tick finish; a second one exits at once.
let stop = false;
const onSignal = () => {
  if (stop) process.exit(130);
  stop = true;
  console.log('\nstopping after this Tick (Ctrl-C again to quit now)');
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

/** Sleeps until `untilMs` (performance.now() time), waking early if a stop was asked for. */
async function sleepUntil(untilMs: number) {
  while (!stop && performance.now() < untilMs)
    await new Promise((r) => setTimeout(r, Math.max(0, Math.min(100, untilMs - performance.now()))));
}

// --- 2. Browser ------------------------------------------------------------------------------------
const token = hasStage ? stageToken(minutes!, fail) : undefined; // in memory only
const session = await openSession(resolve(opt.config), fail, { ownSignals: true, stageToken: token });
const { page, browser } = session;
const arms = config.arms.map((a) => a.arm);
const counts = new Map<string, { decoded: number; failed: number }>(arms.map((a) => [a, { decoded: 0, failed: 0 }]));
const shotTimes: number[] = [];
const offsets: number[] = []; // t_ref - t_capture per Tick
let ticks = 0;
let skipped = 0;
let hidden = 0;
let sampling = false;
let exitCode = 0;

try {
  // --- 3. Start: every arm playing, then the Settle_Period -----------------------------------------
  console.log(`waiting up to ${opt.startTimeoutS} s for ${arms.join(', ')} to play`);
  const state = await waitForPlaying(page, arms, opt.startTimeoutS);
  const tiles = await tileRects(page); // fixed for the whole Run
  const ref = (await refRect(page)) ?? fail('the page has no reference clock');
  const version = (kind: 'ivs' | 'hls' | 'stage') => {
    const arm = config.arms.find((a) => a.player === kind);
    return state.arms.find((s) => s.arm === arm?.arm)?.version ?? 'n/a';
  };
  for (let left = opt.settleS; left > 0 && !stop; left -= 15) {
    console.log(`all playing; settling, ${left} s to go`);
    await sleepUntil(performance.now() + Math.min(15, left) * 1000);
  }
  if (stop) throw Object.assign(new Error('stopped before sampling started; no CSV written'), { code: 130 });

  // --- 4. Sampling ---------------------------------------------------------------------------------
  mkdirSync(opt.out, { recursive: true });
  writeFileSync(
    csvPath,
    formatHeader({
      run_id: runId,
      started: new Date().toISOString(),
      settle_s: String(opt.settleS),
      interval_ms: String(INTERVAL_MS),
      duration_s: String(opt.durationS),
      ffmpeg,
      'hls.js': version('hls'),
      ivs_player: version('ivs'),
      ...(hasStage ? { ivs_web_broadcast: version('stage') } : {}),
      chromium: browser.version(),
      playwright: playwrightVersion,
      note: opt.note,
    }),
  );
  sampling = true;
  const total = Math.floor((opt.durationS * 1000) / INTERVAL_MS);
  const start = performance.now();
  let index = 0;
  let last: Sample[] = [];
  while (index < total && !stop) {
    await sleepUntil(start + index * INTERVAL_MS);
    if (stop) break;

    // One Tick: one picture holds the page's clock and every tile's frame at the same moment.
    // t_capture isn't in the latency (that's t_ref - t_frame). It's the sanity window for the page
    // clock, the screenshot timing in the report, the order of rows, and the time in the log lines.
    const tCapture = Date.now();
    const png = PNG.sync.read(await page.screenshot({ type: 'png' }));
    shotTimes.push(Date.now() - tCapture);
    const tRef = refTime(decodeRef(png, ref), tCapture);
    if (tRef === null) console.log(`${new Date(tCapture).toISOString()}: no reference clock in the screenshot; every arm fails this Tick`);
    else offsets.push(tRef - tCapture);
    const { visibility, arms: players } = await readState(page);
    const rows = tiles.map((t) => {
      const player = players.find((p) => p.arm === t.arm);
      const qrText = decodeTile(png, t.rect);
      const s = makeSample({
        runId, arm: t.arm, tCapture, tRef, qrText,
        playerReportedMs: player?.latencyMs ?? null,
        renditionHeight: player?.height ?? null,
      });
      if (!s.decodeOk && tRef !== null) console.log(`${new Date(tCapture).toISOString()} ${t.arm}: ${failReason(qrText, tRef)}`);
      return s;
    });
    appendFileSync(csvPath, formatRows(rows)); // appended as taken, so a crash keeps them

    ticks++;
    last = rows;
    for (const r of rows) counts.get(r.arm)![r.decodeOk ? 'decoded' : 'failed']++;
    if (visibility !== 'visible') {
      hidden++;
      console.warn(`warning: ${new Date(tCapture).toISOString()} the page is ${visibility}; keep the window visible`);
    }
    if (ticks % 60 === 0) {
      const latest = last.map((r) => `${r.arm} ${r.latencyMs === null ? 'failed' : (r.latencyMs / 1000).toFixed(2) + ' s'}`).join(', ');
      const failed = [...counts].map(([a, c]) => `${a} ${c.failed}`).join(', ');
      console.log(`${Math.round((performance.now() - start) / 1000)} s: ${latest}; failures so far ${failed}`);
    }
    const next = nextTick(start, INTERVAL_MS, index, performance.now());
    skipped += next.skipped;
    index = next.index;
  }
  if (stop) exitCode = 130;
} catch (e) {
  const err = e as Error & { code?: number };
  const gone = session.gone();
  console.error(`measure: ${gone ? `stopped: ${gone}` : session.redact(err.message)}`); // may hold harness.error
  exitCode = err.code === 130 ? 130 : 1;
} finally {
  await session.close();
}

// --- 5. Report -------------------------------------------------------------------------------------
if (sampling) {
  console.log(`\nrun ${runId}: ${ticks} Ticks`);
  for (const [arm, c] of counts) console.log(`  ${arm}: ${c.decoded} decoded, ${c.failed} failed`);
  console.log(`  skipped Ticks ${skipped}, hidden-page Ticks ${hidden}`);
  if (shotTimes.length > 0) console.log(`  screenshot time p50 ${percentile(shotTimes, 50)} ms, p95 ${percentile(shotTimes, 95)} ms`);
  if (offsets.length > 0)
    console.log(`  reference clock - t_capture p50 ${percentile(offsets, 50)} ms, p95 ${percentile(offsets, 95)} ms (removed from the latencies)`);
  console.log(`  Ticks without a reference clock ${ticks - offsets.length}`);
  console.log(`  csv ${csvPath}`);
  if (exitCode === 130) console.log(`run cut short after ${ticks} s`);
}
process.exit(exitCode);

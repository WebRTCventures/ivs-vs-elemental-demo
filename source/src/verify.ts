// Verifies a local recording of the test source: encode settings, clean decode, and for sampled
// frames a QR code that decodes to plausible epoch ms, matches the clock text, increases, and
// advances by about one frame interval per frame. encode 'stage' checks the 720p file that
// `stream.sh local --stage` writes for path D instead, and 'uhd' the 2160p file from
// `stream.sh local --uhd` (path E).

import jsQRModule from 'jsqr';
import { fileURLToPath } from 'node:url';
import { type Sample, type SpacingStats, firstNonIncreasing, keyframesOk, spacingFrom, spacingStats } from './checks.js';
import { clockMatches, formatClockText } from './clock.js';
import { buildTemplates, readClock } from './glyphs.js';
import { FRAME, QR_CROP } from './layout.js';
import { type StreamInfo, decodeClean, extractFrames, keyframeIndices, probeRecording, renderClockTemplates } from './media.js';
import { parsePayload } from './payload.js';

export type Encode = 'main' | 'stage' | 'uhd';

export interface VerifyOptions {
  recording: string;
  encode?: Encode; // which of stream.sh's encodes the file holds (default main)
  runLength?: number; // consecutive frames per run (start, middle, end)
  pairTolMs?: number; // allowed deviation of one frame-to-frame step from 33.3 ms
  meanTolMs?: number; // allowed deviation of the mean step from 33.3 ms
  clockTolMs?: number; // QR may be 0..clockTolMs after the clock text
  skewSlackMs?: number; // added to the duration to get the largest allowed distance of a QR time from creation_time
}

export interface Failure {
  frame?: number;
  check: string;
  detail: string;
}

export interface VerifyReport {
  sampled: number;
  decodeFailures: number;
  spacing: SpacingStats;
  /** 'uhd' only: the steps from this frame on, which the per-step limit applies to. */
  steady?: { fromFrame: number; spacing: SpacingStats };
  failures: Failure[];
}

// jsqr is CommonJS with a TypeScript `export default`; under NodeNext the function is on .default.
const jsQR = jsQRModule.default;

const FILTER_TXT = fileURLToPath(new URL('../filter.txt', import.meta.url));

/** Start, middle and end runs of length L, merged where they overlap. */
export function sampleRanges(frameCount: number, runLength: number): [number, number][] {
  const L = Math.min(runLength, frameCount);
  const mid = Math.max(0, Math.floor(frameCount / 2 - L / 2));
  const starts = [...new Set([0, mid, frameCount - L])].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const s of starts) {
    const last = ranges.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], s + L);
    else ranges.push([s, s + L]);
  }
  return ranges;
}

/** What's wrong with a recording's streams for the given encode, from ffprobe's answer. */
export function streamFailures(streams: readonly StreamInfo[], encode: Encode = 'main'): Failure[] {
  const failures: Failure[] = [];
  const fail = (check: string, detail: string) => failures.push({ check, detail });
  const stage = encode === 'stage';
  const uhd = encode === 'uhd';
  const video = streams.filter((s) => s.codec_type === 'video');
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const v = video[0];
  const a = audio[0];
  if (video.length !== 1 || audio.length !== 1) fail('streams', `expected 1 video + 1 audio, got ${video.length} + ${audio.length}`);
  if (v) {
    // The stage takes H.264 Baseline at 720p with no B-frames. FFprobe calls x264's Baseline
    // "Constrained Baseline".
    const want = stage
      ? { codec_name: 'h264', width: 1280, height: 720, pix_fmt: 'yuv420p', r_frame_rate: `${FRAME.fps}/1`, has_b_frames: 0 }
      : uhd
        ? { codec_name: 'h264', profile: 'Main', width: 3840, height: 2160, pix_fmt: 'yuv420p', r_frame_rate: `${FRAME.fps}/1` }
        : { codec_name: 'h264', profile: 'Main', width: FRAME.width, height: FRAME.height, pix_fmt: 'yuv420p', r_frame_rate: `${FRAME.fps}/1` };
    for (const [k, val] of Object.entries(want)) {
      if (v[k as keyof typeof v] !== val) fail('video', `${k} is ${v[k as keyof typeof v]}, expected ${val}`);
    }
    if (stage && v.profile !== 'Baseline' && v.profile !== 'Constrained Baseline')
      fail('video', `profile is ${v.profile}, expected Baseline or Constrained Baseline`);
    // 2160p30 needs H.264 level 5.1; anything above it is more than stream.sh asks for.
    if (uhd && !(typeof v.level === 'number' && v.level > 0 && v.level <= 51)) fail('video', `level is ${v.level}, expected 5.1 or lower`);
  }
  if (a) {
    const want = { codec_name: 'aac', profile: 'LC', sample_rate: '48000', channels: 2 };
    for (const [k, val] of Object.entries(want)) {
      if (a[k as keyof typeof a] !== val) fail('audio', `${k} is ${a[k as keyof typeof a]}, expected ${val}`);
    }
  }
  return failures;
}

export async function verifyRecording(o: VerifyOptions): Promise<VerifyReport> {
  const { recording, encode = 'main', runLength = 30, pairTolMs = 10, meanTolMs = 2, clockTolMs = 5, skewSlackMs = 5000 } = o;
  const stage = encode === 'stage';
  const uhd = encode === 'uhd';
  const scaled = stage || uhd; // not 1080p: scale back to 1080p for the QR crop, skip the clock text
  const failures: Failure[] = [];
  const fail = (check: string, detail: string, frame?: number) => failures.push({ frame, check, detail });

  // 1. Stream properties.
  const info = await probeRecording(recording);
  failures.push(...streamFailures(info.streams, encode));
  const v = info.streams.find((x) => x.codec_type === 'video');
  if (info.creationMs === null || Number.isNaN(info.creationMs)) fail('metadata', 'no creation_time; record with stream.sh local');
  const frameCount = Number(v?.nb_read_packets ?? 0);
  if (!v || frameCount === 0) {
    return { sampled: 0, decodeFailures: 0, spacing: spacingStats([]), failures: failures.concat({ check: 'video', detail: 'no video frames' }) };
  }

  // 2. Keyframe cadence and 3. clean decode.
  const keys = await keyframeIndices(recording);
  if (!keyframesOk(keys, frameCount, FRAME.fps)) {
    fail('keyframes', `expected every ${FRAME.fps} frames, got [${keys.slice(0, 10).join(', ')}${keys.length > 10 ? ', ...' : ''}]`);
  }
  const decode = await decodeClean(recording);
  if (!decode.ok) fail('decode', decode.stderr || 'ffmpeg reported a decode error');

  // 4. Sampled frames: QR crop in RGBA, clock band in gray. A stage or uhd file is scaled back to 1080p
  // first, so the same crop works. Its clock text isn't read: the glyph templates are pixel-exact at
  // 1080p only, and the QR code carries the timestamp anyway.
  const ranges = sampleRanges(frameCount, runLength);
  const frameNumbers = ranges.flatMap(([s, e]) => Array.from({ length: e - s }, (_, i) => s + i));
  const qrFrames = await extractFrames(recording, ranges, QR_CROP, 'rgba', scaled ? { scaleTo: FRAME } : {});
  let templates: ReturnType<typeof buildTemplates> | null = null;
  let clockFrames: Buffer[] | null = null;
  if (!scaled) {
    templates = buildTemplates(await renderClockTemplates(FILTER_TXT));
    const { x0, x1, y0, y1 } = templates.band;
    clockFrames = await extractFrames(recording, ranges, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, 'gray');
  }
  if (qrFrames.length !== frameNumbers.length || (clockFrames && clockFrames.length !== frameNumbers.length)) {
    fail('extract', `expected ${frameNumbers.length} frames, got ${qrFrames.length} QR and ${clockFrames?.length ?? 'no'} clock crops`);
  }

  const referenceMs = info.creationMs ?? 0;
  const maxSkewMs = info.durationMs + skewSlackMs;
  const samples: Sample[] = [];
  let decodeFailures = 0;
  frameNumbers.slice(0, Math.min(qrFrames.length, clockFrames?.length ?? Infinity)).forEach((frame, i) => {
    // 5. QR -> epoch ms.
    const qr = jsQR(new Uint8ClampedArray(qrFrames[i]), QR_CROP.width, QR_CROP.height, { inversionAttempts: 'dontInvert' });
    if (!qr) {
      decodeFailures++;
      return fail('qr', 'no QR code decoded', frame);
    }
    const parsed = parsePayload(qr.data, referenceMs, maxSkewMs);
    if (!parsed.ok) {
      decodeFailures++;
      return fail('qr', `payload ${JSON.stringify(qr.data)} rejected: ${parsed.reason}`, frame);
    }
    samples.push({ frame, epochMs: parsed.epochMs });

    // 6. Clock text agrees with the QR value (main encode only).
    if (!templates || !clockFrames) return;
    const { x0, x1, y0, y1 } = templates.band;
    const clock = readClock({ width: x1 - x0, height: y1 - y0, data: clockFrames[i] }, templates);
    if (!clock.ok) return fail('clock', `clock text unreadable (cell ${clock.cell})`, frame);
    if (!clockMatches(parsed.epochMs, clock.text, clockTolMs)) {
      fail('clock', `text ${clock.text} vs QR ${formatClockText(parsed.epochMs)} (tolerance 0..${clockTolMs} ms)`, frame);
    }
  });

  // 7. Order and spacing. At 2160p the clock is read late now and then in the first second, while x264
  // starts up (measured: steps of 72, 36, 10, 33, 16 ms over frames 1-5, in 2 of 4 recordings); the
  // frames themselves stay 33.3 ms apart. So for 'uhd' the per-step limit starts at frame 30. The mean
  // over every step still shows the encode keeps up.
  const bad = firstNonIncreasing(samples);
  if (bad) fail('order', `epoch ms did not increase at frame ${bad.frame}`, bad.frame);
  const fromFrame = uhd ? FRAME.fps : 0;
  const { all: spacing, steady, ok } = spacingFrom(samples, fromFrame, pairTolMs, meanTolMs);
  if (!ok) {
    fail(
      'spacing',
      `frame steps min ${steady.min} / max ${steady.max} ms${fromFrame ? ` from frame ${fromFrame}` : ''}, ` +
        `mean ${spacing.mean.toFixed(2)} ms, expected 33.33 ± ${pairTolMs} per step and ± ${meanTolMs} mean` +
        (steady.worst ? `; worst step ${steady.worst.deltaMs} ms at frame ${steady.worst.frame}` : ''),
    );
  }

  return {
    sampled: frameNumbers.length, decodeFailures, spacing, failures,
    ...(fromFrame ? { steady: { fromFrame, spacing: steady } } : {}),
  };
}

export function formatSummary(r: VerifyReport): string {
  const s = r.spacing;
  const lines = [
    `sampled frames:   ${r.sampled}`,
    `decode failures:  ${r.decodeFailures}`,
    `frame step (ms):  min ${s.min}  mean ${Number.isNaN(s.mean) ? 'n/a' : s.mean.toFixed(2)}  max ${s.max}  (${s.pairs} pairs)`,
    ...(r.steady
      ? [`  from frame ${r.steady.fromFrame}:   min ${r.steady.spacing.min}  max ${r.steady.spacing.max}  (${r.steady.spacing.pairs} pairs; the per-step limit applies here)`]
      : []),
    `result:           ${r.failures.length === 0 ? 'PASS' : `FAIL (${r.failures.length})`}`,
    ...r.failures.map((f) => `  - ${f.check}${f.frame === undefined ? '' : ` @ frame ${f.frame}`}: ${f.detail}`),
  ];
  return lines.join('\n');
}

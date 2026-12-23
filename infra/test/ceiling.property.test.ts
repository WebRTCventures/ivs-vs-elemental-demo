// Properties 1 to 5 of the format-ceiling check (path E): the pure parts of src/ceiling.ts.
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  buildReport, classifyIvs, IVS_PASSES, parseMasterPlaylist, pickUhd, renderMasterPlaylist, SLACK_MS, verdict,
  type IvsClass, type MlOutcome, type ReportInputs, type SessionInfo, type TeeResult, type Variant, type Window,
} from '../src/ceiling.js';

const RUNS = { numRuns: 200 };

// --- Generators ----------------------------------------------------------------------------------

const token = (chars: string, min: number, max: number) =>
  fc.array(fc.constantFrom(...chars.split('')), { minLength: min, maxLength: max }).map((a) => a.join(''));
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const uri = token(`${ALNUM}_./-`, 1, 30);
const codec = token(`${ALNUM}.`, 1, 20);
const variant: fc.Arbitrary<Variant> = fc.record(
  {
    uri,
    codecs: fc.array(codec, { minLength: 1, maxLength: 3 }),
    res: fc.option(fc.tuple(fc.integer({ min: 1, max: 7680 }), fc.integer({ min: 1, max: 4320 })), { nil: undefined }),
    bandwidth: fc.option(fc.integer({ min: 0, max: 100_000_000 }), { nil: undefined }),
  },
).map(({ uri, codecs, res, bandwidth }) => ({ uri, codecs, ...(res ? { width: res[0], height: res[1] } : {}), ...(bandwidth !== undefined ? { bandwidth } : {}) }));

/** Lines the parser must skip when they sit between variants. */
const otherTag = fc.constantFrom(
  '#EXT-X-MEDIA:LANGUAGE="und",AUTOSELECT=NO,CHANNELS="2",TYPE=AUDIO,URI="index_5.m3u8",GROUP-ID="audio_0",DEFAULT=NO,NAME="und"',
  '#EXT-X-SESSION-DATA:DATA-ID="com.example",VALUE="x,y"',
  '#EXT-X-UNKNOWN-TAG:1',
  '',
);

/** Variants as MediaPackage could list them: the AVC ladder, 2160p HEVC or AVC, 1080p HEVC. */
const RESOLUTIONS = [[3840, 2160], [1920, 1080], [1280, 720], [854, 480]] as const;
const CODECS = ['avc1.4D4028', 'avc1.4D401F', 'hvc1.1.6.L150.B0', 'hev1.1.6.L150.90', 'hvc1.2.4.L153.B0'];
const ladderVariant: fc.Arbitrary<Variant> = fc
  .record({ res: fc.constantFrom(...RESOLUTIONS), video: fc.constantFrom(...CODECS), n: fc.nat(99) })
  .map(({ res: [width, height], video, n }) => ({ uri: `index_${n}.m3u8`, width, height, codecs: ['mp4a.40.2', video] }));

const T0 = Date.parse('2026-12-23T20:27:02Z');
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

/** The documented IVS event types and names (EventBridge page and StreamEvent). */
const EVENTS: [string, string][] = [
  ['IVS Stream State Change', 'Session Created'], ['IVS Stream State Change', 'Stream Start'],
  ['IVS Stream State Change', 'Session Ended'], ['IVS Stream State Change', 'Stream End'],
  ['IVS Stream State Change', 'Stream Failure'], ['IVS Stream Health Change', 'Starvation Start'],
  ['IVS Stream Health Change', 'Starvation End'], ['IVS Limit Breach', 'Ingest Resolution'],
  ['IVS Limit Breach', 'Ingest Bitrate'],
];

const windowArb: fc.Arbitrary<Window> = fc.integer({ min: 60, max: 600 }).map((s) => ({ startMs: T0, endMs: T0 + s * 1000 }));

const sessionArb = (w: Window): fc.Arbitrary<SessionInfo> =>
  fc
    .record({
      id: token(ALNUM, 6, 12),
      start: fc.integer({ min: w.startMs - 30_000, max: w.endMs + 30_000 }),
      length: fc.option(fc.integer({ min: 0, max: 700_000 }), { nil: null }),
      events: fc.array(fc.tuple(fc.constantFrom(...EVENTS), fc.integer({ min: 0, max: 60_000 })), { maxLength: 6 }),
      hasDetail: fc.boolean(),
    })
    .map(({ id, start, length, events, hasDetail }) => {
      const endTime = length === null ? null : iso(start + length);
      const summary = { streamId: `st-${id}`, startTime: iso(start), endTime };
      if (!hasDetail) return { summary };
      const truncatedEvents = events.map(([[type, name], dt]) => ({ type, name, eventTime: iso(start + dt), code: '' }));
      return { summary, detail: { streamId: summary.streamId, startTime: summary.startTime, endTime, truncatedEvents } };
    });

const teeArb = (w: Window): fc.Arbitrary<TeeResult> =>
  fc.option(fc.integer({ min: 0, max: w.endMs - w.startMs }), { nil: null }).map((failedAtMs) => ({ failedAtMs, lines: [] }));

/** A permutation of `xs`, from a seed (fast-check shrinks the seed, so failures stay small). */
function shuffle<T>(xs: readonly T[], seed: number): T[] {
  const out = xs.slice();
  let s = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// --- Properties ----------------------------------------------------------------------------------

describe('format-ceiling-check properties', () => {
  // Feature: format-ceiling-check, Property 1: Master playlist round trip
  test('Property 1: master playlist round trip', () => {
    fc.assert(
      fc.property(fc.array(variant, { maxLength: 8 }), fc.array(otherTag, { maxLength: 8 }), (vs, extra) => {
        expect(parseMasterPlaylist(renderMasterPlaylist(vs))).toEqual(vs);
        // The same playlist with other tags (and blank lines) between the variants parses the same.
        const lines = renderMasterPlaylist(vs).trimEnd().split('\n');
        const head = lines.slice(0, 3);
        const blocks = vs.map((_, i) => lines.slice(3 + 2 * i, 5 + 2 * i));
        const mixed = [...head, ...blocks.flatMap((b, i) => [...(extra[i] !== undefined ? [extra[i]] : []), ...b]), ...extra.slice(vs.length)];
        expect(parseMasterPlaylist(mixed.join('\n'))).toEqual(vs);
      }),
      RUNS,
    );
  });

  // Feature: format-ceiling-check, Property 2: The UHD rendition is found exactly when it is there once
  test('Property 2: the UHD rendition is found exactly when it is there once', () => {
    fc.assert(
      fc.property(fc.array(ladderVariant, { maxLength: 8 }), (vs) => {
        const uhd = vs.filter((v) => v.width === 3840 && v.height === 2160 && /^(hvc1|hev1)\./.test(v.codecs[1]));
        const pick = pickUhd(vs);
        if (uhd.length === 0) expect(pick).toEqual({ kind: 'none' });
        else if (uhd.length === 1) expect(pick).toEqual({ kind: 'one', variant: uhd[0] });
        else expect(pick).toEqual({ kind: 'many', variants: uhd });
      }),
      RUNS,
    );
    // Neither a 3840x2160 AVC variant nor a 1080p HEVC one counts.
    expect(pickUhd([
      { uri: 'a.m3u8', width: 3840, height: 2160, codecs: ['mp4a.40.2', 'avc1.640033'] },
      { uri: 'b.m3u8', width: 1920, height: 1080, codecs: ['mp4a.40.2', 'hvc1.1.6.L120.B0'] },
    ])).toEqual({ kind: 'none' });
  });

  // Feature: format-ceiling-check, Property 3: The IVS classification is total, single-valued and order-free
  test('Property 3: the IVS classification is total, single-valued and order-free', () => {
    const CLASSES: IvsClass[] = ['rejected-limit-breach', 'accepted', 'disconnected', 'rejected-at-connect', 'no-evidence'];
    const input = windowArb.chain((w) =>
      fc.record({ w: fc.constant(w), sessions: fc.array(sessionArb(w), { maxLength: 4 }), tee: teeArb(w), seed: fc.integer() }),
    );
    fc.assert(
      fc.property(input, ({ w, sessions, tee, seed }) => {
        const out = classifyIvs(sessions, tee, w);
        expect(CLASSES).toContain(out.cls);

        const permuted = shuffle(sessions, seed).map((s, i) =>
          s.detail ? { ...s, detail: { ...s.detail, truncatedEvents: shuffle(s.detail.truncatedEvents ?? [], seed + i) } } : s,
        );
        expect(classifyIvs(permuted, tee, w).cls).toBe(out.cls);

        const inWindow = (s: SessionInfo) => {
          const t = Date.parse(s.summary.startTime);
          return t >= w.startMs - SLACK_MS && t <= w.endMs;
        };
        const breach = sessions.some((s) => inWindow(s) && (s.detail?.truncatedEvents ?? []).some((e) => e.type === 'IVS Limit Breach'));
        if (breach) expect(out.cls).toBe('rejected-limit-breach');
        else expect(out.cls).not.toBe('rejected-limit-breach');

        if (tee.failedAtMs !== null && tee.failedAtMs < w.endMs - w.startMs - SLACK_MS) expect(out.cls).not.toBe('accepted');
        if (!sessions.some(inWindow)) expect(out.cls).toBe(tee.failedAtMs === null ? 'no-evidence' : 'rejected-at-connect');
      }),
      RUNS,
    );
  });

  // Feature: format-ceiling-check, Property 4: Exit code matches the two outcomes
  test('Property 4: exit code matches the two outcomes', () => {
    const cls = fc.constantFrom<IvsClass>('rejected-limit-breach', 'accepted', 'disconnected', 'rejected-at-connect', 'no-evidence');
    fc.assert(
      fc.property(cls, fc.boolean(), (c, playable) => {
        const ml: MlOutcome = { pick: { kind: 'none' }, playable };
        const v = verdict({ cls: c, reason: '' }, ml);
        const ivsOk = IVS_PASSES.includes(c);
        expect(v.exitCode).toBe(ivsOk ? (playable ? 0 : 4) : playable ? 3 : 5);
        expect(v.ok).toBe(v.exitCode === 0);
      }),
      RUNS,
    );
    expect([...IVS_PASSES].sort()).toEqual(['disconnected', 'rejected-at-connect', 'rejected-limit-breach']);
  });

  // Feature: format-ceiling-check, Property 5: No secret reaches the report
  test('Property 5: no secret reaches the report', () => {
    const PLACEHOLDERS = '<redacted> <account> <distribution>.cloudfront.net';
    const secret = token(`${ALNUM}_-`, 8, 64).filter((s) => !PLACEHOLDERS.includes(s));
    const account = token('0123456789', 12, 12);
    const domain = token('abcdefghijklmnopqrstuvwxyz0123456789', 13, 14).map((d) => `${d}.cloudfront.net`);
    const field = fc.constantFrom('tee', 'note', 'uri', 'segment', 'decodeError', 'streamId', 'failed', 'reason', 'ffmpeg');

    fc.assert(
      fc.property(secret, account, domain, fc.uniqueArray(field, { minLength: 1, maxLength: 9 }), (key, acct, cf, where) => {
        const put = (f: (typeof where)[number], plain: string) => (where.includes(f) ? `${plain} ${key}` : plain);
        const arn = `arn:aws:ivs:us-east-1:${acct}:channel/AbCdEf123456`;
        const playback = `https://a1b2c3d4e5f6.us-east-1.playback.live-video.net/api/video/v1/us-east-1.${acct}.channel.AbCdEf123456.m3u8`;
        const w = { startMs: T0, endMs: T0 + 120_000 };
        const variants: Variant[] = [
          { uri: put('uri', 'index_4.m3u8'), width: 3840, height: 2160, codecs: ['mp4a.40.2', 'hvc1.1.6.L150.B0'], bandwidth: 11580800 },
        ];
        const session: SessionInfo = {
          summary: { streamId: put('streamId', 'st-1'), startTime: iso(T0 + 2000), endTime: iso(T0 + 7000), hasErrorEvent: true },
          detail: { truncatedEvents: [{ type: 'IVS Limit Breach', name: 'Ingest Resolution', eventTime: iso(T0 + 7000), code: '' }] },
        };
        const inputs: ReportInputs = {
          startedAtIso: iso(T0), window: w, region: 'us-east-1', ffmpegVersion: put('ffmpeg', 'ffmpeg version 9.0.2'), pushSeconds: 120,
          tee: { failedAtMs: 7200, lines: [{ tMs: 7200, text: put('tee', `[tee @ 0x1] Slave muxer #0 failed: rtmps://${cf}/app ${arn}`) }] },
          sessions: [session],
          ivs: { cls: 'rejected-limit-breach', session, reason: put('reason', `IVS Limit Breach at ${arn}`) },
          variants,
          segmentUri: put('segment', `https://${cf}/segment_4_0.mp4`),
          probe: { codec: 'hevc', width: 3840, height: 2160, decodeOk: false, decodeError: put('decodeError', `bad frame in ${playback}`), qrPayload: '1798057625257' },
          ml: { pick: { kind: 'one', variant: variants[0] }, playable: false, failed: put('failed', `GET https://${cf}/x: 403 for ${arn}`) },
          channelRunningMs: 138_000,
          notes: [put('note', `see ${playback} and ${arn} via ${cf}`)],
        };
        // Not vacuous: without the key in the secret list, it is in the report. (ARNs, the playback URL's
        // account ID and the CloudFront domain are redacted regardless of the list.)
        expect(buildReport(inputs, [])).toContain(key);
        const report = buildReport(inputs, [key]);
        expect(report).not.toContain(key);
        expect(report).not.toContain(acct);
        expect(report).not.toContain(cf);
      }),
      RUNS,
    );
  });
});

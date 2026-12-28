// Example tests for src/ceiling.ts on what real 2160p pushes recorded: an IVS session that ended
// with a resolution limit breach, the std playlists with the 2160p rung, and FFmpeg's tee lines.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { StreamSession } from '../src/health.js';
import {
  buildReport, classifyIvs, ivsTeeResult, judgeMediaLive, mediaSegments, parseMasterPlaylist, pickUhd, rungProblems,
  type ChannelDescription, type Probe, type SessionInfo, type TimedLine,
} from '../src/ceiling.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

// Spike 1.3's session, with the push starting 1.3 s before it, as in that run.
const RECORDED: StreamSession = JSON.parse(fixture('session-uhd-rejected-limit-breach.json')).streamSession;
const START = Date.parse('2026-12-23T19:59:01.700Z');
const W = { startMs: START, endMs: START + 120_000 };
const IVS_HOST = 'a1b2c3d4e5f6.global-contribute.live-video.net';

const session = (detail: StreamSession, summary: Partial<SessionInfo['summary']> = {}): SessionInfo => ({
  summary: { streamId: detail.streamId!, startTime: detail.startTime!, endTime: detail.endTime, hasErrorEvent: true, ...summary },
  detail,
});
const withoutBreach = (s: StreamSession): StreamSession => ({ ...s, truncatedEvents: s.truncatedEvents!.filter((e) => e.type !== 'IVS Limit Breach') });

// FFmpeg's lines, exactly as stream.log had them.
const ML_REFUSED = "[tee @ 0x5f419a5fc0c0] Slave muxer #1 failed: Connection refused, continuing with 1/2 slaves.";
const IVS_FAILED = '[tee @ 0x58f145e06080] Slave muxer #0 failed: Broken pipe, continuing with 1/2 slaves.'; // a real push: IVS dropped the connection
const ALL_FAILED = '[tee @ 0x5f419a5fc0c0] All tee outputs failed.'; // a real push, with MediaLive at a refused port
const NO_TEE = { failedAtMs: null, lines: [] };

describe('playlists from a real 2160p push', () => {
  test('std with the rung: four variants, the 2160p HEVC one picked', () => {
    const vs = parseMasterPlaylist(fixture('std-multivariant-uhd.m3u8'));
    expect(vs.map((v) => `${v.width}x${v.height}`)).toEqual(['1920x1080', '1280x720', '854x480', '3840x2160']);
    expect(pickUhd(vs)).toEqual({
      kind: 'one',
      variant: { uri: 'index_4.m3u8', width: 3840, height: 2160, codecs: ['mp4a.40.2', 'hvc1.1.6.L150.B0'], bandwidth: 11580800 },
    });
  });

  test('std without the rung: none', () => {
    expect(pickUhd(parseMasterPlaylist(fixture('std-multivariant.m3u8')))).toEqual({ kind: 'none' });
  });

  test('the 2160p media playlist: its init segment and its one complete segment', () => {
    expect(mediaSegments(fixture('std-media-uhd.m3u8'))).toEqual({ init: 'segment_4_0_init.mp4', segments: ['segment_4_0.mp4'] });
  });
});

describe('the IVS tee lines', () => {
  test('with MediaLive connected, the IVS slave failing is slave #0', () => {
    const lines: TimedLine[] = [{ tMs: 2400, text: ML_REFUSED }, { tMs: 7200, text: IVS_FAILED }];
    expect(ivsTeeResult(lines, IVS_HOST)).toEqual({ failedAtMs: 7200, lines: [lines[1]] });
  });

  test('when every slave failed, FFmpeg names none: no IVS failure from the log', () => {
    const lines: TimedLine[] = [{ tMs: 2400, text: ML_REFUSED }, { tMs: 7300, text: ALL_FAILED }];
    expect(ivsTeeResult(lines, IVS_HOST)).toEqual(NO_TEE);
  });

  test('a line naming the IVS host counts', () => {
    const line = { tMs: 900, text: `[tls @ 0x1] Error in the pull function. rtmps://${IVS_HOST}:443/app/<redacted>` };
    expect(ivsTeeResult([line], IVS_HOST).failedAtMs).toBe(900);
  });
});

describe('the IVS classes, from the recorded session', () => {
  test('recorded: rejected-limit-breach, with the breach event', () => {
    const out = classifyIvs([session(RECORDED)], NO_TEE, W);
    expect(out.cls).toBe('rejected-limit-breach');
    expect(out.breach).toEqual({ name: 'Ingest Resolution', type: 'IVS Limit Breach', eventTime: '2026-12-23T19:59:08+00:00', code: '' });
  });

  test('the same session without the breach event: disconnected', () => {
    expect(classifyIvs([session(withoutBreach(RECORDED))], NO_TEE, W).cls).toBe('disconnected');
  });

  test('without the breach and still live at the end: accepted', () => {
    const live = { ...withoutBreach(RECORDED), endTime: null };
    expect(classifyIvs([session(live)], NO_TEE, W).cls).toBe('accepted');
  });

  test('live at the end, but the tee failed early: disconnected, not accepted', () => {
    const live = { ...withoutBreach(RECORDED), endTime: null };
    expect(classifyIvs([session(live)], { failedAtMs: 7200, lines: [] }, W).cls).toBe('disconnected');
  });

  test('no session and the tee failed: rejected-at-connect; no session and no failure: no-evidence', () => {
    expect(classifyIvs([], { failedAtMs: 1200, lines: [] }, W).cls).toBe('rejected-at-connect');
    expect(classifyIvs([], NO_TEE, W).cls).toBe('no-evidence');
  });

  test('a session that started more than 10 s before the push is not ours', () => {
    const early = { ...RECORDED, startTime: '2026-12-23T19:58:40+00:00' };
    expect(classifyIvs([session(early)], NO_TEE, W).cls).toBe('no-evidence');
  });
});

describe('the MediaLive side', () => {
  const pick = pickUhd(parseMasterPlaylist(fixture('std-multivariant-uhd.m3u8')));
  const QR = String(Date.parse('2026-12-23T19:59:05Z'));
  const ok: Probe = { codec: 'hevc', width: 3840, height: 2160, decodeOk: true, qrPayload: QR };

  test('playable: HEVC 3840x2160, clean decode, QR inside the push', () => {
    expect(judgeMediaLive(pick, ok, W)).toEqual({ pick, playable: true, qrMs: Number(QR) });
  });

  test.each<[string, Probe, string]>([
    ['AVC', { ...ok, codec: 'h264' }, "the segment's video is h264, not hevc"],
    ['1080p', { ...ok, width: 1920, height: 1080 }, 'the segment is 1920x1080, not 3840x2160'],
    ['decode error', { ...ok, decodeOk: false, decodeError: 'Invalid NAL unit size\nmore' }, 'decode error: Invalid NAL unit size'],
    ['no QR', { ...ok, qrPayload: undefined }, 'no QR code with epoch ms in the decoded frame'],
    ['QR before the push', { ...ok, qrPayload: String(START - 60_000) }, 'the QR time is outside the push'],
  ])('%s: not playable, the first condition that failed is named', (_name, probe, failed) => {
    expect(judgeMediaLive(pick, probe, W)).toMatchObject({ playable: false, failed });
  });

  test('no rung, or no segment fetched: not playable, the fetch problem if there was one', () => {
    expect(judgeMediaLive({ kind: 'none' }, undefined, W).failed).toBe('no 2160p HEVC variant in the std playlist');
    expect(judgeMediaLive({ kind: 'none' }, undefined, W, 'GET std playlist: status 404').failed).toBe('GET std playlist: status 404');
    expect(judgeMediaLive(pick, undefined, W).failed).toBe('no segment of the 2160p variant was fetched');
  });
});

describe('preflight: does the channel have the rung?', () => {
  const rung = { Name: '2160p', Width: 3840, Height: 2160, CodecSettings: { H265Settings: {} } };
  const avc = { Name: '1080p', Width: 1920, Height: 1080, CodecSettings: { H264Settings: {} } };
  test('deployed with -c uhdRung=true: no problems', () => {
    const c: ChannelDescription = { State: 'IDLE', InputSpecification: { Resolution: 'UHD' }, EncoderSettings: { VideoDescriptions: [avc, rung] } };
    expect(rungProblems(c)).toEqual([]);
  });
  test('deployed without the flag: both problems and the deploy command', () => {
    const c: ChannelDescription = { State: 'IDLE', InputSpecification: { Resolution: 'HD' }, EncoderSettings: { VideoDescriptions: [avc] } };
    expect(rungProblems(c)).toEqual([
      "the MediaLive channel's input specification is HD, not UHD",
      'the MediaLive channel has no 2160p video description',
      'deploy with: cd infra && npx cdk deploy latency-demo-elemental -c myPublicIp=<ip>/32 -c uhdRung=true',
    ]);
  });
});

test('the report for one full run, worked by hand', () => {
  const s = session(RECORDED);
  const variants = parseMasterPlaylist(fixture('std-multivariant-uhd.m3u8'));
  const pick = pickUhd(variants);
  const probe: Probe = { codec: 'hevc', width: 3840, height: 2160, decodeOk: true, qrPayload: '1798055945000' };
  const tee = ivsTeeResult([{ tMs: 6500, text: IVS_FAILED }], IVS_HOST);
  const report = buildReport({
    startedAtIso: '2026-12-23T19:59:01Z', window: W, region: 'us-east-1', ffmpegVersion: 'ffmpeg version 9.0.2', pushSeconds: 120,
    tee, sessions: [s], ivs: classifyIvs([s], tee, W), variants, segmentUri: 'segment_4_0.mp4', probe,
    ml: judgeMediaLive(pick, probe, W), channelRunningMs: 138_000, notes: [],
  }, []);
  expect(report).toBe(`# Format ceiling check

Run 2026-12-23T19:59:01Z, us-east-1, push 120 s, ffmpeg version 9.0.2.
Sent: 3840x2160 H.264 Main 30 fps, 8 Mbps CBR, AAC-LC stereo, to both services from one encode.

| Service | What happened | Evidence |
|---|---|---|
| IVS (STANDARD channel) | Rejected: limit breach, Ingest Resolution | Ingest Resolution event at +6.3 s; IVS output failed at 6.5 s |
| MediaLive → MediaPackage → CloudFront | 2160p HEVC rendition, playable | hvc1.1.6.L150.B0 3840x2160; segment decoded, QR 1798055945000 (inside the push) |

## IVS

Outcome: \`rejected-limit-breach\` (IVS Limit Breach: Ingest Resolution).

Session \`st-1AbCdEfGhIjKlMnOpQrStUv\`: start +1.3 s, end +6.3 s, hasErrorEvent.
IVS saw: avc1.4D4033 3840x2160 @ 30 fps, target 7813 kbps.

| Time | Type | Name | Code |
|---|---|---|---|
| +1.3 s | IVS Stream State Change | Session Created |  |
| +3.3 s | IVS Stream State Change | Stream Start |  |
| +6.3 s | IVS Limit Breach | Ingest Resolution |  |
| +6.3 s | IVS Stream State Change | Session Ended |  |
| +11.3 s | IVS Stream State Change | Stream End |  |

FFmpeg, IVS output:

\`\`\`
   6.5 s  ${IVS_FAILED}
\`\`\`

IVS events are best-effort: a missing event doesn't by itself mean IVS accepted the stream.

## MediaLive

Renditions in the std playlist:

| Resolution | Codecs | Bandwidth | URI |
|---|---|---|---|
| 1920x1080 | mp4a.40.2, avc1.4D4028 | 5860800 | index_1.m3u8 |
| 1280x720 | mp4a.40.2, avc1.4D401F | 3572798 | index_2.m3u8 |
| 854x480 | mp4a.40.2, avc1.4D401F | 1513600 | index_3.m3u8 |
| 3840x2160 | mp4a.40.2, hvc1.1.6.L150.B0 | 11580800 | index_4.m3u8 |

Segment: \`segment_4_0.mp4\` (saved next to this report).
FFprobe: hevc 3840x2160. Decode: no errors. QR: 1798055945000.
Playable: yes.

## Cost

Channel running 2.3 min with the 2160p rung: about $0.33 at $8.64/h (MediaLive bills from the start request, so a little more).
IVS: at most 120 s of STANDARD input at $2.00/h.
`);
});

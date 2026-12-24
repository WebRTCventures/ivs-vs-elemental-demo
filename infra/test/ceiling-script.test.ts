// Runs scripts/ceiling-check.sh (path E) end to end against stand-ins: the stub `aws` (with a channel
// state that start/stop change), a local HTTP server that plays CloudFront, a stub stream.sh that
// prints scripted FFmpeg lines and stops on SIGINT, and stub ffmpeg/ffprobe for the segment checks.
// CEILING_TIME_SCALE=0.01 turns the 60 s push into 0.6 s.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const FIXTURES = join(INFRA, 'test', 'fixtures');
const STD = '/out/v1/latency-demo/latency-demo/std';
const KEY = 'sk_us-east-1_SENTINELsecret123';
const IVS_HOST = 'a1b2c3d4e5f6.global-contribute.live-video.net';

const tmp = mkdtempSync(join(tmpdir(), 'ceiling-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const bin = join(tmp, 'bin');
mkdirSync(bin);
const script = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}`);
  chmodSync(path, 0o755);
};

// stream.sh: records that it ran, prints STUB_PUSH_LINES (one "<delay s>\t<text>" per line) to stderr,
// then streams until SIGINT, or exits on its own after them with STUB_PUSH_EXIT set.
const STREAM_SH = join(tmp, 'stream.sh');
script(STREAM_SH, `echo "started $*" >>"$STUB_PUSH_LOG"
trap 'echo SIGINT >>"$STUB_PUSH_LOG"; exit 0' INT TERM
while IFS=$'\\t' read -r delay text; do
  [[ -n $delay ]] || continue
  sleep "$delay"; printf '%s\\n' "\${text//KEY/$IVS_STREAM_KEY}" >&2
done <<<"\${STUB_PUSH_LINES:-}"
[[ -n \${STUB_PUSH_EXIT:-} ]] && exit 0
while :; do sleep 0.02; done
`);
script(join(bin, 'ffmpeg'), `case " $* " in
  *" -version "*) echo "ffmpeg version 9.0.2-stub Copyright (c) 2000-2026 the FFmpeg developers" ;;
  *quirc*) echo "frame:0 pts:0"; echo "lavfi.quirc.0.payload=$STUB_QR" ;;
  *" -xerror "*) [[ -n \${STUB_DECODE_ERR:-} ]] && { echo "$STUB_DECODE_ERR" >&2; exit 1; } ;;
esac
exit 0
`);
script(join(bin, 'ffprobe'), `[[ " $* " == *" -version "* ]] && { echo "ffprobe version 9.0.2-stub"; exit 0; }
printf '{"streams":[{"codec_name":"%s","width":3840,"height":2160}]}\n' "\${STUB_CODEC:-hevc}"
`);

/** What the fake CloudFront serves: the std playlist with or without the rung. */
let master = 'std-multivariant-uhd.m3u8';
let dropSegment = false; // close the connection instead of sending the segment
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const send = (body: string | Buffer, type = 'application/vnd.apple.mpegurl') => res.writeHead(200, { 'content-type': type }).end(body);
    if (path === `${STD}/index.m3u8`) return send(readFileSync(join(FIXTURES, master)));
    if (path === `${STD}/index_4.m3u8`) return send(readFileSync(join(FIXTURES, 'std-media-uhd.m3u8')));
    if (path === `${STD}/segment_4_0_init.mp4`) return send(Buffer.from('init'), 'video/mp4');
    if (path === `${STD}/segment_4_0.mp4`) return dropSegment ? void req.socket.destroy() : send(Buffer.from('segment'), 'video/mp4');
    res.writeHead(404).end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const channelJson = (state: string, rung = true) => JSON.stringify({
  State: state,
  InputSpecification: { Codec: 'AVC', Resolution: rung ? 'UHD' : 'HD', MaximumBitrate: 'MAX_10_MBPS' },
  EncoderSettings: {
    VideoDescriptions: [
      { Name: '1080p', Width: 1920, Height: 1080, CodecSettings: { H264Settings: {} } },
      ...(rung ? [{ Name: '2160p', Width: 3840, Height: 2160, CodecSettings: { H265Settings: {} } }] : []),
    ],
  },
});

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+00:00');

interface Case {
  args?: string[];
  state?: 'IDLE' | 'RUNNING';
  rung?: boolean; // the channel deployed with the rung (default true)
  breach?: boolean; // the IVS session has the Ingest Resolution event (default true)
  sessionEnds?: boolean; // the IVS session ends 5 s in (default true); false: still live
  lines?: string; // STUB_PUSH_LINES
  env?: Record<string, string>;
  signalAfterStart?: boolean; // SIGINT the process group once stream.sh runs
}
interface Result { status: number | null; stdout: string; stderr: string; calls: string[]; push: string[]; files: Record<string, string> }

let n = 0;
function run(c: Case = {}): Promise<Result> {
  const dir = join(tmp, `run-${n++}`);
  const recordings = join(dir, 'recordings');
  const sessions = join(dir, 'sessions');
  mkdirSync(sessions, { recursive: true });
  // The session starts 5 s after now, inside the push window that opens a moment later.
  const start = Date.now() + 5000;
  const detail = {
    streamId: 'st-1AbCdEfGhIjKlMnOpQrStUv', startTime: iso(start), endTime: c.sessionEnds === false ? null : iso(start + 5000),
    channel: { arn: 'arn:aws:ivs:us-east-1:123456789012:channel/AbCdEf123456', name: 'latency-demo-ivs', type: 'STANDARD' },
    ingestConfigurations: { videoConfigurations: [{ codec: 'avc1.4D4033', videoWidth: 3840, videoHeight: 2160, targetFramerate: 30, targetBitrate: 7813000 }] },
    truncatedEvents: [
      { name: 'Session Created', type: 'IVS Stream State Change', eventTime: iso(start), code: '' },
      ...(c.breach === false ? [] : [{ name: 'Ingest Resolution', type: 'IVS Limit Breach', eventTime: iso(start + 5000), code: '' }]),
    ],
  };
  writeFileSync(join(sessions, `${detail.streamId}.json`), JSON.stringify({ streamSession: detail }));
  writeFileSync(join(dir, 'list.json'), JSON.stringify({ streamSessions: [{ streamId: detail.streamId, startTime: detail.startTime, endTime: detail.endTime, hasErrorEvent: c.breach !== false }] }));
  writeFileSync(join(dir, 'channel.json'), channelJson(c.state ?? 'IDLE', c.rung ?? true));
  writeFileSync(join(dir, 'state'), `${c.state ?? 'IDLE'}\n`);

  return new Promise((resolve) => {
    const child = spawn(join(INFRA, 'scripts', 'ceiling-check.sh'), c.args ?? ['60'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // its own process group, so the test can Ctrl-C it the way a terminal does
      env: {
        ...process.env,
        PATH: `${bin}:${join(INFRA, 'test', 'stub')}:${process.env.PATH}`,
        STUB_LOG: join(dir, 'calls.log'),
        STUB_STD_URL: `${base}${STD}/index.m3u8`,
        STUB_CHANNEL: join(dir, 'channel.json'),
        STUB_STATE_FILE: join(dir, 'state'),
        STUB_UHD: c.rung === false ? '0' : '1',
        STUB_SESSIONS: join(dir, 'list.json'),
        STUB_SESSION_DIR: sessions,
        STUB_PUSH_LOG: join(dir, 'push.log'),
        STUB_PUSH_LINES: c.lines ?? `0.05\t[tee @ 0x1] Slave '[f=flv]rtmps://${IVS_HOST}:443/app/KEY': opening\n0.02\t[tee @ 0x1] Slave muxer #0 failed: Broken pipe, continuing with 1/2 slaves.`,
        STUB_QR: String(start),
        CEILING_STREAM_SH: STREAM_SH,
        CEILING_TIME_SCALE: '0.01',
        CEILING_RECORDINGS: recordings,
        IVS_INGEST_URL: `rtmps://${IVS_HOST}:443/app`,
        IVS_STREAM_KEY: KEY,
        MEDIALIVE_INPUT_URL: 'rtmp://203.0.113.10:1935/live',
        MEDIALIVE_STREAM_NAME: 'latency-demo',
        ...c.env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    if (c.signalAfterStart) {
      const poll = setInterval(() => {
        if (existsSync(join(dir, 'push.log'))) {
          clearInterval(poll);
          setTimeout(() => process.kill(-child.pid!, 'SIGINT'), 100);
        }
      }, 10);
      child.on('close', () => clearInterval(poll));
    }
    child.on('close', (status) => {
      const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []);
      const files: Record<string, string> = {};
      if (existsSync(recordings)) {
        for (const runDir of readdirSync(recordings)) {
          for (const f of readdirSync(join(recordings, runDir))) files[f] = readFileSync(join(recordings, runDir, f), 'utf8');
        }
      }
      resolve({ status, stdout, stderr, calls: read(join(dir, 'calls.log')), push: read(join(dir, 'push.log')), files });
    });
  });
}

const called = (r: Result, op: string) => r.calls.filter((c) => c.startsWith(op)).length;
const REDEPLOY = 'Redeploy without the rung when you\'re done: cd infra && npx cdk deploy latency-demo-elemental -c myPublicIp=<ip>/32';
const noKey = (r: Result) => {
  expect(r.stdout).not.toContain(KEY);
  expect(r.stderr).not.toContain(KEY);
  for (const [name, body] of Object.entries(r.files)) expect(body, name).not.toContain(KEY);
};

describe('ceiling-check.sh', () => {
  test('idle channel: starts it, pushes 2160p, reports both sides, stops it, exit 0', async () => {
    const r = await run();
    expect(r.status, r.stderr).toBe(0);
    expect(called(r, 'medialive start-channel')).toBe(1);
    expect(called(r, 'medialive stop-channel')).toBe(1);
    expect(r.push[0]).toBe('started live --uhd');
    expect(r.stdout).toContain('| IVS (STANDARD channel) | Rejected: limit breach, Ingest Resolution |');
    expect(r.stdout).toContain('| MediaLive → MediaPackage → CloudFront | 2160p HEVC rendition, playable | hvc1.1.6.L150.B0 3840x2160;');
    expect(r.stdout).toMatch(/IVS output failed at \d+\.\d s/);
    expect(r.stdout).toContain('Slave muxer #0 failed: Broken pipe');
    expect(r.files['report.md']).toBe(r.stdout.replace(/\n$/, ''));
    for (const f of ['master.m3u8', 'uhd.m3u8', 'init.mp4', 'segment.mp4', 'uhd-segment.mp4', 'stream.log', 'sessions.json']) expect(Object.keys(r.files)).toContain(f);
    expect(r.stderr).toContain(REDEPLOY);
    noKey(r);
  });

  test('the key in stream.sh\'s output (if it ever got through) is redacted in the report and the log', async () => {
    const r = await run();
    expect(r.files['stream.log']).toContain(`rtmps://${IVS_HOST}:443/app/<redacted>`);
    expect(r.files['sessions.json']).not.toContain('123456789012');
    noKey(r);
  });

  test('running channel: left alone, no start or stop', async () => {
    const r = await run({ state: 'RUNNING' });
    expect(r.status, r.stderr).toBe(0);
    expect(called(r, 'medialive start-channel')).toBe(0);
    expect(called(r, 'medialive stop-channel')).toBe(0);
  });

  test('IVS kept the stream (no breach, still live, no tee failure): exit 3, the report says it contradicts the post', async () => {
    const r = await run({ breach: false, sessionEnds: false, lines: '' });
    expect(r.status).toBe(3);
    expect(r.stdout).toContain('Accepted (contradicts the post)');
    expect(r.stdout).toContain("**IVS accepted the 2160p stream, which contradicts the post's claim.**");
    expect(r.stderr).toContain(REDEPLOY);
  });

  test('no 2160p rendition in the std playlist: exit 4', async () => {
    master = 'std-multivariant.m3u8';
    try {
      const r = await run();
      expect(r.status).toBe(4);
      expect(r.stdout).toContain('| MediaLive → MediaPackage → CloudFront | No playable 2160p rendition | no 2160p HEVC variant in the std playlist |');
      expect(r.stderr).toContain(REDEPLOY);
      expect(called(r, 'medialive stop-channel')).toBe(1);
    } finally {
      master = 'std-multivariant-uhd.m3u8';
    }
  });

  test('the segment fetch fails: exit 4, the report and poll.log name the error, not just "status -"', async () => {
    dropSegment = true;
    try {
      const r = await run();
      expect(r.status).toBe(4);
      expect(r.stdout).toMatch(/GET init: status 200; GET segment_4_0\.mp4: .+ after \d+\.\d s/);
      expect(r.stdout).not.toContain('status 200 / -');
      expect(r.files['poll.log']).toMatch(/GET segment_4_0\.mp4: /);
    } finally {
      dropSegment = false;
    }
  });

  test('both wrong (IVS kept it, the segment is AVC): exit 5', async () => {
    const r = await run({ breach: false, sessionEnds: false, lines: '', env: { STUB_CODEC: 'h264' } });
    expect(r.status).toBe(5);
    expect(r.stdout).toContain("the segment's video is h264, not hevc");
  });

  test('the source stops on its own (all tee outputs failed): noted, and the session still decides', async () => {
    const r = await run({ lines: '0.05\t[tee @ 0x1] All tee outputs failed.', env: { STUB_PUSH_EXIT: '1' } });
    expect(r.stdout).toMatch(/The source stopped on its own at \d+\.\d s, status 0\./);
    expect(r.stdout).toContain('Rejected: limit breach, Ingest Resolution');
    expect(r.stdout).not.toContain('IVS output failed at');
  });

  test.each([[['30']], [['601']], [['abc']], [['--ivs-only']], [['--keep-channel', '120']], [['60', '60']]])('%j: usage, exit 2, no AWS call', async (args) => {
    const r = await run({ args });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: ceiling-check.sh [SECONDS]');
    expect(r.calls).toEqual([]);
    expect(r.push).toEqual([]);
  });

  const preflight: Array<[string, Case, string[]]> = [
    ['no destination variables', { env: { IVS_INGEST_URL: '', IVS_STREAM_KEY: '', MEDIALIVE_INPUT_URL: '', MEDIALIVE_STREAM_NAME: '' } },
      ['IVS_INGEST_URL is not set', 'IVS_STREAM_KEY is not set', 'MEDIALIVE_INPUT_URL is not set', 'MEDIALIVE_STREAM_NAME is not set']],
    ['the IVS channel is live', { env: { STUB_IVS_LIVE: '1' } }, ['the IVS channel is live; stop whatever is streaming to it first']],
    ['the channel was deployed without the rung', { rung: false },
      ["the MediaLive channel's input specification is HD, not UHD", 'the MediaLive channel has no 2160p video description', '-c uhdRung=true']],
    ['no credentials', { env: { STUB_NOCREDS: '1' } }, ['no valid AWS credentials']],
  ];
  test.each(preflight)('preflight, %s: every problem listed, exit 1, nothing pushed, channel untouched', async (_name, c, messages) => {
    const r = await run(c);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ceiling-check.sh: cannot run:');
    for (const m of messages) expect(r.stderr).toContain(m);
    expect(r.push).toEqual([]);
    expect(called(r, 'medialive start-channel')).toBe(0);
    expect(r.stdout).toBe('');
  });

  test('Ctrl-C during the push: stops the push and the channel it started, prints the redeploy line, exit 130', async () => {
    const r = await run({ signalAfterStart: true, args: ['600'] });
    expect(r.status).toBe(130);
    expect(r.push).toContain('SIGINT');
    expect(called(r, 'medialive stop-channel')).toBe(1);
    expect(r.stderr).toContain('interrupted; stopping the push and the channel');
    expect(r.stderr).toContain(REDEPLOY);
    noKey(r);
  });
});

// Path E, the format ceiling: pushes 2160p to the IVS STANDARD channel and to MediaLive at once,
// and reports what each did. Every decision is in ceiling.ts; this file only collects the inputs.
//
// Usage: scripts/ceiling-check.sh [SECONDS]   (push length 60-600, default 120)
// Needs: the Elemental stack deployed with -c uhdRung=true; IVS_INGEST_URL, IVS_STREAM_KEY
// (. scripts/ivs-env.sh), MEDIALIVE_INPUT_URL and MEDIALIVE_STREAM_NAME in the environment; ffmpeg
// and ffprobe on PATH. Region: us-east-1, or LATENCY_DEMO_REGION.
// IAM: cloudformation:DescribeStacks, cloudformation:DescribeStackResource, ivs:GetStream,
// ivs:ListStreamSessions, ivs:GetStreamSession, medialive:DescribeChannel, medialive:StartChannel,
// medialive:StopChannel.
//
// Exit status: 0 IVS refused the stream and MediaLive's 2160p rendition is playable; 1 preflight or
// runtime error; 2 usage; 3 only the IVS side is wrong (accepted, or no evidence); 4 only the
// MediaLive side is wrong; 5 both; 130 interrupted.
//
// Test hooks: CEILING_STREAM_SH replaces ../source/stream.sh; CEILING_TIME_SCALE (0 < x <= 1)
// shortens every wait, so the script test runs in under a second; CEILING_RECORDINGS replaces
// ../recordings as the parent of the run directory.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { StreamSession } from './health.js';
import {
  buildReport, classifyIvs, ivsTeeResult, judgeMediaLive, mediaSegments, parseArgs, parseMasterPlaylist,
  pickUhd, redact, rungProblems, sessionsFromWindow, verdict,
  type ChannelDescription, type Probe, type SessionInfo, type SessionSummary, type TimedLine, type UhdPick, type Variant,
} from './ceiling.js';

const IVS_STACK = 'latency-demo-ivs';
const ML_STACK = 'latency-demo-elemental';
const INFRA = join(import.meta.dirname, '..');
const region = process.env.LATENCY_DEMO_REGION ?? 'us-east-1';
const scale = (() => {
  const s = Number(process.env.CEILING_TIME_SCALE);
  return s > 0 && s <= 1 ? s : 1;
})();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms * scale));
const REDEPLOY = `Redeploy without the rung when you're done: cd infra && npx cdk deploy ${ML_STACK} -c myPublicIp=<ip>/32`;

const POLL_FROM_MS = 20_000; // MediaPackage needs a few segments before it lists a rendition
const POLL_EVERY_MS = 5_000;
const IVS_SETTLE_MS = 15_000; // time for IVS to close the session after the push

function usage(): never {
  console.error('usage: ceiling-check.sh [SECONDS]   (SECONDS 60-600, default 120)');
  process.exit(2);
}

const args = parseArgs(process.argv.slice(2)) ?? usage();
// The IVS stream key. Not the MediaLive stream name: it is the stack's `latency-demo` output, the
// prefix of every resource name, and the input is locked by its security group, not by the name.
const secrets = [process.env.IVS_STREAM_KEY ?? ''];
const say = (msg: string) => console.error(`ceiling-check.sh: ${redact(msg, secrets)}`);

/** The AWS CLI with an argument array (no shell). */
function aws(argv: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync('aws', [...argv, '--region', region], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' } });
  if (r.error) return { ok: false, out: '', err: `can't run the aws CLI (${r.error.message}); enter the dev shell first` };
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}
const resourceId = (stack: string, logicalId: string) =>
  aws(['cloudformation', 'describe-stack-resource', '--stack-name', stack, '--logical-resource-id', logicalId,
    '--query', 'StackResourceDetail.PhysicalResourceId', '--output', 'text']);
// channel.sh's messages go to stderr, so stdout carries only the report.
const channelSh = (verb: 'start' | 'stop') =>
  spawnSync(join(INFRA, 'scripts', 'channel.sh'), [verb], { stdio: ['ignore', 2, 2] }).status === 0;

// --- Preflight -------------------------------------------------------------------------------------
const problems: string[] = [];
const need = (cond: boolean, msg: string) => { if (!cond) problems.push(msg); };

const id = aws(['sts', 'get-caller-identity', '--output', 'text']);
need(id.ok, `no valid AWS credentials: ${id.err}`);
for (const name of ['IVS_INGEST_URL', 'IVS_STREAM_KEY', 'MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME']) {
  need(!!process.env[name], `${name} is not set (. infra/scripts/ivs-env.sh and the MediaLive outputs, as for stream.sh live)`);
}
const ivsHost = (() => { try { return new URL(process.env.IVS_INGEST_URL ?? '').hostname; } catch { return ''; } })();

let channelArn = '';
if (id.ok) {
  const c = resourceId(IVS_STACK, 'Channel');
  need(c.ok, `stack ${IVS_STACK} not found in ${region}: ${c.err}`);
  channelArn = c.out;
  if (c.ok) {
    const live = aws(['ivs', 'get-stream', '--channel-arn', channelArn, '--output', 'json']);
    if (live.ok) problems.push('the IVS channel is live; stop whatever is streaming to it first');
    else need(live.err.includes('ChannelNotBroadcasting'), `ivs get-stream failed: ${live.err}`);
  }
}

let mlChannelId = '';
let stdUrl = '';
let state = '';
if (id.ok) {
  const ch = resourceId(ML_STACK, 'MediaLiveChannel');
  need(ch.ok, `stack ${ML_STACK} not found in ${region}: ${ch.err}`);
  mlChannelId = ch.out;
  const outs = aws(['cloudformation', 'describe-stacks', '--stack-name', ML_STACK, '--query', 'Stacks[0].Outputs', '--output', 'json']);
  if (outs.ok) {
    const list: { OutputKey: string; OutputValue: string }[] = JSON.parse(outs.out || '[]') ?? [];
    stdUrl = list.find((o) => o.OutputKey === 'StdPlaybackUrl')?.OutputValue ?? '';
    need(!!stdUrl, `stack ${ML_STACK} has no StdPlaybackUrl output`);
  }
  if (ch.ok) {
    const d = aws(['medialive', 'describe-channel', '--channel-id', mlChannelId, '--output', 'json']);
    need(d.ok, `medialive describe-channel failed: ${d.err}`);
    if (d.ok) {
      const desc: ChannelDescription = JSON.parse(d.out);
      problems.push(...rungProblems(desc));
      state = desc.State ?? '';
      need(state === 'IDLE' || state === 'RUNNING', `the MediaLive channel is ${state || '?'}; wait until it is IDLE or RUNNING`);
    }
  }
  for (const tool of ['ffmpeg', 'ffprobe']) need(!spawnSync(tool, ['-version']).error, `${tool} not found on PATH; enter the dev shell first`);
}
if (problems.length) {
  say('cannot run:');
  for (const p of problems) console.error(`  - ${redact(p, secrets)}`);
  process.exit(1);
}

// --- Run -------------------------------------------------------------------------------------------
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const runDir = join(process.env.CEILING_RECORDINGS ?? join(INFRA, '..', 'recordings'), `ceiling-${stamp}`);
mkdirSync(runDir, { recursive: true });
const ffmpegVersion = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).stdout?.split('\n')[0]?.split(' ').slice(0, 3).join(' ') || 'FFmpeg ?';

let startedByUs = false;
let runningFrom: number | null = null;
let push: ChildProcess | undefined;

function stopChannelIfOurs(): number | null {
  if (runningFrom === null) return null;
  const until = Date.now();
  if (startedByUs) channelSh('stop');
  return until - runningFrom;
}

process.on('SIGINT', () => {
  say('interrupted; stopping the push' + (startedByUs ? ' and the channel' : ''));
  push?.kill('SIGINT');
  stopChannelIfOurs();
  console.error(REDEPLOY);
  process.exit(130);
});

const notes: string[] = [];
const fail = (msg: string): never => {
  say(msg);
  push?.kill('SIGINT');
  stopChannelIfOurs();
  console.error(REDEPLOY);
  process.exit(1);
};

// MediaLive bills from the start request, and starting took 48 s to 3 min in the runs, so the cost
// counts from before the start call.
runningFrom = Date.now();
if (state === 'IDLE') {
  startedByUs = true;
  if (!channelSh('start')) fail('the MediaLive channel did not start');
}

const startMs = Date.now();
const startedAtIso = new Date(startMs).toISOString().replace(/\.\d+Z$/, 'Z');
const pushMs = args.pushSeconds * 1000;
console.error(`Pushing 2160p for ${args.pushSeconds} s. Files: ${runDir}`);

const lines: TimedLine[] = [];
const streamSh = process.env.CEILING_STREAM_SH ?? join(INFRA, '..', 'source', 'stream.sh');
push = spawn(streamSh, ['live', '--uhd'], { stdio: ['ignore', 'ignore', 'pipe'] });
let pushExit: { tMs: number; code: number | null } | null = null;
const pushDone = new Promise<void>((resolve) => push!.on('close', (code) => {
  pushExit = { tMs: (Date.now() - startMs) / scale, code };
  resolve();
}));
push.on('error', (e) => fail(`can't run ${streamSh}: ${e.message}`));
createInterface({ input: push.stderr! }).on('line', (text) => {
  const line = { tMs: (Date.now() - startMs) / scale, text: redact(text, secrets) };
  lines.push(line);
  appendFileSync(join(runDir, 'stream.log'), `${(line.tMs / 1000).toFixed(1).padStart(7)}  ${line.text}\n`);
});

// MediaLive side, while the push runs: the std playlist goes stale once the input stops.
let variants: Variant[] | null = null;
let pick: UhdPick = { kind: 'none' };
let segmentUri: string | undefined;
let segment: Buffer | undefined;
let fetchProblem: string | undefined;

/** One GET; null with the reason in `problem` if it threw. The timeout covers the body too. */
let problem: string | undefined;
async function get(url: URL, timeoutMs = 10_000): Promise<{ status: number; body: Buffer } | null> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  } catch (e) {
    const err = e as Error & { cause?: Error };
    problem = `GET ${url.pathname.split('/').pop()}: ${err.cause?.message ?? err.message} after ${((Date.now() - t0) / 1000).toFixed(1)} s`;
    return null;
  }
}
// A 6 s segment of the 2160p rung is about 8.5 MB (11.6 Mbps), so it gets more time than a playlist.
const SEGMENT_TIMEOUT_MS = 60_000;
const attempt = (msg: string) => {
  fetchProblem = msg;
  appendFileSync(join(runDir, 'poll.log'), `${((Date.now() - startMs) / 1000 / scale).toFixed(1).padStart(7)}  ${msg}\n`);
};

async function pollMediaLive(): Promise<void> {
  await sleep(POLL_FROM_MS);
  const deadline = startMs + pushMs * scale;
  while (Date.now() < deadline && !pushExit) {
    const master = await get(new URL(stdUrl));
    if (!master) attempt(problem!);
    else if (master.status !== 200) attempt(`GET std playlist: status ${master.status}`);
    if (master?.status === 200) {
      writeFileSync(join(runDir, 'master.m3u8'), master.body);
      variants = parseMasterPlaylist(master.body.toString());
      pick = pickUhd(variants);
      if (pick.kind === 'one') {
        const mediaUrl = new URL(pick.variant.uri, stdUrl);
        const media = await get(mediaUrl);
        if (!media) attempt(problem!);
        if (media?.status === 200) {
          writeFileSync(join(runDir, 'uhd.m3u8'), media.body);
          const { init, segments } = mediaSegments(media.body.toString());
          const last = segments.at(-1);
          if (init && last) {
            const i = await get(new URL(init, mediaUrl));
            const iProblem = i ? `status ${i.status}` : problem;
            const s = await get(new URL(last, mediaUrl), SEGMENT_TIMEOUT_MS);
            const sProblem = s ? `status ${s.status}` : problem;
            if (i?.status === 200 && s?.status === 200) {
              writeFileSync(join(runDir, 'init.mp4'), i.body);
              writeFileSync(join(runDir, 'segment.mp4'), s.body);
              segment = Buffer.concat([i.body, s.body]);
              segmentUri = last;
              fetchProblem = undefined;
              return;
            }
            attempt(`GET init: ${iProblem}; GET ${last}: ${sProblem}`);
          }
        } else if (media) attempt(`GET ${pick.variant.uri}: status ${media.status}`);
      }
    }
    await sleep(POLL_EVERY_MS);
  }
}

await Promise.all([pollMediaLive(), Promise.race([sleep(pushMs), pushDone])]);
const endMs = Date.now();
if (pushExit) notes.push(`The source stopped on its own at ${((pushExit as { tMs: number }).tMs / 1000).toFixed(1)} s, status ${(pushExit as { code: number | null }).code}.`);
else {
  push.kill('SIGINT');
  const killer = setTimeout(() => push?.kill('SIGTERM'), 15_000 * scale);
  await pushDone;
  clearTimeout(killer);
}
// The report's window is in real ms; with a time scale the tests pass matching timestamps.
const window = { startMs, endMs: startMs + (endMs - startMs) / scale };

// IVS side, after the push: a session's end and its last events exist only once it's over.
await sleep(IVS_SETTLE_MS);
const list = aws(['ivs', 'list-stream-sessions', '--channel-arn', channelArn, '--max-results', '10', '--output', 'json']);
if (!list.ok) fail(`ivs list-stream-sessions failed: ${list.err}`);
const summaries: SessionSummary[] = JSON.parse(list.out || '{}').streamSessions ?? [];
const sessions: SessionInfo[] = sessionsFromWindow(summaries, window).map((summary) => {
  const d = aws(['ivs', 'get-stream-session', '--channel-arn', channelArn, '--stream-id', summary.streamId, '--output', 'json']);
  if (!d.ok) notes.push(`ivs get-stream-session ${summary.streamId} failed: ${redact(d.err, secrets)}`);
  return { summary, detail: d.ok ? (JSON.parse(d.out).streamSession as StreamSession) : undefined };
});
writeFileSync(join(runDir, 'sessions.json'), redact(JSON.stringify(sessions, null, 2), secrets));

// Decode the fetched 2160p segment.
let probe: Probe | undefined;
if (segment) {
  const file = join(runDir, 'uhd-segment.mp4');
  writeFileSync(file, segment);
  const p = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', file], { encoding: 'utf8' });
  const v = p.status === 0 ? (JSON.parse(p.stdout).streams?.[0] ?? {}) : {};
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-nostdin', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  const qr = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-frames:v', '1', '-vf', 'quirc,metadata=print:file=-', '-f', 'null', '-'], { encoding: 'utf8' });
  probe = {
    codec: v.codec_name,
    width: v.width,
    height: v.height,
    decodeOk: dec.status === 0 && dec.stderr.trim() === '',
    decodeError: dec.stderr.trim() || undefined,
    qrPayload: /lavfi\.quirc\.0\.payload=(\S+)/.exec(qr.stdout ?? '')?.[1],
  };
}

const channelRunningMs = stopChannelIfOurs();
const tee = ivsTeeResult(lines, ivsHost);
const ivs = classifyIvs(sessions, tee, window);
const ml = judgeMediaLive(pick, probe, window, fetchProblem);
const report = buildReport({
  startedAtIso, window, region, ffmpegVersion, pushSeconds: args.pushSeconds,
  tee, sessions, ivs, variants, segmentUri, probe, ml,
  channelRunningMs: (channelRunningMs ?? 0) / scale, notes,
}, secrets);
writeFileSync(join(runDir, 'report.md'), report);
console.log(report);
console.error(`Report: ${join(runDir, 'report.md')}`);
console.error(REDEPLOY);
process.exit(verdict(ivs, ml).exitCode);

// Pure: everything the format-ceiling check (path E) decides. Parses the std endpoint's playlists,
// classifies what IVS did with the 2160p push, judges the MediaLive rendition, and renders the report.
// No I/O, no clock reads, no environment: ceiling-cli.ts collects the inputs and passes them in.
// Field names follow the IVS API reference (ListStreamSessions, StreamSession, StreamEvent).

import { sortEvents, type StreamEvent, type StreamSession } from './health.js';
import { CHANNEL_WITH_RUNG_PER_HOUR } from '../lib/uhd-rung.js';

/** A session can start a little before the push (clocks, the capability check) and still be ours. */
export const SLACK_MS = 10_000;
export const UHD_WIDTH = 3840;
export const UHD_HEIGHT = 2160;

// --- Arguments ---------------------------------------------------------------------------------

export interface CeilingArgs { pushSeconds: number; ivsOnly: boolean; keepChannel: boolean }

/** `[--ivs-only] [--keep-channel] [SECONDS]`, SECONDS an integer 60-600 (default 120); null if invalid. */
export function parseArgs(argv: readonly string[]): CeilingArgs | null {
  const out: CeilingArgs = { pushSeconds: 120, ivsOnly: false, keepChannel: false };
  let seconds: string | undefined;
  for (const a of argv) {
    if (a === '--ivs-only') out.ivsOnly = true;
    else if (a === '--keep-channel') out.keepChannel = true;
    else if (seconds === undefined && /^\d+$/.test(a)) seconds = a;
    else return null;
  }
  if (seconds !== undefined) {
    const n = Number(seconds);
    if (n < 60 || n > 600) return null;
    out.pushSeconds = n;
  }
  return out;
}

// --- MediaLive: does the channel have the rung? -------------------------------------------------

export interface ChannelDescription {
  State?: string;
  InputSpecification?: { Codec?: string; Resolution?: string; MaximumBitrate?: string };
  EncoderSettings?: { VideoDescriptions?: { Name?: string; Width?: number; Height?: number; CodecSettings?: Record<string, unknown> }[] };
}

/** Why a DescribeChannel answer isn't a channel deployed with -c uhdRung=true; empty if it is. */
export function rungProblems(c: ChannelDescription): string[] {
  const problems: string[] = [];
  if (c.InputSpecification?.Resolution !== 'UHD') {
    problems.push(`the MediaLive channel's input specification is ${c.InputSpecification?.Resolution ?? '?'}, not UHD`);
  }
  const rung = c.EncoderSettings?.VideoDescriptions?.find((v) => v.Name === '2160p');
  if (!rung) problems.push('the MediaLive channel has no 2160p video description');
  else if (!rung.CodecSettings || !('H265Settings' in rung.CodecSettings)) problems.push('the 2160p video description is not H.265');
  if (problems.length) problems.push('deploy with: cd infra && npx cdk deploy latency-demo-elemental -c myPublicIp=<ip>/32 -c uhdRung=true');
  return problems;
}

// --- Playlists ---------------------------------------------------------------------------------

export interface Variant { uri: string; width?: number; height?: number; codecs: string[]; bandwidth?: number }

/** Attribute list of an HLS tag: KEY=value or KEY="quoted, with commas". */
function attributes(list: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  for (const m of list.matchAll(re)) out[m[1]] = m[3] ?? m[2];
  return out;
}

/** Each #EXT-X-STREAM-INF and the URI line after it, in playlist order. Other tags are skipped. */
export function parseMasterPlaylist(text: string): Variant[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants: Variant[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const a = attributes(lines[i].slice('#EXT-X-STREAM-INF:'.length));
    let j = i + 1;
    while (j < lines.length && (lines[j] === '' || lines[j].startsWith('#'))) j++;
    if (j >= lines.length) break;
    const v: Variant = { uri: lines[j], codecs: a.CODECS ? a.CODECS.split(',').map((c) => c.trim()).filter(Boolean) : [] };
    const res = /^(\d+)x(\d+)$/.exec(a.RESOLUTION ?? '');
    if (res) [v.width, v.height] = [Number(res[1]), Number(res[2])];
    if (a.BANDWIDTH !== undefined && /^\d+$/.test(a.BANDWIDTH)) v.bandwidth = Number(a.BANDWIDTH);
    variants.push(v);
    i = j;
  }
  return variants;
}

/** The inverse of parseMasterPlaylist, for tests and the report's appendix. */
export function renderMasterPlaylist(variants: readonly Variant[]): string {
  const out = ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const v of variants) {
    const attrs: string[] = [];
    if (v.codecs.length) attrs.push(`CODECS="${v.codecs.join(',')}"`);
    if (v.width !== undefined && v.height !== undefined) attrs.push(`RESOLUTION=${v.width}x${v.height}`);
    if (v.bandwidth !== undefined) attrs.push(`BANDWIDTH=${v.bandwidth}`);
    out.push(`#EXT-X-STREAM-INF:${attrs.join(',')}`, v.uri);
  }
  return out.join('\n') + '\n';
}

export const isHevc = (codec: string) => codec.startsWith('hvc1.') || codec.startsWith('hev1.');

export type UhdPick = { kind: 'one'; variant: Variant } | { kind: 'none' } | { kind: 'many'; variants: Variant[] };

/** The 2160p HEVC variant: 3840x2160 with an hvc1./hev1. codec. */
export function pickUhd(variants: readonly Variant[]): UhdPick {
  const uhd = variants.filter((v) => v.width === UHD_WIDTH && v.height === UHD_HEIGHT && v.codecs.some(isHevc));
  if (uhd.length === 1) return { kind: 'one', variant: uhd[0] };
  return uhd.length === 0 ? { kind: 'none' } : { kind: 'many', variants: uhd };
}

/** The init segment (#EXT-X-MAP) and the complete segments (#EXTINF + URI) of a media playlist. */
export function mediaSegments(text: string): { init?: string; segments: string[] } {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let init: string | undefined;
  const segments: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-MAP:')) init ??= attributes(lines[i].slice('#EXT-X-MAP:'.length)).URI;
    if (lines[i].startsWith('#EXTINF:')) {
      let j = i + 1;
      while (j < lines.length && (lines[j] === '' || lines[j].startsWith('#'))) j++;
      if (j < lines.length) segments.push(lines[j]);
      i = j;
    }
  }
  return { init, segments };
}

// --- IVS ---------------------------------------------------------------------------------------

/** One stderr line of stream.sh, with its time in ms from the start of the push. */
export interface TimedLine { tMs: number; text: string }
export interface TeeResult { failedAtMs: number | null; lines: TimedLine[] }

/**
 * The tee string puts IVS first, so FFmpeg calls it slave #0. A line is about IVS if it names slave
 * #0 or the IVS ingest host; the first such line that says "fail" or "error" is when IVS refused.
 */
export function ivsTeeResult(lines: readonly TimedLine[], ivsHost: string): TeeResult {
  const ivs = lines.filter((l) => l.text.includes('Slave muxer #0') || (ivsHost !== '' && l.text.includes(ivsHost)));
  const failed = ivs.find((l) => /fail|error/i.test(l.text));
  return { failedAtMs: failed ? failed.tMs : null, lines: ivs };
}

export interface SessionSummary { streamId: string; startTime: string; endTime?: string | null; hasErrorEvent?: boolean }
export interface SessionInfo { summary: SessionSummary; detail?: StreamSession }

/** Push window, in epoch ms. */
export interface Window { startMs: number; endMs: number }

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** Sessions that started during the push (or up to SLACK_MS before it). */
export function sessionsFromWindow<T extends { summary: SessionSummary } | SessionSummary>(sessions: readonly T[], w: Window): T[] {
  return sessions.filter((s) => {
    const summary: SessionSummary = 'summary' in s ? s.summary : (s as SessionSummary);
    const t = ms(summary.startTime);
    return t >= w.startMs - SLACK_MS && t <= w.endMs;
  });
}

export type IvsClass = 'rejected-limit-breach' | 'accepted' | 'disconnected' | 'rejected-at-connect' | 'no-evidence';
export interface IvsOutcome { cls: IvsClass; session?: SessionInfo; breach?: StreamEvent; reason: string }

const isBreach = (e: StreamEvent) => e.type === 'IVS Limit Breach';

/**
 * Exactly one class, in this order: a limit breach is the most specific evidence; a session that
 * stayed up for the whole push is "accepted", never a disconnect; then disconnected, rejected at
 * connect, and no evidence at all.
 */
export function classifyIvs(sessions: readonly SessionInfo[], tee: TeeResult, w: Window): IvsOutcome {
  // Sort so the answer doesn't depend on the order IVS (or the caller) listed things in.
  const ours = sessionsFromWindow(sessions, w)
    .slice()
    .sort((a, b) => ms(a.summary.startTime) - ms(b.summary.startTime) || a.summary.streamId.localeCompare(b.summary.streamId));
  for (const s of ours) {
    const breach = sortEvents(s.detail?.truncatedEvents ?? []).find(isBreach);
    if (breach) return { cls: 'rejected-limit-breach', session: s, breach, reason: `IVS Limit Breach: ${breach.name ?? '?'}` };
  }
  const lateMs = w.endMs - w.startMs - SLACK_MS; // relative to the push start, like tee times
  const teeFailedEarly = tee.failedAtMs !== null && tee.failedAtMs < lateMs;
  const upToTheEnd = ours.find((s) => {
    const end = ms(s.summary.endTime);
    return Number.isNaN(end) || end >= w.endMs - SLACK_MS;
  });
  if (upToTheEnd && !teeFailedEarly) {
    return { cls: 'accepted', session: upToTheEnd, reason: 'a stream session stayed up until the end of the push' };
  }
  if (ours.length) {
    const s = upToTheEnd ?? ours[0];
    return { cls: 'disconnected', session: s, reason: 'a stream session started, then IVS dropped the stream before the push ended' };
  }
  if (tee.failedAtMs !== null) {
    return { cls: 'rejected-at-connect', reason: 'IVS created no stream session, and the IVS output failed' };
  }
  return { cls: 'no-evidence', reason: 'IVS created no stream session and FFmpeg reported no error for it' };
}

// --- MediaLive ---------------------------------------------------------------------------------

export interface Probe { codec?: string; width?: number; height?: number; decodeOk: boolean; decodeError?: string; qrPayload?: string }
export interface MlOutcome { pick: UhdPick; playable: boolean; failed?: string; qrMs?: number }

/** Playable: one 2160p HEVC variant, decoded cleanly at 3840x2160, with a QR time from the push. */
export function judgeMediaLive(pick: UhdPick, probe: Probe | undefined, w: Window, fetchProblem?: string): MlOutcome {
  const no = (failed: string): MlOutcome => ({ pick, playable: false, failed });
  if (pick.kind === 'none') return no(fetchProblem ?? 'no 2160p HEVC variant in the std playlist');
  if (pick.kind === 'many') return no(`${pick.variants.length} variants are 2160p HEVC; expected one`);
  if (!probe) return no(fetchProblem ?? 'no segment of the 2160p variant was fetched');
  if (probe.codec !== 'hevc') return no(`the segment's video is ${probe.codec ?? '?'}, not hevc`);
  if (probe.width !== UHD_WIDTH || probe.height !== UHD_HEIGHT) return no(`the segment is ${probe.width ?? '?'}x${probe.height ?? '?'}, not 3840x2160`);
  if (!probe.decodeOk) return no(`decode error: ${(probe.decodeError ?? '').split('\n')[0] || 'FFmpeg failed'}`);
  if (!probe.qrPayload || !/^\d{13}$/.test(probe.qrPayload)) return no('no QR code with epoch ms in the decoded frame');
  const qrMs = Number(probe.qrPayload);
  if (qrMs < w.startMs - SLACK_MS || qrMs > w.endMs) return { pick, playable: false, failed: 'the QR time is outside the push', qrMs };
  return { pick, playable: true, qrMs };
}

// --- Verdict and cost --------------------------------------------------------------------------

export const IVS_PASSES: readonly IvsClass[] = ['rejected-limit-breach', 'rejected-at-connect', 'disconnected'];
export interface Verdict { ok: boolean; exitCode: 0 | 3 | 4 | 5 }

/** 0: both sides as the post claims; 3: IVS side wrong; 4: MediaLive side wrong; 5: both. */
export function verdict(ivs: IvsOutcome, ml: MlOutcome): Verdict {
  const ivsOk = IVS_PASSES.includes(ivs.cls);
  const exitCode = ivsOk && ml.playable ? 0 : !ivsOk && !ml.playable ? 5 : !ivsOk ? 3 : 4;
  return { ok: exitCode === 0, exitCode };
}

export function costOfRun(runningMs: number): { minutes: number; dollars: number } {
  const minutes = Math.max(0, runningMs) / 60_000;
  return { minutes, dollars: (minutes / 60) * CHANNEL_WITH_RUNG_PER_HOUR };
}

// --- Report ------------------------------------------------------------------------------------

export interface ReportInputs {
  startedAtIso: string;
  window: Window;
  region: string;
  ffmpegVersion: string;
  pushSeconds: number;
  ivsOnly: boolean;
  tee: TeeResult;
  sessions: SessionInfo[];
  ivs: IvsOutcome;
  variants: Variant[] | null;
  segmentUri?: string;
  probe?: Probe;
  ml: MlOutcome;
  channelRunningMs: number | null; // null: this run didn't track the channel (--ivs-only)
  notes: string[];
}

const sec = (tMs: number) => `${(tMs / 1000).toFixed(1)} s`;
const rel = (iso: string | null | undefined, w: Window) => {
  const t = ms(iso);
  return Number.isNaN(t) ? '—' : `${t - w.startMs >= 0 ? '+' : ''}${sec(t - w.startMs)}`;
};
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

const IVS_WHAT: Record<IvsClass, string> = {
  'rejected-limit-breach': 'Rejected: limit breach',
  'rejected-at-connect': 'Rejected at connect',
  disconnected: 'Disconnected',
  accepted: 'Accepted (contradicts the post)',
  'no-evidence': 'No evidence either way',
};

function ivsEvidence(r: ReportInputs): string {
  const parts: string[] = [];
  const b = r.ivs.breach as (StreamEvent & Record<string, unknown>) | undefined;
  if (b) parts.push(`${b.name ?? '?'} event at ${rel(b.eventTime, r.window)}`);
  if (r.tee.failedAtMs !== null) parts.push(`IVS output failed at ${sec(r.tee.failedAtMs)}`);
  if (!parts.length) parts.push(r.ivs.reason);
  return parts.join('; ');
}

function mlEvidence(r: ReportInputs): string {
  if (r.ml.pick.kind !== 'one') return r.ml.failed ?? '';
  const v = r.ml.pick.variant;
  const head = `${v.codecs.find(isHevc)} ${v.width}x${v.height}`;
  return r.ml.playable ? `${head}; segment decoded, QR ${r.ml.qrMs} (inside the push)` : `${head}; ${r.ml.failed}`;
}

/** The report, before redaction. */
function render(r: ReportInputs): string {
  const L: string[] = [];
  L.push('# Format ceiling check', '');
  L.push(`Run ${r.startedAtIso}, ${r.region}, push ${r.pushSeconds} s, ${r.ffmpegVersion}.`);
  L.push('Sent: 3840x2160 H.264 Main 30 fps, 8 Mbps CBR, AAC-LC stereo, to both services from one encode.', '');
  L.push('| Service | What happened | Evidence |', '|---|---|---|');
  L.push(`| IVS (STANDARD channel) | ${IVS_WHAT[r.ivs.cls]}${r.ivs.breach ? `, ${r.ivs.breach.name}` : ''} | ${cell(ivsEvidence(r))} |`);
  if (!r.ivsOnly) {
    L.push(`| MediaLive → MediaPackage → CloudFront | ${r.ml.playable ? '2160p HEVC rendition, playable' : 'No playable 2160p rendition'} | ${cell(mlEvidence(r))} |`);
  }
  L.push('');
  if (r.ivs.cls === 'accepted') {
    L.push('**IVS accepted the 2160p stream, which contradicts the post\'s claim.** What IVS reported is below.', '');
  }
  if (r.ivs.cls === 'no-evidence') {
    L.push('**The check can\'t tell what IVS did:** no stream session and no FFmpeg error. Run it again.', '');
  }

  L.push('## IVS', '');
  L.push(`Outcome: \`${r.ivs.cls}\` (${r.ivs.reason}).`, '');
  const ours = sessionsFromWindow(r.sessions, r.window);
  if (!ours.length) L.push('No stream session started during the push.', '');
  for (const s of ours) {
    L.push(`Session \`${s.summary.streamId}\`: start ${rel(s.summary.startTime, r.window)}, end ${rel(s.summary.endTime, r.window)}` +
      `${s.summary.hasErrorEvent ? ', hasErrorEvent' : ''}.`);
    const v = s.detail?.ingestConfigurations?.videoConfigurations?.[0] ?? s.detail?.ingestConfiguration?.video;
    if (v) L.push(`IVS saw: ${v.codec ?? '?'} ${v.videoWidth ?? '?'}x${v.videoHeight ?? '?'} @ ${v.targetFramerate ?? '?'} fps, target ${v.targetBitrate !== undefined ? Math.round(v.targetBitrate / 1000) : '?'} kbps.`);
    const events = sortEvents(s.detail?.truncatedEvents ?? []);
    if (events.length) {
      L.push('', '| Time | Type | Name | Code |', '|---|---|---|---|');
      for (const e of events) L.push(`| ${rel(e.eventTime, r.window)} | ${e.type ?? ''} | ${e.name ?? ''} | ${e.code ?? ''} |`);
    }
    L.push('');
  }
  if (r.tee.lines.length) {
    L.push('FFmpeg, IVS output:', '', '```');
    for (const l of r.tee.lines) L.push(`${sec(l.tMs).padStart(8)}  ${l.text}`);
    L.push('```', '');
  }
  L.push('IVS events are best-effort: a missing event doesn\'t by itself mean IVS accepted the stream.', '');

  if (!r.ivsOnly) {
    L.push('## MediaLive', '');
    if (r.variants) {
      L.push('Renditions in the std playlist:', '', '| Resolution | Codecs | Bandwidth | URI |', '|---|---|---|---|');
      for (const v of r.variants) {
        L.push(`| ${v.width !== undefined ? `${v.width}x${v.height}` : '?'} | ${v.codecs.join(', ')} | ${v.bandwidth ?? '?'} | ${v.uri} |`);
      }
      L.push('');
    } else L.push('The std playlist was not fetched.', '');
    if (r.segmentUri) L.push(`Segment: \`${r.segmentUri}\` (saved next to this report).`);
    if (r.probe) {
      L.push(`FFprobe: ${r.probe.codec ?? '?'} ${r.probe.width ?? '?'}x${r.probe.height ?? '?'}. ` +
        `Decode: ${r.probe.decodeOk ? 'no errors' : `errors (${(r.probe.decodeError ?? '').split('\n')[0]})`}. ` +
        `QR: ${r.probe.qrPayload ?? 'none'}.`);
    }
    L.push(`Playable: ${r.ml.playable ? 'yes' : `no (${r.ml.failed})`}.`, '');
  }

  L.push('## Cost', '');
  if (r.channelRunningMs !== null) {
    const c = costOfRun(r.channelRunningMs);
    L.push(`Channel running ${c.minutes.toFixed(1)} min with the 2160p rung: about $${c.dollars.toFixed(2)} at ` +
      `$${CHANNEL_WITH_RUNG_PER_HOUR.toFixed(2)}/h (MediaLive bills from the start request, so a little more).`);
  }
  L.push(`IVS: at most ${r.pushSeconds} s of STANDARD input at $2.00/h.`);
  if (r.notes.length) L.push('', '## Notes', '', ...r.notes.map((n) => `- ${n}`));
  return L.join('\n') + '\n';
}

const ARN = /arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:([A-Za-z0-9_+=,.@:\/-]+)/g;

/** Shorter values aren't treated as secrets: a real stream key is far longer, and "k" would eat words. */
export const MIN_SECRET_LENGTH = 8;

/** Secrets to <redacted>, ARNs to their resource part, the CloudFront domain to a placeholder. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= MIN_SECRET_LENGTH) out = out.split(s).join('<redacted>');
  out = out.replace(ARN, (_m, resource: string) => resource.split(/[:/]/).slice(0, 1).concat(resource.split(/[:/]/).slice(-1)).join('/'));
  return out.replace(/[A-Za-z0-9-]+\.cloudfront\.net/g, '<distribution>.cloudfront.net');
}

export function buildReport(r: ReportInputs, secrets: readonly string[]): string {
  return redact(render(r), secrets);
}

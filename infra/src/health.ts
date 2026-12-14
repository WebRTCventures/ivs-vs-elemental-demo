// Pure: turns an IVS GetStreamSession response into a short text report and a pass/fail verdict.
// No I/O and no clock reads; the caller passes `now`. Field names follow the IVS API reference
// (StreamSession, StreamEvent, VideoConfiguration, AudioConfiguration).

export interface StreamEvent { eventTime?: string; type?: string; name?: string; code?: string }
export interface VideoConfig {
  codec?: string; profile?: string; avcProfile?: string;
  videoWidth?: number; videoHeight?: number; targetFramerate?: number; targetBitrate?: number;
}
export interface AudioConfig { codec?: string; channels?: number; sampleRate?: number; targetBitrate?: number }
export interface StreamSession {
  streamId?: string;
  startTime?: string;
  endTime?: string | null;
  ingestConfigurations?: { videoConfigurations?: VideoConfig[]; audioConfigurations?: AudioConfig[] };
  /** Deprecated singular form; used only when ingestConfigurations is absent. */
  ingestConfiguration?: { video?: VideoConfig; audio?: AudioConfig };
  truncatedEvents?: StreamEvent[];
}
export interface HealthOptions {
  /** Fail if the session lasted less than this. 0 turns the check off. */
  minMinutes: number;
  /** Epoch ms, used as the end of a session that is still live. */
  now: number;
}
export interface HealthReport { lines: string[]; disconnects: string[]; ok: boolean }

/** A Disconnect_Event: anything that means IVS stopped getting (or rejected) the stream. */
export function isDisconnectEvent(e: StreamEvent): boolean {
  if (e.name === 'Starvation Start' || e.name === 'Stream Failure') return true;
  return e.type === 'IVS Limit Breach' && (e.name === 'Ingest Bitrate' || e.name === 'Ingest Resolution');
}

function timeOf(e: StreamEvent): number {
  const t = e.eventTime ? Date.parse(e.eventTime) : NaN;
  return Number.isNaN(t) ? NaN : t;
}

/** Oldest first. Stable: events with equal or missing times keep their input order. */
export function sortEvents(events: readonly StreamEvent[]): StreamEvent[] {
  // Missing times sort as "same as the previous timed event", so they stay where IVS put them.
  let last = -Infinity;
  const keyed = events.map((e, i) => {
    const t = timeOf(e);
    if (!Number.isNaN(t)) last = t;
    return { e, i, t: Number.isNaN(t) ? last : t };
  });
  return keyed.sort((a, b) => a.t - b.t || a.i - b.i).map((k) => k.e);
}

const show = (v: unknown) => (v === undefined || v === null || v === '' ? '?' : String(v));
const kbps = (bps?: number) => (typeof bps === 'number' ? `${Math.round(bps / 1000)} kbps` : '? kbps');

function describeVideo(v?: VideoConfig): string {
  if (!v) return '?';
  return `${show(v.codec)} ${show(v.profile || v.avcProfile)} ${show(v.videoWidth)}x${show(v.videoHeight)} ` +
    `@ ${show(v.targetFramerate)} fps, target ${kbps(v.targetBitrate)}`;
}

function describeAudio(a?: AudioConfig): string {
  if (!a) return '?';
  return `${show(a.codec)} ${show(a.channels)} ch ${show(a.sampleRate)} Hz, target ${kbps(a.targetBitrate)}`;
}

/** Session length in minutes (to `now` if still live), or NaN if the start time is unknown. */
export function sessionMinutes(s: StreamSession, now: number): number {
  const start = s.startTime ? Date.parse(s.startTime) : NaN;
  const end = s.endTime ? Date.parse(s.endTime) : now;
  return (end - start) / 60_000;
}

export function summarizeSession(s: StreamSession, o: HealthOptions): HealthReport {
  const video = s.ingestConfigurations?.videoConfigurations?.[0] ?? s.ingestConfiguration?.video;
  const audio = s.ingestConfigurations?.audioConfigurations?.[0] ?? s.ingestConfiguration?.audio;
  const events = sortEvents(s.truncatedEvents ?? []);
  const minutes = sessionMinutes(s, o.now);
  const live = !s.endTime;

  const disconnects = events
    .filter(isDisconnectEvent)
    .map((e) => `${show(e.eventTime)} ${show(e.name)}${e.code ? ` (${e.code})` : ''}`);
  if (o.minMinutes > 0 && !(minutes >= o.minMinutes)) {
    const length = Number.isNaN(minutes) ? 'an unknown time' : `${minutes.toFixed(1)} min`;
    disconnects.push(`session ${live ? 'has been live for' : 'lasted'} ${length}, less than ${o.minMinutes} min`);
  }

  const lines = [
    `stream ${show(s.streamId)}`,
    `start  ${show(s.startTime)}`,
    `end    ${live ? 'live' : show(s.endTime)}   (${Number.isNaN(minutes) ? '?' : minutes.toFixed(1)} min${live ? ' so far' : ''})`,
    `video  ${describeVideo(video)}`,
    `audio  ${describeAudio(audio)}`,
    'events (oldest first):',
    ...(events.length
      ? events.map((e) => `  ${show(e.eventTime)}  ${show(e.type)}  ${show(e.name)}${e.code ? ` (${e.code})` : ''}`)
      : ['  (none)']),
  ];
  const minimum = o.minMinutes > 0 ? ` (minimum ${o.minMinutes} min)` : '';
  if (disconnects.length === 0) lines.push(`result: no disconnects${minimum}`);
  else lines.push(`result: ${disconnects.length} problem(s)${minimum}:`, ...disconnects.map((d) => `  - ${d}`));
  return { lines, disconnects, ok: disconnects.length === 0 };
}

// Browser side of the harness: one player per arm from /players.json, and window.harness for the
// Measure_Script. It never measures latency; that happens from screenshots in measure.ts.
import type HlsType from 'hls.js';
import type { Player, PlayerError, PlayerEventType } from 'amazon-ivs-player';
import type IVSBroadcastClientType from 'amazon-ivs-web-broadcast';
import type {
  Stage as StageType, StageConnectionState, StageEvents as StageEventsType, StageParticipantInfo, StageStream,
  SubscribeType as SubscribeTypeType,
} from 'amazon-ivs-web-broadcast';
import type { ConfiguredArm, PlayersConfig } from './arms.js';
import { startRefClock } from './refclock.js';

// The CDN builds define these globals (pinned in index.html). Only their types come from npm. The
// npm create() needs a config, but the CDN global's create() takes none, so its type is declared here.
declare const IVSPlayer:
  | {
      isPlayerSupported: boolean;
      create(): Player;
      PlayerEventType: typeof PlayerEventType;
    }
  | undefined;
declare const Hls: typeof HlsType | undefined;
// The npm types leave the stage classes out of the default export, but the CDN global has them.
declare const IVSBroadcastClient:
  | (typeof IVSBroadcastClientType & { Stage: typeof StageType; StageEvents: typeof StageEventsType; SubscribeType: typeof SubscribeTypeType })
  | undefined;

export interface ArmState {
  arm: string;
  playing: boolean; // not paused, has data, and currentTime moved since the last call
  latencyMs: number | null; // the player's own estimate
  height: number | null; // current rendition height, null if unknown
  version: string; // player SDK version
}
export interface HarnessApi {
  ready: boolean;
  error: string | null;
  arms: ConfiguredArm[];
  state(): { visibility: DocumentVisibilityState; arms: ArmState[] };
}
declare global {
  interface Window {
    harness: HarnessApi;
  }
}

interface Tile {
  arm: ConfiguredArm;
  video: HTMLVideoElement;
  read(): { latencyS: number; height: number | null; version: string };
  lastTime: number;
}

const statusEl = document.getElementById('status')!;
const tiles: Tile[] = [];
const harness: HarnessApi = { ready: false, error: null, arms: [], state };
window.harness = harness;

/** Errors go below the grid and to the Measure_Script, never over a video. */
function report(message: string) {
  harness.error = harness.error ? `${harness.error}; ${message}` : message;
  statusEl.textContent = harness.error;
}

function finite(n: number): number | null {
  return Number.isFinite(n) ? n : null;
}

function state() {
  const arms = tiles.map((t): ArmState => {
    const v = t.video;
    const playing = !v.paused && v.readyState >= 3 && v.currentTime > t.lastTime;
    t.lastTime = v.currentTime;
    const r = t.read();
    const latency = finite(r.latencyS);
    return { arm: t.arm.arm, playing, latencyMs: latency === null ? null : latency * 1000, height: r.height, version: r.version };
  });
  return { visibility: document.visibilityState, arms };
}

/** A labelled 640x360 video in the grid. No controls, nothing on top. */
function addTile(arm: ConfiguredArm): HTMLVideoElement {
  const figure = document.createElement('figure');
  const caption = document.createElement('figcaption');
  caption.textContent = arm.label;
  const video = document.createElement('video');
  video.muted = true; // autoplay rules allow muted playback
  video.autoplay = true;
  video.playsInline = true;
  video.dataset.arm = arm.arm;
  figure.append(caption, video);
  document.getElementById('grid')!.append(figure);
  return video;
}

/** The page's clock, in its own column right of the tiles (#ref-cell in index.html), never on a video. */
function addRefClock() {
  const figure = document.createElement('figure');
  figure.id = 'ref-cell';
  const caption = document.createElement('figcaption');
  caption.textContent = 'Page clock';
  const canvas = document.createElement('canvas');
  canvas.id = 'ref';
  figure.append(caption, canvas);
  document.getElementById('grid')!.append(figure);
  startRefClock(canvas);
}

function startIvs(arm: ConfiguredArm): Tile | null {
  if (typeof IVSPlayer === 'undefined') return report(`${arm.arm}: the IVS Web Player SDK failed to load`), null;
  if (!IVSPlayer.isPlayerSupported) return report(`${arm.arm}: this browser is not supported by the IVS Web Player SDK`), null;
  const video = addTile(arm);
  const player = IVSPlayer.create();
  player.attachHTMLVideoElement(video);
  player.addEventListener(IVSPlayer.PlayerEventType.ERROR, (e: PlayerError) =>
    report(`${arm.arm}: IVS player error ${e.type} ${e.code}: ${e.message}`),
  );
  player.setMuted(true);
  player.setAutoplay(true);
  player.load(arm.url!); // config-cli writes a url for every ivs and hls arm
  return {
    arm,
    video,
    lastTime: 0,
    // getLiveLatency() is in seconds; Quality.height is 0 when unknown.
    read: () => ({ latencyS: player.getLiveLatency(), height: player.getQuality()?.height || null, version: player.getVersion() }),
  };
}

function startHls(arm: ConfiguredArm): Tile | null {
  if (typeof Hls === 'undefined') return report(`${arm.arm}: hls.js failed to load`), null;
  if (!Hls.isSupported()) return report(`${arm.arm}: this browser has no Media Source Extensions for hls.js`), null;
  const video = addTile(arm);
  const hls = new Hls(arm.hlsConfig ?? {}); // B: { lowLatencyMode: true }, C: {} (defaults)
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (data.fatal) report(`${arm.arm}: hls.js fatal ${data.type} error: ${data.details}`);
  });
  hls.loadSource(arm.url!);
  hls.attachMedia(video);
  return {
    arm,
    video,
    lastTime: 0,
    // hls.latency is in seconds (0 before the first playlist); currentLevel is -1 until one is chosen.
    read: () => ({ latencyS: hls.latency, height: hls.levels[hls.currentLevel]?.height ?? null, version: Hls.version }),
  };
}

/** The token from #stage-token=…, then the fragment is dropped so the token leaves the URL bar. */
function takeStageToken(): string | null {
  const token = new URLSearchParams(location.hash.slice(1)).get('stage-token');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  return token;
}

function startStage(arm: ConfiguredArm, token: string | null): Tile | null {
  if (typeof IVSBroadcastClient === 'undefined') return report(`${arm.arm}: the IVS Web Broadcast SDK failed to load`), null;
  const video = addTile(arm);
  if (!token) return report(`${arm.arm}: no stage token; open this page as /#stage-token=$(../infra/scripts/stage-token.sh)`), null;
  const { Stage, StageEvents, SubscribeType, __version } = IVSBroadcastClient;
  // Subscribe-only: publish nothing, and subscribe to the test source and no one else.
  // No subscribeConfiguration: the SDK's default jitter buffer, as the other players run on defaults.
  let stage: StageType;
  try {
    stage = new Stage(token, {
      stageStreamsToPublish: () => [],
      shouldPublishParticipant: () => false,
      shouldSubscribeToParticipant: (p: StageParticipantInfo) =>
        p.userId === arm.publisherUserId ? SubscribeType.AUDIO_VIDEO : SubscribeType.NONE,
    });
  } catch (e) {
    // A malformed token throws here rather than in join(); the other arms still start.
    return report(`${arm.arm}: stage join failed: ${(e as Error).message}`), null;
  }
  stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_ADDED, (p: StageParticipantInfo, streams: StageStream[]) => {
    if (p.userId === arm.publisherUserId) video.srcObject = new MediaStream(streams.map((s) => s.mediaStreamTrack));
  });
  stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_REMOVED, (p: StageParticipantInfo) => {
    if (p.userId === arm.publisherUserId) report(`${arm.arm}: the source stopped publishing to the stage`);
  });
  stage.on(StageEvents.STAGE_CONNECTION_STATE_CHANGED, (state: StageConnectionState) => {
    if (state === 'errored' || state === 'disconnected') report(`${arm.arm}: stage connection ${state}`);
  });
  stage.join().catch((e: Error) => report(`${arm.arm}: stage join failed: ${e.message}`));
  return {
    arm,
    video,
    lastTime: 0,
    // No end-to-end latency in the SDK's stats, so no estimate; videoHeight is the decoded frame's height.
    read: () => ({ latencyS: NaN, height: video.videoHeight || null, version: __version }),
  };
}

async function main() {
  let config: PlayersConfig;
  try {
    const res = await fetch('/players.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    config = await res.json();
    if (!Array.isArray(config.arms) || config.arms.length === 0) throw new Error('no arms');
  } catch (e) {
    report(`players.json is missing or invalid (${(e as Error).message}): run npm run config`);
    return;
  }
  harness.arms = config.arms;
  const stageToken = takeStageToken(); // before any player starts, so the token is in the URL as briefly as possible
  for (const arm of config.arms) {
    const tile = arm.player === 'ivs' ? startIvs(arm) : arm.player === 'hls' ? startHls(arm) : startStage(arm, stageToken);
    if (tile) tiles.push(tile);
  }
  addRefClock();
  harness.ready = true;
}

void main();

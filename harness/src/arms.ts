// The four arms. A and B are the head-to-head: each service's low-latency offering. C is a
// reference: Elemental's default 6 s HLS, shown apart so it never reads as a contestant. D is IVS's
// real-time stage, which Elemental has no counterpart for, so it gets a table of its own.
export type ArmId = 'A' | 'B' | 'C' | 'D';
export type Role = 'comparison' | 'reference' | 'realtime';
export type PlayerKind = 'ivs' | 'hls' | 'stage';

/** The ingest configuration's userId (infra/lib/ivs-stack.ts): the participant the stage tile subscribes to. */
export const PUBLISHER_USER_ID = 'latency-demo-source';

export interface ArmDef {
  arm: ArmId;
  label: string;
  role: Role;
  player: PlayerKind;
  hlsConfig?: { lowLatencyMode: true } | Record<string, never>; // hls.js arms only: the whole config
  stack: 'latency-demo-ivs' | 'latency-demo-elemental';
  output: 'PlaybackUrl' | 'LlPlaybackUrl' | 'StdPlaybackUrl' | 'StageArn';
}

export const ARMS: readonly ArmDef[] = [
  { arm: 'A', label: 'A: IVS low-latency', role: 'comparison', player: 'ivs', stack: 'latency-demo-ivs', output: 'PlaybackUrl' },
  { arm: 'B', label: 'B: Elemental LL-HLS', role: 'comparison', player: 'hls', hlsConfig: { lowLatencyMode: true }, stack: 'latency-demo-elemental', output: 'LlPlaybackUrl' },
  { arm: 'C', label: 'C: Elemental default HLS (reference)', role: 'reference', player: 'hls', hlsConfig: {}, stack: 'latency-demo-elemental', output: 'StdPlaybackUrl' },
  { arm: 'D', label: 'D: IVS real-time stage', role: 'realtime', player: 'stage', stack: 'latency-demo-ivs', output: 'StageArn' },
];

/** What players.json holds for each arm: the definition plus where to play it from. Never a token. */
export interface ConfiguredArm extends Omit<ArmDef, 'stack' | 'output'> {
  url?: string; // playback URL: ivs and hls arms
  stageArn?: string; // stage arms
  publisherUserId?: string; // stage arms
}
export interface PlayersConfig {
  generated: string;
  region: string;
  arms: ConfiguredArm[];
}

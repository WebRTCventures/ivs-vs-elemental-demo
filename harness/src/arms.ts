// The three arms. A and B are the head-to-head: each service's low-latency offering. C is a
// reference: Elemental's default 6 s HLS, shown apart so it never reads as a contestant.
export type ArmId = 'A' | 'B' | 'C';
export type Role = 'comparison' | 'reference';
export type PlayerKind = 'ivs' | 'hls';

export interface ArmDef {
  arm: ArmId;
  label: string;
  role: Role;
  player: PlayerKind;
  hlsConfig?: { lowLatencyMode: true } | Record<string, never>; // hls.js arms only: the whole config
  stack: 'latency-demo-ivs' | 'latency-demo-elemental';
  output: 'PlaybackUrl' | 'LlPlaybackUrl' | 'StdPlaybackUrl';
}

export const ARMS: readonly ArmDef[] = [
  { arm: 'A', label: 'A: IVS low-latency', role: 'comparison', player: 'ivs', stack: 'latency-demo-ivs', output: 'PlaybackUrl' },
  { arm: 'B', label: 'B: Elemental LL-HLS', role: 'comparison', player: 'hls', hlsConfig: { lowLatencyMode: true }, stack: 'latency-demo-elemental', output: 'LlPlaybackUrl' },
  { arm: 'C', label: 'C: Elemental default HLS (reference)', role: 'reference', player: 'hls', hlsConfig: {}, stack: 'latency-demo-elemental', output: 'StdPlaybackUrl' },
];

/** What players.json holds for each arm: the definition plus the playback URL. */
export interface ConfiguredArm extends Omit<ArmDef, 'stack' | 'output'> {
  url: string;
}
export interface PlayersConfig {
  generated: string;
  region: string;
  arms: ConfiguredArm[];
}

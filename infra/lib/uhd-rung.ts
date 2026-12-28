import type { CfnChannel } from 'aws-cdk-lib/aws-medialive';

/** Path E: `-c uhdRung=true` adds a 4K HEVC rung to the MediaLive channel. Off by default. */
export const UHD_CONTEXT = 'uhdRung';

/** true for 'true' or true; false for nothing, 'false' or false; throws for anything else. */
export function parseUhdFlag(value: unknown): boolean {
  if (value === undefined || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw new Error(`CDK context ${UHD_CONTEXT} must be true or false (got ${JSON.stringify(value)})`);
}

// A 2160p input must be declared: MediaLive bills and sizes the channel by this, not by what arrives.
// RTMP carries H.264 only, and stream.sh --uhd sends 8 Mbps.
export const UHD_INPUT: CfnChannel.InputSpecificationProperty = {
  codec: 'AVC',
  resolution: 'UHD',
  maximumBitrate: 'MAX_10_MBPS',
};

/** The rung: 3840x2160 HEVC, 30 fps, 1 s closed GOPs like the AVC ladder. */
export const UHD_RUNG = {
  name: '2160p',
  width: 3840,
  height: 2160,
  codecSettings: {
    h265Settings: {
      profile: 'MAIN', // 8-bit SDR, like the source
      tier: 'MAIN',
      level: 'H265_LEVEL_5', // covers 2160p30 (5.1 is for 60 fps)
      rateControlMode: 'CBR',
      bitrate: 10_000_000,
      framerateNumerator: 30,
      framerateDenominator: 1,
      gopSize: 1, // 1 s GOP...
      gopSizeUnits: 'SECONDS',
      gopClosedCadence: 1, // ...every one closed, so every 1 s segment starts on a keyframe
      sceneChangeDetect: 'DISABLED', // no extra keyframes on cuts
      // Required above 1080p:
      gopNumBFrames: 2,
      gopBReference: 'DISABLED',
      subgopLength: 'FIXED',
    },
  },
} as const satisfies CfnChannel.VideoDescriptionProperty;

/** Price List, MediaLive us-east-1 on-demand, published 2026-11-23, single-pipeline, $/h. */
export const UHD_COST = {
  hevcUhdOutput: 6.7392,
  uhdInput: 0.846,
  hdInput: 0.1404,
  hdAvcOutput: 0.4212, // 1080p and 720p: AVC < 10 Mbps, <= 30 fps, Standard VQ
  sdAvcOutput: 0.2124, // 480p
  idle: 0.01, // each idle input and output
} as const;

/** The whole channel while it runs with the rung: UHD input, two HD and one SD AVC output, the HEVC rung. */
export const CHANNEL_WITH_RUNG_PER_HOUR =
  UHD_COST.uhdInput + 2 * UHD_COST.hdAvcOutput + UHD_COST.sdAvcOutput + UHD_COST.hevcUhdOutput; // 8.64

/** What the flag adds while the channel runs: the HEVC output, and UHD instead of HD input. */
export const UHD_EXTRA_PER_HOUR = UHD_COST.hevcUhdOutput + UHD_COST.uhdInput - UHD_COST.hdInput; // 7.4448

/** The cost warning `cdk synth` and `cdk deploy` print when the flag is on. */
export const UHD_WARNING =
  `uhdRung=true: the 2160p HEVC rung adds about $${UHD_EXTRA_PER_HOUR.toFixed(2)}/h while the channel ` +
  `runs ($${UHD_COST.hevcUhdOutput.toFixed(2)} HEVC output + ` +
  `$${(UHD_COST.uhdInput - UHD_COST.hdInput).toFixed(2)} for the UHD input) and $${UHD_COST.idle.toFixed(2)}/h ` +
  'while it is idle. Redeploy without -c uhdRung=true when the format-ceiling check is done.';

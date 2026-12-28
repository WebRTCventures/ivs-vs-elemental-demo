// Checks on the decoded samples. Pure functions.

export const FRAME_INTERVAL_MS = 1000 / 30;

/** One decoded and accepted QR value. */
export interface Sample {
  frame: number;
  epochMs: number;
}

export interface SpacingStats {
  pairs: number;
  min: number;
  mean: number;
  max: number;
  /** The pair furthest from one frame interval, per frame. */
  worst: { frame: number; deltaMs: number } | null;
}

/** The first sample whose value isn't greater than the previous sample's, or null. */
export function firstNonIncreasing(samples: Sample[]): Sample | null {
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].epochMs <= samples[i - 1].epochMs) return samples[i];
  }
  return null;
}

/** Time between consecutive frames. Pairs that aren't adjacent frames (gaps between runs) are skipped. */
export function spacingStats(samples: Sample[]): SpacingStats {
  const deltas: { frame: number; deltaMs: number }[] = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].frame === samples[i - 1].frame + 1) {
      deltas.push({ frame: samples[i].frame, deltaMs: samples[i].epochMs - samples[i - 1].epochMs });
    }
  }
  if (deltas.length === 0) return { pairs: 0, min: NaN, mean: NaN, max: NaN, worst: null };
  const values = deltas.map((d) => d.deltaMs);
  const off = (d: { deltaMs: number }) => Math.abs(d.deltaMs - FRAME_INTERVAL_MS);
  return {
    pairs: deltas.length,
    min: Math.min(...values),
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    max: Math.max(...values),
    worst: deltas.reduce((a, b) => (off(b) > off(a) ? b : a)),
  };
}

/** Every pair within pairTolMs of one frame interval, and the mean within meanTolMs. */
export function spacingOk(s: SpacingStats, pairTolMs: number, meanTolMs: number): boolean {
  return (
    s.pairs > 0 &&
    s.min >= FRAME_INTERVAL_MS - pairTolMs &&
    s.max <= FRAME_INTERVAL_MS + pairTolMs &&
    Math.abs(s.mean - FRAME_INTERVAL_MS) <= meanTolMs
  );
}

/**
 * spacingOk with the per-pair limit applied only from frame `fromFrame` on; the mean still covers every
 * pair. fromFrame 0 is spacingOk itself. `steady` is the stats the per-pair limit was applied to.
 */
export function spacingFrom(
  samples: Sample[], fromFrame: number, pairTolMs: number, meanTolMs: number,
): { all: SpacingStats; steady: SpacingStats; ok: boolean } {
  const all = spacingStats(samples);
  const steady = fromFrame > 0 ? spacingStats(samples.filter((x) => x.frame >= fromFrame)) : all;
  const ok =
    all.pairs > 0 && Math.abs(all.mean - FRAME_INTERVAL_MS) <= meanTolMs &&
    steady.pairs > 0 && steady.min >= FRAME_INTERVAL_MS - pairTolMs && steady.max <= FRAME_INTERVAL_MS + pairTolMs;
  return { all, steady, ok };
}

/** True if the keyframes are exactly the multiples of gop below frameCount. */
export function keyframesOk(keyframeIndices: number[], frameCount: number, gop: number): boolean {
  const expected = Math.ceil(frameCount / gop);
  return (
    keyframeIndices.length === expected && keyframeIndices.every((k, i) => k === i * gop && k < frameCount)
  );
}

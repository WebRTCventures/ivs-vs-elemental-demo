import { describe, expect, it } from 'vitest';
import { FRAME_INTERVAL_MS, firstNonIncreasing, keyframesOk, spacingOk, spacingStats } from '../src/checks.js';

const run = (startFrame: number, startMs: number, deltas: number[]) => {
  const out = [{ frame: startFrame, epochMs: startMs }];
  for (const d of deltas) out.push({ frame: out.at(-1)!.frame + 1, epochMs: out.at(-1)!.epochMs + d });
  return out;
};

describe('firstNonIncreasing', () => {
  it('returns null for strictly increasing values', () => {
    expect(firstNonIncreasing(run(0, 1e12, [33, 34, 33]))).toBeNull();
  });
  it('flags equal and decreasing values', () => {
    expect(firstNonIncreasing(run(0, 1e12, [33, 0, 33]))?.frame).toBe(2);
    expect(firstNonIncreasing(run(0, 1e12, [33, 33, -5]))?.frame).toBe(3);
  });
});

describe('spacingStats / spacingOk', () => {
  it('measures adjacent frames and skips gaps between runs', () => {
    const samples = [...run(0, 1e12, [33, 34]), ...run(100, 1e12 + 5000, [33, 33])];
    const s = spacingStats(samples);
    expect(s.pairs).toBe(4);
    expect(s.min).toBe(33);
    expect(s.max).toBe(34);
    expect(s.mean).toBeCloseTo(33.25);
    expect(spacingOk(s, 10, 2)).toBe(true);
  });
  it('fails a pair outside the tolerance, and reports it as worst', () => {
    const s = spacingStats(run(0, 1e12, [33, 50, 33]));
    expect(spacingOk(s, 10, 20)).toBe(false);
    expect(s.worst).toEqual({ frame: 2, deltaMs: 50 });
  });
  it('fails a mean outside the tolerance even when every pair is in range', () => {
    const s = spacingStats(run(0, 1e12, Array(30).fill(40)));
    expect(spacingOk(s, 10, 2)).toBe(false);
    expect(Math.abs(s.mean - FRAME_INTERVAL_MS)).toBeGreaterThan(2);
  });
  it('fails when there are no pairs', () => {
    expect(spacingOk(spacingStats([{ frame: 0, epochMs: 1e12 }]), 10, 2)).toBe(false);
  });
});

describe('keyframesOk', () => {
  it('accepts keyframes at every multiple of the GOP', () => {
    expect(keyframesOk([0, 30, 60, 90], 120, 30)).toBe(true);
    expect(keyframesOk([0, 30, 60, 90], 91, 30)).toBe(true);
  });
  it('rejects a missing, extra or misplaced keyframe', () => {
    expect(keyframesOk([0, 30, 90], 120, 30)).toBe(false);
    expect(keyframesOk([0, 30, 45, 60, 90], 120, 30)).toBe(false);
    expect(keyframesOk([0, 31, 60, 90], 120, 30)).toBe(false);
  });
});

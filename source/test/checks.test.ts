import { describe, expect, it } from 'vitest';
import { FRAME_INTERVAL_MS, firstNonIncreasing, keyframesOk, spacingFrom, spacingOk, spacingStats } from '../src/checks.js';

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

describe('spacingFrom (the 2160p encode skips the first second for the per-step limit)', () => {
  // The first steps of a real 2160p recording (task 3.3): x264's start-up shows in the clock readings.
  const STARTUP = [72, 36, 10, 33, 16, 33, 34, 32, 34, 33, 33, 34];
  const samples = [...run(0, 1e12, [...STARTUP, ...Array(17).fill(33.33)]), ...run(435, 1e12 + 15e3, Array(29).fill(33.33))];

  it('from frame 0 it is spacingOk: the start-up steps fail', () => {
    const r = spacingFrom(samples, 0, 10, 2);
    expect(r.ok).toBe(false);
    expect(r.ok).toBe(spacingOk(spacingStats(samples), 10, 2));
    expect(r.steady).toEqual(r.all);
  });

  it('from frame 30 the start-up steps are ignored for the per-step limit, and still in the mean', () => {
    const r = spacingFrom(samples, 30, 10, 2);
    expect(r.ok).toBe(true);
    expect(r.all.max).toBe(72);
    expect(r.steady.max).toBeLessThan(34);
    expect(r.steady.pairs).toBe(29); // the middle run: frames 435-464
  });

  it('a stall after the first second still fails', () => {
    const late = [...run(0, 1e12, Array(29).fill(33.33)), ...run(435, 1e12 + 15e3, [33, 33, 72, 10, 33])];
    expect(spacingFrom(late, 30, 10, 2).ok).toBe(false);
    expect(spacingFrom(late, 30, 10, 2).steady.worst).toEqual({ frame: 438, deltaMs: 72 });
  });

  it('a mean off by more than the tolerance fails even if the steady part is fine', () => {
    const slow = [...run(0, 1e12, Array(29).fill(60)), ...run(435, 1e12 + 15e3, Array(29).fill(33.33))];
    expect(spacingFrom(slow, 30, 10, 2).ok).toBe(false);
  });
});

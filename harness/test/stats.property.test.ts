import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { percentile, renditionSwitches, summarize } from '../src/stats.js';
import type { Sample } from '../src/sample.js';
import { RUNS, height, latencies } from './generators.js';

describe('statistics', () => {
  // Feature: latency-harness, Property 3: Percentiles are ordered members of the set and ignore order
  it('Property 3: percentiles are ordered members of the set and ignore order', () => {
    fc.assert(
      fc.property(
        latencies.chain((l) => fc.tuple(fc.constant(l), fc.shuffledSubarray(l, { minLength: l.length, maxLength: l.length }))),
        ([values, shuffled]) => {
          const copy = [...values];
          const p50 = percentile(values, 50);
          const p95 = percentile(values, 95);
          expect(values).toEqual(copy); // not modified
          expect(Math.min(...values)).toBeLessThanOrEqual(p50);
          expect(p50).toBeLessThanOrEqual(p95);
          expect(p95).toBeLessThanOrEqual(Math.max(...values));
          expect(values).toContain(p50);
          expect(values).toContain(p95);
          expect(percentile(shuffled, 50)).toBe(p50);
          expect(percentile(shuffled, 95)).toBe(p95);
          // Nearest rank: the smallest value with at least p % of the list at or below it.
          for (const [p, v] of [[50, p50], [95, p95]]) {
            expect(values.filter((x) => x <= v).length).toBeGreaterThanOrEqual(Math.ceil((p / 100) * values.length));
            expect(values.filter((x) => x < v).length).toBeLessThan((p / 100) * values.length);
          }
        },
      ),
      RUNS,
    );
  });

  /** Samples with distinct t_capture values, in a random order. */
  const heights = fc
    .array(height, { minLength: 0, maxLength: 60 })
    .chain((hs) =>
      fc.shuffledSubarray(
        hs.map((h, i) => ({ tCapture: 1_800_000_000_000 + i * 1000, renditionHeight: h && h > 0 ? h : null })),
        { minLength: hs.length, maxLength: hs.length },
      ),
    );

  // Feature: latency-harness, Property 5: Rendition switches are the adjacent height changes
  it('Property 5: rendition switches are the adjacent height changes, per run', () => {
    fc.assert(
      fc.property(heights, fc.nat(), (samples, cut) => {
        const known = [...samples].sort((a, b) => a.tCapture - b.tCapture).flatMap((s) => (s.renditionHeight === null ? [] : [s.renditionHeight]));
        const expected = known.filter((h, i) => i > 0 && h !== known[i - 1]).length;
        expect(renditionSwitches(samples)).toBe(expected);

        // Split the same samples into two Runs: summarize adds the Runs' counts, the boundary never counts.
        const sorted = [...samples].sort((a, b) => a.tCapture - b.tCapture);
        const k = sorted.length === 0 ? 0 : cut % (sorted.length + 1);
        const asRows = (part: typeof sorted, runId: string): Sample[] =>
          part.map((s) => ({ ...s, runId, arm: 'A', tRef: null, tFrame: null, latencyMs: null, playerReportedMs: null, decodeOk: false }));
        const rows = [...asRows(sorted.slice(0, k), '20261218T150000Z'), ...asRows(sorted.slice(k), '20261218T160000Z')];
        const sum = renditionSwitches(sorted.slice(0, k)) + renditionSwitches(sorted.slice(k));
        if (rows.length > 0) expect(summarize(rows)[0].switches).toBe(sum);
      }),
      RUNS,
    );
  });
});

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { nextTick } from '../src/schedule.js';
import { RUNS } from './generators.js';

describe('tick schedule', () => {
  // Feature: latency-harness, Property 6: The tick schedule never drifts
  it('Property 6: the tick schedule never drifts', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e9 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: -1, max: 10_000 }),
        fc.integer({ min: 0, max: 1e7 }),
        (start, interval, last, late) => {
          const now = start + Math.max(last, 0) * interval + late;
          const n = nextTick(start, interval, last, now);
          expect(n.index).toBeGreaterThan(last);
          expect(n.dueMs).toBe(start + n.index * interval);
          expect(n.dueMs).toBeGreaterThanOrEqual(now - interval);
          expect(n.skipped).toBe(n.index - last - 1);
          expect(n.skipped).toBeGreaterThanOrEqual(0);
        },
      ),
      RUNS,
    );
  });
});

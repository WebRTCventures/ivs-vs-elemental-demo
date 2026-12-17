import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatPayload } from '../../source/src/payload.js';
import { MAX_REF_SKEW_MS, makeSample, refTime } from '../src/sample.js';
import { RUNS, garbage, height, inRange, outOfRange, refOffset, tCapture } from './generators.js';

const base = { runId: '20261218T153000Z', arm: 'A', playerReportedMs: null, renditionHeight: null };

describe('samples', () => {
  // Feature: latency-harness, Property 1: Latency is the reference clock minus the frame for every decoded sample
  it('Property 1: latency is the reference clock minus the frame for every decoded sample', () => {
    fc.assert(
      fc.property(tCapture, refOffset, inRange, height, (c, e, d, h) => {
        const tRef = refTime(formatPayload(c + e), c);
        expect(tRef).toBe(c + e);
        const s = makeSample({ ...base, tCapture: c, tRef, qrText: formatPayload(c + e - d), renditionHeight: h });
        expect(s.decodeOk).toBe(true);
        expect(s.tFrame).toBe(c + e - d);
        expect(s.latencyMs).toBe(d);
        expect(s.latencyMs).toBe(s.tRef! - s.tFrame!); // not t_capture: the screenshot's timing drops out
      }),
      RUNS,
    );
  });

  // Feature: latency-harness, Property 2: A failed decode never has a latency
  it('Property 2: a failed decode never has a latency, including a Tick without a reference clock', () => {
    const failing = fc.oneof(
      fc.constant((c: number) => ({ tRef: c, qrText: null })),
      garbage.map((g) => (c: number) => ({ tRef: c, qrText: g })),
      fc.tuple(outOfRange, fc.boolean()).map(([d, ahead]) => (c: number) => ({ tRef: c, qrText: formatPayload(ahead ? c + d : c - d) })),
      inRange.map((d) => (c: number) => ({ tRef: null, qrText: formatPayload(c - d) })), // a valid tile, no reference
    );
    fc.assert(
      fc.property(tCapture, failing, (c, f) => {
        const s = makeSample({ ...base, tCapture: c, ...f(c) });
        expect(s.decodeOk).toBe(false);
        expect(s.tFrame).toBeNull();
        expect(s.latencyMs).toBeNull();
        expect(s.tCapture).toBe(c);
      }),
      RUNS,
    );
  });

  it('the reference clock is rejected when it is missing, not 13 digits, or more than 5 s from t_capture', () => {
    fc.assert(
      fc.property(tCapture, garbage, fc.integer({ min: MAX_REF_SKEW_MS + 1, max: 10 * MAX_REF_SKEW_MS }), (c, g, far) => {
        expect(refTime(null, c)).toBeNull();
        expect(refTime(g, c)).toBeNull();
        expect(refTime(formatPayload(c + far), c)).toBeNull();
        expect(refTime(formatPayload(c - far), c)).toBeNull();
      }),
      RUNS,
    );
  });
});

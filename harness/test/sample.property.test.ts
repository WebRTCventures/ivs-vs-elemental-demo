import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatPayload } from '../../source/src/payload.js';
import { makeSample } from '../src/sample.js';
import { RUNS, garbage, height, inRange, outOfRange, tCapture } from './generators.js';

const base = { runId: '20261218T153000Z', arm: 'A', playerReportedMs: null, renditionHeight: null };

describe('samples', () => {
  // Feature: latency-harness, Property 1: Latency is capture minus frame for every decoded sample
  it('Property 1: latency is capture minus frame for every decoded sample', () => {
    fc.assert(
      fc.property(tCapture, inRange, height, (c, d, h) => {
        const s = makeSample({ ...base, tCapture: c, qrText: formatPayload(c - d), renditionHeight: h });
        expect(s.decodeOk).toBe(true);
        expect(s.tFrame).toBe(c - d);
        expect(s.latencyMs).toBe(d);
        expect(s.latencyMs).toBe(s.tCapture - s.tFrame!);
      }),
      RUNS,
    );
  });

  // Feature: latency-harness, Property 2: A failed decode never has a latency
  it('Property 2: a failed decode never has a latency', () => {
    const failing = fc.oneof(
      fc.constant(() => null),
      garbage.map((g) => () => g),
      fc.tuple(outOfRange, fc.boolean()).map(([d, ahead]) => (c: number) => formatPayload(ahead ? c + d : c - d)),
    );
    fc.assert(
      fc.property(tCapture, failing, (c, text) => {
        const s = makeSample({ ...base, tCapture: c, qrText: text(c) });
        expect(s.decodeOk).toBe(false);
        expect(s.tFrame).toBeNull();
        expect(s.latencyMs).toBeNull();
        expect(s.tCapture).toBe(c);
      }),
      RUNS,
    );
  });
});

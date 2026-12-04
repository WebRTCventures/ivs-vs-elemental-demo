import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_EPOCH_MS, MIN_EPOCH_MS, formatPayload, parsePayload } from '../src/payload.js';

const RUNS = { numRuns: 200 };
const epochMs = fc.integer({ min: MIN_EPOCH_MS, max: MAX_EPOCH_MS });
const skew = fc.integer({ min: 0, max: 86_400_000 });
const anyRef = fc.integer({ min: 0, max: 2 * MAX_EPOCH_MS });

const valid = epochMs.map(formatPayload);
/** Small edits that turn a valid payload into something that isn't exactly 13 ASCII digits. */
const nearMiss = fc.oneof(
  valid.map((s) => s.slice(1)), // 12 digits
  valid.map((s) => s + '7'), // 14 digits
  fc.tuple(fc.constantFrom('+', '-', ' ', '\t'), valid).map(([p, s]) => p + s),
  fc.tuple(valid, fc.constantFrom('\n', ' ', '\r\n', '\0')).map(([s, t]) => s + t),
  fc
    .tuple(valid, fc.integer({ min: 1, max: 12 }), fc.constantFrom('.', 'e', '_', ',', ' '))
    .map(([s, i, c]) => s.slice(0, i) + c + s.slice(i)),
  fc
    .tuple(valid, fc.integer({ min: 0, max: 12 }), fc.constantFrom('٣', '３', '߃', '𝟑'))
    .map(([s, i, d]) => s.slice(0, i) + d + s.slice(i + 1)),
);
const numberLike = fc.constantFrom(
  '', '1e12', '1E13', '0x1F', '0b101', '0o17', 'Infinity', '-Infinity', 'NaN', ' 1796422631423',
  '1796422631423 ', '1796422631423.0', '+1796422631423', '-1796422631423', '１７９６４２２６３１４２３',
);
const notThirteenDigits = fc
  .oneof(fc.string(), fc.string({ unit: 'binary' }), nearMiss, numberLike)
  .filter((s) => !/^[0-9]{13}$/.test(s));

describe('QR payload parsing', () => {
  // Feature: latency-test-source, Property 1: Format then parse returns the original value
  it('Property 1: format then parse returns the original value', () => {
    fc.assert(
      fc.property(epochMs, skew, (ms, s) => {
        const text = formatPayload(ms);
        expect(text).toMatch(/^[0-9]{13}$/);
        expect(parsePayload(text, ms, s)).toEqual({ ok: true, epochMs: ms });
      }),
      RUNS,
    );
  });

  // Feature: latency-test-source, Property 2: Text that isn't exactly 13 ASCII digits is rejected as not-a-number, without throwing
  it('Property 2: text that is not exactly 13 ASCII digits is rejected as not-a-number, without throwing', () => {
    fc.assert(
      fc.property(notThirteenDigits, anyRef, skew, (text, ref, s) => {
        expect(parsePayload(text, ref, s)).toEqual({ ok: false, reason: 'not-a-number' });
      }),
      RUNS,
    );
  });

  // Feature: latency-test-source, Property 3: A valid number too far from the reference is rejected as out-of-range
  it('Property 3: a valid number too far from the reference is rejected as out-of-range', () => {
    fc.assert(
      fc.property(
        epochMs,
        skew,
        fc.integer({ min: 1, max: 10 * 86_400_000 }),
        fc.boolean(),
        (ms, s, extra, later) => {
          const ref = later ? ms + s + extra : ms - s - extra; // |ms - ref| = s + extra > s
          expect(parsePayload(formatPayload(ms), ref, s)).toEqual({ ok: false, reason: 'out-of-range' });
        },
      ),
      RUNS,
    );
  });

  // Feature: latency-test-source, Property 4: A valid number within the skew is accepted (inclusive bound)
  it('Property 4: a valid number within the skew is accepted (inclusive bound)', () => {
    const skewAndOffset = skew.chain((s) =>
      fc.tuple(fc.constant(s), fc.oneof(fc.constantFrom(s, -s), fc.integer({ min: -s, max: s }))),
    );
    fc.assert(
      fc.property(epochMs, skewAndOffset, (ms, [s, offset]) => {
        expect(parsePayload(formatPayload(ms), ms + offset, s)).toEqual({ ok: true, epochMs: ms });
      }),
      RUNS,
    );
  });

  it('formatPayload rejects values that are not 13-digit integers', () => {
    for (const bad of [MIN_EPOCH_MS - 1, MAX_EPOCH_MS + 1, 1.5e12 + 0.5, Number.NaN, Infinity]) {
      expect(() => formatPayload(bad)).toThrow(RangeError);
    }
  });
});

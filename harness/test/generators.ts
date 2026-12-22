// fast-check generators shared by the property tests (design, "Correctness Properties").
import fc from 'fast-check';
import { formatPayload } from '../../source/src/payload.js';
import { ARMS } from '../src/arms.js';
import { MAX_SKEW_MS, makeSample, type Sample } from '../src/sample.js';

export const RUNS = { numRuns: 200 };
export const tCapture = fc.integer({ min: 1_700_000_000_000, max: 2_000_000_000_000 });
/** t_ref - t_capture: how late the screenshot caught the page (within MAX_REF_SKEW_MS). */
export const refOffset = fc.integer({ min: -100, max: 1000 });
export const inRange = fc.integer({ min: 0, max: MAX_SKEW_MS });
export const outOfRange = fc.integer({ min: MAX_SKEW_MS + 1, max: 10 * MAX_SKEW_MS });
export const garbage = fc.string().filter((s) => !/^[0-9]{13}$/.test(s));
export const height = fc.oneof(fc.option(fc.constantFrom(360, 480, 720, 1080)), fc.constant(0));
export const latencies = fc.array(fc.integer({ min: -1000, max: 600_000 }), { minLength: 1, maxLength: 500 });
export const runId = fc
  .date({ min: new Date('2026-01-01T00:00:00Z'), max: new Date('2030-12-31T23:59:59Z'), noInvalidDate: true })
  .map((d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'));
const metaValue = fc.string().filter((s) => !/[\r\n]/.test(s));
/** CSV metadata; sometimes with ivs_web_broadcast, as a Run with arm D writes. */
export const meta = fc
  .tuple(fc.dictionary(fc.stringMatching(/^[a-z0-9_.]{1,12}$/), metaValue), fc.option(metaValue))
  .map(([m, broadcast]) => (broadcast === null ? m : { ...m, ivs_web_broadcast: broadcast }));

/** A Sample built through makeSample, so only valid rows are generated (decoded or failed). */
export const sampleOf = (arms: readonly string[]): fc.Arbitrary<Sample> => fc
  .record({
    runId,
    arm: fc.constantFrom(...arms),
    tCapture,
    ref: fc.option(refOffset, { freq: 5 }),
    offset: fc.oneof(inRange, outOfRange),
    kind: fc.constantFrom('payload', 'garbage', 'none'),
    junk: garbage,
    playerReportedMs: fc.option(fc.integer({ min: 0, max: 60_000 })),
    renditionHeight: height,
  })
  .map((r) => {
    const tRef = r.ref === null ? null : r.tCapture + r.ref;
    return makeSample({
      runId: r.runId,
      arm: r.arm,
      tCapture: r.tCapture,
      tRef,
      qrText: r.kind === 'payload' ? formatPayload((tRef ?? r.tCapture) - r.offset) : r.kind === 'garbage' ? r.junk : null,
      playerReportedMs: r.arm === 'D' ? null : r.playerReportedMs, // the stage tile has no player estimate
      renditionHeight: r.renditionHeight,
    });
  });
/** Any of the four arms. */
export const sample = sampleOf(ARMS.map((a) => a.arm));
/** t_ref - t_capture per Tick, as summarize passes them to formatTables. */
export const offsetsArb = fc.array(refOffset, { maxLength: 20 });

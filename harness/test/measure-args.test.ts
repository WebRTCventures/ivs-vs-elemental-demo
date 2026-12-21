import fc from 'fast-check';
import { describe, expect, it, test } from 'vitest';
import { parseMeasureArgs, tokenMinutes } from '../src/measure-args.js';
import { RUNS } from './generators.js';

describe('measure options', () => {
  test('defaults: 600 s of sampling after a 60 s settle, 120 s start timeout', () => {
    expect(parseMeasureArgs([])).toEqual({
      ok: true,
      options: { durationS: 600, settleS: 60, startTimeoutS: 120, note: '', config: 'players.json', out: 'results' },
    });
  });

  test('every option, including --settle 0', () => {
    const r = parseMeasureArgs(['--duration', '120', '--settle', '0', '--start-timeout', '30', '--note', 'home fiber, us-east', '--config', 'p.json', '--out', 'r']);
    expect(r).toEqual({ ok: true, options: { durationS: 120, settleS: 0, startTimeoutS: 30, note: 'home fiber, us-east', config: 'p.json', out: 'r' } });
  });

  test.each([
    [['--duration', '0'], '--duration must be at least 1'],
    [['--duration', '1.5'], '--duration must be a whole number'],
    [['--duration=-5'], '--duration must be a whole number'],
    [['--duration', '-5'], 'ambiguous'], // node:util rejects it before the check
    [['--start-timeout', '0'], '--start-timeout must be at least 1'],
    [['--settle', 'abc'], '--settle must be a whole number'],
  ])('rejects %j', (argv, message) => {
    const r = parseMeasureArgs(argv);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(message);
  });

  test('rejects unknown options and positional arguments', () => {
    expect(parseMeasureArgs(['--durations', '5']).ok).toBe(false);
    expect(parseMeasureArgs(['results.csv']).ok).toBe(false);
  });
});

describe('tokenMinutes', () => {
  // Feature: ivs-stage-arm, Property 10: The token outlives the Run, within the script's limit
  it('Property 10: null exactly past 720 minutes; otherwise 1..720 minutes that cover the Run plus 5 minutes', () => {
    const s = fc.integer({ min: 0, max: 50_000 });
    fc.assert(
      fc.property(s, s, s, (start, settle, duration) => {
        const m = tokenMinutes(start, settle, duration);
        const tooLong = Math.ceil((start + settle + duration) / 60) + 5 > 720;
        expect(m === null).toBe(tooLong);
        if (m !== null) {
          expect(Number.isInteger(m)).toBe(true);
          expect(m).toBeGreaterThanOrEqual(1);
          expect(m).toBeLessThanOrEqual(720);
          expect(60 * m).toBeGreaterThanOrEqual(start + settle + duration + 300);
        }
      }),
      RUNS,
    );
  });

  it('the defaults (120 s start wait, 60 s settle, 600 s) give 18 minutes', () => {
    expect(tokenMinutes(120, 60, 600)).toBe(18);
  });

  it('the Probe (60 s start wait, a minute of probing) gives 7', () => {
    expect(tokenMinutes(60, 0, 60)).toBe(7);
  });

  it('a 12-hour Run is longer than the token script allows', () => {
    expect(tokenMinutes(120, 60, 12 * 3600)).toBeNull();
  });
});

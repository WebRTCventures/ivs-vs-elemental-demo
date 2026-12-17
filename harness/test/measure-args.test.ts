import { describe, expect, test } from 'vitest';
import { parseMeasureArgs } from '../src/measure-args.js';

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

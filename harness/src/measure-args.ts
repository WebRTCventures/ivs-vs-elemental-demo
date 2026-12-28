// The measure script's options. Pure, so the tests can check them without a browser.
import { parseArgs } from 'node:util';

export const USAGE = `usage: npm run measure -- [--duration 600] [--settle 60] [--start-timeout 120] [--note "<text>"]
                          [--config players.json] [--out results]
  --duration        seconds of sampling (default 600)
  --settle          seconds to wait after every arm plays, before the first Tick (default 60; 0 allowed)
  --start-timeout   seconds to wait for every arm to play (default 120)
  --note            free text for the CSV, for example the viewer's location and network
  --config          the player configuration written by npm run config (default players.json)
  --out             directory for <run_id>.csv (default results)`;

export interface MeasureOptions {
  durationS: number;
  settleS: number;
  startTimeoutS: number;
  note: string;
  config: string;
  out: string;
}

/** Minutes of token validity for a Run: start wait + settle + sampling, plus 5 minutes. Pure. */
export function tokenMinutes(startTimeoutS: number, settleS: number, durationS: number): number | null {
  const m = Math.ceil((startTimeoutS + settleS + durationS) / 60) + 5;
  return m <= 720 ? m : null; // null: longer than infra/scripts/stage-token.sh allows
}

export type ParsedArgs = { ok: true; options: MeasureOptions } | { ok: false; error: string };

export function parseMeasureArgs(argv: string[]): ParsedArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        duration: { type: 'string', default: '600' },
        settle: { type: 'string', default: '60' },
        'start-timeout': { type: 'string', default: '120' },
        note: { type: 'string', default: '' },
        config: { type: 'string', default: 'players.json' },
        out: { type: 'string', default: 'results' },
      },
    }));
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  /** Whole seconds: positive, or zero where allowed. */
  const seconds = (name: string, v: string, zeroOk: boolean): number | string => {
    if (!/^[0-9]+$/.test(v)) return `--${name} must be a whole number of seconds, not ${JSON.stringify(v)}`;
    const n = Number(v);
    return n === 0 && !zeroOk ? `--${name} must be at least 1` : n;
  };
  const durationS = seconds('duration', values.duration, false);
  const settleS = seconds('settle', values.settle, true);
  const startTimeoutS = seconds('start-timeout', values['start-timeout'], false);
  for (const v of [durationS, settleS, startTimeoutS]) if (typeof v === 'string') return { ok: false, error: v };
  return {
    ok: true,
    options: {
      durationS: durationS as number,
      settleS: settleS as number,
      startTimeoutS: startTimeoutS as number,
      note: values.note,
      config: values.config,
      out: values.out,
    },
  };
}

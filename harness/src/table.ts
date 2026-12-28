// The markdown tables the post shows: A vs B, C apart as the reference, and D (the IVS real-time
// stage) in a third table with its own error note, because Elemental has nothing to set beside it. Pure.
import type { Meta } from './csv.js';
import { percentile, type ArmSummary } from './stats.js';

const COLUMNS = ['Arm', 'Samples', 'p50 (s)', 'p95 (s)', 'Min (s)', 'Max (s)', 'Player p50 (s)', 'Decode failures', 'Rendition switches'];
const VERSION_KEYS = ['ffmpeg', 'hls.js', 'ivs_player', 'chromium', 'playwright'];
/** Only in Runs with arm D; printed after ivs_player when any Run has it. */
const STAGE_VERSION_KEY = 'ivs_web_broadcast';

/**
 * Arm D's measurement error on the machine used for the Runs; npm run probe prints the paint timing
 * and display refresh rate it comes from. At about 1 s, these terms matter in a way they don't for A to C.
 */
export const REALTIME_ERROR_NOTE =
  'Measurement error for D: up to +33 ms (a source frame stays on screen) and -11 ms (one refresh of the 90 Hz display used for the Runs; npm run probe prints yours)';

const seconds = (ms: number | null) => (ms === null ? 'n/a' : (ms / 1000).toFixed(2));

function row(s: ArmSummary): string {
  const cells = [s.label, String(s.samples), seconds(s.p50), seconds(s.p95), seconds(s.min), seconds(s.max), seconds(s.playerP50),
    `${(100 * s.failureRate).toFixed(1)}%`, String(s.switches)];
  return `| ${cells.join(' | ')} |`;
}

function table(title: string, arms: ArmSummary[], none: string): string {
  if (arms.length === 0) return `${none}\n`;
  return [`### ${title}`, '', `| ${COLUMNS.join(' | ')} |`, `|${COLUMNS.map(() => '---').join('|')}|`, ...arms.map(row), ''].join('\n');
}

/** Each key once if all runs agree, or `key a / b (differs between runs)`. */
function versions(metas: Meta[]): string {
  const keys = metas.some((m) => STAGE_VERSION_KEY in m)
    ? [...VERSION_KEYS.slice(0, 3), STAGE_VERSION_KEY, ...VERSION_KEYS.slice(3)]
    : VERSION_KEYS;
  return keys.map((k) => {
    const values = [...new Set(metas.map((m) => m[k] ?? 'unknown'))];
    return values.length === 1 ? `${k} ${values[0]}` : `${k} ${values.join(' / ')} (differs between runs)`;
  }).join(', ');
}

export function formatTables(summaries: ArmSummary[], metas: Meta[], offsets: readonly number[] = []): string {
  const notes = [...new Set(metas.map((m) => m.note).filter((n): n is string => !!n))];
  const offsetLine =
    offsets.length > 0
      ? [`Screenshot timing (t_ref - t_capture, not in the latencies): p50 ${percentile(offsets, 50)} ms, p95 ${percentile(offsets, 95)} ms`]
      : [];
  // The real-time section exists only when D is in the files, so a three-arm summary is unchanged.
  const realtime = summaries.filter((s) => s.role === 'realtime');
  return [
    table('IVS vs Elemental, low latency', summaries.filter((s) => s.role === 'comparison'), '(no comparison arms in these files)'),
    table('Reference: Elemental default setup', summaries.filter((s) => s.role === 'reference'), '(no reference arm in these files)'),
    ...(realtime.length > 0 ? [table('IVS real-time stage (no Elemental counterpart)', realtime, ''), REALTIME_ERROR_NOTE, ''] : []),
    `Runs: ${metas.map((m) => m.run_id ?? 'unknown').join(', ')}`,
    `Versions: ${versions(metas)}`,
    ...offsetLine,
    ...(notes.length > 0 ? [`Notes: ${notes.join('; ')}`] : []),
    '',
  ].join('\n');
}

const RUN_COLUMNS = ['Run', 'Arm', 'Samples', 'p50 (s)', 'p95 (s)', 'Min (s)', 'Max (s)', 'Player p50 (s)', 'Decode failures', 'Rendition switches'];

/**
 * One row per Run and arm, in the order the Runs are given, so a reader can see when one Run differs
 * from the others (a stall, a lost second). C stays in its own table, as in formatTables.
 */
export function formatPerRun(runs: readonly { runId: string; summaries: ArmSummary[] }[]): string {
  const perRun = (title: string, role: ArmSummary['role'], none: string | null) => {
    const rows = runs.flatMap(({ runId, summaries }) =>
      summaries.filter((s) => s.role === role).map((s) => `| ${runId} |${row(s).slice(1)}`),
    );
    if (rows.length === 0) return none === null ? null : `${none}\n`;
    return [`### ${title}`, '', `| ${RUN_COLUMNS.join(' | ')} |`, `|${RUN_COLUMNS.map(() => '---').join('|')}|`, ...rows, ''].join('\n');
  };
  return [
    perRun('Per run: IVS vs Elemental, low latency', 'comparison', '(no comparison arms in these files)'),
    perRun('Per run: reference, Elemental default setup', 'reference', '(no reference arm in these files)'),
    perRun('Per run: IVS real-time stage', 'realtime', null), // left out without D, so three-arm output is unchanged
  ]
    .filter((t): t is string => t !== null)
    .join('\n');
}

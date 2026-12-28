// A frozen copy of src/table.ts from before arm D (git show da86ec4:harness/src/table.ts), for
// table.property.test.ts: a Run without arm D must summarize exactly as it did then. Don't edit.
import type { Meta } from '../src/csv.js';
import { percentile, type ArmSummary } from '../src/stats.js';

const COLUMNS = ['Arm', 'Samples', 'p50 (s)', 'p95 (s)', 'Min (s)', 'Max (s)', 'Player p50 (s)', 'Decode failures', 'Rendition switches'];
const VERSION_KEYS = ['ffmpeg', 'hls.js', 'ivs_player', 'chromium', 'playwright'];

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
  return VERSION_KEYS.map((k) => {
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
  return [
    table('IVS vs Elemental, low latency', summaries.filter((s) => s.role === 'comparison'), '(no comparison arms in these files)'),
    table('Reference: Elemental default setup', summaries.filter((s) => s.role === 'reference'), '(no reference arm in these files)'),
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
  const perRun = (title: string, role: ArmSummary['role'], none: string) => {
    const rows = runs.flatMap(({ runId, summaries }) =>
      summaries.filter((s) => s.role === role).map((s) => `| ${runId} |${row(s).slice(1)}`),
    );
    if (rows.length === 0) return `${none}\n`;
    return [`### ${title}`, '', `| ${RUN_COLUMNS.join(' | ')} |`, `|${RUN_COLUMNS.map(() => '---').join('|')}|`, ...rows, ''].join('\n');
  };
  return [
    perRun('Per run: IVS vs Elemental, low latency', 'comparison', '(no comparison arms in these files)'),
    perRun('Per run: reference, Elemental default setup', 'reference', '(no reference arm in these files)'),
  ].join('\n');
}

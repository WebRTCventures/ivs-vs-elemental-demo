// Prints the comparison and reference tables for one or more Run CSVs, pooled per arm. With
// --per-run, it also prints the same figures for each Run, so one Run that differs is visible.
// Usage: npm run summarize -- [--per-run] results/<run_id>.csv [more.csv ...]
import { readFileSync } from 'node:fs';
import { CsvError, parseCsv, type Meta } from './csv.js';
import type { Sample } from './sample.js';
import { refOffsets, summarize } from './stats.js';
import { formatPerRun, formatTables } from './table.js';

const USAGE = 'usage: npm run summarize -- [--per-run] results/<run_id>.csv [more.csv ...]';
const args = process.argv.slice(2);
const perRun = args.includes('--per-run');
const files = args.filter((a) => a !== '--per-run');
const unknown = files.find((f) => f.startsWith('--'));
if (files.length === 0 || unknown) {
  console.error(unknown ? `summarize: unknown option ${unknown}\n${USAGE}` : USAGE);
  process.exit(2);
}

const metas: Meta[] = [];
const runs: { runId: string; rows: Sample[] }[] = [];
for (const file of files) {
  try {
    const parsed = parseCsv(readFileSync(file, 'utf8'), file);
    metas.push(parsed.meta);
    runs.push({ runId: parsed.meta.run_id ?? parsed.rows[0]?.runId ?? file, rows: parsed.rows });
  } catch (e) {
    const msg = e instanceof CsvError ? e.message : `${file}: ${(e as Error).message}`;
    console.error(`summarize: ${msg}`);
    process.exit(1);
  }
}
const rows = runs.flatMap((r) => r.rows);
process.stdout.write(formatTables(summarize(rows), metas, refOffsets(rows)));
if (perRun) process.stdout.write('\n' + formatPerRun(runs.map((r) => ({ runId: r.runId, summaries: summarize(r.rows) }))));

// Prints the comparison and reference tables for one or more Run CSVs, pooled per arm.
// Usage: npm run summarize -- results/<run_id>.csv [more.csv ...]
import { readFileSync } from 'node:fs';
import { CsvError, parseCsv, type Meta } from './csv.js';
import type { Sample } from './sample.js';
import { refOffsets, summarize } from './stats.js';
import { formatTables } from './table.js';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: npm run summarize -- results/<run_id>.csv [more.csv ...]');
  process.exit(2);
}

const metas: Meta[] = [];
const rows: Sample[] = [];
for (const file of files) {
  try {
    const parsed = parseCsv(readFileSync(file, 'utf8'), file);
    metas.push(parsed.meta);
    rows.push(...parsed.rows);
  } catch (e) {
    const msg = e instanceof CsvError ? e.message : `${file}: ${(e as Error).message}`;
    console.error(`summarize: ${msg}`);
    process.exit(1);
  }
}
process.stdout.write(formatTables(summarize(rows), metas, refOffsets(rows)));

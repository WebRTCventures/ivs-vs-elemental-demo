// One CSV per Run: '# key=value' metadata lines, a header row, one row per Sample. Pure.
// Every field is a run ID, an arm letter, an integer or a boolean, so nothing ever needs quoting.
import { ARMS } from './arms.js';
import type { Sample } from './sample.js';

export const HEADER = ['run_id', 'arm', 't_capture', 't_ref', 't_frame', 'latency_ms', 'player_reported_ms', 'rendition_height', 'decode_ok'] as const;
export type Meta = Record<string, string>; // insertion order kept

const KEY_RE = /^[a-z0-9_.]+$/;
const INT_RE = /^-?[0-9]+$/;
const RUN_ID_RE = /^[0-9]{8}T[0-9]{6}Z$/;

export class CsvError extends Error {
  constructor(
    readonly file: string,
    readonly line: number,
    readonly reason: string,
  ) {
    super(`${file}:${line}: ${reason}`);
  }
}

/** The metadata lines, then the header row. Newlines in values (the free-text note) become spaces. */
export function formatHeader(meta: Meta): string {
  const lines = Object.entries(meta).map(([k, v]) => {
    if (!KEY_RE.test(k)) throw new RangeError(`bad metadata key: ${JSON.stringify(k)}`);
    return `# ${k}=${v.replace(/[\r\n]/g, ' ')}`;
  });
  return [...lines, HEADER.join(',')].join('\n') + '\n';
}

const field = (v: number | null) => (v === null ? '' : String(v));

export function formatRows(rows: readonly Sample[]): string {
  return rows
    .map((r) =>
      [r.runId, r.arm, r.tCapture, field(r.tRef), field(r.tFrame), field(r.latencyMs), field(r.playerReportedMs), field(r.renditionHeight), r.decodeOk].join(',') + '\n',
    )
    .join('');
}

/** Parses a Harness CSV. Throws CsvError naming the file and the 1-based line. */
export function parseCsv(text: string, file = '<input>'): { meta: Meta; rows: Sample[] } {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const meta: Meta = Object.create(null); // no prototype, so a key like __proto__ is just a key
  let i = 0;
  for (; i < lines.length && lines[i].startsWith('# '); i++) {
    const body = lines[i].slice(2);
    const eq = body.indexOf('=');
    const key = body.slice(0, eq);
    if (eq < 0 || !KEY_RE.test(key)) throw new CsvError(file, i + 1, 'bad metadata line');
    meta[key] = body.slice(eq + 1);
  }
  if (lines[i] !== HEADER.join(',')) throw new CsvError(file, i + 1, 'not a harness CSV (header row missing or different)');
  const rows: Sample[] = [];
  for (i++; i < lines.length; i++) rows.push(parseRow(lines[i], file, i + 1));
  return { meta, rows };
}

const ARM_IDS = new Set(ARMS.map((a) => a.arm as string));

function parseRow(line: string, file: string, n: number): Sample {
  const f = line.split(',');
  if (f.length !== HEADER.length) throw new CsvError(file, n, `expected ${HEADER.length} fields, found ${f.length}`);
  const [runId, arm, tCapture, tRef, tFrame, latency, reported, height, ok] = f;
  if (!RUN_ID_RE.test(runId)) throw new CsvError(file, n, `bad run_id ${JSON.stringify(runId)}`);
  if (!ARM_IDS.has(arm)) throw new CsvError(file, n, `unknown arm ${JSON.stringify(arm)}`);
  const int = (name: string, v: string, optional: boolean): number | null => {
    if (v === '' && optional) return null;
    if (!INT_RE.test(v) || !Number.isSafeInteger(Number(v))) throw new CsvError(file, n, `${name} is not an integer: ${JSON.stringify(v)}`);
    return Number(v);
  };
  if (ok !== 'true' && ok !== 'false') throw new CsvError(file, n, `decode_ok must be true or false, found ${JSON.stringify(ok)}`);
  const sample: Sample = {
    runId,
    arm,
    tCapture: int('t_capture', tCapture, false)!,
    tRef: int('t_ref', tRef, true),
    tFrame: int('t_frame', tFrame, true),
    latencyMs: int('latency_ms', latency, true),
    playerReportedMs: int('player_reported_ms', reported, true),
    renditionHeight: int('rendition_height', height, true),
    decodeOk: ok === 'true',
  };
  const hasTimes = sample.tRef !== null && sample.tFrame !== null && sample.latencyMs !== null;
  const noTimes = sample.tFrame === null && sample.latencyMs === null;
  if (sample.decodeOk && !hasTimes) throw new CsvError(file, n, 'a decoded row needs t_ref, t_frame and latency_ms');
  if (sample.decodeOk && sample.latencyMs !== sample.tRef! - sample.tFrame!) throw new CsvError(file, n, 'latency_ms is not t_ref - t_frame');
  if (!sample.decodeOk && !noTimes) throw new CsvError(file, n, 'a failed row must leave t_frame and latency_ms empty');
  return sample;
}

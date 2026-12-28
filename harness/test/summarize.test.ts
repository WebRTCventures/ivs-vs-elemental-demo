// The summary tables on small hand-written CSVs, with every expected value worked out by hand.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const HARNESS = join(import.meta.dirname, '..');
const TSX = join(HARNESS, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const dir = mkdtempSync(join(tmpdir(), 'harness-summarize-'));

const HEAD = 'run_id,arm,t_capture,t_ref,t_frame,latency_ms,player_reported_ms,rendition_height,decode_ok';
function csv(name: string, runId: string, versions: Record<string, string>, rows: string[]): string {
  const meta = { run_id: runId, started: '2026-12-18T15:30:00.000Z', ffmpeg: '9.0.2', 'hls.js': '1.7.5', ivs_player: '1.59.0',
    chromium: '156.0.8078.4', playwright: '1.64.1', note: 'test note', ...versions };
  const file = join(dir, name);
  writeFileSync(file, [...Object.entries(meta).map(([k, v]) => `# ${k}=${v}`), HEAD, ...rows].join('\n') + '\n');
  return file;
}
/** A decoded row: t_capture = 1_800_000_000_000 + i s, t_ref = t_capture + 40 ms (+ 20 ms on odd i), t_frame = t_ref - latency. */
const cap = (i: number) => 1_800_000_000_000 + i * 1000;
const refOf = (i: number) => cap(i) + 40 + (i % 2) * 20;
const ok = (run: string, arm: string, i: number, latency: number, reported: number | '', height: number | '') =>
  `${run},${arm},${cap(i)},${refOf(i)},${refOf(i) - latency},${latency},${reported},${height},true`;
const failed = (run: string, arm: string, i: number, height: number | '' = '') => `${run},${arm},${cap(i)},${refOf(i)},,,,${height},false`;

function summarize(...files: string[]) {
  const r = spawnSync(process.execPath, [TSX, join(HARNESS, 'src', 'summarize.ts'), ...files], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const rowOf = (out: string, label: string) => out.split('\n').find((l) => l.startsWith(`| ${label} |`));

const R1 = '20261218T153000Z';
const R2 = '20261218T160500Z';
// A's latencies, sorted: 900 950 1000 1050 1100 1200 1250 1300 1400 1500.
// Nearest rank: p50 is the ceil(0.5 x 10) = 5th (1100), p95 the ceil(9.5) = 10th (1500).
const A_LAT = [1200, 900, 1500, 1100, 1000, 1300, 1400, 950, 1250, 1050];
// A's player estimates 800..1700 by 100; p50 is the 5th, 1200. Heights 720 720 1080 1080 ... : one switch.
const run1 = csv('run1.csv', R1, {}, [
  ...A_LAT.map((l, i) => ok(R1, 'A', i, l, 800 + i * 100, i < 2 ? 720 : 1080)),
  ...A_LAT.map((_, i) => failed(R1, 'B', i, 480)), // B: only failed samples
  ok(R1, 'C', 0, 25_000, 18_000, 720), failed(R1, 'C', 1, 720), ok(R1, 'C', 2, 27_000, 18_000, 720), ok(R1, 'C', 3, 26_000, 17_900, 720),
]);
// Run 2 starts at 360p after run 1 ended at 1080p: that boundary isn't a switch. Within run 2, 360 360: none.
const run2 = csv('run2.csv', R2, { 'hls.js': '1.7.6' }, [ok(R2, 'A', 100, 2000, 1900, 360), ok(R2, 'A', 101, 2100, 2000, 360)]);

describe('npm run summarize', () => {
  test('one Run: the comparison table (A, B) and the reference table (C), worked by hand', () => {
    const r = summarize(run1);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('### IVS vs Elemental, low latency');
    expect(r.stdout).toContain('### Reference: Elemental default setup');
    expect(rowOf(r.stdout, 'A: IVS low-latency')).toBe('| A: IVS low-latency | 10 | 1.10 | 1.50 | 0.90 | 1.50 | 1.20 | 0.0% | 1 |');
    // No decoded samples: latencies n/a, failure rate still shown. Player estimates were empty.
    expect(rowOf(r.stdout, 'B: Elemental LL-HLS')).toBe('| B: Elemental LL-HLS | 10 | n/a | n/a | n/a | n/a | n/a | 100.0% | 0 |');
    // C decoded 25 000, 27 000, 26 000 (sorted 25 26 27): p50 = 2nd = 26 000, p95 = 3rd = 27 000. 1 of 4 failed.
    expect(rowOf(r.stdout, 'C: Elemental default HLS (reference)')).toBe(
      '| C: Elemental default HLS (reference) | 4 | 26.00 | 27.00 | 25.00 | 27.00 | 18.00 | 25.0% | 0 |',
    );
  });

  test('C is in the reference table and never in the comparison table', () => {
    const out = summarize(run1).stdout;
    const [comparison, reference] = out.split('### Reference: Elemental default setup');
    expect(comparison).not.toContain('| C:');
    expect(reference).toContain('| C: Elemental default HLS (reference) |');
    expect(reference).not.toContain('| A:');
    expect(reference).not.toContain('| B:');
  });

  test('two Runs pooled: the boundary between Runs is never a switch; versions that differ are noted', () => {
    const r = summarize(run1, run2);
    expect(r.status).toBe(0);
    // A: 12 samples, sorted 900 ... 1500 2000 2100. p50 = 6th = 1200, p95 = ceil(11.4) = 12th = 2100.
    // Player estimates 800..1700, 1900, 2000: p50 = 6th = 1300. Switches 1 + 0 (not 2).
    expect(rowOf(r.stdout, 'A: IVS low-latency')).toBe('| A: IVS low-latency | 12 | 1.20 | 2.10 | 0.90 | 2.10 | 1.30 | 0.0% | 1 |');
    expect(r.stdout).toContain(`Runs: ${R1}, ${R2}`);
    expect(r.stdout).toContain('hls.js 1.7.5 / 1.7.6 (differs between runs)');
    expect(r.stdout).toContain('ivs_player 1.59.0,');
    expect(r.stdout).toContain('Notes: test note');
    // One offset per Tick, not per row: Ticks 0-9 and 100-101 give 40 ms six times, 60 ms six times.
    // Sorted, p50 is the 6th (40), p95 the ceil(11.4) = 12th (60).
    expect(r.stdout).toContain('Screenshot timing (t_ref - t_capture, not in the latencies): p50 40 ms, p95 60 ms');
  });

  test('a file with only C: the comparison table is left out, and the output says so', () => {
    const conly = csv('conly.csv', R1, {}, [ok(R1, 'C', 0, 24_000, 18_000, 720)]);
    const r = summarize(conly);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('(no comparison arms in these files)');
    expect(r.stdout).not.toContain('### IVS vs Elemental, low latency');
    expect(rowOf(r.stdout, 'C: Elemental default HLS (reference)')).toBeDefined();
  });

  test('a file with no C: the reference table is left out, and the output says so', () => {
    const r = summarize(run2);
    expect(r.stdout).toContain('(no reference arm in these files)');
  });

  test('a malformed row: exit 1 naming the file and line', () => {
    const bad = csv('bad.csv', R1, {}, [ok(R1, 'A', 0, 1000, 900, 720), `${R1},A,1800000000000,1800000000040,,1000,,,true`]);
    const r = summarize(bad);
    expect(r.status).toBe(1);
    // 8 metadata lines + header = 9, first row line 10, the bad row line 11.
    expect(r.stderr).toBe(`summarize: ${bad}:11: a decoded row needs t_ref, t_frame and latency_ms\n`);
  });

  test('a decoded row whose latency isn\'t t_ref - t_frame: exit 1 naming the line', () => {
    const bad = csv('bad2.csv', R1, {}, [`${R1},A,1800000000000,1800000000040,1799999999000,1000,,,true`]);
    const r = summarize(bad);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`summarize: ${bad}:10: latency_ms is not t_ref - t_frame\n`);
  });

  test('not a harness CSV: exit 1 naming the file', () => {
    const other = join(dir, 'other.csv');
    writeFileSync(other, 'a,b,c\n1,2,3\n');
    const r = summarize(other);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${other}:1: not a harness CSV`);
  });

  test('--per-run: one row per Run and arm after the pooled tables, C in its own per-run table', () => {
    const r = summarize('--per-run', run1, run2);
    expect(r.status).toBe(0);
    const [pooled, perRun] = r.stdout.split('### Per run: IVS vs Elemental, low latency');
    expect(pooled).toContain('### IVS vs Elemental, low latency'); // pooled tables unchanged, first
    // Run 1's A alone: the 10 latencies worked out above (p50 1.10, p95 1.50), one switch.
    expect(perRun).toContain(`| ${R1} | A: IVS low-latency | 10 | 1.10 | 1.50 | 0.90 | 1.50 | 1.20 | 0.0% | 1 |`);
    // Run 2's A alone: 2000 and 2100; p50 = 1st, p95 = 2nd; player 1900, 2000 -> p50 1900; no switch.
    expect(perRun).toContain(`| ${R2} | A: IVS low-latency | 2 | 2.00 | 2.10 | 2.00 | 2.10 | 1.90 | 0.0% | 0 |`);
    expect(perRun).toContain(`| ${R1} | B: Elemental LL-HLS | 10 | n/a |`);
    const [comparison, reference] = perRun.split('### Per run: reference, Elemental default setup');
    expect(comparison).not.toContain('| C:');
    expect(reference).toContain(`| ${R1} | C: Elemental default HLS (reference) | 4 | 26.00 | 27.00 |`);
    expect(reference).not.toContain(R2); // run 2 has no C
  });

  test('without --per-run there are no per-run tables; an unknown option is a usage error', () => {
    expect(summarize(run1).stdout).not.toContain('Per run');
    const r = summarize('--perrun', run1);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('unknown option --perrun');
  });

  test('no files: usage, exit 2', () => {
    const r = summarize();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: npm run summarize -- [--per-run]');
  });

  // Arm D (ivs-stage-arm). D's latencies 980 1010 950 1040 1000, sorted 950 980 1000 1010 1040: p50 is
  // the ceil(2.5) = 3rd (1000), p95 the ceil(4.75) = 5th (1040). One more D row failed: 1 of 6 = 16.7 %.
  // No player estimate (the stage tile has none), all 720p: no switch.
  const D_LAT = [980, 1010, 950, 1040, 1000];
  const R3 = '20261221T230218Z';
  const dRows = (run: string) => [...D_LAT.map((l, i) => ok(run, 'D', i, l, '', 720)), failed(run, 'D', 5, 720)];
  const D_ROW = '| D: IVS real-time stage | 6 | 1.00 | 1.04 | 0.95 | 1.04 | n/a | 16.7% | 0 |';
  const REALTIME = '### IVS real-time stage (no Elemental counterpart)';
  const NOTE = 'Measurement error for D: up to +33 ms (a source frame stays on screen) and -11 ms (one refresh of the 90 Hz display used for the Runs; npm run probe prints yours)';

  test('four arms: A and B compared, C the reference, D in its own table with the error note under it', () => {
    const four = csv('four.csv', R3, { ivs_web_broadcast: '1.43.0' }, [
      ...A_LAT.map((l, i) => ok(R3, 'A', i, l, 800 + i * 100, i < 2 ? 720 : 1080)),
      ok(R3, 'B', 0, 5000, 4000, 1080),
      ok(R3, 'C', 0, 25_000, 18_000, 720),
      ...dRows(R3),
    ]);
    const r = summarize(four);
    expect(r.status).toBe(0);
    const [comparison, rest] = r.stdout.split('### Reference: Elemental default setup');
    const [reference, realtime] = rest.split(REALTIME);
    expect(comparison).toContain('| A: IVS low-latency | 10 | 1.10 | 1.50 |');
    expect(comparison).toContain('| B: Elemental LL-HLS | 1 | 5.00 |');
    expect(comparison).not.toContain('| D:');
    expect(reference).toContain('| C: Elemental default HLS (reference) | 1 | 25.00 |');
    expect(reference).not.toContain('| D:');
    expect(rowOf(realtime, 'D: IVS real-time stage')).toBe(D_ROW);
    expect(realtime).not.toMatch(/\| [ABC]:/);
    expect(realtime).toContain(`${D_ROW}\n\n${NOTE}\n\nRuns: ${R3}`);
    expect(r.stdout).toContain('Versions: ffmpeg 9.0.2, hls.js 1.7.5, ivs_player 1.59.0, ivs_web_broadcast 1.43.0, chromium');
  });

  test('only D: the two "none" lines, then the D table', () => {
    const r = summarize(csv('donly.csv', R3, { ivs_web_broadcast: '1.43.0' }, dRows(R3)));
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith(`(no comparison arms in these files)\n\n(no reference arm in these files)\n\n${REALTIME}\n`)).toBe(true);
    expect(rowOf(r.stdout, 'D: IVS real-time stage')).toBe(D_ROW);
    expect(r.stdout).toContain(NOTE);
  });

  test('--per-run with D: a third per-run table, one row per Run', () => {
    const R4 = '20261221T234500Z';
    const a = csv('d1.csv', R3, { ivs_web_broadcast: '1.43.0' }, [ok(R3, 'A', 0, 2000, 1900, 1080), ...dRows(R3)]);
    const b = csv('d2.csv', R4, { ivs_web_broadcast: '1.43.0' }, [ok(R4, 'A', 0, 2100, 2000, 1080), ok(R4, 'D', 0, 1200, '', 720)]);
    const r = summarize('--per-run', a, b);
    expect(r.status).toBe(0);
    const perRunD = r.stdout.split('### Per run: IVS real-time stage')[1];
    expect(perRunD).toContain(`| ${R3} | D: IVS real-time stage | 6 | 1.00 | 1.04 | 0.95 | 1.04 | n/a | 16.7% | 0 |`);
    expect(perRunD).toContain(`| ${R4} | D: IVS real-time stage | 1 | 1.20 | 1.20 | 1.20 | 1.20 | n/a | 0.0% | 0 |`);
    expect(perRunD).not.toContain('| A:');
  });

  test('three arms: no real-time table, no note, no ivs_web_broadcast, per-run unchanged', () => {
    const r = summarize('--per-run', run1, run2);
    expect(r.stdout).not.toContain('real-time');
    expect(r.stdout).not.toContain('Measurement error for D');
    expect(r.stdout).not.toContain('ivs_web_broadcast');
    // The output ends with the per-run reference table, as it did before arm D.
    expect(r.stdout.trimEnd().split('\n').at(-1)).toMatch(new RegExp(`^\\| ${R1} \\| C: Elemental default HLS \\(reference\\) \\|`));
  });
});

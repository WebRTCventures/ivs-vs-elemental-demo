// Per-arm statistics for the summary table. Pure.
import { ARMS, type Role } from './arms.js';
import type { Sample } from './sample.js';

/** Nearest-rank percentile (p in (0, 100]) of a non-empty list; the list isn't modified. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Adjacent changes of known height, in t_capture order. Call it for one run and arm at a time. */
export function renditionSwitches(samples: readonly Pick<Sample, 'tCapture' | 'renditionHeight'>[]): number {
  const heights = [...samples]
    .sort((a, b) => a.tCapture - b.tCapture)
    .map((s) => s.renditionHeight)
    .filter((h): h is number => h !== null);
  let switches = 0;
  for (let i = 1; i < heights.length; i++) if (heights[i] !== heights[i - 1]) switches++;
  return switches;
}

/**
 * t_ref - t_capture once per Tick (the rows of a Tick share both): how much later than Date.now()
 * the screenshot caught the page. The latencies don't use it; the summary prints it as the timing the
 * reference clock removes.
 */
export function refOffsets(rows: readonly Pick<Sample, 'runId' | 'tCapture' | 'tRef'>[]): number[] {
  const seen = new Map<string, number>();
  for (const r of rows) if (r.tRef !== null) seen.set(`${r.runId} ${r.tCapture}`, r.tRef - r.tCapture);
  return [...seen.values()];
}

export interface ArmSummary {
  arm: string;
  label: string;
  role: Role;
  samples: number;
  decoded: number;
  p50: number | null; // ms
  p95: number | null;
  min: number | null;
  max: number | null;
  playerP50: number | null; // ms, over samples with a player_reported_ms
  failureRate: number; // failed / samples
  switches: number; // summed per run
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) m.set(key(it), [...(m.get(key(it)) ?? []), it]);
  return m;
}

/** One summary per arm present, in ARMS order. Rows of arms not in ARMS are ignored (csv.ts rejects them). */
export function summarize(rows: readonly Sample[]): ArmSummary[] {
  const byArm = groupBy(rows, (r) => r.arm);
  return ARMS.filter((a) => byArm.has(a.arm)).map((def) => {
    const all = byArm.get(def.arm)!;
    const latencies = all.flatMap((s) => (s.decodeOk && s.latencyMs !== null ? [s.latencyMs] : []));
    const reported = all.flatMap((s) => (s.playerReportedMs === null ? [] : [s.playerReportedMs]));
    const some = latencies.length > 0;
    let switches = 0;
    for (const run of groupBy(all, (s) => s.runId).values()) switches += renditionSwitches(run); // a run boundary never counts
    return {
      arm: def.arm,
      label: def.label,
      role: def.role,
      samples: all.length,
      decoded: latencies.length,
      p50: some ? percentile(latencies, 50) : null,
      p95: some ? percentile(latencies, 95) : null,
      min: some ? Math.min(...latencies) : null,
      max: some ? Math.max(...latencies) : null,
      playerP50: reported.length > 0 ? percentile(reported, 50) : null,
      failureRate: (all.length - latencies.length) / all.length,
      switches,
    };
  });
}

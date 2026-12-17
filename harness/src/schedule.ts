// When the next Tick is due. Pure.

/**
 * Fixed cadence: Tick n is due at start + n * interval. After Tick `last` finishes at `now`, the
 * next Tick is the first one not yet due-and-missed; every Tick that came due while `last` ran is
 * skipped and counted, so the cadence never drifts.
 */
export function nextTick(startMs: number, intervalMs: number, last: number, nowMs: number): { index: number; dueMs: number; skipped: number } {
  const index = Math.max(last + 1, Math.ceil((nowMs - startMs) / intervalMs));
  return { index, dueMs: startMs + index * intervalMs, skipped: index - last - 1 };
}

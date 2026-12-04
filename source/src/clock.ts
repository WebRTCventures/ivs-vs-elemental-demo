// The burned-in clock text: UTC "HH:MM:SS.mmm". Pure functions.

const DAY_MS = 86_400_000;
const CLOCK_RE = /^([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9])\.([0-9]{3})$/;

/** "HH:MM:SS.mmm" -> milliseconds since UTC midnight, or null if malformed. */
export function parseClockText(text: string): number | null {
  const m = CLOCK_RE.exec(text);
  if (!m) return null;
  const [h, min, s, ms] = m.slice(1).map(Number);
  return ((h * 60 + min) * 60 + s) * 1000 + ms;
}

/** Epoch ms -> "HH:MM:SS.mmm" in UTC. */
export function formatClockText(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(11, 23);
}

/**
 * True if the QR value is 0 to toleranceMs after the clock text, modulo one day (so a frame that
 * straddles midnight still matches). One-sided because qrencode runs after drawtext.
 */
export function clockMatches(qrEpochMs: number, clockText: string, toleranceMs: number): boolean {
  const textMs = parseClockText(clockText);
  if (textMs === null) return false;
  const diff = (((qrEpochMs % DAY_MS) - textMs) % DAY_MS + DAY_MS) % DAY_MS;
  return diff <= toleranceMs;
}

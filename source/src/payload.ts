// The QR payload: Unix epoch milliseconds as exactly 13 ASCII digits, as FFmpeg prints
// %{gmtime:%s%3N}. Pure functions, shared by the Verifier and the measurement harness.

/** 13 digits covers 2001-09-09 to 2286-11-20 in epoch milliseconds. */
export const PAYLOAD_DIGITS = 13;
export const MIN_EPOCH_MS = 1_000_000_000_000;
export const MAX_EPOCH_MS = 9_999_999_999_999;

export type RejectReason = 'not-a-number' | 'out-of-range';
export type ParseResult = { ok: true; epochMs: number } | { ok: false; reason: RejectReason };

const PAYLOAD_RE = /^[0-9]{13}$/;

/** Epoch ms -> QR payload text. Throws RangeError outside [MIN_EPOCH_MS, MAX_EPOCH_MS]. */
export function formatPayload(epochMs: number): string {
  if (!Number.isInteger(epochMs) || epochMs < MIN_EPOCH_MS || epochMs > MAX_EPOCH_MS) {
    throw new RangeError(`not a 13-digit epoch ms value: ${epochMs}`);
  }
  return String(epochMs);
}

/**
 * QR payload text -> epoch ms, or a typed rejection. Never throws.
 *
 * The text must be exactly 13 ASCII digits: no sign, whitespace, decimal point, exponent or
 * non-ASCII digits, even where Number() would accept them. The value must then be within
 * maxSkewMs (inclusive) of referenceMs, which the caller supplies (Date.now() for a live player,
 * the recording's creation time for a file).
 */
export function parsePayload(text: string, referenceMs: number, maxSkewMs: number): ParseResult {
  if (typeof text !== 'string' || !PAYLOAD_RE.test(text)) return { ok: false, reason: 'not-a-number' };
  const epochMs = Number(text); // exact: every 13-digit integer is below 2^53
  if (!(Math.abs(epochMs - referenceMs) <= maxSkewMs)) return { ok: false, reason: 'out-of-range' };
  return { ok: true, epochMs };
}

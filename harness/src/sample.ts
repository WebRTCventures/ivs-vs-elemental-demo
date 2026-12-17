// One arm at one Tick: the decode results turned into a CSV row. Pure: no browser, file or clock.
import { parsePayload } from '../../source/src/payload.js';

export const MAX_SKEW_MS = 600_000; // 10 min: rejects garbage, keeps multi-minute delays as data
export const MAX_REF_SKEW_MS = 5_000; // the page's clock vs Date.now() before the screenshot

export interface Sample {
  runId: string;
  arm: string;
  tCapture: number; // ms, Date.now() just before the screenshot
  tRef: number | null; // ms, the page's reference clock in the same screenshot
  tFrame: number | null; // ms, from the tile's QR code
  latencyMs: number | null; // tRef - tFrame
  playerReportedMs: number | null;
  renditionHeight: number | null;
  decodeOk: boolean;
}

/** The reference clock's time from its QR text, or null if it didn't decode or is implausible. */
export function refTime(refText: string | null, tCapture: number): number | null {
  if (refText === null) return null;
  const parsed = parsePayload(refText, tCapture, MAX_REF_SKEW_MS);
  return parsed.ok ? parsed.epochMs : null;
}

/**
 * One arm at one Tick. `qrText` is jsQR's payload for the tile, or null if it found no code; `tRef`
 * is refTime() of the same screenshot. Without a reference time the Sample fails. Never throws.
 */
export function makeSample(o: {
  runId: string;
  arm: string;
  tCapture: number;
  tRef: number | null;
  qrText: string | null;
  playerReportedMs: number | null;
  renditionHeight: number | null;
}): Sample {
  const parsed = o.tRef === null || o.qrText === null ? null : parsePayload(o.qrText, o.tRef, MAX_SKEW_MS);
  const tFrame = parsed?.ok ? parsed.epochMs : null;
  return {
    runId: o.runId,
    arm: o.arm,
    tCapture: o.tCapture,
    tRef: o.tRef,
    tFrame,
    // Both times come from one screenshot: the page clock and the frame on screen next to it.
    latencyMs: tFrame === null || o.tRef === null ? null : o.tRef - tFrame,
    playerReportedMs: o.playerReportedMs === null || !Number.isFinite(o.playerReportedMs) ? null : Math.round(o.playerReportedMs),
    renditionHeight: o.renditionHeight && o.renditionHeight > 0 ? o.renditionHeight : null,
    decodeOk: tFrame !== null,
  };
}

/** Why a Sample failed, for the log only (the CSV has decode_ok). Null if it didn't fail. */
export function failReason(qrText: string | null, tRef: number | null): string | null {
  if (tRef === null) return 'no reference clock';
  if (qrText === null) return 'no QR code';
  const parsed = parsePayload(qrText, tRef, MAX_SKEW_MS);
  return parsed.ok ? null : `payload rejected: ${parsed.reason}`;
}

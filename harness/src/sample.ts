// One arm at one Tick: the decode result turned into a CSV row. Pure: no browser, file or clock.
import { parsePayload } from '../../source/src/payload.js';

export const MAX_SKEW_MS = 600_000; // 10 min: rejects garbage, keeps multi-minute delays as data

export interface Sample {
  runId: string;
  arm: string;
  tCapture: number; // ms, Date.now() just before the screenshot
  tFrame: number | null; // ms, from the QR code
  latencyMs: number | null; // tCapture - tFrame
  playerReportedMs: number | null;
  renditionHeight: number | null;
  decodeOk: boolean;
}

/** One arm at one Tick. `qrText` is jsQR's payload, or null if it found no code. Never throws. */
export function makeSample(o: {
  runId: string;
  arm: string;
  tCapture: number;
  qrText: string | null;
  playerReportedMs: number | null;
  renditionHeight: number | null;
}): Sample {
  const parsed = o.qrText === null ? null : parsePayload(o.qrText, o.tCapture, MAX_SKEW_MS);
  const ok = parsed?.ok === true;
  const tFrame = parsed?.ok ? parsed.epochMs : null;
  return {
    runId: o.runId,
    arm: o.arm,
    tCapture: o.tCapture,
    tFrame,
    latencyMs: tFrame === null ? null : o.tCapture - tFrame, // the whole measurement
    playerReportedMs: o.playerReportedMs === null || !Number.isFinite(o.playerReportedMs) ? null : Math.round(o.playerReportedMs),
    renditionHeight: o.renditionHeight && o.renditionHeight > 0 ? o.renditionHeight : null,
    decodeOk: ok,
  };
}

/** Why a Sample failed, for the log only (the CSV has decode_ok). Null if it didn't fail. */
export function failReason(qrText: string | null, tCapture: number): string | null {
  if (qrText === null) return 'no QR code';
  const parsed = parsePayload(qrText, tCapture, MAX_SKEW_MS);
  return parsed.ok ? null : `payload rejected: ${parsed.reason}`;
}

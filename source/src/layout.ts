// Frame geometry shared by filter.txt and the Verifier. test/layout.test.ts fails if they drift.

export const FRAME = { width: 1920, height: 1080, fps: 30 } as const;

/** The QR code's padded box (code plus white quiet zone): qrencode Q=360 at x=W-Q-60, y=60. */
export const QR_BOX = { x: FRAME.width - 360 - 60, y: 60, size: 360 } as const;

/** Pixels of slack around QR_BOX when cropping for the decoder. */
export const QR_CROP_MARGIN = 20;

/** The frame region handed to jsQR. */
export const QR_CROP = {
  x: QR_BOX.x - QR_CROP_MARGIN,
  y: QR_BOX.y - QR_CROP_MARGIN,
  width: QR_BOX.size + 2 * QR_CROP_MARGIN,
  height: QR_BOX.size + 2 * QR_CROP_MARGIN,
} as const;

/** Exact contents of the expansion templates (no trailing newline). */
export const CLOCK_TEMPLATE = '%{gmtime:%H\\:%M\\:%S.%3N}';
export const QR_TEMPLATE = '%{gmtime:%s%3N}';

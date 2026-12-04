import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLOCK_TEMPLATE, FRAME, QR_BOX, QR_TEMPLATE } from '../src/layout.js';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

describe('layout.ts agrees with filter.txt and the templates', () => {
  const filter = read('filter.txt');

  it('uses the same frame size and rate', () => {
    expect(filter).toContain(`testsrc2=size=${FRAME.width}x${FRAME.height}:rate=${FRAME.fps}`);
  });

  it('places the QR box where the Verifier crops it', () => {
    expect(filter).toContain(`Q=${QR_BOX.size}`);
    expect(filter).toContain('x=W-Q-60');
    expect(filter).toContain(':y=60');
    expect(QR_BOX.x).toBe(FRAME.width - QR_BOX.size - 60);
  });

  it('has template files with exact bytes and no trailing newline', () => {
    expect(read('clock.txt')).toBe(CLOCK_TEMPLATE);
    expect(read('qr.txt')).toBe(QR_TEMPLATE);
  });

  it('has no comments, which FFmpeg cannot parse in a filtergraph file', () => {
    expect(filter).not.toMatch(/^\s*#/m);
  });
});

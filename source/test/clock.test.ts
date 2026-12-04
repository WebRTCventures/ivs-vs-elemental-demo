import { describe, expect, it } from 'vitest';
import { clockMatches, formatClockText, parseClockText } from '../src/clock.js';

describe('clock text', () => {
  it('parses and formats HH:MM:SS.mmm', () => {
    expect(parseClockText('00:00:00.000')).toBe(0);
    expect(parseClockText('22:17:47.447')).toBe(((22 * 60 + 17) * 60 + 47) * 1000 + 447);
    expect(parseClockText('23:59:59.999')).toBe(86_399_999);
    expect(formatClockText(1796422667447)).toBe('22:17:47.447');
  });

  it('rejects malformed text', () => {
    for (const bad of ['24:00:00.000', '1:2:3.4', '12:60:00.000', '12:00:00', '12:00:00.0000', ' 12:00:00.000', '']) {
      expect(parseClockText(bad)).toBeNull();
    }
  });

  it('matches when the QR value is 0..tolerance ms after the text', () => {
    const qr = Date.UTC(2026, 11, 4, 22, 17, 47, 450);
    expect(clockMatches(qr, '22:17:47.450', 5)).toBe(true);
    expect(clockMatches(qr, '22:17:47.445', 5)).toBe(true);
    expect(clockMatches(qr, '22:17:47.444', 5)).toBe(false); // 6 ms
    expect(clockMatches(qr, '22:17:47.451', 5)).toBe(false); // QR earlier than the text
    expect(clockMatches(qr, 'garbage', 5)).toBe(false);
  });

  it('matches across midnight', () => {
    const qr = Date.UTC(2026, 11, 5, 0, 0, 0, 2);
    expect(clockMatches(qr, '23:59:59.999', 5)).toBe(true);
    expect(clockMatches(qr, '23:59:59.990', 5)).toBe(false);
  });
});

import fc from 'fast-check';
import { expect, test } from 'vitest';
import { parsePublicIp } from '../lib/public-ip.js';

const octet = fc.integer({ min: 0, max: 255 });
const ip = fc.tuple(octet, octet, octet, octet).map((o) => o.join('.'));

/** Strings that must be rejected: a wrong prefix, an octet over 255, a leading zero, extra text. */
const invalid = fc.oneof(
  fc.tuple(ip, fc.integer({ min: 0, max: 31 })).map(([a, n]) => `${a}/${n}`),
  ip, // no prefix at all
  fc.tuple(octet, octet, octet, fc.integer({ min: 256, max: 999 })).map((o) => `${o.join('.')}/32`),
  fc.tuple(ip, fc.integer({ min: 0, max: 3 })).map(([a, i]) => {
    const parts = a.split('.');
    parts[i] = `0${parts[i]}`; // leading zero: 010, 00
    return `${parts.join('.')}/32`;
  }),
  fc.tuple(ip, fc.constantFrom(' ', 'x', '/', '\n')).map(([a, junk]) => `${a}/32${junk}`),
  fc.tuple(ip, fc.constantFrom(' ', 'x')).map(([a, junk]) => `${junk}${a}/32`),
  fc.string().filter((s) => !/^\d+\.\d+\.\d+\.\d+\/32$/.test(s)),
);
const nonString = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.constant(undefined), fc.object());

// Feature: elemental-latency-stack, Property 1: The IP check accepts exactly IPv4 /32 CIDRs
test('Property 1: the IP check accepts exactly IPv4 /32 CIDRs', () => {
  fc.assert(fc.property(ip, (a) => {
      expect(parsePublicIp(`${a}/32`)).toBe(`${a}/32`);
    }), { numRuns: 200 });
  fc.assert(
    fc.property(fc.oneof(invalid, nonString), (v) => {
      expect(() => parsePublicIp(v)).toThrow(/myPublicIp/);
    }),
    { numRuns: 200 },
  );
});

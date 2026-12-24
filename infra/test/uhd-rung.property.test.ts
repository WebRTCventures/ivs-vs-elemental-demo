import fc from 'fast-check';
import { expect, test } from 'vitest';
import { parseUhdFlag } from '../lib/uhd-rung.js';

const ACCEPTED = new Map<unknown, boolean>([[undefined, false], [false, false], ['false', false], [true, true], ['true', true]]);

// Feature: format-ceiling-check, Property 6: The flag parser accepts exactly four values
test('Property 6: the flag parser accepts exactly four values', () => {
  for (const [value, want] of ACCEPTED) expect(parseUhdFlag(value)).toBe(want);
  const other = fc
    .oneof(
      fc.string(),
      fc.constantFrom('TRUE', 'True', 'yes', '1', '0', ' true', 'false ', ''),
      fc.integer(),
      fc.constant(null),
      fc.object(),
      fc.array(fc.boolean()),
    )
    .filter((v) => !ACCEPTED.has(v));
  fc.assert(
    fc.property(other, (v) => {
      expect(() => parseUhdFlag(v)).toThrow(/CDK context uhdRung must be true or false/);
    }),
    { numRuns: 200 },
  );
});

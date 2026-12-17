import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatHeader, formatRows, parseCsv } from '../src/csv.js';
import { RUNS, meta, sample } from './generators.js';

describe('CSV', () => {
  // Feature: latency-harness, Property 4: CSV format then parse returns the input
  it('Property 4: format then parse returns the input', () => {
    fc.assert(
      fc.property(meta, fc.array(sample, { maxLength: 50 }), (m, rows) => {
        const parsed = parseCsv(formatHeader(m) + formatRows(rows));
        expect(Object.entries(parsed.meta)).toEqual(Object.entries(m)); // same keys, order and values
        expect(parsed.rows).toEqual(rows);
      }),
      RUNS,
    );
  });
});

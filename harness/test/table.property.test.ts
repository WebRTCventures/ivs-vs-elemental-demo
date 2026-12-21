// Feature: ivs-stage-arm, Properties 8 and 9: the summary's tables by role, and three-arm output unchanged.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ARMS } from '../src/arms.js';
import type { Meta } from '../src/csv.js';
import { summarize } from '../src/stats.js';
import { REALTIME_ERROR_NOTE, formatPerRun, formatTables } from '../src/table.js';
import { RUNS, meta, offsetsArb, sampleOf } from './generators.js';
import { formatTables as formatTablesSpec4, formatPerRun as formatPerRunSpec4 } from './table-spec4.js';

const TITLES = {
  comparison: '### IVS vs Elemental, low latency',
  reference: '### Reference: Elemental default setup',
  realtime: '### IVS real-time stage (no Elemental counterpart)',
} as const;
const ROLE_ORDER = ['comparison', 'reference', 'realtime'] as const;

/** The text of one section: from its title to the next ### title or the end of the tables. */
function section(out: string, role: keyof typeof TITLES): string | null {
  const start = out.indexOf(TITLES[role]);
  if (start < 0) return null;
  const next = out.indexOf('\n### ', start + 1);
  return out.slice(start, next < 0 ? out.indexOf('\nRuns: ') : next);
}

const armSubset = fc.subarray(ARMS.map((a) => a.arm), { minLength: 1 });
const rowsFor = (arms: string[]) => fc.array(sampleOf(arms), { minLength: arms.length, maxLength: 60 });
const metas = fc.array(meta, { minLength: 1, maxLength: 3 }) as fc.Arbitrary<Meta[]>;

describe('formatTables with arm D', () => {
  // Feature: ivs-stage-arm, Property 8: Every arm appears in exactly its role's table
  it('Property 8: every arm present appears once, in its role\'s section; a section exists only if one of its arms is present', () => {
    fc.assert(
      fc.property(armSubset.chain((arms) => fc.tuple(fc.constant(arms), rowsFor(arms))), metas, ([, rows], ms) => {
        const out = formatTables(summarize(rows), ms);
        const present = new Set(rows.map((r) => r.arm));
        for (const role of ROLE_ORDER) {
          const armsInRole = ARMS.filter((a) => a.role === role && present.has(a.arm));
          const text = section(out, role);
          expect(text !== null).toBe(armsInRole.length > 0);
          for (const a of ARMS) {
            const inThis = text?.split('\n').filter((l) => l.startsWith(`| ${a.label} |`)).length ?? 0;
            expect(inThis).toBe(a.role === role && present.has(a.arm) ? 1 : 0);
          }
        }
        expect(out.includes(REALTIME_ERROR_NOTE)).toBe(present.has('D'));
      }),
      RUNS,
    );
  });

  // Feature: ivs-stage-arm, Property 9: A Run without arm D summarizes exactly as before
  it('Property 9: without arm D and ivs_web_broadcast, the output is byte for byte spec 4\'s', () => {
    const noD = ARMS.filter((a) => a.arm !== 'D').map((a) => a.arm);
    const threeArmMetas = metas.map((ms) => ms.map(({ ivs_web_broadcast: _, ...m }) => m));
    fc.assert(
      fc.property(fc.array(sampleOf(noD), { minLength: 1, maxLength: 60 }), threeArmMetas, offsetsArb, (rows, ms, offsets) => {
        const summaries = summarize(rows);
        const out = formatTables(summaries, ms, offsets);
        expect(out).toBe(formatTablesSpec4(summaries, ms, offsets));
        expect(out).not.toContain(TITLES.realtime);
        expect(out).not.toContain(REALTIME_ERROR_NOTE);
        expect(out).not.toContain('ivs_web_broadcast');
        const runs = [...new Set(rows.map((r) => r.runId))].map((runId) => ({ runId, summaries: summarize(rows.filter((r) => r.runId === runId)) }));
        expect(formatPerRun(runs)).toBe(formatPerRunSpec4(runs));
      }),
      RUNS,
    );
  });
});

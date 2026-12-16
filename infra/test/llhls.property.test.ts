import fc from 'fast-check';
import { expect, test } from 'vitest';
import { hasPart, judge, nextPart, parseMediaPlaylist, type BlockingResult } from '../src/llhls.js';
import { advance, render, type PlaylistShape } from './llhls-render.js';

const shape: fc.Arbitrary<PlaylistShape> = fc
  .record({
    mediaSequence: fc.nat(1_000_000),
    segments: fc.nat(60),
    partsPerSegment: fc.integer({ min: 1, max: 8 }),
    partTarget: fc.constantFrom(0.333, 0.5, 1),
  })
  .chain((s) => fc.integer({ min: 0, max: s.partsPerSegment - 1 }).map((trailingParts) => ({ ...s, trailingParts })));

// Feature: elemental-latency-stack, Property 2: The next part is the first one the playlist doesn't list
test("Property 2: the next part is the first one the playlist doesn't list", () => {
  fc.assert(
    fc.property(shape, (s) => {
      const p = parseMediaPlaylist(render(s));
      const { msn, part } = nextPart(p);
      expect(hasPart(p, msn, part)).toBe(false);
      expect(hasPart(parseMediaPlaylist(render(advance(s))), msn, part)).toBe(true);
      // every part the playlist lists counts as present
      for (let i = 0; i < s.trailingParts; i++) expect(hasPart(p, msn, i)).toBe(true);
      if (s.segments > 0) expect(hasPart(p, msn - 1, s.partsPerSegment! - 1)).toBe(true);
    }),
    { numRuns: 200 },
  );
});

// Feature: elemental-latency-stack, Property 3: Parsing a rendered playlist returns what was rendered
test('Property 3: parsing a rendered playlist returns what was rendered', () => {
  fc.assert(
    fc.property(shape, fc.boolean(), (s, ll) => {
      const shaped = ll ? s : { ...s, partTarget: undefined, trailingParts: 0 };
      expect(parseMediaPlaylist(render(shaped))).toEqual({
        targetDuration: ll ? 1 : 6,
        partTarget: shaped.partTarget,
        canBlockReload: ll,
        mediaSequence: s.mediaSequence,
        segments: s.segments,
        trailingParts: shaped.trailingParts,
      });
    }),
    { numRuns: 200 },
  );
});

const result: fc.Arbitrary<BlockingResult> = fc.record({
  status: fc.constantFrom(200, 304, 403, 404, 504),
  partTarget: fc.option(fc.constantFrom(0.333, 0.5, 1), { nil: undefined }),
  // around the threshold too: exactly 500 x partTarget must pass
  elapsedMs: fc.oneof(fc.nat(5000), fc.constantFrom(166, 166.5, 249, 250, 499, 500)),
  xCache: fc.option(fc.constantFrom('Miss from cloudfront', 'Hit from cloudfront', 'RefreshHit from cloudfront', 'miss from CloudFront'), { nil: undefined }),
  containsPart: fc.boolean(),
});

// Feature: elemental-latency-stack, Property 4: The verdict is exactly the four conditions
test('Property 4: the verdict is exactly the four conditions', () => {
  fc.assert(
    fc.property(result, (r) => {
      const conditions = [
        r.status === 200,
        /^miss from cloudfront$/i.test(r.xCache ?? ''),
        r.partTarget !== undefined && r.elapsedMs >= 500 * r.partTarget,
        r.containsPart,
      ];
      const v = judge(r);
      expect(v.ok).toBe(conditions.every(Boolean));
      expect(v.problems.length === 0).toBe(v.ok);
      expect(v.problems).toHaveLength(conditions.filter((c) => !c).length);
    }),
    { numRuns: 200 },
  );
});

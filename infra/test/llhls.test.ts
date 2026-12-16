import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { firstVariantUri, hasPart, judge, nextPart, parseMediaPlaylist } from '../src/llhls.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', `${name}.m3u8`), 'utf8');

describe('llhls', () => {
  test('first variant of a multivariant playlist (audio renditions come first and are skipped)', () => {
    expect(firstVariantUri(fixture('ll-multivariant'))).toBe('index_1.m3u8');
    expect(firstVariantUri(fixture('std-multivariant'))).toBe('index_1.m3u8');
    expect(firstVariantUri(fixture('ll-media'))).toBeUndefined();
  });

  test('captured MediaPackage LL-HLS playlist: one 1 s part per 1 s segment, ends on a segment', () => {
    const p = parseMediaPlaylist(fixture('ll-media'));
    expect(p).toEqual({ targetDuration: 1, partTarget: 1, canBlockReload: true, mediaSequence: 3790, segments: 60, trailingParts: 0 });
    expect(nextPart(p)).toEqual({ msn: 3850, part: 0 }); // the EXT-X-PRELOAD-HINT
    expect(hasPart(p, 3849, 0)).toBe(true);
    expect(hasPart(p, 3850, 0)).toBe(false);
  });

  test('hand-written LL-HLS playlist with one part of the next segment', () => {
    const p = parseMediaPlaylist(fixture('ll-media-parts'));
    expect(p).toEqual({ targetDuration: 1, partTarget: 0.5, canBlockReload: true, mediaSequence: 1230, segments: 4, trailingParts: 1 });
    expect(nextPart(p)).toEqual({ msn: 1234, part: 1 });
    expect(hasPart(p, 1234, 0)).toBe(true);
    expect(hasPart(p, 1234, 1)).toBe(false);
  });

  test('a playlist ending exactly on a segment boundary', () => {
    const p = parseMediaPlaylist(fixture('ll-media-parts-boundary'));
    expect(p.segments).toBe(5);
    expect(p.trailingParts).toBe(0);
    expect(nextPart(p)).toEqual({ msn: 1235, part: 0 });
    // the part asked for in the previous playlist is now in a complete segment
    expect(hasPart(p, 1234, 1)).toBe(true);
  });

  test('standard HLS playlist: 6 s target, no LL-HLS', () => {
    const p = parseMediaPlaylist(fixture('std-media'));
    expect(p).toMatchObject({ targetDuration: 6, canBlockReload: false, mediaSequence: 631, segments: 10, trailingParts: 0 });
    expect(p.partTarget).toBeUndefined();
  });

  test('EXT-X-SKIP counts skipped segments', () => {
    const p = parseMediaPlaylist('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-SKIP:SKIPPED-SEGMENTS=20\n#EXTINF:1,\na.mp4\n');
    expect(nextPart(p)).toEqual({ msn: 31, part: 0 });
  });

  test('judge', () => {
    const pass = { status: 200, elapsedMs: 470, xCache: 'Miss from cloudfront', partTarget: 0.5, containsPart: true };
    expect(judge(pass)).toEqual({ ok: true, problems: [] });
    expect(judge({ ...pass, xCache: 'Hit from cloudfront' }).problems).toEqual([
      'x-cache "Hit from cloudfront": the request didn\'t go to the origin',
    ]);
    expect(judge({ ...pass, elapsedMs: 5 }).problems[0]).toMatch(/answered in 5 ms, less than half a part \(250 ms\)/);
    expect(judge({ ...pass, partTarget: undefined }).problems).toEqual(['no EXT-X-PART-INF: not an LL-HLS playlist']);
  });
});

// Pure LL-HLS playlist logic for scripts/llhls-check.sh: no I/O, no clock.
// A blocking playlist request asks for a part that doesn't exist yet (_HLS_msn + _HLS_part); the
// origin holds the response until that part is listed. See RFC 8216bis, "Blocking Playlist Reload".

export interface MediaPlaylist {
  targetDuration?: number; // EXT-X-TARGETDURATION
  partTarget?: number; // EXT-X-PART-INF:PART-TARGET (seconds); absent = not an LL-HLS playlist
  canBlockReload: boolean; // EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES
  mediaSequence: number; // EXT-X-MEDIA-SEQUENCE (0 if absent)
  segments: number; // complete segments (EXTINF + URI), including any skipped by EXT-X-SKIP
  trailingParts: number; // EXT-X-PART lines after the last complete segment
}

const attr = (line: string, name: string): string | undefined =>
  new RegExp(`(?:^|[:,])${name}=("[^"]*"|[^,]*)`).exec(line)?.[1]?.replace(/^"|"$/g, '');

const lines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** The first EXT-X-STREAM-INF URI of a multivariant playlist. */
export function firstVariantUri(text: string): string | undefined {
  const ls = lines(text);
  const i = ls.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  return i >= 0 ? ls.slice(i + 1).find((l) => !l.startsWith('#')) : undefined;
}

export function parseMediaPlaylist(text: string): MediaPlaylist {
  const p: MediaPlaylist = { canBlockReload: false, mediaSequence: 0, segments: 0, trailingParts: 0 };
  let inSegment = false; // saw EXTINF, waiting for its URI
  for (const l of lines(text)) {
    if (l.startsWith('#EXT-X-TARGETDURATION:')) p.targetDuration = Number(l.slice(22));
    else if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) p.mediaSequence = Number(l.slice(22));
    else if (l.startsWith('#EXT-X-PART-INF:')) {
      const t = Number(attr(l, 'PART-TARGET'));
      if (Number.isFinite(t) && t > 0) p.partTarget = t;
    } else if (l.startsWith('#EXT-X-SERVER-CONTROL:')) p.canBlockReload = attr(l, 'CAN-BLOCK-RELOAD') === 'YES';
    else if (l.startsWith('#EXT-X-SKIP:')) p.segments += Number(attr(l, 'SKIPPED-SEGMENTS') ?? 0);
    else if (l.startsWith('#EXT-X-PART:')) p.trailingParts += 1;
    else if (l.startsWith('#EXTINF:')) inSegment = true;
    else if (!l.startsWith('#') && inSegment) {
      p.segments += 1; // the segment's URI: its parts are now part of a complete segment
      p.trailingParts = 0;
      inSegment = false;
    }
  }
  return p;
}

/** The first part the playlist doesn't list yet: the in-progress segment's next part. */
export function nextPart(p: MediaPlaylist): { msn: number; part: number } {
  return { msn: p.mediaSequence + p.segments, part: p.trailingParts };
}

/** Whether a playlist lists that part (or a later complete segment that contains it). */
export function hasPart(p: MediaPlaylist, msn: number, part: number): boolean {
  const inProgress = p.mediaSequence + p.segments;
  return msn < inProgress || (msn === inProgress && part < p.trailingParts);
}

export interface BlockingResult {
  status: number;
  elapsedMs: number;
  xCache?: string;
  partTarget?: number;
  containsPart: boolean;
}

/** Pass = 200, CloudFront miss, held at the origin for at least half a part, and the part is now listed. */
export function judge(r: BlockingResult): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (r.status !== 200) problems.push(`status ${r.status}, expected 200`);
  if (!/^miss from cloudfront$/i.test(r.xCache ?? '')) {
    problems.push(`x-cache "${r.xCache ?? 'missing'}": the request didn't go to the origin`);
  }
  if (r.partTarget === undefined) problems.push('no EXT-X-PART-INF: not an LL-HLS playlist');
  else if (r.elapsedMs < 500 * r.partTarget) {
    problems.push(`answered in ${Math.round(r.elapsedMs)} ms, less than half a part (${500 * r.partTarget} ms): not held`);
  }
  if (!r.containsPart) problems.push("the returned playlist doesn't list the requested part");
  return { ok: problems.length === 0, problems };
}

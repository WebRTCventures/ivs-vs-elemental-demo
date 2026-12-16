// Renders LL-HLS media playlists in MediaPackage v2's shape, for the llhls tests.

export interface PlaylistShape {
  mediaSequence: number;
  segments: number; // complete segments
  trailingParts: number; // parts of the in-progress segment
  partTarget?: number; // undefined: a plain HLS playlist
  partsPerSegment?: number;
}

export function render(s: PlaylistShape): string {
  const per = s.partsPerSegment ?? 2;
  const ll = s.partTarget !== undefined;
  const out = ['#EXTM3U', `#EXT-X-VERSION:${ll ? 9 : 6}`, `#EXT-X-TARGETDURATION:${ll ? 1 : 6}`, `#EXT-X-MEDIA-SEQUENCE:${s.mediaSequence}`];
  if (ll) {
    out.push(`#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=${(s.partTarget! * 3).toFixed(3)}`);
    out.push(`#EXT-X-PART-INF:PART-TARGET=${s.partTarget}`);
  }
  out.push('#EXT-X-MAP:URI="index_1_init.mp4"');
  const part = (msn: number, i: number) =>
    `#EXT-X-PART:DURATION=${s.partTarget},URI="index_1_${msn}_${i}.mp4"${i === 0 ? ',INDEPENDENT=YES' : ''}`;
  for (let k = 0; k < s.segments; k++) {
    const msn = s.mediaSequence + k;
    if (ll && k >= s.segments - 3) for (let i = 0; i < per; i++) out.push(part(msn, i)); // parts for recent segments only
    out.push(`#EXTINF:${ll ? '1.000' : '6.000'},`, `index_1_${msn}.mp4`);
  }
  if (ll) {
    const msn = s.mediaSequence + s.segments;
    for (let i = 0; i < s.trailingParts; i++) out.push(part(msn, i));
    out.push(`#EXT-X-PRELOAD-HINT:TYPE=PART,URI="index_1_${msn}_${s.trailingParts}.mp4"`);
  }
  return out.join('\n') + '\n';
}

/** The same playlist one part later (completing the segment when it is full). */
export function advance(s: PlaylistShape): PlaylistShape {
  const per = s.partsPerSegment ?? 2;
  return s.trailingParts + 1 >= per
    ? { ...s, segments: s.segments + 1, trailingParts: 0 }
    : { ...s, trailingParts: s.trailingParts + 1 };
}

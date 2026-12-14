// Checks that LL-HLS blocking playlist requests reach MediaPackage through CloudFront, and prints the
// standard endpoint's target duration. Usage: scripts/llhls-check.sh   (the channel must be running)
// Region: us-east-1, or LATENCY_DEMO_REGION if set. Needs cloudformation:DescribeStacks.
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { firstVariantUri, hasPart, judge, nextPart, parseMediaPlaylist, type MediaPlaylist } from './llhls.js';

const STACK = 'latency-demo-elemental';
const region = process.env.LATENCY_DEMO_REGION ?? 'us-east-1';

function fail(message: string): never {
  console.error(`llhls-check.sh: ${message}`);
  process.exit(1);
}

/** The stack's outputs, from the AWS CLI run with an argument array (no shell). */
function stackOutputs(): Record<string, string> {
  const r = spawnSync(
    'aws',
    ['cloudformation', 'describe-stacks', '--stack-name', STACK, '--query', 'Stacks[0].Outputs', '--output', 'json', '--region', region],
    { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' } },
  );
  if (r.error) fail(`can't run the aws CLI (${r.error.message}); enter the dev shell first`);
  if (r.status !== 0) fail(`stack ${STACK} not found in ${region}: ${r.stderr.trim()}`);
  const list: { OutputKey: string; OutputValue: string }[] = JSON.parse(r.stdout || '[]') ?? [];
  return Object.fromEntries(list.map((o) => [o.OutputKey, o.OutputValue]));
}

async function get(url: string | URL) {
  const start = performance.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(35_000) }).catch((e: Error) => fail(`GET ${url}: ${e.message}`));
  const body = await res.text();
  return { status: res.status, body, elapsedMs: performance.now() - start, xCache: res.headers.get('x-cache') ?? undefined };
}

/** The first media playlist of a multivariant playlist URL. */
async function firstMedia(multivariantUrl: string) {
  const mv = await get(multivariantUrl);
  if (mv.status !== 200) fail(`GET ${multivariantUrl}: status ${mv.status} (is the channel running? start-channel.sh)`);
  const uri = firstVariantUri(mv.body);
  if (!uri) fail(`${multivariantUrl} has no EXT-X-STREAM-INF`);
  const url = new URL(uri, multivariantUrl);
  const media = await get(url);
  if (media.status !== 200) fail(`GET ${url}: status ${media.status}`);
  return { url, playlist: parseMediaPlaylist(media.body) };
}

const outputs = stackOutputs();
const llUrl = outputs.LlPlaybackUrl ?? fail(`stack ${STACK} has no LlPlaybackUrl output`);
const stdUrl = outputs.StdPlaybackUrl ?? fail(`stack ${STACK} has no StdPlaybackUrl output`);

const ll = await firstMedia(llUrl);
const lines = [`ll   ${ll.url.href}`];
lines.push(`     part target ${ll.playlist.partTarget ?? '?'} s, can block reload: ${ll.playlist.canBlockReload ? 'yes' : 'no'}`);

/** Asks for a part that isn't listed yet: the origin must hold the request until that part exists. */
async function blockingRequest(playlist: MediaPlaylist) {
  const { msn, part } = nextPart(playlist);
  const url = new URL(ll.url);
  url.searchParams.set('_HLS_msn', String(msn));
  url.searchParams.set('_HLS_part', String(part));
  const r = await get(url);
  const returned = r.status === 200 ? parseMediaPlaylist(r.body) : undefined;
  const containsPart = returned !== undefined && hasPart(returned, msn, part);
  lines.push(
    `     blocking request _HLS_msn=${msn}&_HLS_part=${part}: ${r.status} in ${Math.round(r.elapsedMs)} ms, ` +
      `x-cache ${r.xCache ?? 'missing'}, part listed: ${containsPart ? 'yes' : 'no'}`,
  );
  return { ...r, containsPart, returned };
}

// The playlist above may be up to max-age (1 s) old from CloudFront's cache, so the "next" part may
// already exist, and the first request may come back at once. Its answer is fresh and arrives just as
// a part is published, so the second request, for the part after it, must wait about a whole part.
const sync = await blockingRequest(ll.playlist);
const r = sync.returned ? await blockingRequest(sync.returned) : sync;
const containsPart = r.containsPart;

const std = await firstMedia(stdUrl);
lines.push(`std  target duration ${std.playlist.targetDuration ?? '?'} s`);

const verdict = judge({ status: r.status, elapsedMs: r.elapsedMs, xCache: r.xCache, partTarget: ll.playlist.partTarget, containsPart });
if (!ll.playlist.canBlockReload) verdict.problems.unshift('the ll playlist has no CAN-BLOCK-RELOAD=YES');
lines.push(verdict.problems.length === 0 ? 'result: blocking requests reach the origin' : 'result: FAILED');
for (const p of verdict.problems) lines.push(`  - ${p}`);
console.log(lines.join('\n'));
process.exit(verdict.problems.length === 0 ? 0 : 1);

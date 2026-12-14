// Runs scripts/llhls-check.sh against the stub `aws` and a local HTTP server that plays CloudFront:
// it serves the fixture playlists, holds the blocking request and sets x-cache.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const fixture = (name: string) => readFileSync(join(INFRA, 'test', 'fixtures', `${name}.m3u8`), 'utf8');
const LL = '/out/v1/latency-demo/latency-demo/ll';
const STD = '/out/v1/latency-demo/latency-demo/std';

/** What the fake CDN does with the blocking request (the one with _HLS_msn). */
let blocking: { holdMs: number; xCache: string; body: string; status: number };
let blockingQuery = '';
beforeEach(() => {
  blocking = { holdMs: 300, xCache: 'Miss from cloudfront', body: fixture('ll-media-boundary'), status: 200 };
  blockingQuery = '';
});

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (body: string, status = 200, xCache = 'Hit from cloudfront') =>
      res.writeHead(status, { 'content-type': 'application/vnd.apple.mpegurl', 'x-cache': xCache }).end(body);
    if (url.pathname === `${LL}/index.m3u8`) return send(fixture('ll-multivariant'));
    if (url.pathname === `${LL}/index_1.m3u8` && url.searchParams.has('_HLS_msn')) {
      blockingQuery = url.search;
      return void setTimeout(() => send(blocking.body, blocking.status, blocking.xCache), blocking.holdMs);
    }
    if (url.pathname === `${LL}/index_1.m3u8`) return send(fixture('ll-media'));
    if (url.pathname === `${STD}/index.m3u8`) return send(fixture('std-multivariant'));
    if (url.pathname === `${STD}/index_1.m3u8`) return send(fixture('std-media'));
    send('not found', 404);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** Runs the script asynchronously, so this process can keep serving its requests. */
function check(env: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(join(INFRA, 'scripts', 'llhls-check.sh'), [], {
      stdio: ['ignore', 'pipe', 'pipe'], // see STDIO in ivs-env.test.ts
      env: {
        ...process.env,
        PATH: `${join(INFRA, 'test', 'stub')}:${process.env.PATH}`,
        STUB_LL_URL: `${base}${LL}/index.m3u8`,
        STUB_STD_URL: `${base}${STD}/index.m3u8`,
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('llhls-check.sh', () => {
  test('pass: held at the origin, CloudFront miss, the part is listed', async () => {
    const r = await check();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(blockingQuery).toBe('?_HLS_msn=1234&_HLS_part=1');
    expect(r.stdout).toContain(`ll   ${base}${LL}/index_1.m3u8`);
    expect(r.stdout).toContain('part target 0.5 s, can block reload: yes');
    expect(r.stdout).toMatch(/blocking request _HLS_msn=1234&_HLS_part=1: 200 in \d+ ms, x-cache Miss from cloudfront, part listed: yes/);
    expect(r.stdout).toContain('std  target duration 6 s');
    expect(r.stdout).toMatch(/result: blocking requests reach the origin$/m);
  });

  test('a cache hit fails', async () => {
    blocking.xCache = 'Hit from cloudfront';
    const r = await check();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('x-cache "Hit from cloudfront": the request didn\'t go to the origin');
  });

  test('an answer that came back at once fails', async () => {
    blocking.holdMs = 0;
    const r = await check();
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/answered in \d+ ms, less than half a part \(250 ms\): not held/);
  });

  test('a playlist without the requested part fails', async () => {
    blocking.body = fixture('ll-media');
    const r = await check();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("the returned playlist doesn't list the requested part");
  });

  test('a non-LL-HLS playlist fails', async () => {
    const r = await check({ STUB_LL_URL: `${base}${STD}/index.m3u8` });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('the ll playlist has no CAN-BLOCK-RELOAD=YES');
    expect(r.stdout).toContain('no EXT-X-PART-INF: not an LL-HLS playlist');
  });

  test('channel not running (404): one message, exit 1', async () => {
    const r = await check({ STUB_LL_URL: `${base}/nothing/index.m3u8` });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/status 404 \(is the channel running\? start-channel\.sh\)/);
  });

  test('stack missing: one message, exit 1', async () => {
    const r = await check({ STUB_NOSTACK: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stack latency-demo-elemental not found in us-east-1/);
  });
});

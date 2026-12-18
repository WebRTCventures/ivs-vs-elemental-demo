// The loopback server: the page, the bundle and the config, nothing else.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startServer } from '../src/server.js';

let server: Awaited<ReturnType<typeof startServer>>;
const config = join(mkdtempSync(join(tmpdir(), 'harness-server-')), 'players.json');

beforeAll(async () => {
  writeFileSync(config, '{"arms":[]}');
  server = await startServer(0, config);
});
afterAll(() => server.close());

const get = (path: string, method = 'GET') => fetch(new URL(path, server.url), { method });

describe('server', () => {
  test('listens on 127.0.0.1 only', () => {
    expect(new URL(server.url).hostname).toBe('127.0.0.1');
  });

  test('serves the page, the config and the favicon placeholder', async () => {
    const page = await get('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await page.text()).toContain('<script type="module" src="/players.js">');
    const cfg = await get('/players.json');
    expect(cfg.status).toBe(200);
    expect(cfg.headers.get('content-type')).toBe('application/json');
    expect(await cfg.text()).toBe('{"arms":[]}');
    expect((await get('/favicon.ico')).status).toBe(204);
  });

  test('/players.js is JavaScript, or 404 before the first build', async () => {
    const r = await get('/players.js');
    expect([200, 404]).toContain(r.status);
    if (r.status === 200) expect(r.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  });

  test('404 for any other path and for any other method', async () => {
    expect((await get('/x')).status).toBe(404);
    expect((await get('/../package.json')).status).toBe(404);
    expect((await get('/', 'POST')).status).toBe(404);
  });

  test('a missing players.json is a 404, so the page can say so', async () => {
    const s = await startServer(0, join(tmpdir(), 'no-such-dir', 'players.json'));
    expect((await fetch(new URL('/players.json', s.url))).status).toBe(404);
    await s.close();
  });
});

// Runs scripts/ivs-health.sh against the stub `aws` in test/stub, serving GetStreamSession fixtures.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const SENTINEL = 'sk_us-east-1_SENTINELsecret123';

function health(env: Record<string, string>, args: string[] = []) {
  const r = spawnSync(join(INFRA, 'scripts', 'ivs-health.sh'), args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], // see STDIO in ivs-env.test.ts
    env: { ...process.env, PATH: `${join(INFRA, 'test', 'stub')}:${process.env.PATH}`, ...env },
  });
  expect(r.stdout + r.stderr).not.toContain(SENTINEL);
  return r;
}
const fixture = (name: string) => join(INFRA, 'test', 'fixtures', `session-${name}.json`);

describe('ivs-health.sh', () => {
  test('clean session: exit 0, no disconnects', () => {
    const r = health({ STUB_SESSION: fixture('clean') });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('video  avc1.4D4028 Main 1920x1080 @ 30 fps, target 5859 kbps');
    expect(r.stdout).toMatch(/result: no disconnects \(minimum 10 min\)$/m);
  });

  test('starvation: exit 1, names the event', () => {
    const r = health({ STUB_SESSION: fixture('starvation') });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('  - 2026-12-14T17:20:03+00:00 Starvation Start');
  });

  test('never streamed: exit 1 with a clear message', () => {
    const r = health({ STUB_NO_SESSION: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('channel latency-demo-ivs has no stream sessions yet');
  });

  test('stack missing: exit 1 with the aws error', () => {
    const r = health({ STUB_NO_RESOURCE: '1' });
    expect(r.status).toBe(1);
    // [\s\S]: the CLI's error can span lines (or follow a shell warning).
    expect(r.stderr).toMatch(/describe-stack-resource failed: [\s\S]*Resource not found/);
  });

  test('--min-minutes 0 accepts a short session; a bad value prints usage', () => {
    expect(health({ STUB_SESSION: fixture('short') }, ['--min-minutes', '0']).status).toBe(0);
    expect(health({ STUB_SESSION: fixture('short') }).status).toBe(1);
    const bad = health({ STUB_SESSION: fixture('short') }, ['--min-minutes', '-1']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('usage: ivs-health.sh');
  });
});

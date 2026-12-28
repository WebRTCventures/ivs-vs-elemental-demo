// Runs scripts/channel.sh (through start-channel.sh / stop-channel.sh) against the stub `aws`.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { CHANNEL_WITH_RUNG_PER_HOUR, UHD_EXTRA_PER_HOUR } from '../lib/uhd-rung.js';

const INFRA = join(import.meta.dirname, '..');
const STUB_DIR = join(INFRA, 'test', 'stub');
const BASH = execFileSync('/bin/sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const STDIO: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe']; // see STDIO in ivs-env.test.ts
const tmp = mkdtempSync(join(tmpdir(), 'channel-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs one of the scripts; `path` replaces PATH (the stub comes first by default). */
function run(script: string, args: string[] = [], env: Record<string, string> = {}, path = `${STUB_DIR}:${process.env.PATH}`) {
  const log = join(tmp, `calls-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync(BASH, [join(INFRA, 'scripts', script), ...args], {
    encoding: 'utf8',
    stdio: STDIO,
    env: { HOME: tmp, PATH: path, STUB_LOG: log, ...env },
  });
  let calls: string[] = [];
  try { calls = readFileSync(log, 'utf8').trim().split('\n'); } catch { /* no calls */ }
  return { ...r, calls };
}
const called = (calls: string[], op: string) => calls.some((c) => c.startsWith(op));

describe('channel scripts', () => {
  test('start from IDLE: starts, waits, says to start the source after, prints both playback URLs', () => {
    const r = run('start-channel.sh', [], { STUB_STATE: 'IDLE' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Start stream.sh live once it is RUNNING.');
    expect(r.stdout).toContain("Now start (or restart) ./source/stream.sh live: it doesn't reconnect on its own.");
    expect(r.stdout).toContain('Channel 1234567 is RUNNING.');
    expect(r.stdout).toMatch(/^LlPlaybackUrl\thttps:\/\/example\.cloudfront\.net\/.*\/ll\/index\.m3u8$/m);
    expect(r.stdout).toMatch(/^StdPlaybackUrl\thttps:\/\/example\.cloudfront\.net\/.*\/std\/index\.m3u8$/m);
    expect(called(r.calls, 'medialive start-channel --channel-id 1234567')).toBe(true);
    expect(called(r.calls, 'medialive wait channel-running --channel-id 1234567')).toBe(true);
    expect(r.calls.every((c) => c.endsWith('--region us-east-1'))).toBe(true);
  });

  test('start when already RUNNING: no start call', () => {
    const r = run('start-channel.sh', [], { STUB_STATE: 'RUNNING' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Channel 1234567 is already RUNNING.');
    expect(r.stdout).toContain('Now start (or restart) ./source/stream.sh live');
    expect(called(r.calls, 'medialive start-channel')).toBe(false);
  });

  test('stop from RUNNING: stops, waits, prints the idle cost and the destroy command', () => {
    const r = run('stop-channel.sh', [], { STUB_STATE: 'RUNNING' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Channel 1234567 is IDLE.');
    expect(r.stdout).toContain('A stopped channel still costs about $0.01/h per input and per output');
    expect(r.stdout).toContain('npx cdk destroy latency-demo-elemental');
    expect(called(r.calls, 'medialive stop-channel --channel-id 1234567')).toBe(true);
    expect(called(r.calls, 'medialive wait channel-stopped')).toBe(true);
  });

  test('stop when already IDLE: no stop call, still the cost reminder', () => {
    const r = run('stop-channel.sh', [], { STUB_STATE: 'IDLE' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Channel 1234567 is already IDLE.');
    expect(r.stdout).toContain('$0.01/h');
    expect(called(r.calls, 'medialive stop-channel')).toBe(false);
  });

  test('start with the 2160p rung: the cost warning on stderr', () => {
    const r = run('start-channel.sh', [], { STUB_STATE: 'IDLE', STUB_UHD: '1' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      'Warning: the channel has the 2160p HEVC rung (uhdRung=true): ' +
        `about $${CHANNEL_WITH_RUNG_PER_HOUR.toFixed(2)}/h for the whole channel while it runs, $${UHD_EXTRA_PER_HOUR.toFixed(2)}/h of it for the rung.`,
    );
    expect(r.stderr).toContain('Redeploy without -c uhdRung=true');
    expect(r.stdout).not.toContain('2160p');
  });

  test('start without the rung: no warning', () => {
    const r = run('start-channel.sh', [], { STUB_STATE: 'IDLE', STUB_UHD: '0' });
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('2160p');
  });

  test.each([['1', 5], ['0', 4]])('stop with STUB_UHD=%s: the idle cost counts %i outputs', (uhd, n) => {
    const r = run('stop-channel.sh', [], { STUB_STATE: 'RUNNING', STUB_UHD: uhd });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`per input and per output (${n} here)`);
    expect(r.stderr).not.toContain('Warning');
  });

  test('LATENCY_DEMO_REGION is used for every call', () => {
    const r = run('start-channel.sh', [], { STUB_STATE: 'RUNNING', LATENCY_DEMO_REGION: 'eu-west-1' });
    expect(r.calls.length).toBeGreaterThan(0);
    expect(r.calls.every((c) => c.endsWith('--region eu-west-1'))).toBe(true);
  });

  const failures: Array<[string, string, Record<string, string>, RegExp]> = [
    ['stack not deployed', 'start-channel.sh', { STUB_NO_RESOURCE: '1' }, /stack latency-demo-elemental not found in us-east-1 \(npx cdk deploy/],
    ['no credentials', 'stop-channel.sh', { STUB_NOCREDS: '1' }, /no valid AWS credentials/],
    ['waiter times out', 'start-channel.sh', { STUB_STATE: 'IDLE', STUB_WAIT_FAIL: '1' }, /did not reach RUNNING in time \(now IDLE\)/],
  ];
  for (const [name, script, env, message] of failures) {
    test(`${name}: one message, exit 1`, () => {
      const r = run(script, [], env);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(message);
    });
  }

  test('aws CLI missing: names the CLI and the dev shell', () => {
    const r = run('channel.sh', ['start'], {}, '/nonexistent');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('aws CLI not found; enter the dev shell first');
  });

  test('bad argument: usage, exit 2, no AWS call', () => {
    const r = run('channel.sh', ['restart']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: channel.sh start|stop');
    expect(r.calls).toEqual([]);
  });
});

// Runs `npm run config` (tsx src/config-cli.ts) against the stub `aws` in a temporary directory.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';

const HARNESS = join(import.meta.dirname, '..');
const TSX = join(HARNESS, 'node_modules', 'tsx', 'dist', 'cli.mjs'); // run by this node, so PATH can be emptied
const CLI = join(HARNESS, 'src', 'config-cli.ts');

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'harness-config-'));
});

function config(env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [TSX, CLI], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], // stdin from /dev/null (spec 2: NixOS bash resets PATH otherwise)
    env: {
      ...process.env,
      PATH: `${join(HARNESS, 'test', 'stub')}:${process.env.PATH}`,
      STUB_LOG: join(dir, 'aws.log'),
      LATENCY_DEMO_REGION: '',
      ...env,
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log: () => readFileSync(join(dir, 'aws.log'), 'utf8') };
}
const players = () => JSON.parse(readFileSync(join(dir, 'players.json'), 'utf8'));

describe('npm run config', () => {
  test('both stacks: arms A to D in order, with the stub URLs, the hls.js configs and the stage', () => {
    const r = config({ STUB_IVS_URL: 'https://ivs.example/a.m3u8', STUB_LL_URL: 'https://cf.example/ll.m3u8', STUB_STD_URL: 'https://cf.example/std.m3u8' });
    expect(r.status).toBe(0);
    const p = players();
    expect(p.region).toBe('us-east-1');
    expect(p.arms.map((a: { arm: string }) => a.arm)).toEqual(['A', 'B', 'C', 'D']);
    expect(p.arms.slice(0, 3).map((a: { url: string }) => a.url)).toEqual(['https://ivs.example/a.m3u8', 'https://cf.example/ll.m3u8', 'https://cf.example/std.m3u8']);
    expect(p.arms[0]).toMatchObject({ player: 'ivs', role: 'comparison' });
    expect(p.arms[0].hlsConfig).toBeUndefined();
    expect(p.arms[1]).toMatchObject({ player: 'hls', role: 'comparison', hlsConfig: { lowLatencyMode: true } });
    expect(p.arms[2]).toMatchObject({ player: 'hls', role: 'reference', hlsConfig: {} });
    expect(r.stdout).toContain('wrote players.json');
  });

  test('arm D: the stage ARN and the publisher userId, no URL and no token anywhere', () => {
    const r = config();
    expect(r.status).toBe(0);
    const d = players().arms[3];
    expect(d).toEqual({
      arm: 'D', label: 'D: IVS real-time stage', role: 'realtime', player: 'stage',
      stageArn: 'arn:aws:ivs:us-east-1:123456789012:stage/AbCdEf123456',
      // The ingest configuration's UserId in infra/lib/ivs-stack.ts; infra/test/ivs-stack.test.ts checks it there.
      publisherUserId: 'latency-demo-source',
    });
    expect(readFileSync(join(dir, 'players.json'), 'utf8')).not.toMatch(/token/i);
    expect(r.stdout).toContain('D: IVS real-time stage: arn:aws:ivs:us-east-1:123456789012:stage/AbCdEf123456');
  });

  test('an IVS stack from before path D: arms A to C, and a missing line for D', () => {
    const r = config({ STUB_NOSTAGE: '1' });
    expect(r.status).toBe(0);
    expect(players().arms.map((a: { arm: string }) => a.arm)).toEqual(['A', 'B', 'C']);
    expect(r.stdout).toContain('missing: D (stack latency-demo-ivs has no StageArn output)');
  });

  test('IVS stack missing: arms B and C, and a missing line for A', () => {
    const r = config({ STUB_NOSTACK_IVS: '1' });
    expect(r.status).toBe(0);
    expect(players().arms.map((a: { arm: string }) => a.arm)).toEqual(['B', 'C']);
    expect(r.stdout).toContain('missing: A (stack latency-demo-ivs not deployed)');
    expect(r.stdout).toContain('missing: D (stack latency-demo-ivs not deployed)');
  });

  test('both stacks missing: exit 1, the existing players.json unchanged', () => {
    writeFileSync(join(dir, 'players.json'), 'previous');
    const r = config({ STUB_NOSTACK_IVS: '1', STUB_NOSTACK_ELEMENTAL: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no arms found');
    expect(readFileSync(join(dir, 'players.json'), 'utf8')).toBe('previous');
  });

  test('no credentials: exit 1 with the CLI\'s message, players.json unchanged', () => {
    writeFileSync(join(dir, 'players.json'), 'previous');
    const r = config({ STUB_NOCREDS: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Unable to locate credentials');
    expect(readFileSync(join(dir, 'players.json'), 'utf8')).toBe('previous');
  });

  test('no aws CLI on PATH: exit 1 naming the dev shell', () => {
    const r = config({ PATH: '/nonexistent' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("can't run the aws CLI");
  });

  test('LATENCY_DEMO_REGION is passed to every call, and AWS_PAGER is empty', () => {
    const r = config({ LATENCY_DEMO_REGION: 'eu-west-1' });
    expect(r.status).toBe(0);
    const calls = r.log().trim().split('\n');
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c).toContain('--region eu-west-1');
      expect(c).toContain('AWS_PAGER=[]');
    }
    expect(players().region).toBe('eu-west-1');
  });
});

// Runs scripts/stage-env.sh in Bash (and zsh, if installed) against the stub `aws` in test/stub. No
// network, no credentials.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const STUB_DIR = join(INFRA, 'test', 'stub');
const SCRIPT = join(INFRA, 'scripts', 'stage-env.sh');
const SENTINEL = 'rt_123456789012_us-east-1_GhIjKl789012_STAGESENTINEL';
const STUB_URL = 'rtmps://a1b2c3d4e5f6.global-contribute.live-video.net:443/app'; // the stub's endpoint, without its slash
const which = (sh: string) => execFileSync('/bin/sh', ['-c', `command -v ${sh} || true`], { encoding: 'utf8' }).trim();
const SHELLS = { bash: which('bash'), zsh: which('zsh') };
// stdin from /dev/null: see ivs-env.test.ts (a socket on stdin makes nixpkgs' bash source /etc/bashrc).
const STDIO: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe'];
const tmp = mkdtempSync(join(tmpdir(), 'stage-env-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Run { status: number | null; stdout: string; stderr: string; report: Record<string, string>; calls: string[] }

/** Sources the script after `prelude`, then prints a report, as in ivs-env.test.ts. */
function source(shell: string, prelude: string, env: Record<string, string> = {}, path = `${STUB_DIR}:${process.env.PATH}`): Run {
  const log = join(tmp, `calls-${Math.random().toString(36).slice(2)}.log`);
  const body = `${prelude}
. "${SCRIPT}" && rc=0 || rc=$?
echo "@rc=$rc"
echo "@url=\${IVS_STAGE_INGEST_URL-unset}"
if [ "\${IVS_STAGE_STREAM_KEY-unset}" = "$EXPECT_KEY" ]; then echo "@key=expected"; else echo "@key=other:\${#IVS_STAGE_STREAM_KEY}"; fi
echo "@leftovers=$(typeset -f | grep -c latency_demo)$(set | grep -c '^__latency_demo')"
echo "@alive=yes"`;
  const r = spawnSync(shell, ['-c', body], {
    encoding: 'utf8',
    stdio: STDIO,
    env: { HOME: tmp, PATH: path, STUB_LOG: log, EXPECT_KEY: SENTINEL, ...env },
  });
  const report: Record<string, string> = {};
  for (const m of r.stdout.matchAll(/^@(\w+)=(.*)$/gm)) report[m[1]] = m[2];
  let calls: string[] = [];
  try { calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean); } catch { /* no calls */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, report, calls };
}

function expectNoKey(r: Run) {
  expect(r.stdout).not.toContain(SENTINEL);
  expect(r.stderr).not.toContain(SENTINEL);
}

for (const [name, shell] of Object.entries(SHELLS)) {
  describe.skipIf(!shell)(`stage-env.sh in ${name}`, () => {
    for (const prelude of ['', 'set -e']) {
      test(`exports both variables without printing the key (caller: "${prelude || 'default options'}")`, () => {
        const r = source(shell, prelude);
        expect(r.report, r.stderr).toMatchObject({ rc: '0', url: STUB_URL, key: 'expected', leftovers: '00', alive: 'yes' });
        expect(r.stdout).toContain(`Exported IVS_STAGE_INGEST_URL=${STUB_URL} and IVS_STAGE_STREAM_KEY=<redacted>`);
        expectNoKey(r);
      });
    }

    test('reads both ARNs from the stack, then GetStage and GetIngestConfiguration, all in the region', () => {
      const r = source(shell, '', { LATENCY_DEMO_REGION: 'eu-west-1' });
      const ops = r.calls.map((c) => c.split(' ').slice(0, 2).join(' '));
      expect(ops).toEqual([
        'sts get-caller-identity',
        'cloudformation describe-stacks',
        'cloudformation describe-stacks',
        'ivs-realtime get-stage',
        'ivs-realtime get-ingest-configuration',
      ]);
      expect(r.calls.every((c) => c.includes('--region eu-west-1'))).toBe(true);
      expect(r.calls[3]).toContain('--arn arn:aws:ivs:us-east-1:123456789012:stage/AbCdEf123456');
      expect(r.calls[4]).toContain('--arn arn:aws:ivs:us-east-1:123456789012:ingest-configuration/GhIjKl789012');
    });

    test('an endpoint without the trailing slash is used as is', () => {
      const r = source(shell, '', { STUB_STAGE_ENDPOINT: STUB_URL });
      expect(r.report).toMatchObject({ rc: '0', url: STUB_URL });
    });

    const failures: Array<[string, Record<string, string>, RegExp, string?]> = [
      ['no credentials', { STUB_NOCREDS: '1' }, /no valid AWS credentials/],
      ['stack not deployed', { STUB_NOSTACK: '1' }, /stack latency-demo-ivs not found in us-east-1/],
      ['stack without the stage outputs', { STUB_NOSTAGE: '1' }, /has no StageArn output \(redeploy latency-demo-ivs\)/],
      ['GetStage denied', { STUB_DENY_STAGE: '1' }, /ivs:GetStage failed for arn:aws:ivs:.*:stage\//],
      ['GetIngestConfiguration denied', { STUB_DENY_INGEST: '1' }, /ivs:GetIngestConfiguration failed .*check IAM/],
      ['endpoint is not rtmps', { STUB_STAGE_ENDPOINT: 'rtmp://insecure/app/' }, /unexpected rtmps endpoint .*rtmp:\/\/insecure\/app\//],
      ['key with tee syntax', { STUB_STAGE_KEY: 'rt_bad|[f=flv]x' }, /stage stream key has unexpected characters \(value not shown\)/, 'rt_bad|[f=flv]x'],
      ['empty key', { STUB_STAGE_KEY: '' }, /unexpected characters/],
    ];
    for (const [what, env, message, badKey] of failures) {
      test(`${what}: returns 1, exports nothing new, the caller's set -e survives`, () => {
        const r = source(shell, 'set -e\nexport IVS_STAGE_INGEST_URL=prior-url IVS_STAGE_STREAM_KEY=prior-key', env);
        expect(r.report, r.stderr).toMatchObject({ rc: '1', url: 'prior-url', key: 'other:9', leftovers: '00', alive: 'yes' });
        expect(r.stderr).toMatch(message);
        expect(r.stderr.trim().split('\n')).toHaveLength(1);
        expectNoKey(r);
        if (badKey) {
          expect(r.stdout).not.toContain(badKey);
          expect(r.stderr).not.toContain(badKey);
        }
      });
    }

    test('aws CLI missing: names the CLI and the dev shell', () => {
      const r = source(shell, '', {}, '/nonexistent');
      expect(r.report).toMatchObject({ rc: '1', url: 'unset', alive: 'yes' });
      expect(r.stderr).toMatch(/aws CLI not found on PATH; enter the dev shell/);
    });
  });
}

test('stage-env.sh executed instead of sourced: exits 2 without calling AWS', () => {
  const log = join(tmp, 'exec.log');
  const r = spawnSync(SCRIPT, [], { encoding: 'utf8', stdio: STDIO, env: { PATH: `${STUB_DIR}:${process.env.PATH}`, STUB_LOG: log } });
  expect(r.status).toBe(2);
  expect(r.stderr).toMatch(/source this file instead of running it/);
  expect(() => readFileSync(log)).toThrow();
});

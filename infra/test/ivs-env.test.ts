// Runs scripts/ivs-env.sh in Bash against the stub `aws` in test/stub. No network, no credentials.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const STUB_DIR = join(INFRA, 'test', 'stub');
const SCRIPT = join(INFRA, 'scripts', 'ivs-env.sh');
const SENTINEL = 'sk_us-east-1_SENTINELsecret123';
const STUB_URL = 'rtmps://a1b2c3d4e5f6.global-contribute.live-video.net:443/app';
// Absolute path, so a test can run with an empty PATH.
const BASH = execFileSync('/bin/sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
// stdin from /dev/null, not Node's default socket. Bash treats a socket on stdin as "started by a
// remote shell daemon", and nixpkgs' bash then sources /etc/bashrc. On NixOS that re-runs
// /etc/set-environment, which resets PATH and drops the stub (and the dev shell).
const STDIO: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe'];
const tmp = mkdtempSync(join(tmpdir(), 'ivs-env-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Run { status: number | null; stdout: string; stderr: string; report: Record<string, string>; calls: string[] }

/**
 * Sources the script after `prelude` (shell options, prior variable values), then prints a report:
 * the source status, both variables (the key only as match/no-match), the shell options before and
 * after, and any leftover helper functions or variables.
 */
function source(prelude: string, env: Record<string, string> = {}, path = `${STUB_DIR}:${process.env.PATH}`): Run {
  const log = join(tmp, `calls-${Math.random().toString(36).slice(2)}.log`);
  const body = `${prelude}
# Diagnostics, shown when a test fails: which bash ran, what PATH it saw, which aws it would use.
echo "@bash=$BASH"
echo "@aws=$(command -v aws || echo none)"
echo "@path=$PATH"
before="$- $(shopt -po pipefail || true)"
# A set -e caller that wants to handle the failure sources it like this:
. "${SCRIPT}" && rc=0 || rc=$?
after="$- $(shopt -po pipefail || true)"
echo "@rc=$rc"
echo "@url=\${IVS_INGEST_URL-unset}"
if [ "\${IVS_STREAM_KEY-unset}" = "$EXPECT_KEY" ]; then echo "@key=expected"; else echo "@key=other:\${#IVS_STREAM_KEY}"; fi
if [ "$before" = "$after" ]; then echo "@opts=same"; else echo "@opts=changed"; fi
echo "@leftovers=$(declare -F | grep -c latency_demo)$(compgen -v | grep -c latency_demo)"
echo "@alive=yes"`;
  const r = spawnSync(BASH, ['-c', body], {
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

/** Shown with a failed assertion: the shell the script ran in, and what it printed. */
function diagnose(r: Run): string {
  const { bash, aws, path } = r.report;
  return `\n  bash: ${bash}\n  aws:  ${aws}\n  PATH: ${path}\n  BASH used by tests: ${BASH}\n  stderr: ${r.stderr.trim()}\n`;
}

function expectNoKey(r: Run) {
  expect(r.stdout).not.toContain(SENTINEL);
  expect(r.stderr).not.toContain(SENTINEL);
}

describe('ivs-env.sh', () => {
  for (const prelude of ['', 'set -euo pipefail']) {
    test(`exports both variables without printing the key (caller: "${prelude || 'default options'}")`, () => {
      const r = source(prelude);
      expect(r.report, diagnose(r)).toMatchObject({ rc: '0', url: STUB_URL, key: 'expected', opts: 'same', leftovers: '00', alive: 'yes' });
      expect(r.stdout).toContain(`Exported IVS_INGEST_URL=${STUB_URL} and IVS_STREAM_KEY=<redacted>`);
      expectNoKey(r);
    });
  }

  test('uses us-east-1 by default and LATENCY_DEMO_REGION when set', () => {
    expect(source('').calls.every((c) => c.includes('--region us-east-1'))).toBe(true);
    const r = source('', { LATENCY_DEMO_REGION: 'eu-west-1' });
    expect(r.calls.length).toBeGreaterThan(0);
    expect(r.calls.every((c) => c.includes('--region eu-west-1'))).toBe(true);
  });

  const failures: Array<[string, Record<string, string>, RegExp, string?]> = [
    ['no credentials', { STUB_NOCREDS: '1' }, /no valid AWS credentials/],
    ['stack not deployed', { STUB_NOSTACK: '1' }, /stack latency-demo-ivs not found in us-east-1/],
    ['no StreamKey resource', { STUB_NO_RESOURCE: '1' }, /no StreamKey resource/],
    ['GetStreamKey denied', { STUB_DENY_KEY: '1' }, /GetStreamKey failed .*check IAM/],
    ['IngestUrl is not rtmps', { STUB_URL: 'rtmp://insecure:1935/app' }, /unexpected IngestUrl/],
    ['key with tee syntax', { STUB_KEY: 'sk_bad|key' }, /unexpected characters \(value not shown\)/, 'sk_bad|key'],
    ['empty key', { STUB_KEY: '' }, /unexpected characters/],
  ];
  for (const [name, env, message, badKey] of failures) {
    for (const prelude of ['', 'set -e']) {
      test(`${name}: returns 1, keeps prior values (caller: "${prelude || 'default options'}")`, () => {
        const r = source(`${prelude}\nexport IVS_INGEST_URL=prior-url IVS_STREAM_KEY=prior-key`, env);
        expect(r.report, diagnose(r)).toMatchObject({ rc: '1', url: 'prior-url', key: 'other:9', opts: 'same', leftovers: '00', alive: 'yes' });
        expect(r.stderr).toMatch(message);
        expectNoKey(r);
        if (badKey) {
          expect(r.stdout).not.toContain(badKey);
          expect(r.stderr).not.toContain(badKey);
        }
      });
    }
  }

  test('aws CLI missing: names the CLI and the dev shell', () => {
    const r = source('export IVS_STREAM_KEY=prior-key', {}, '/nonexistent');
    expect(r.report, diagnose(r)).toMatchObject({ rc: '1', url: 'unset', key: 'other:9', opts: 'same', alive: 'yes' });
    expect(r.stderr).toMatch(/aws CLI not found on PATH; enter the dev shell/);
  });

  test('executed instead of sourced: exits 2 without calling AWS', () => {
    const log = join(tmp, 'exec.log');
    const r = spawnSync(SCRIPT, [], { encoding: 'utf8', stdio: STDIO, env: { PATH: `${STUB_DIR}:${process.env.PATH}`, STUB_LOG: log } });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/source this file instead of running it/);
    expect(() => readFileSync(log)).toThrow();
  });
});

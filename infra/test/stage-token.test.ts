// Runs scripts/stage-token.sh against the stub `aws` in test/stub. No network, no credentials.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const INFRA = join(import.meta.dirname, '..');
const STUB_DIR = join(INFRA, 'test', 'stub');
const SCRIPT = join(INFRA, 'scripts', 'stage-token.sh');
const TOKEN = 'eyJhbGciOiJLTVMifQ.eyJTOKENSENTINEL.c2lnbmF0dXJl'; // the stub's default token
const STAGE = 'arn:aws:ivs:us-east-1:123456789012:stage/AbCdEf123456';
const tmp = mkdtempSync(join(tmpdir(), 'stage-token-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Run { status: number | null; stdout: string; stderr: string; calls: string[] }

function run(args: string[], env: Record<string, string> = {}, path = `${STUB_DIR}:${process.env.PATH}`): Run {
  const log = join(tmp, `calls-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync(SCRIPT, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: tmp, PATH: path, STUB_LOG: log, STUB_LOG_PAGER: '1', AWS_PAGER: 'less', ...env },
  });
  let calls: string[] = [];
  try { calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean); } catch { /* no calls */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

const tokenCall = (r: Run) => r.calls.find((c) => c.startsWith('ivs-realtime create-participant-token'));

describe('stage-token.sh', () => {
  test('prints exactly the token and a newline on stdout; the expiry goes to stderr', () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`${TOKEN}\n`);
    expect(r.stderr).toBe(`stage-token.sh: subscribe-only token for ${STAGE}, expires 2026-12-18T20:00:00+00:00\n`);
  });

  test('asks for a subscribe-only token on the stack\'s stage, 60 minutes by default', () => {
    const call = tokenCall(run([]))!;
    expect(call).toContain(`--stage-arn ${STAGE}`);
    expect(call).toContain('--capabilities SUBSCRIBE ');
    expect(call).not.toContain('PUBLISH');
    expect(call).toContain('--duration 60 ');
    expect(call).toContain('--user-id latency-demo-viewer');
  });

  test('MINUTES sets the duration', () => {
    expect(tokenCall(run(['15']))).toContain('--duration 15 ');
    expect(tokenCall(run(['720']))).toContain('--duration 720 ');
  });

  test.each([['0'], ['721'], ['1.5'], ['x'], ['-5'], ['015x']])('rejects MINUTES %s: usage, exit 2, empty stdout, no AWS call', (m) => {
    const r = run([m]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/usage: stage-token\.sh \[MINUTES\]/);
    expect(r.calls).toEqual([]);
  });

  test('rejects a second argument', () => {
    const r = run(['15', '20']);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
  });

  const failures: Array<[string, Record<string, string>, RegExp]> = [
    ['no credentials', { STUB_NOCREDS: '1' }, /no valid AWS credentials/],
    ['stack not deployed', { STUB_NOSTACK: '1' }, /stack latency-demo-ivs not found in us-east-1/],
    ['stack without StageArn', { STUB_NOSTAGE: '1' }, /has no StageArn output/],
    ['CreateParticipantToken denied', { STUB_DENY_TOKEN: '1' }, /ivs:CreateParticipantToken failed for arn:aws:ivs:.*check IAM/],
    ['a token with whitespace', { STUB_TOKEN: 'two words' }, /unexpected CreateParticipantToken response/],
    ['an empty token', { STUB_TOKEN: '' }, /unexpected CreateParticipantToken response/],
  ];
  for (const [what, env, message] of failures) {
    test(`${what}: exit 1, the cause on stderr, empty stdout`, () => {
      const r = run([], env);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(message);
    });
  }

  test('aws CLI missing: exit 1 and names the dev shell', () => {
    // A PATH with bash (for the shebang) and nothing else.
    const bin = join(tmp, 'bash-only');
    mkdirSync(bin);
    symlinkSync(execFileSync('/bin/sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim(), join(bin, 'bash'));
    const r = run([], {}, bin);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/aws CLI not found on PATH; enter the dev shell/);
  });

  test('every call uses LATENCY_DEMO_REGION (us-east-1 by default) and an empty AWS_PAGER', () => {
    const def = run([]);
    expect(def.calls.length).toBe(3);
    expect(def.calls.every((c) => c.endsWith('--region us-east-1 AWS_PAGER=[]'))).toBe(true);
    const eu = run([], { LATENCY_DEMO_REGION: 'eu-west-1' });
    expect(eu.calls.every((c) => c.endsWith('--region eu-west-1 AWS_PAGER=[]'))).toBe(true);
  });
});

// Prints the latency-demo-ivs channel's latest stream session and exits 1 on a disconnect.
// Usage: scripts/ivs-health.sh [--min-minutes N]   (default 10; 0 turns the duration check off)
// Region: us-east-1, or LATENCY_DEMO_REGION if set. Needs cloudformation:DescribeStackResource and
// ivs:GetStreamSession. No call here returns a stream key.
import { spawnSync } from 'node:child_process';
import { summarizeSession, type StreamSession } from './health.js';

const STACK = 'latency-demo-ivs';
const region = process.env.LATENCY_DEMO_REGION ?? 'us-east-1';

function usage(): never {
  console.error('usage: ivs-health.sh [--min-minutes N]   (N >= 0, default 10)');
  process.exit(2);
}

function parseArgs(argv: string[]): { minMinutes: number } {
  if (argv.length === 0) return { minMinutes: 10 };
  if (argv.length === 2 && argv[0] === '--min-minutes' && /^\d+$/.test(argv[1])) return { minMinutes: Number(argv[1]) };
  usage();
}

/** Runs the AWS CLI with an argument array (no shell). Returns stdout, or exits 1 with its error. */
function aws(args: string[], onError?: (stderr: string) => void): string {
  const r = spawnSync('aws', [...args, '--region', region], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' } });
  if (r.error) {
    console.error(`ivs-health.sh: can't run the aws CLI (${r.error.message}); enter the dev shell first`);
    process.exit(1);
  }
  if (r.status !== 0) {
    onError?.(r.stderr);
    console.error(`ivs-health.sh: aws ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim()}`);
    process.exit(1);
  }
  return r.stdout.trim();
}

const { minMinutes } = parseArgs(process.argv.slice(2));

const channelArn = aws(['cloudformation', 'describe-stack-resource', '--stack-name', STACK,
  '--logical-resource-id', 'Channel', '--query', 'StackResourceDetail.PhysicalResourceId', '--output', 'text']);

const neverStreamed = () => {
  console.error('ivs-health.sh: channel latency-demo-ivs has no stream sessions yet');
  process.exit(1);
};
const body = aws(['ivs', 'get-stream-session', '--channel-arn', channelArn, '--output', 'json'], (stderr) => {
  if (stderr.includes('ResourceNotFoundException')) neverStreamed();
});
const session: StreamSession | undefined = body ? JSON.parse(body).streamSession : undefined;
if (!session) neverStreamed();

const report = summarizeSession(session!, { minMinutes, now: Date.now() });
console.log(report.lines.join('\n'));
process.exit(report.ok ? 0 : 1);

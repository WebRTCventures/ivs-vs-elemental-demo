// Writes players.json from the deployed stacks' outputs. Usage: npm run config
// Region: us-east-1, or LATENCY_DEMO_REGION if set. Needs cloudformation:DescribeStacks.
import { spawnSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { ARMS, PUBLISHER_USER_ID, type ArmDef, type ConfiguredArm, type PlayersConfig } from './arms.js';

const region = process.env.LATENCY_DEMO_REGION || 'us-east-1'; // empty means unset, as in the bash scripts
const OUT = 'players.json'; // relative to the working directory: npm runs scripts from harness/

function fail(message: string): never {
  console.error(`config: ${message}`);
  process.exit(1);
}

/** A stack's outputs, or null if the stack doesn't exist. Any other CLI failure ends the script. */
function stackOutputs(stack: ArmDef['stack']): Record<string, string> | null {
  const r = spawnSync(
    'aws',
    ['cloudformation', 'describe-stacks', '--stack-name', stack, '--query', 'Stacks[0].Outputs', '--output', 'json', '--region', region],
    { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (r.error) fail(`can't run the aws CLI (${r.error.message}); enter the dev shell first`);
  if (r.status !== 0) {
    if (r.stderr.includes('does not exist')) return null;
    fail(r.stderr.trim().split('\n')[0] || `aws exited with status ${r.status}`); // credentials, network, permissions
  }
  const list: { OutputKey: string; OutputValue: string }[] = JSON.parse(r.stdout || 'null') ?? [];
  return Object.fromEntries(list.map((o) => [o.OutputKey, o.OutputValue]));
}

const outputs = new Map<string, Record<string, string> | null>();
for (const stack of new Set(ARMS.map((a) => a.stack))) outputs.set(stack, stackOutputs(stack));

const arms: ConfiguredArm[] = [];
const missing: string[] = [];
for (const { stack, output, ...arm } of ARMS) {
  const out = outputs.get(stack);
  const value = out?.[output];
  // Stage arms get the stage and the publisher to subscribe to. The token comes later, from
  // infra/scripts/stage-token.sh at measure time, so it never lands in players.json.
  if (value) arms.push(arm.player === 'stage' ? { ...arm, stageArn: value, publisherUserId: PUBLISHER_USER_ID } : { ...arm, url: value });
  else missing.push(`missing: ${arm.arm} (${out ? `stack ${stack} has no ${output} output` : `stack ${stack} not deployed`})`);
}

for (const line of missing) console.log(line);
if (arms.length === 0) fail(`no arms found in ${region}; deploy the stacks first (players.json left unchanged)`);

const config: PlayersConfig = { generated: new Date().toISOString(), region, arms };
writeFileSync(`${OUT}.tmp`, JSON.stringify(config, null, 2) + '\n');
renameSync(`${OUT}.tmp`, OUT); // a failure never leaves half a file
for (const a of arms) console.log(`${a.label}: ${a.url ?? a.stageArn}`);
console.log(`wrote ${OUT}`);

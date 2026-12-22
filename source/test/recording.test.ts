// The exit criterion. Run with:  RECORDING=path/to/recording.mp4 npm run verify
// The 720p stage file from `stream.sh local --stage`:  STAGE_RECORDING=path/to/x-stage.mp4 npm run verify
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatSummary, verifyRecording } from '../src/verify.js';

const recording = process.env.RECORDING;

describe.skipIf(!recording)('local recording', () => {
  it('carries a correct, readable timestamp in every sampled frame', { timeout: 180_000 }, async () => {
    // npm runs scripts in source/; INIT_CWD is where the user ran npm, so relative paths work from there.
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), recording!);
    const report = await verifyRecording({ recording: path });
    console.log(`\n${path}\n${formatSummary(report)}\n`);
    expect(report.failures, formatSummary(report)).toEqual([]);
  });
});

const stageRecording = process.env.STAGE_RECORDING;

describe.skipIf(!stageRecording)('local stage recording (720p, path D)', () => {
  it('is H.264 Baseline 720p with no B-frames, and carries a correct timestamp in every sampled frame', { timeout: 180_000 }, async () => {
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), stageRecording!);
    const report = await verifyRecording({ recording: path, encode: 'stage' });
    console.log(`\n${path}\n${formatSummary(report)}\n`);
    expect(report.failures, formatSummary(report)).toEqual([]);
  });
});

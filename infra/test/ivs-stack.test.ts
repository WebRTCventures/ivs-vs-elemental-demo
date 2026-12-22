import { App, CfnOutput, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CfnChannel, CfnIngestConfiguration, CfnStage, CfnStreamKey } from 'aws-cdk-lib/aws-ivs';
import { describe, expect, test } from 'vitest';
import { IvsStack } from '../lib/ivs-stack.js';
import { DEMO_TAGS, tagDemo } from '../lib/tags.js';

/** Synthesizes the stack the same way bin/app.ts does. */
function synth(): Template {
  const app = new App();
  tagDemo(app);
  const stack = new IvsStack(app, 'latency-demo-ivs', { env: { region: 'us-east-1' } });
  return Template.fromStack(stack);
}

/** The attributes that hold a stream key: arm A's key value and the stage ingest configuration's key. */
const SECRET_ATTRS = ['StreamKey.Value', 'StageIngest.StreamKey'];

/** Every place in a template that reads one of `secrets` (GetAtt targets), as JSON paths. */
function secretRefs(node: unknown, secrets: readonly string[] = SECRET_ATTRS, path = '$'): string[] {
  if (Array.isArray(node)) return node.flatMap((v, i) => secretRefs(v, secrets, `${path}[${i}]`));
  if (typeof node === 'string') return secrets.some((t) => new RegExp(`\\b${t.replace('.', '\\.')}\\b`).test(node)) ? [path] : [];
  if (node === null || typeof node !== 'object') return [];
  const hits: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (k === 'Fn::GetAtt') {
      const target = Array.isArray(v) ? v.join('.') : String(v);
      if (secrets.includes(target)) hits.push(`${path}.Fn::GetAtt`);
    }
    hits.push(...secretRefs(v, secrets, `${path}.${k}`));
  }
  return hits;
}

describe('IvsStack', () => {
  const template = synth();
  const json = template.toJSON();

  test('one STANDARD, LOW-latency, public, RTMPS-only channel with documented defaults', () => {
    template.resourceCountIs('AWS::IVS::Channel', 1);
    template.hasResourceProperties('AWS::IVS::Channel', {
      Name: 'latency-demo-ivs',
      Type: 'STANDARD',
      LatencyMode: 'LOW',
      Authorized: false,
      InsecureIngest: false,
      RecordingConfigurationArn: Match.absent(),
      MultitrackInputConfiguration: Match.absent(),
      Preset: Match.absent(),
      ContainerFormat: Match.absent(),
    });
  });

  test('one stream key attached to the channel', () => {
    template.resourceCountIs('AWS::IVS::StreamKey', 1);
    template.hasResourceProperties('AWS::IVS::StreamKey', {
      ChannelArn: { 'Fn::GetAtt': ['Channel', 'Arn'] },
    });
  });

  test('outputs are exactly the ingest URL, the playback URL and the two stage ARNs, not exported', () => {
    expect(Object.keys(json.Outputs)).toEqual(['IngestUrl', 'PlaybackUrl', 'StageArn', 'StageIngestConfigArn']);
    for (const output of Object.values<Record<string, unknown>>(json.Outputs)) {
      expect(output.Export).toBeUndefined();
    }
    expect(json.Outputs.IngestUrl.Value).toEqual({
      'Fn::Join': ['', ['rtmps://', { 'Fn::GetAtt': ['Channel', 'IngestEndpoint'] }, ':443/app']],
    });
    expect(json.Outputs.PlaybackUrl.Value).toEqual({ 'Fn::GetAtt': ['Channel', 'PlaybackUrl'] });
    expect(json.Outputs.StageArn.Value).toEqual({ 'Fn::GetAtt': ['Stage', 'Arn'] });
    expect(json.Outputs.StageIngestConfigArn.Value).toEqual({ 'Fn::GetAtt': ['StageIngest', 'Arn'] });
  });

  test('one stage, with no recording', () => {
    template.resourceCountIs('AWS::IVS::Stage', 1);
    template.hasResourceProperties('AWS::IVS::Stage', {
      Name: 'latency-demo-stage',
      AutoParticipantRecordingConfiguration: Match.absent(),
    });
  });

  test('one RTMPS ingest configuration on the stage, publishing as latency-demo-source', () => {
    template.resourceCountIs('AWS::IVS::IngestConfiguration', 1);
    template.hasResourceProperties('AWS::IVS::IngestConfiguration', {
      Name: 'latency-demo-stage-ingest',
      StageArn: { 'Fn::GetAtt': ['Stage', 'Arn'] },
      IngestProtocol: 'RTMPS',
      InsecureIngest: false,
      // harness/src/arms.ts PUBLISHER_USER_ID; harness/test/config-script.test.ts checks the same value.
      UserId: 'latency-demo-source',
    });
  });

  test('nothing in the template reads a stream key (the channel key value or the stage key)', () => {
    expect(secretRefs(json)).toEqual([]);
  });

  test('the key check catches a leak of either key (so it is not vacuous)', () => {
    const stack = new Stack(new App(), 'Leaky');
    const channel = new CfnChannel(stack, 'Channel', {});
    const key = new CfnStreamKey(stack, 'StreamKey', { channelArn: channel.attrArn });
    const stage = new CfnStage(stack, 'Stage', {});
    const ingest = new CfnIngestConfiguration(stack, 'StageIngest', { stageArn: stage.attrArn });
    new CfnOutput(stack, 'Leak', { value: key.attrValue });
    new CfnOutput(stack, 'StageLeak', { value: ingest.attrStreamKey });
    expect(secretRefs(Template.fromStack(stack).toJSON())).toEqual([
      '$.Outputs.Leak.Value.Fn::GetAtt',
      '$.Outputs.StageLeak.Value.Fn::GetAtt',
    ]);
  });

  test('every resource carries the demo tags', () => {
    // One tag per check: CDK sorts tags by key, and arrayWith matches in order.
    for (const type of ['AWS::IVS::Channel', 'AWS::IVS::StreamKey', 'AWS::IVS::Stage', 'AWS::IVS::IngestConfiguration']) {
      for (const [Key, Value] of Object.entries(DEMO_TAGS)) {
        template.hasResourceProperties(type, { Tags: Match.arrayWith([{ Key, Value }]) });
      }
    }
  });

  test('logical IDs are the fixed ones the scripts look up', () => {
    expect(Object.keys(json.Resources).sort()).toEqual(['Channel', 'Stage', 'StageIngest', 'StreamKey']);
  });
});

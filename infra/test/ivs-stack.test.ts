import { App, CfnOutput, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CfnChannel, CfnStreamKey } from 'aws-cdk-lib/aws-ivs';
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

/** Every place in a template that reads StreamKey.Value, as JSON paths. */
function streamKeyValueRefs(node: unknown, path = '$'): string[] {
  if (Array.isArray(node)) return node.flatMap((v, i) => streamKeyValueRefs(v, `${path}[${i}]`));
  if (typeof node === 'string') return /\bStreamKey\.Value\b/.test(node) ? [path] : [];
  if (node === null || typeof node !== 'object') return [];
  const hits: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (k === 'Fn::GetAtt') {
      const target = Array.isArray(v) ? v.join('.') : String(v);
      if (target === 'StreamKey.Value') hits.push(`${path}.Fn::GetAtt`);
    }
    hits.push(...streamKeyValueRefs(v, `${path}.${k}`));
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
  });

  test('nothing in the template reads the stream key value', () => {
    expect(streamKeyValueRefs(json)).toEqual([]);
  });

  test('the key-value check catches a leak (so it is not vacuous)', () => {
    const stack = new Stack(new App(), 'Leaky');
    const channel = new CfnChannel(stack, 'Channel', {});
    const key = new CfnStreamKey(stack, 'StreamKey', { channelArn: channel.attrArn });
    new CfnOutput(stack, 'Leak', { value: key.attrValue });
    expect(streamKeyValueRefs(Template.fromStack(stack).toJSON())).toEqual([
      '$.Outputs.Leak.Value.Fn::GetAtt',
    ]);
  });

  test('both resources carry the demo tags', () => {
    // One tag per check: CDK sorts tags by key, and arrayWith matches in order.
    for (const type of ['AWS::IVS::Channel', 'AWS::IVS::StreamKey']) {
      for (const [Key, Value] of Object.entries(DEMO_TAGS)) {
        template.hasResourceProperties(type, { Tags: Match.arrayWith([{ Key, Value }]) });
      }
    }
  });

  test('logical IDs are the fixed ones the scripts look up', () => {
    expect(Object.keys(json.Resources).sort()).toEqual(['Channel', 'Stage', 'StageIngest', 'StreamKey']);
  });
});

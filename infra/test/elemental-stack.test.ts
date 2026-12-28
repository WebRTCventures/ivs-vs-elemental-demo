import { App, Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import * as iam from 'aws-cdk-lib/aws-iam';
import { describe, expect, test } from 'vitest';
import { ElementalStack } from '../lib/elemental-stack.js';
import { IvsStack } from '../lib/ivs-stack.js';
import { DEMO_TAGS, tagDemo } from '../lib/tags.js';

const IP = '203.0.113.10/32';


/** Builds the stack the same way bin/app.ts does, with myPublicIp in context (null: no context). */
function build(ip: string | null = IP): ElementalStack {
  const app = new App({ context: ip === null ? {} : { myPublicIp: ip } });
  tagDemo(app);
  return new ElementalStack(app, 'latency-demo-elemental', { env: { region: 'us-east-1' } });
}

type Json = Record<string, any>;
const resourcesOf = (json: Json, type: string): [string, Json][] =>
  Object.entries<Json>(json.Resources).filter(([, r]) => r.Type === type);

/** Every IAM-style policy statement in a template: inline role policies, managed/inline policies, resource policies. */
function statements(json: Json): Json[] {
  const out: Json[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'PolicyDocument' || k === 'Policy' || k === 'AssumeRolePolicyDocument') && v && typeof v === 'object' && 'Statement' in v) {
        out.push(...([] as Json[]).concat((v as Json).Statement));
      } else walk(v);
    }
  };
  walk(json.Resources);
  return out;
}
const wildcardStatements = (json: Json) =>
  statements(json).filter((s) => ([] as unknown[]).concat(s.Resource ?? []).includes('*'));

describe('ElementalStack', () => {
  const stack = build();
  const template = Template.fromStack(stack);
  const json = template.toJSON() as Json;

  test('synthesizes without errors when myPublicIp is set', () => {
    Annotations.fromStack(stack).hasNoError('*', Match.anyValue());
  });

  test('MediaLive channel: single pipeline, AVC/HD/<10 Mbps input, the role, one input', () => {
    template.resourceCountIs('AWS::MediaLive::Channel', 1);
    template.hasResourceProperties('AWS::MediaLive::Channel', {
      Name: 'latency-demo-elemental',
      ChannelClass: 'SINGLE_PIPELINE',
      InputSpecification: { Codec: 'AVC', Resolution: 'HD', MaximumBitrate: 'MAX_10_MBPS' },
      RoleArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^MediaLiveRole'), 'Arn'] },
      InputAttachments: [Match.objectLike({ InputId: { Ref: 'MediaLiveInput' } })],
      LogLevel: Match.absent(),
    });
  });

  test('RTMP push input with one destination, behind the input security group', () => {
    template.hasResourceProperties('AWS::MediaLive::Input', {
      Type: 'RTMP_PUSH',
      Name: 'latency-demo-elemental',
      Destinations: [{ StreamName: 'live/latency-demo' }],
      InputSecurityGroups: [{ Ref: 'InputSecurityGroup' }],
      RoleArn: Match.absent(),
      Vpc: Match.absent(),
    });
  });

  test('endpoints: ll is 1 s LL-HLS only, std is 6 s HLS only, both CMAF', () => {
    template.resourceCountIs('AWS::MediaPackageV2::OriginEndpoint', 2);
    template.hasResourceProperties('AWS::MediaPackageV2::OriginEndpoint', {
      OriginEndpointName: 'll',
      ContainerType: 'CMAF',
      Segment: { SegmentDurationSeconds: 1 },
      LowLatencyHlsManifests: [Match.objectLike({ ManifestName: 'index' })],
      HlsManifests: Match.absent(),
      DashManifests: Match.absent(),
      StartoverWindowSeconds: Match.absent(),
    });
    template.hasResourceProperties('AWS::MediaPackageV2::OriginEndpoint', {
      OriginEndpointName: 'std',
      ContainerType: 'CMAF',
      Segment: { SegmentDurationSeconds: 6 },
      HlsManifests: [Match.objectLike({ ManifestName: 'index' })],
      LowLatencyHlsManifests: Match.absent(),
      DashManifests: Match.absent(),
      StartoverWindowSeconds: Match.absent(),
    });
  });

  test('MediaPackage channel takes HLS input', () => {
    template.hasResourceProperties('AWS::MediaPackageV2::Channel', {
      ChannelGroupName: 'latency-demo',
      ChannelName: 'latency-demo',
      InputType: 'HLS',
    });
  });

  test('output group: 1 s segments to MediaPackage over Basic PUT; every rung a 1 s closed GOP', () => {
    const [[, channel]] = resourcesOf(json, 'AWS::MediaLive::Channel');
    const enc = channel.Properties.EncoderSettings;
    expect(enc.OutputGroups).toHaveLength(1);
    expect(enc.ThumbnailConfiguration).toEqual({ State: 'DISABLED' }); // no S3 access needed
    const hls = enc.OutputGroups[0].OutputGroupSettings.HlsGroupSettings;
    expect(hls.SegmentLength).toBe(1);
    expect(hls.MinSegmentLength).toBeGreaterThan(0);
    expect(hls.HlsCdnSettings.HlsBasicPutSettings).toMatchObject({ ConnectionRetryInterval: 1 });
    expect(hls.HlsCdnSettings.HlsBasicPutSettings.FilecacheDuration).toBeLessThanOrEqual(5);
    expect(enc.OutputGroups[0].Outputs).toHaveLength(3);
    expect(channel.Properties.Destinations[0].Settings[0].Url).toEqual({
      'Fn::Select': [0, { 'Fn::GetAtt': ['PackageChannel', 'IngestEndpointUrls'] }],
    });

    const ladder = enc.VideoDescriptions.map((v: Json) => [v.Width, v.Height, v.CodecSettings.H264Settings.Bitrate]);
    expect(ladder).toEqual([[1920, 1080, 5_000_000], [1280, 720, 3_000_000], [854, 480, 1_200_000]]);
    for (const v of enc.VideoDescriptions) {
      expect(v.CodecSettings.H264Settings).toMatchObject({
        GopSize: 1,
        GopSizeUnits: 'SECONDS',
        GopClosedCadence: 1,
        SceneChangeDetect: 'DISABLED',
        RateControlMode: 'CBR',
        QualityLevel: 'STANDARD_QUALITY',
        FramerateControl: 'SPECIFIED',
        FramerateNumerator: 30,
        FramerateDenominator: 1,
      });
    }
    expect(enc.AudioDescriptions).toHaveLength(1);
    expect(enc.AudioDescriptions[0].CodecSettings.AacSettings).toMatchObject({
      Profile: 'LC',
      CodingMode: 'CODING_MODE_2_0',
      Bitrate: 128_000,
      SampleRate: 48_000,
    });
  });

  test('input security group allows exactly myPublicIp', () => {
    template.resourceCountIs('AWS::MediaLive::InputSecurityGroup', 1);
    template.hasResourceProperties('AWS::MediaLive::InputSecurityGroup', { WhitelistRules: [{ Cidr: IP }] });
  });

  test.each([null, '203.0.113.10', '203.0.113.10/24', '256.1.1.1/32', 'x/32'])(
    'myPublicIp %s fails synthesis with a message naming it',
    (ip) => {
      Annotations.fromStack(build(ip)).hasError('*', Match.stringLikeRegexp('myPublicIp.*/32'));
    },
  );

  test('the IVS stack still synthesizes when myPublicIp is missing', () => {
    const app = new App();
    tagDemo(app);
    const ivs = new IvsStack(app, 'latency-demo-ivs', { env: { region: 'us-east-1' } });
    new ElementalStack(app, 'latency-demo-elemental', { env: { region: 'us-east-1' } });
    Annotations.fromStack(ivs).hasNoError('*', Match.anyValue());
    Template.fromStack(ivs).resourceCountIs('AWS::IVS::Channel', 1);
  });

  test('cache policy: only _HLS_msn and _HLS_part, no cookies, only the Origin header, honors origin TTLs', () => {
    template.resourceCountIs('AWS::CloudFront::CachePolicy', 1);
    const [[, policy]] = resourcesOf(json, 'AWS::CloudFront::CachePolicy');
    const cfg = policy.Properties.CachePolicyConfig;
    const params = cfg.ParametersInCacheKeyAndForwardedToOrigin;
    expect(params.QueryStringsConfig).toEqual({ QueryStringBehavior: 'whitelist', QueryStrings: ['_HLS_msn', '_HLS_part'] });
    expect(params.CookiesConfig).toEqual({ CookieBehavior: 'none' });
    expect(params.HeadersConfig).toEqual({ HeaderBehavior: 'whitelist', Headers: ['Origin'] });
    expect(cfg.MinTTL).toBe(0);
    expect(cfg.MaxTTL).toBeGreaterThanOrEqual(1_209_600);
  });

  test('distribution: one HTTPS-only origin on the egress domain with the mediapackagev2 OAC', () => {
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    template.hasResourceProperties('AWS::CloudFront::OriginAccessControl', {
      OriginAccessControlConfig: Match.objectLike({
        OriginAccessControlOriginType: 'mediapackagev2',
        SigningBehavior: 'always',
        SigningProtocol: 'sigv4',
      }),
    });
    const [[, dist]] = resourcesOf(json, 'AWS::CloudFront::Distribution');
    const cfg = dist.Properties.DistributionConfig;
    expect(cfg.Origins).toHaveLength(1);
    expect(cfg.Origins[0]).toMatchObject({
      DomainName: { 'Fn::GetAtt': ['ChannelGroup', 'EgressDomain'] },
      CustomOriginConfig: { OriginProtocolPolicy: 'https-only' },
    });
    expect(cfg.Origins[0].OriginAccessControlId['Fn::GetAtt'][0]).toMatch(/^Oac/);
    expect(cfg.Origins[0].CustomOriginConfig.OriginReadTimeout).toBeGreaterThanOrEqual(3);
    expect(cfg.DefaultCacheBehavior.AllowedMethods).toEqual(['GET', 'HEAD']);
    expect(cfg.DefaultCacheBehavior.ViewerProtocolPolicy).toBe('redirect-to-https');
    expect(cfg.DefaultCacheBehavior.OriginRequestPolicyId).toBeUndefined();
  });

  test('IAM: no Resource "*", the role can only PutObject to the MediaPackage channel', () => {
    expect(wildcardStatements(json)).toEqual([]);
    const [[, role]] = resourcesOf(json, 'AWS::IAM::Role');
    expect(role.Properties.AssumeRolePolicyDocument.Statement).toEqual([
      { Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'medialive.amazonaws.com' } },
    ]);
    expect(role.Properties.ManagedPolicyArns).toBeUndefined();
    const policies = resourcesOf(json, 'AWS::IAM::Policy');
    expect(policies).toHaveLength(1);
    expect(policies[0][1].Properties.PolicyDocument.Statement).toEqual([
      { Action: 'mediapackagev2:PutObject', Effect: 'Allow', Resource: { 'Fn::GetAtt': ['PackageChannel', 'Arn'] } },
    ]);
    // Same-account delivery needs no channel policy (and a CloudFormation-made one was rejected on the first deploy).
    template.resourceCountIs('AWS::MediaPackageV2::ChannelPolicy', 0);
  });

  test('the wildcard check catches a "*" resource (so it is not vacuous)', () => {
    const leaky = new Stack(new App(), 'Leaky');
    const role = new iam.Role(leaky, 'Role', { assumedBy: new iam.ServicePrincipal('medialive.amazonaws.com') });
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: ['*'] }));
    expect(wildcardStatements(Template.fromStack(leaky).toJSON())).toHaveLength(1);
  });

  test('each endpoint answers only this distribution, through CloudFront, with GetObject', () => {
    const [[distId]] = resourcesOf(json, 'AWS::CloudFront::Distribution');
    for (const [policyId, endpointId, name] of [['LlEndpointPolicy', 'LlEndpoint', 'll'], ['StdEndpointPolicy', 'StdEndpoint', 'std']]) {
      const p = json.Resources[policyId];
      expect(p.Type).toBe('AWS::MediaPackageV2::OriginEndpointPolicy');
      expect(p.Properties.OriginEndpointName).toBe(name);
      expect(p.DependsOn).toContain(endpointId);
      const stmts = p.Properties.Policy.Statement;
      expect(stmts).toHaveLength(1);
      expect(stmts[0]).toMatchObject({
        Effect: 'Allow',
        Principal: { Service: 'cloudfront.amazonaws.com' },
        Action: 'mediapackagev2:GetObject',
        Resource: { 'Fn::GetAtt': [endpointId, 'Arn'] },
      });
      expect(JSON.stringify(stmts[0].Condition.StringEquals['aws:SourceArn'])).toContain(distId);
    }
  });

  test('nothing starts the channel: no custom resources or Lambda functions', () => {
    const types = Object.values<Json>(json.Resources).map((r) => r.Type);
    expect(types.filter((t) => t.startsWith('Custom::') || t === 'AWS::CloudFormation::CustomResource' || t === 'AWS::Lambda::Function')).toEqual([]);
  });

  test('outputs: exactly the four, none exported', () => {
    expect(Object.keys(json.Outputs)).toEqual(['MediaLiveInputUrl', 'MediaLiveStreamName', 'LlPlaybackUrl', 'StdPlaybackUrl']);
    for (const output of Object.values<Json>(json.Outputs)) expect(output.Export).toBeUndefined();
    expect(json.Outputs.MediaLiveStreamName.Value).toBe('latency-demo');
    expect(JSON.stringify(json.Outputs.LlPlaybackUrl.Value)).toContain('/out/v1/latency-demo/latency-demo/ll/index.m3u8');
    expect(JSON.stringify(json.Outputs.StdPlaybackUrl.Value)).toContain('/out/v1/latency-demo/latency-demo/std/index.m3u8');
  });

  test('demo tags on every taggable resource, in list or map form', () => {
    const listTagged = ['AWS::MediaPackageV2::ChannelGroup', 'AWS::MediaPackageV2::Channel', 'AWS::MediaPackageV2::OriginEndpoint', 'AWS::IAM::Role', 'AWS::CloudFront::Distribution'];
    const mapTagged = ['AWS::MediaLive::InputSecurityGroup', 'AWS::MediaLive::Input', 'AWS::MediaLive::Channel'];
    for (const type of listTagged) {
      for (const [id, r] of resourcesOf(json, type)) {
        for (const [Key, Value] of Object.entries(DEMO_TAGS)) {
          expect(r.Properties.Tags, `${id} ${Key}`).toContainEqual({ Key, Value });
        }
      }
    }
    for (const type of mapTagged) {
      for (const [id, r] of resourcesOf(json, type)) expect(r.Properties.Tags, id).toMatchObject(DEMO_TAGS);
    }
  });

  test('logical IDs the scripts and tests rely on', () => {
    for (const id of ['MediaLiveChannel', 'MediaLiveInput', 'PackageChannel', 'LlEndpoint', 'StdEndpoint', 'ChannelGroup']) {
      expect(json.Resources[id], id).toBeDefined();
    }
  });
});

// --- Path E: -c uhdRung=true (format-ceiling-check) ------------------------------------------------

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UHD_RUNG, UHD_WARNING } from '../lib/uhd-rung.js';

/** Both stacks in one app, as bin/app.ts builds them, with uhdRung in context (undefined: not set). */
function buildApp(uhdRung?: unknown) {
  const app = new App({ context: { myPublicIp: IP, ...(uhdRung === undefined ? {} : { uhdRung }) } });
  tagDemo(app);
  const ivs = new IvsStack(app, 'latency-demo-ivs', { env: { region: 'us-east-1' } });
  const elemental = new ElementalStack(app, 'latency-demo-elemental', { env: { region: 'us-east-1' } });
  return { ivs, elemental };
}
const channelOf = (json: Json) => resourcesOf(json, 'AWS::MediaLive::Channel')[0][1].Properties;
const BASELINE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'elemental-template.json'), 'utf8'));

describe('ElementalStack, uhdRung', () => {
  const off = Template.fromStack(buildApp().elemental).toJSON() as Json;
  const on = buildApp('true').elemental;
  const onJson = Template.fromStack(on).toJSON() as Json;
  const onChannel = channelOf(onJson);
  const offChannel = channelOf(off);

  test('without the flag, the template is exactly the one from before path E', () => {
    expect(off).toEqual(BASELINE);
  });

  test.each([['false'], [false]])('uhdRung=%j gives the same template as no flag', (value) => {
    expect(Template.fromStack(buildApp(value).elemental).toJSON()).toEqual(off);
  });

  test.each([['true'], [true]])('uhdRung=%j adds the rung', (value) => {
    expect(channelOf(Template.fromStack(buildApp(value).elemental).toJSON() as Json)).toEqual(onChannel);
  });

  test('with the flag: UHD input specification', () => {
    expect(onChannel.InputSpecification).toEqual({ Codec: 'AVC', Resolution: 'UHD', MaximumBitrate: 'MAX_10_MBPS' });
  });

  test('with the flag: a fourth video description, 3840x2160 H.265 as the design says', () => {
    const vds = onChannel.EncoderSettings.VideoDescriptions;
    expect(vds.map((v: Json) => v.Name)).toEqual(['1080p', '720p', '480p', '2160p']);
    expect(vds[3]).toEqual({
      Name: '2160p',
      Width: 3840,
      Height: 2160,
      CodecSettings: {
        H265Settings: {
          Profile: 'MAIN', Tier: 'MAIN', Level: 'H265_LEVEL_5',
          RateControlMode: 'CBR', Bitrate: 10_000_000,
          FramerateNumerator: 30, FramerateDenominator: 1,
          GopSize: 1, GopSizeUnits: 'SECONDS', GopClosedCadence: 1, SceneChangeDetect: 'DISABLED',
          GopNumBFrames: 2, GopBReference: 'DISABLED', SubgopLength: 'FIXED',
        },
      },
    });
    expect(UHD_RUNG.name).toBe('2160p');
  });

  test('with the flag: a fourth output in the same HLS group, and the AVC ladder unchanged', () => {
    const groupsOn = onChannel.EncoderSettings.OutputGroups;
    const groupsOff = offChannel.EncoderSettings.OutputGroups;
    expect(groupsOn).toHaveLength(groupsOff.length);
    const outputs = groupsOn[0].Outputs;
    expect(outputs).toHaveLength(4);
    expect(outputs.slice(0, 3)).toEqual(groupsOff[0].Outputs);
    // The same output object as the 1080p one, with the rung's name in its three name fields.
    const first = groupsOff[0].Outputs[0];
    expect(outputs[3]).toEqual({
      ...first,
      OutputName: '2160p',
      VideoDescriptionName: '2160p',
      OutputSettings: { HlsOutputSettings: { ...first.OutputSettings.HlsOutputSettings, NameModifier: '_2160p' } },
    });
    expect(outputs[3].AudioDescriptionNames).toEqual(['aac']);
    expect(onChannel.EncoderSettings.VideoDescriptions.slice(0, 3)).toEqual(offChannel.EncoderSettings.VideoDescriptions);
    expect(onChannel.EncoderSettings.AudioDescriptions).toEqual(offChannel.EncoderSettings.AudioDescriptions);
    expect(groupsOn[0].OutputGroupSettings).toEqual(groupsOff[0].OutputGroupSettings);
  });

  test('with the flag: nothing outside the channel changes', () => {
    const without = (json: Json) => Object.fromEntries(Object.entries(json.Resources).filter(([, r]) => (r as Json).Type !== 'AWS::MediaLive::Channel'));
    expect(without(onJson)).toEqual(without(off));
    expect(onJson.Outputs).toEqual(off.Outputs);
  });

  test('the cost warning appears with the flag only', () => {
    Annotations.fromStack(on).hasWarning('*', Match.stringLikeRegexp('uhdRung=true: the 2160p HEVC rung adds about \\$7\\.44/h'));
    expect(UHD_WARNING).toContain('Redeploy without -c uhdRung=true');
    Annotations.fromStack(on).hasNoError('*', Match.anyValue());
    Annotations.fromStack(buildApp().elemental).hasNoWarning('*', Match.stringLikeRegexp('uhdRung'));
  });

  test('a value that is not true or false is an error on the Elemental stack only', () => {
    const { ivs, elemental } = buildApp('yes');
    Annotations.fromStack(elemental).hasError('*', 'CDK context uhdRung must be true or false (got "yes")');
    Annotations.fromStack(ivs).hasNoError('*', Match.anyValue());
  });
});

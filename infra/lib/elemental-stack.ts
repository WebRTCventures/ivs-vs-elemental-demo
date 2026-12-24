import { Annotations, CfnOutput, Duration, Fn, Stack, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as medialive from 'aws-cdk-lib/aws-medialive';
import * as mediapackage from 'aws-cdk-lib/aws-mediapackagev2';
import type { Construct } from 'constructs';
import { parsePublicIp, PUBLIC_IP_CONTEXT } from './public-ip.js';
import { parseUhdFlag, UHD_CONTEXT, UHD_INPUT, UHD_RUNG, UHD_WARNING } from './uhd-rung.js';

const NAME = 'latency-demo-elemental';
const GROUP = 'latency-demo'; // MediaPackage channel group and channel name
const APP = 'live';
const STREAM = 'latency-demo'; // RTMP push: rtmp://<ip>:1935/live/latency-demo

/** The ladder. Every rung: AVC Main, 30 fps, CBR, 1 s closed GOP. */
const LADDER = [
  { name: '1080p', width: 1920, height: 1080, bitrate: 5_000_000 },
  { name: '720p', width: 1280, height: 720, bitrate: 3_000_000 },
  { name: '480p', width: 854, height: 480, bitrate: 1_200_000 },
];

/** One AVC rung's video description. */
const avcDescription = (r: (typeof LADDER)[number]): medialive.CfnChannel.VideoDescriptionProperty => ({
  name: r.name,
  width: r.width,
  height: r.height,
  codecSettings: {
    h264Settings: {
      profile: 'MAIN',
      rateControlMode: 'CBR',
      qualityLevel: 'STANDARD_QUALITY', // the price tier: ENHANCED_QUALITY costs 3x per output
      bitrate: r.bitrate,
      framerateControl: 'SPECIFIED',
      framerateNumerator: 30,
      framerateDenominator: 1,
      gopSize: 1, // 1 s GOP...
      gopSizeUnits: 'SECONDS',
      gopClosedCadence: 1, // ...every one closed, so every 1 s segment starts on a keyframe
      sceneChangeDetect: 'DISABLED', // no extra keyframes on cuts
    },
  },
});

/** One HLS output: a video description plus the shared AAC encode. */
const hlsOutput = (name: string): medialive.CfnChannel.OutputProperty => ({
  outputName: name,
  videoDescriptionName: name,
  audioDescriptionNames: ['aac'], // one AAC encode, muxed into every rendition
  outputSettings: {
    hlsOutputSettings: {
      nameModifier: `_${name}`,
      hlsSettings: { standardHlsSettings: { m3U8Settings: {} } },
    },
  },
});

/** Paths B and C: MediaLive -> MediaPackage v2 (LL-HLS 1 s and HLS 6 s) -> CloudFront. */
export class ElementalStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // A missing/bad IP fails this stack's synth only, so the IVS stack still deploys without it.
    let publicIp = '192.0.2.1/32';
    try {
      publicIp = parsePublicIp(this.node.tryGetContext(PUBLIC_IP_CONTEXT));
    } catch (e) {
      Annotations.of(this).addError((e as Error).message);
    }

    // Path E: -c uhdRung=true adds a 2160p HEVC rung (and a UHD input spec). Off by default: it's
    // the most expensive thing in the demo, so synth and deploy say what it costs.
    let uhd = false;
    try {
      uhd = parseUhdFlag(this.node.tryGetContext(UHD_CONTEXT));
    } catch (e) {
      Annotations.of(this).addError((e as Error).message);
    }
    if (uhd) Annotations.of(this).addWarningV2('latency-demo:uhd-rung-cost', UHD_WARNING);

    // --- MediaPackage v2: one channel, two endpoints ------------------------------------------
    const group = new mediapackage.CfnChannelGroup(this, 'ChannelGroup', { channelGroupName: GROUP });
    const packageChannel = new mediapackage.CfnChannel(this, 'PackageChannel', {
      channelGroupName: GROUP,
      channelName: GROUP,
      inputType: 'HLS', // MediaLive's HLS output group PUTs TS segments and playlists
    });
    packageChannel.node.addDependency(group); // names, not Refs: tell CloudFormation the order

    const ll = new mediapackage.CfnOriginEndpoint(this, 'LlEndpoint', {
      channelGroupName: GROUP,
      channelName: GROUP,
      originEndpointName: 'll', // path B
      containerType: 'CMAF',
      segment: { segmentDurationSeconds: 1 }, // = MediaLive's segment length
      lowLatencyHlsManifests: [{ manifestName: 'index', manifestWindowSeconds: 60 }],
    });
    const std = new mediapackage.CfnOriginEndpoint(this, 'StdEndpoint', {
      channelGroupName: GROUP,
      channelName: GROUP,
      originEndpointName: 'std', // path C: the usual broadcast setup
      containerType: 'CMAF',
      segment: { segmentDurationSeconds: 6 }, // MediaPackage joins six 1 s input segments
      hlsManifests: [{ manifestName: 'index', manifestWindowSeconds: 60 }],
    });
    ll.node.addDependency(packageChannel);
    std.node.addDependency(packageChannel);

    // --- MediaLive: an input that only your IP can push to, and a single-pipeline channel -------
    const role = new iam.Role(this, 'MediaLiveRole', {
      assumedBy: new iam.ServicePrincipal('medialive.amazonaws.com'),
    });
    // Same account, so the role's own policy is enough: MediaPackage needs a channel policy only for
    // senders outside the account.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['mediapackagev2:PutObject'], // all MediaLive needs to deliver to MediaPackage v2
      resources: [packageChannel.attrArn],
    }));

    const isg = new medialive.CfnInputSecurityGroup(this, 'InputSecurityGroup', {
      whitelistRules: [{ cidr: publicIp }], // only your machine can push
    });
    const input = new medialive.CfnInput(this, 'MediaLiveInput', {
      name: NAME,
      type: 'RTMP_PUSH',
      inputSecurityGroups: [isg.ref],
      destinations: [{ streamName: `${APP}/${STREAM}` }], // one destination: single-pipeline
    });

    const channel = new medialive.CfnChannel(this, 'MediaLiveChannel', {
      name: NAME,
      channelClass: 'SINGLE_PIPELINE', // one encoder, no redundancy (and half the price)
      roleArn: role.roleArn,
      inputSpecification: uhd ? UHD_INPUT : { codec: 'AVC', resolution: 'HD', maximumBitrate: 'MAX_10_MBPS' },
      inputAttachments: [{
        inputId: input.ref,
        inputAttachmentName: 'rtmp',
        inputSettings: { audioSelectors: [{ name: 'audio' }] }, // the source's one stereo track
      }],
      destinations: [{
        id: 'mediapackage',
        settings: [{ url: Fn.select(0, packageChannel.attrIngestEndpointUrls) }], // no credentials
      }],
      encoderSettings: {
        timecodeConfig: { source: 'SYSTEMCLOCK' },
        // Thumbnails are on unless disabled, and would need S3 access (they're only a console preview).
        thumbnailConfiguration: { state: 'DISABLED' },
        audioDescriptions: [{
          name: 'aac',
          audioSelectorName: 'audio',
          codecSettings: {
            aacSettings: { profile: 'LC', codingMode: 'CODING_MODE_2_0', bitrate: 128_000, sampleRate: 48_000 },
          },
        }],
        videoDescriptions: [...LADDER.map(avcDescription), ...(uhd ? [UHD_RUNG] : [])],
        outputGroups: [{
          name: 'mediapackage',
          outputGroupSettings: {
            hlsGroupSettings: {
              destination: { destinationRefId: 'mediapackage' },
              hlsCdnSettings: {
                hlsBasicPutSettings: { // AWS's low-latency guidance for delivery to MediaPackage v2
                  connectionRetryInterval: 1, // = segment length
                  filecacheDuration: 1, // keep the cache small (allowed 0-600 s, default 300)
                  numRetries: 10,
                  restartDelay: 15,
                },
              },
              segmentLength: 1, // 1 s segments
              minSegmentLength: 1, // required for delivery to MediaPackage
              mode: 'LIVE',
              programDateTime: 'INCLUDE',
              programDateTimePeriod: 1,
            },
          },
          outputs: [...LADDER.map((r) => hlsOutput(r.name)), ...(uhd ? [hlsOutput(UHD_RUNG.name)] : [])],
        }],
      },
    });
    channel.node.addDependency(role); // includes the role's policy

    // --- CloudFront: the only way in to MediaPackage ------------------------------------------
    const cachePolicy = new cloudfront.CachePolicy(this, 'CachePolicy', {
      cachePolicyName: NAME,
      // LL-HLS blocking requests: each _HLS_msn/_HLS_part pair is a different playlist
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList('_HLS_msn', '_HLS_part'),
      // MediaPackage copies the viewer's Origin into access-control-allow-origin. Without Origin in the
      // key, every page gets the first viewer's copy, and segments are cached for 14 days.
      headerBehavior: cloudfront.CacheHeaderBehavior.allowList('Origin'),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      minTtl: Duration.seconds(0), // honor MediaPackage's Cache-Control (1 s for LL-HLS playlists)
      defaultTtl: Duration.seconds(1), // only if the origin sends no Cache-Control
      maxTtl: Duration.days(14), // MediaPackage gives segments 14 days
    });
    const oac = new cloudfront.MediaPackageV2OriginAccessControl(this, 'Oac');
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: new HttpOrigin(group.attrEgressDomain, {
          protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          originAccessControlId: oac.originAccessControlId, // CloudFront signs every origin request
          readTimeout: Duration.seconds(30), // blocking requests wait at the origin (>= 3x a part)
        }),
        cachePolicy,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        compress: false, // video doesn't compress; keeps Accept-Encoding out of the cache key
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });

    // Each endpoint answers only this distribution.
    for (const [id, endpoint] of [['LlEndpointPolicy', ll], ['StdEndpointPolicy', std]] as const) {
      new mediapackage.CfnOriginEndpointPolicy(this, id, {
        channelGroupName: GROUP,
        channelName: GROUP,
        originEndpointName: endpoint.originEndpointName,
        policy: {
          Version: '2012-10-17',
          Statement: [{
            Sid: 'AllowCloudFrontServicePrincipal',
            Effect: 'Allow',
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Action: 'mediapackagev2:GetObject',
            Resource: endpoint.attrArn, // the endpoint's own ARN, as CDK's MediaPackage v2 construct uses
            Condition: { StringEquals: { 'aws:SourceArn': distribution.distributionArn } },
          }],
        },
      }).node.addDependency(endpoint);
    }

    // --- Outputs ------------------------------------------------------------------------------
    const playback = (endpoint: string) =>
      `https://${distribution.distributionDomainName}/out/v1/${GROUP}/${GROUP}/${endpoint}/index.m3u8`;
    new CfnOutput(this, 'MediaLiveInputUrl', { // rtmp://<ip>:1935/live, for MEDIALIVE_INPUT_URL
      value: Fn.select(0, Fn.split(`/${STREAM}`, Fn.select(0, input.attrDestinations))),
    });
    new CfnOutput(this, 'MediaLiveStreamName', { value: STREAM }); // for MEDIALIVE_STREAM_NAME
    new CfnOutput(this, 'LlPlaybackUrl', { value: playback('ll') });
    new CfnOutput(this, 'StdPlaybackUrl', { value: playback('std') });
  }
}

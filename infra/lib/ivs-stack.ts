import { CfnOutput, Fn, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnChannel, CfnIngestConfiguration, CfnStage, CfnStreamKey } from 'aws-cdk-lib/aws-ivs';
import type { Construct } from 'constructs';

/** Path A: an IVS channel in low-latency mode, and its stream key. Path D: a real-time stage. */
export class IvsStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const channel = new CfnChannel(this, 'Channel', {
      name: 'latency-demo-ivs',
      type: 'STANDARD', // transcodes a 1080p30 input into an ABR ladder (up to 8.5 Mbps in)
      latencyMode: 'LOW', // "Ultra-low" in the console
      authorized: false, // public playback: no tokens
      insecureIngest: false, // RTMPS only
    });

    // The key's value is a secret. Nothing in this template reads it (no GetAtt Value):
    // scripts/ivs-env.sh fetches it from the IVS API when you need it.
    new CfnStreamKey(this, 'StreamKey', { channelArn: channel.attrArn });

    new CfnOutput(this, 'IngestUrl', {
      value: Fn.join('', ['rtmps://', channel.attrIngestEndpoint, ':443/app']),
    });
    new CfnOutput(this, 'PlaybackUrl', { value: channel.attrPlaybackUrl });

    // Path D: a real-time stage. FFmpeg publishes into it over RTMPS with the ingest
    // configuration's key and shows up as a participant; the harness subscribes with the Web
    // Broadcast SDK. The key, like the channel's, is never read here (no GetAtt StreamKey):
    // scripts/stage-env.sh fetches it from the IVS real-time API.
    const stage = new CfnStage(this, 'Stage', { name: 'latency-demo-stage' });
    const ingest = new CfnIngestConfiguration(this, 'StageIngest', {
      name: 'latency-demo-stage-ingest',
      stageArn: stage.attrArn, // without a stage, the key is unusable
      ingestProtocol: 'RTMPS',
      insecureIngest: false, // RTMPS only
      userId: 'latency-demo-source', // the subscriber picks the source by this
    });

    new CfnOutput(this, 'StageArn', { value: stage.attrArn });
    new CfnOutput(this, 'StageIngestConfigArn', { value: ingest.attrArn });
  }
}

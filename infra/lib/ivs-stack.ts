import { CfnOutput, Fn, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnChannel, CfnStreamKey } from 'aws-cdk-lib/aws-ivs';
import type { Construct } from 'constructs';

/** Path A: an IVS channel in low-latency mode, and its stream key. */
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
  }
}

#!/usr/bin/env bash
# Start or stop the latency-demo-elemental MediaLive channel and wait for it. The stack never starts
# it: MediaLive bills a running channel for its input and every output, so run it only while measuring.
# Usage: infra/scripts/channel.sh start|stop     Region: us-east-1, or LATENCY_DEMO_REGION.
# Needs cloudformation:DescribeStackResource, cloudformation:DescribeStacks (start),
# medialive:DescribeChannel and medialive:StartChannel / medialive:StopChannel.
set -euo pipefail
export AWS_PAGER=''
region=${LATENCY_DEMO_REGION:-us-east-1} stack=latency-demo-elemental

die() { echo "channel.sh: $*" >&2; exit 1; }
aws_() { aws "$@" --region "$region"; }

case ${1:-} in
  start) want=RUNNING verb=start-channel waiter=channel-running ;;
  stop) want=IDLE verb=stop-channel waiter=channel-stopped ;;
  *) echo "usage: channel.sh start|stop" >&2; exit 2 ;;
esac

command -v aws >/dev/null || die "aws CLI not found; enter the dev shell first"
err=$(aws_ sts get-caller-identity 2>&1 >/dev/null) || die "no valid AWS credentials: $err"
id=$(aws_ cloudformation describe-stack-resource --stack-name "$stack" --logical-resource-id MediaLiveChannel \
  --query StackResourceDetail.PhysicalResourceId --output text 2>&1) ||
  die "stack $stack not found in $region (npx cdk deploy $stack -c myPublicIp=<ip>/32): $id"
state=$(aws_ medialive describe-channel --channel-id "$id" --query State --output text)

if [[ $state == "$want" ]]; then
  echo "Channel $id is already $want."
else
  # The RTMP input only accepts connections while the channel runs, so the source comes after this.
  [[ $1 == start ]] && echo "Starting channel $id. Start stream.sh live once it is RUNNING."
  aws_ medialive "$verb" --channel-id "$id" >/dev/null
  # The CLI waiter is the time limit: 10 min to RUNNING, 5 min to IDLE.
  aws_ medialive wait "$waiter" --channel-id "$id" ||
    die "channel $id did not reach $want in time (now $(aws_ medialive describe-channel --channel-id "$id" --query State --output text))"
  echo "Channel $id is $want."
fi
[[ $1 == start ]] && echo "Now start (or restart) ./source/stream.sh live: it doesn't reconnect on its own."

# Path E's 2160p HEVC rung (cdk deploy -c uhdRung=true) is the demo's most expensive part: say so.
uhd=$(aws_ medialive describe-channel --channel-id "$id" \
  --query "length(EncoderSettings.VideoDescriptions[?Name=='2160p'])" --output text 2>/dev/null) || uhd=0
if [[ $uhd == 1 && $1 == start ]]; then
  # The figures are CHANNEL_WITH_RUNG_PER_HOUR and UHD_EXTRA_PER_HOUR in lib/uhd-rung.ts (a test checks them).
  echo "Warning: the channel has the 2160p HEVC rung (uhdRung=true): about \$8.64/h for the whole channel" \
    "while it runs, \$7.44/h of it for the rung." >&2
  echo "Redeploy without -c uhdRung=true when the format-ceiling check is done." >&2
fi

if [[ $1 == start ]]; then
  aws_ cloudformation describe-stacks --stack-name "$stack" --output text \
    --query "Stacks[0].Outputs[?starts_with(OutputKey, 'Ll') || starts_with(OutputKey, 'Std')].[OutputKey,OutputValue]"
else
  [[ $uhd == 1 ]] && n=5 || n=4
  echo "A stopped channel still costs about \$0.01/h per input and per output ($n here) until you run:"
  echo "  cd infra && npx cdk destroy $stack"
fi

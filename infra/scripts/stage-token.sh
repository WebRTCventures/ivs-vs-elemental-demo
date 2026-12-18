#!/usr/bin/env bash
# Prints a subscribe-only participant token for the latency-demo stage on stdout, and nothing else,
# so a caller can capture it:  token=$(infra/scripts/stage-token.sh [MINUTES])
# MINUTES: 1-720, default 60. The expiry and every message go to stderr. Nothing is written to disk.
#
# Region: us-east-1, or LATENCY_DEMO_REGION if set (the CDK app uses the same rule).
# Needs cloudformation:DescribeStacks and ivs:CreateParticipantToken on the stage.
set -euo pipefail

region=${LATENCY_DEMO_REGION:-us-east-1}
stack=latency-demo-ivs

usage() {
  echo "usage: stage-token.sh [MINUTES]   (1-720, default 60)" >&2
  exit 2
}

die() {
  echo "stage-token.sh: $1" >&2
  exit 1
}

(($# <= 1)) || usage
minutes=${1:-60}
[[ $minutes =~ ^[1-9][0-9]*$ ]] && ((minutes <= 720)) || usage

aws_() { AWS_PAGER= aws --region "$region" "$@"; }

command -v aws >/dev/null 2>&1 || die "aws CLI not found on PATH; enter the dev shell first"
err=$(aws_ sts get-caller-identity --output text 2>&1 >/dev/null) || die "no valid AWS credentials: $err"
stage=$(aws_ cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='StageArn'].OutputValue" --output text 2>&1) ||
  die "stack $stack not found in $region (npx cdk deploy $stack): $stage"
case $stage in
  arn:aws:ivs:*:stage/*) ;;
  '' | None) die "$stack has no StageArn output (redeploy $stack)" ;;
  *) die "unexpected StageArn output from $stack: $stage" ;;
esac

# Subscribe only: this token can't publish. The userId is visible to the stage's other participants.
# The CLI's own error goes straight to stderr; it never holds a token.
out=$(aws_ ivs-realtime create-participant-token --stage-arn "$stage" \
  --capabilities SUBSCRIBE --duration "$minutes" --user-id latency-demo-viewer \
  --query 'participantToken.[token,expirationTime]' --output text) ||
  die "ivs:CreateParticipantToken failed for $stage (see above; check IAM permissions)"
token=${out%%$'\t'*} expires=${out#*$'\t'}
[[ -n $token && $token != *[[:space:]]* && $token != None ]] || die "unexpected CreateParticipantToken response"

echo "stage-token.sh: subscribe-only token for $stage, expires $expires" >&2
printf '%s\n' "$token"

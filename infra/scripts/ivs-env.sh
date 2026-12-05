#!/usr/bin/env bash
# Source me:  . infra/scripts/ivs-env.sh
# Exports IVS_INGEST_URL and IVS_STREAM_KEY for source/stream.sh. The key is fetched from the IVS API
# at run time and never printed. Sourced code runs in your shell, so this file uses no set -e/-u,
# no arrays and no [[ ]], and works the same from bash and zsh.
#
# Region: us-east-1, or LATENCY_DEMO_REGION if set (the CDK app uses the same rule).

if [ -n "${BASH_VERSION:-}" ] && [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "ivs-env.sh: source this file instead of running it:  . $0" >&2
  exit 2
fi

__latency_demo_ivs_env() {
  local region="${LATENCY_DEMO_REGION:-us-east-1}" stack=latency-demo-ivs
  local url arn key err

  command -v aws >/dev/null 2>&1 ||
    { echo "ivs-env.sh: aws CLI not found on PATH; enter the dev shell first" >&2; return 1; }
  err=$(AWS_PAGER= aws sts get-caller-identity --region "$region" --output text 2>&1 >/dev/null) ||
    { echo "ivs-env.sh: no valid AWS credentials: $err" >&2; return 1; }
  url=$(AWS_PAGER= aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='IngestUrl'].OutputValue" --output text 2>&1) ||
    { echo "ivs-env.sh: stack $stack not found in $region (npx cdk deploy $stack): $url" >&2; return 1; }
  case $url in
    rtmps://*) ;;
    *) echo "ivs-env.sh: unexpected IngestUrl output from $stack: $url" >&2; return 1 ;;
  esac
  arn=$(AWS_PAGER= aws cloudformation describe-stack-resource --region "$region" --stack-name "$stack" \
    --logical-resource-id StreamKey --query StackResourceDetail.PhysicalResourceId --output text 2>&1) ||
    { echo "ivs-env.sh: no StreamKey resource in $stack: $arn" >&2; return 1; }
  # stderr is dropped here: the failure message names the ARN, never the key.
  key=$(AWS_PAGER= aws ivs get-stream-key --region "$region" --arn "$arn" \
    --query streamKey.value --output text 2>/dev/null) ||
    { echo "ivs-env.sh: ivs:GetStreamKey failed for $arn (check IAM permissions)" >&2; return 1; }
  # Same rule as stream.sh: the tee muxer treats | [ ] : as syntax.
  case $key in
    '' | *[!A-Za-z0-9_-]*)
      echo "ivs-env.sh: the stream key has unexpected characters (value not shown)" >&2; return 1 ;;
  esac

  export IVS_INGEST_URL="$url" IVS_STREAM_KEY="$key"
  echo "Exported IVS_INGEST_URL=$url and IVS_STREAM_KEY=<redacted>"
}

# `a && b || c` keeps a failure from tripping a `set -e` in the caller's shell.
__latency_demo_ivs_env && __latency_demo_rc=0 || __latency_demo_rc=$?
unset -f __latency_demo_ivs_env
eval "unset __latency_demo_rc; return $__latency_demo_rc"

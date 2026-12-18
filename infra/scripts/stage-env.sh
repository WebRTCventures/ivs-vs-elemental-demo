#!/usr/bin/env bash
# Source me:  . infra/scripts/stage-env.sh
# Exports IVS_STAGE_INGEST_URL and IVS_STAGE_STREAM_KEY for `source/stream.sh live --stage` (path D).
# The URL comes from the stage (GetStage), the key from its ingest configuration
# (GetIngestConfiguration), at run time. The key is never printed. Sourced code runs in your shell,
# so this file uses no set -e/-u, no arrays and no [[ ]], and works the same from bash and zsh.
#
# Region: us-east-1, or LATENCY_DEMO_REGION if set (the CDK app uses the same rule).

if [ -n "${BASH_VERSION:-}" ] && [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "stage-env.sh: source this file instead of running it:  . $0" >&2
  exit 2
fi

__latency_demo_stage_env() {
  local region="${LATENCY_DEMO_REGION:-us-east-1}" stack=latency-demo-ivs
  local stage ingest url key err

  command -v aws >/dev/null 2>&1 ||
    { echo "stage-env.sh: aws CLI not found on PATH; enter the dev shell first" >&2; return 1; }
  err=$(AWS_PAGER= aws sts get-caller-identity --region "$region" --output text 2>&1 >/dev/null) ||
    { echo "stage-env.sh: no valid AWS credentials: $err" >&2; return 1; }
  stage=$(AWS_PAGER= aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='StageArn'].OutputValue" --output text 2>&1) ||
    { echo "stage-env.sh: stack $stack not found in $region (npx cdk deploy $stack): $stage" >&2; return 1; }
  case $stage in
    arn:aws:ivs:*:stage/*) ;;
    '' | None) echo "stage-env.sh: $stack has no StageArn output (redeploy latency-demo-ivs)" >&2; return 1 ;;
    *) echo "stage-env.sh: unexpected StageArn output from $stack: $stage" >&2; return 1 ;;
  esac
  ingest=$(AWS_PAGER= aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='StageIngestConfigArn'].OutputValue" --output text 2>&1) ||
    { echo "stage-env.sh: stack $stack not found in $region (npx cdk deploy $stack): $ingest" >&2; return 1; }
  case $ingest in
    arn:aws:ivs:*:ingest-configuration/*) ;;
    '' | None) echo "stage-env.sh: $stack has no StageIngestConfigArn output (redeploy latency-demo-ivs)" >&2; return 1 ;;
    *) echo "stage-env.sh: unexpected StageIngestConfigArn output from $stack: $ingest" >&2; return 1 ;;
  esac

  url=$(AWS_PAGER= aws ivs-realtime get-stage --region "$region" --arn "$stage" \
    --query stage.endpoints.rtmps --output text 2>&1) ||
    { echo "stage-env.sh: ivs:GetStage failed for $stage (check IAM permissions): $url" >&2; return 1; }
  # The endpoint's exact form isn't shown in the docs. Spike 13.1 (task 1.2) records it, and only the
  # matching branch stays.
  case $url in
    rtmps://*) ;;
    '' | None | *[!A-Za-z0-9.-]*)
      echo "stage-env.sh: unexpected rtmps endpoint from GetStage for $stage: $url" >&2; return 1 ;;
    *) url="rtmps://$url:443/app" ;; # a bare host
  esac
  while :; do case $url in */) url=${url%/} ;; *) break ;; esac; done

  # stderr is dropped here: the failure message names the ARN, never the key.
  key=$(AWS_PAGER= aws ivs-realtime get-ingest-configuration --region "$region" --arn "$ingest" \
    --query ingestConfiguration.streamKey --output text 2>/dev/null) ||
    { echo "stage-env.sh: ivs:GetIngestConfiguration failed for $ingest (check IAM permissions)" >&2; return 1; }
  # Same rule as stream.sh: the tee muxer treats | [ ] : as syntax. Spike 13.1 checks the real key.
  case $key in
    '' | None | *[!A-Za-z0-9_-]*)
      echo "stage-env.sh: the stage stream key has unexpected characters (value not shown)" >&2; return 1 ;;
  esac

  export IVS_STAGE_INGEST_URL="$url" IVS_STAGE_STREAM_KEY="$key"
  echo "Exported IVS_STAGE_INGEST_URL=$url and IVS_STAGE_STREAM_KEY=<redacted>"
}

# `a && b || c` keeps a failure from tripping a `set -e` in the caller's shell.
__latency_demo_stage_env && __latency_demo_rc=0 || __latency_demo_rc=$?
unset -f __latency_demo_stage_env
eval "unset __latency_demo_rc; return $__latency_demo_rc"

#!/usr/bin/env bash
# Sends one LL-HLS blocking playlist request through CloudFront and checks it reached the origin
# (see src/llhls.ts). Also prints the std endpoint's target duration. The channel must be running.
# Usage: infra/scripts/llhls-check.sh
cd "$(dirname "$0")/.." && exec npx --no-install tsx src/llhls-cli.ts "$@"

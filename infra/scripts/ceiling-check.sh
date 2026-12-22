#!/usr/bin/env bash
# Path E, the format ceiling: pushes 2160p to IVS and MediaLive at once and reports what each did
# (see src/ceiling-cli.ts for the exit statuses). Needs the Elemental stack deployed with
# -c uhdRung=true, and the variables stream.sh live needs (. infra/scripts/ivs-env.sh, plus the
# MediaLive outputs). Starts an idle channel and stops it again; leaves a running one alone.
# Usage: infra/scripts/ceiling-check.sh [--ivs-only] [--keep-channel] [SECONDS]   (push 60-600 s, default 120)
cd "$(dirname "$0")/.." && exec npx --no-install tsx src/ceiling-cli.ts "$@"

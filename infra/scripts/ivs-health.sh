#!/usr/bin/env bash
# Prints the IVS channel's latest stream session and exits 1 on a disconnect (see src/health.ts).
# Usage: infra/scripts/ivs-health.sh [--min-minutes N]   (default 10; 0 turns the duration check off)
cd "$(dirname "$0")/.." && exec npx --no-install tsx src/health-cli.ts "$@"

#!/usr/bin/env bash
# Starts the MediaLive channel (paths B and C) and waits until it is RUNNING. stream.sh must already be pushing.
exec "$(dirname "$0")/channel.sh" start

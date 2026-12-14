#!/usr/bin/env bash
# Stops the MediaLive channel (paths B and C) and waits until it is IDLE. Then run cdk destroy when you're done.
exec "$(dirname "$0")/channel.sh" stop

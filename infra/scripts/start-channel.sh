#!/usr/bin/env bash
# Starts the MediaLive channel (paths B and C) and waits until it is RUNNING. Start stream.sh after it:
# the RTMP input accepts connections only while the channel runs.
exec "$(dirname "$0")/channel.sh" start

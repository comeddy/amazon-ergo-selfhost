#!/bin/bash
cd "$(dirname "$0")" || exit 1
[ -f .run/server.pid ] && kill "$(cat .run/server.pid)" 2>/dev/null && echo stopped
rm -f .run/server.pid

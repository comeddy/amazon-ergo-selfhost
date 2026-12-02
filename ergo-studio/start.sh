#!/bin/bash
# Start Ergo Studio in the background (127.0.0.1:8787). Logs: .run/server.log
cd "$(dirname "$0")" || exit 1
mkdir -p .run
if [ -f .run/server.pid ] && kill -0 "$(cat .run/server.pid)" 2>/dev/null; then
  echo "already running (pid $(cat .run/server.pid))"; exit 0
fi
if [ -z "$ERGO_GPU_HOST" ]; then
  echo "ERGO_GPU_HOST is required: ERGO_GPU_HOST=<GPU box private IP> ./start.sh" >&2; exit 1
fi
# A tunnel left over from a crashed server would hold the forwarded ports; clear it first.
pkill -f "ssh -M -S $PWD/.run/ssh.sock" 2>/dev/null
setsid nohup node server.js >> .run/server.log 2>&1 < /dev/null &
echo $! > .run/server.pid
echo "started pid $(cat .run/server.pid) — open /proxy/${PORT:-8787}/ through code-server"

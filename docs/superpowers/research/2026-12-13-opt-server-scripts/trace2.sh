#!/usr/bin/env bash
# usage: trace.sh BINARY PORT LABEL [phases]: like run.sh, but logs every SQL statement with its time
set -u; SCRIPT=${SCRIPT:-/tmp/pulse-night/server-opt/onecall.mjs}
BIN=$1; PORT=$2; LABEL=$3; shift 3
D=/tmp/pulse-night/server-opt/run/$LABEL
rm -rf "$D"; mkdir -p "$D/media" "$D/updates"
cp /tmp/pulse-night/server-opt/seeded.db "$D/pulse.db"
PULSE_DB_URL="sqlite://$D/pulse.db" PULSE_BIND=127.0.0.1:$PORT PULSE_LIVEKIT_KEY=devkey \
PULSE_LIVEKIT_SECRET=secret-secret-secret-secret-secret PULSE_LIVEKIT_API_URL=http://127.0.0.1:1 \
PULSE_MEDIA_DIR=$D/media PULSE_UPDATES_DIR=$D/updates RUST_LOG=warn,sqlx::query=debug NO_COLOR=1 \
  "$BIN" serve > "$D/server.log" 2>&1 &
PID=$!
for i in $(seq 1 100); do curl -sf http://127.0.0.1:$PORT/health >/dev/null && break; sleep 0.1; done
export PATH=$HOME/.config/nvm/versions/node/v22.22.3/bin:$PATH
node $SCRIPT http://127.0.0.1:$PORT "$@" > "$D/result.txt" 2>&1
kill -INT $PID; wait $PID 2>/dev/null; rm -f "$D"/pulse.db*

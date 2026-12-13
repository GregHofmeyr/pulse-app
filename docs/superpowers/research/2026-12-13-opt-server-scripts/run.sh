#!/usr/bin/env bash
# usage: run.sh BINARY PORT LABEL [phases...]  -- fresh copy of seeded.db, start server, run load, stop server
set -u
BIN=$1; PORT=$2; LABEL=$3; shift 3
D=/var/tmp/pulse-night-runs/$LABEL
rm -rf "$D"; mkdir -p "$D/media" "$D/updates"
cp /tmp/pulse-night/server-opt/seeded.db "$D/pulse.db"
cd "$D"
PULSE_DB_URL="sqlite://$D/pulse.db" PULSE_BIND=127.0.0.1:$PORT PULSE_LIVEKIT_KEY=devkey \
PULSE_LIVEKIT_SECRET=secret-secret-secret-secret-secret PULSE_LIVEKIT_API_URL=http://127.0.0.1:1 \
PULSE_MEDIA_DIR=/var/tmp/pulse-night-media PULSE_UPDATES_DIR=$D/updates RUST_LOG=${LOG:-warn} NO_COLOR=1 \
  ${PIN:+taskset -c $PIN} "$BIN" serve > "$D/server.log" 2>&1 &
PID=$!
echo "server pid $PID"
for i in $(seq 1 100); do curl -sf http://127.0.0.1:$PORT/health >/dev/null && break; sleep 0.1; done
export PATH=$HOME/.config/nvm/versions/node/v22.22.3/bin:$PATH
node /tmp/pulse-night/server-opt/load.mjs http://127.0.0.1:$PORT $PID "$@" > "$D/result.json" 2> "$D/load.err"
kill -INT $PID; wait $PID 2>/dev/null
rm -f "$D"/pulse.db*; mkdir -p /tmp/pulse-night/server-opt/run/$LABEL; cp "$D"/* /tmp/pulse-night/server-opt/run/$LABEL/; echo "done: $LABEL"

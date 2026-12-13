#!/usr/bin/env bash
# usage: soak.sh BINARY PORT LABEL ROUNDS [env...]: one server, ROUNDS x (100-socket herd + sends + history + builds), RSS between rounds
set -u
BIN=$1; PORT=$2; LABEL=$3; ROUNDS=$4; shift 4
D=/tmp/pulse-night/server-opt/run/$LABEL
rm -rf "$D"; mkdir -p "$D/media" "$D/updates"
cp /tmp/pulse-night/server-opt/seeded.db "$D/pulse.db"
env "$@" PULSE_DB_URL="sqlite://$D/pulse.db" PULSE_BIND=127.0.0.1:$PORT PULSE_LIVEKIT_KEY=devkey \
PULSE_LIVEKIT_SECRET=secret-secret-secret-secret-secret PULSE_LIVEKIT_API_URL=http://127.0.0.1:1 \
PULSE_MEDIA_DIR=$D/media PULSE_UPDATES_DIR=$D/updates RUST_LOG=warn \
  "$BIN" serve > "$D/server.log" 2>&1 &
PID=$!
for i in $(seq 1 100); do curl -sf http://127.0.0.1:$PORT/health >/dev/null && break; sleep 0.1; done
export PATH=$HOME/.config/nvm/versions/node/v22.22.3/bin:$PATH
rss() { awk '/VmRSS|RssAnon|RssFile/{printf "%s %s ", $1, $2}' /proc/$PID/status; echo; }
echo "start: $(rss)"
for r in $(seq 1 $ROUNDS); do
  node /tmp/pulse-night/server-opt/load.mjs http://127.0.0.1:$PORT $PID ${PHASES:-gw sends history builds} > "$D/round$r.json" 2>> "$D/load.err"
  sleep 2; echo "after round $r (sockets closed): $(rss)"
done
sleep 5; echo "idle 5s: $(rss)"
kill -INT $PID; wait $PID 2>/dev/null; rm -f "$D"/pulse.db*

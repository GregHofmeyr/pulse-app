# Gateway resume after a short drop (#575)

Status: design, for the owner to decide whether and when. Recommends approach A (resume), built only after a cheap
measurement step, with a compressed Ready (approach C) as a separate, smaller win that helps the cases resume can't.

## Why

Every gateway reconnect ends in a full `Ready`, even after a two-second Wi-Fi blip. The server rebuilds the whole
snapshot, the client replaces its whole state, and the UI then refetches what Ready wiped (the chat on screen, an open
thread, pins, polls, profile cards). Nothing is lost (#329 reloads a chat when it's next shown), but the blip is
visible and costs more than it needs to. With a session id and numbered events, the client can say "I have everything
up to event N" and the server can send only the gap.

The issue also names the deploy wave (every client reconnecting at once). **Resume can't help there.** The replay
buffer lives in the server's memory, and a deploy restarts the server. That case is served by a smaller Ready (C), not
by resume.

## How it works today

### Server

- `GET /gateway` (`server/src/gateway/socket.rs:39`): rate-limit by IP, upgrade, then `run` (`:355`).
- `authenticate` (`:89`): the **first frame must parse as `ClientFrame::Hello`**, or the socket is closed with 4001.
  Session token checked, then `client_version` against `MIN_CLIENT_VERSION = 5` (`:78`, 4005 if older).
- The connection is registered in the hub **before** Ready is built (`:377`), so no event between the snapshot and the
  stream is lost. Then `ready_for` (`:207`) builds the snapshot: about 45 fields (`protocol/src/gateway.rs:117`), a
  fixed number of queries.
- The loop (`:445`): hub queue → socket, heartbeats (server deadline `heartbeat_timeout` = 60 s of client silence,
  `config.rs:282`), rate-limited voice / listening / playing / idle frames, kicks.
- Every exit runs `disconnected` (`:126`): unregister, and if it was the user's last connection, write `last_seen_at`
  and announce them offline.
- The hub (`hub.rs`) gives each connection a bounded queue (`QUEUE = 256`, `:32`). A full queue kicks the connection
  with 4003 ("too slow; resync via Ready"). Events are delivered under one lock, in publish order (module docs, `:1`).
- **The hub keeps state per connection**, not per user, and a lot of it: what each connection was last told about each
  person's presence (`announced`, `:237`), whose profile it has (`introduced`, `:242`), what it was told each person
  listens to and plays (`Slot::announced`, `:115`), whether its Ready inbox count has been read (`Conn::inbox`), its
  idle flag, and what it is listening to and playing itself. All of it is dropped in `unregister`. This matters for
  the design: a resumed session has to keep this state, not rebuild it.
- **There is no session id and no sequence number.** A frame on the wire is `{"op":"Event","d":{...}}`.
- Known places where the server knowingly loses an event and relies on the next Ready to heal it: inbox work that
  overflows its queue ("the items are left to Ready", `hub.rs:730`; "those events are lost (a Ready has them)",
  `:702`), and `audience_for` failures ("event dropped").
- Shutdown closes every socket with 1012 (`server/src/lib.rs:229`).

### Client core (`client/src-tauri/src/gateway.rs`)

- `session()` (`:468`): connect, send Hello with `CLIENT_PROTOCOL = 5` (`:20`) and the `X-Pulse-Version` header, wait
  up to 10 s for Ready, then loop. Heartbeat every 15 s; each must be answered within max(5 s, 3 × round trip); 75 s of
  silence is dead whatever happens (`:24-37`). A window focus or network change sends a probe (answer within 3 s).
- Reconnect schedule (`backoff.rs`): after a session that was up 10 s or more, the first retry is **immediate**; after
  a 1012/1001 close it is spread over 0-3 s; then full jitter over 1, 2, 4 … 30 s.
- Unknown server frames are ignored (`:626`). Frames the app sends while offline are dropped.
- After every Ready the core re-declares what the server keeps only in memory: mute/deafen, Spotify, game, idle
  (`commands.rs:515-540`, `after_ready`).
- `forward` (`commands.rs:821`): on Ready it learns the user, checks for an update, starts clip jobs, re-checks the
  build pop-out and emits `pulse://ready`. On `Connected` it flushes the outbox (`:845`).
- The app does **not** close the gateway on quit (`lib.rs:113` `wind_down` leaves voice and stops clips only): the
  socket just goes away with the process.

### UI (`client/ui/src/lib/store.svelte.ts`, `state.ts`)

`handleReady` (`store.svelte.ts:363`) → `applyReady` (`state.ts:255`) replaces nearly everything. Besides the lists,
`readyState` (`state.ts:268`) **wipes** `profiles`, `threads`, `pins`, `clipFeeds`, `buildFeeds`, typing, and marks
every loaded chat as "reload when shown" (#329). Then the `onAppReady` hooks fire: open polls refresh
(`polls.svelte.ts:105`), inbox threads refresh (`inboxThreads.svelte.ts:113`), pins go stale (`pinSync.svelte.ts:33`),
the leaderboard reloads, and the stream store re-registers as a viewer where needed (`stream.svelte.ts:1024`).

So one reconnect = one Ready **plus** a handful of REST calls from each client: the chat on screen (50 messages), an
open thread, pins, polls, inbox threads, and any profile card opened next.

## What a full Ready costs

**Measured** on this machine (desktop CPU, temp-file SQLite, `release-test` profile), with a scratch test outside the
repo that seeds a server through the test helpers and calls `build_ready` for alex. Test users have bare profiles (no
avatars, name styles, custom emoji, sounds or games), so **real Readies are bigger**; treat these as a floor.

| Scenario | Raw JSON | gzip -6 | zstd -3 | `build_ready` median / p90 | JSON parse |
|---|---|---|---|---|---|
| small: 12 people, 2 servers, 11 DMs + 4 groups | **23.3 KB** | 2.8 KB | 2.8 KB | 11.2 / 13.9 ms | 0.2 ms |
| medium: 25 people, 3 servers, 24 DMs + 8 groups | **52.6 KB** | 5.0 KB | 4.6 KB | 22.1 / 25.8 ms | 0.3 ms |
| large: 40 people, 4 servers, 39 DMs + 12 groups | **92.1 KB** | 8.3 KB | 6.9 KB | 28.4 / 31.9 ms | 0.2 ms |

Largest parts of the large Ready: `members` 35.4 KB (38%: every server's member list repeats each person's full
`User`, which `people` already carries), `latest` 19.8 KB, `channels` 9.9 KB, `people` 8.8 KB, `read_states` 8.7 KB,
`dm_members` 6.6 KB. One `MessageCreated` frame is 448 bytes; a `Typing` frame is 120 bytes.

**Estimated, not measured:**

- A real friend-group server (about 12 people, emoji, sounds, avatars) is probably **30-45 KB** raw. Above about
  14 KB, an uncompressed Ready on a fresh connection takes 1-2 extra round trips (TCP slow start; `opt-server.md` M1).
- Production runs on 1 OCPU. Guess 2-3× this machine: roughly 25-80 ms of server CPU per Ready.
- Deploy wave, 40 clients: 40 × ~30-80 ms ≈ 1-3 s of CPU spread over the 0-3 s restart window. Noticeable, not a
  problem. Resume doesn't change it.
- Client side: deserialise in the core, serialise again for the webview, parse in JS, rebuild the maps, re-render
  every list. A few ms of CPU, not measured. The visible part is the REST refetches above, a few hundred ms later.

**Reading the numbers:** bytes are cheap and compress 8-13×; server CPU per Ready is small. What a blip really costs
is user-facing: the refetches, the chat on screen reloading, an open thread panel emptying, typing indicators lost.
Plus, when the server notices the drop at once (a reset rather than a silent drop), friends see the person go offline
and back, and their "Listening to" / "Playing" vanish and return. Resume fixes those. It doesn't make the server
noticeably cheaper.

## Approaches considered

- **A. Resume (recommended, after step 0).** Session id + numbered events + a short replay buffer; a resume sends only
  the gap. Fixes the user-facing cost of blips completely. Medium-large: it touches the hub's per-connection state,
  which is the subtle part of the server. Does nothing for deploys or cold starts.
- **B. Delta Ready.** The client sends a revision or hash for each of Ready's ~45 sections; the server leaves out
  unchanged ones. Would also work across restarts. But almost no section has a revision today (layouts do), hashing
  still needs the full Ready built (server cost unchanged), and the UI's `applyReady` would need a partial path for
  every section. Large, and it doesn't fix the wipe-and-refetch unless the UI is rewritten too. **Rejected.**
- **C. Smaller Ready.** zstd the Ready frame (measured 8-13× smaller; client advertises support in Hello, as
  `opt-server.md` M1 proposed), and/or stop repeating `User` inside `members`. Small to medium. Helps every Ready:
  cold start, deploy wave, and the blips resume would refuse. Doesn't touch the UI wipe. **Do it independently.**
- **D. Gentler client-only Ready.** Keep threads/pins/profiles across a reconnect Ready. Unsafe: without sequence
  numbers the client can't know what it missed, which is why Ready wipes them. **Rejected.**
- **E. Do nothing.** What the issue itself says until the cost shows up. Defensible today; step 0 tells us.

## Design (approach A)

### The idea in one paragraph

A session is **a hub connection that outlives its socket for a short while**. The connection keeps its id, its queue
and all its per-connection hub state. The socket task numbers each frame as it writes it and keeps the recent ones in
a small ring. If the socket dies abnormally, the connection is **parked** for a few seconds: events keep landing in
its queue. When the client comes back with `{session, last_seq}`, the new socket takes the parked connection over,
replays the ring from `last_seq + 1`, and carries on with the queue. If anything doesn't line up, the server answers
with a normal Ready, exactly as today.

### Session ids

- 128 random bits, hex, made when the server sends a Ready to a client that can resume. Sent in Ready as
  `session: Option<String>`. Opaque; not a ULID.
- Bound to the user, the session token's hash, and the Hello's `client_version`. A resume must match all three, so a
  leaked session id alone gets nobody anything. **Privacy test required:** sam presenting alex's session id with sam's
  token gets sam's own Ready and none of alex's frames.
- Lives in server memory only. The client keeps it in the gateway task only (not on disk): a new process, a webview
  reload (which restarts the gateway) or a sign-out starts fresh, with a Ready. That is right, because the UI state is
  new then too.

### Sequence numbers

- Per session, starting at 1 after Ready, assigned **in the socket task as it takes a frame from the queue** (one
  place, in order, no extra lock), never in the hub. Heartbeat acks and Ready aren't numbered.
- Wire: the same frame with an extra top-level key: `{"op":"Event","d":{...},"s":42}`. **Measured:** today's
  client parses that and ignores `s`, so even a stray numbered frame can't break an old client. The server still sends
  `s` only to sessions that asked for it.
- The client tracks the last `s` it forwarded to the UI. A frame with `s` ≤ last is skipped (duplicate). A frame that
  skips a number is a bug: the client drops the session and reconnects fresh (Ready).

### The replay ring

- Holds frames already written to the socket, because a dead TCP socket accepts writes for a while: the client may
  never have seen the last few seconds. Frames not yet written stay in the hub queue, which is the rest of the replay
  buffer, at no extra cost.
- The frame is serialised once, pushed to the ring, then written (push before write: a frame interrupted mid-write is
  in the ring).
- Bounds, whichever comes first: **60 s old, 512 frames, 256 KiB.** **My call:** 60 s because the client notices a dead
  link within one heartbeat plus its ack wait (15 s + 5 s, or 3 round trips on a slow link) and then retries at once
  after a healthy session; 60 s covers that three times over. No client acks: time and size bounds are enough, and
  changing `Heartbeat` is unsafe (**measured:** a `Heartbeat` with content doesn't parse on today's server, which would
  then never ack it).
- Memory: a busy evening is perhaps 1-5 frames/s at ~120-450 bytes, so **~10-60 KB per session typical**, 256 KiB worst
  case. 40 people × 1.5 devices: typically **under 4 MB**, at most about **15 MB**. Parked queues are the existing 256
  frames.

### Parking

- **Park** when the socket ends abnormally: a read error or EOF without a close frame, or a write that fails or times
  out.
- **Don't park** on a clean close from the client (sign-out, reload, quit), on a heartbeat timeout (60 s of silence:
  this client isn't coming back in seconds), on a kick (logout 4001, too slow 4003, server restart 1012), or for a
  client that didn't ask for a session.
- **Park for 30 s** (`PARK_TTL`). **My call:** a Wi-Fi roam, router blip or VPN reconnect is back within seconds, and
  the client retries at once. Longer outages aren't "short drops", and every second parked is a second the person
  looks online after really leaving.
- While parked the connection is still in the hub: the person looks online, their idle, listening and playing stay, and
  events keep queueing. A queue that fills while parked kicks the connection as today (4003), and a later resume finds
  nothing and gets Ready.
- When the park runs out, `disconnected` runs as today, but **`last_seen_at` is the moment the socket died**, not the
  moment the park ended (`disconnected` gains an `at`). **My call.**
- The app must close the gateway properly on quit (`wind_down` sends a close frame, with a short budget). Otherwise
  every quit looks like a drop and the person stays online 30 s after closing Pulse. Worth doing on its own.
- A fresh Hello (no resume, or a refused one) with the **same session token** ends that token's parked connections at
  once, after registering the new one (so the person never blinks offline). Without this, a failed resume would
  double someone's presence and activity for 30 s.

### Takeover (the common case)

Usually the **client** notices first: no heartbeat ack, or a probe after a network change. The server still thinks the
old socket is fine, and won't know for up to 60 s. So a resume must be able to take over a **live** connection, not
only a parked one:

1. The new socket authenticates as today (token, version).
2. It finds the session. If it's live, it signals the old socket task to hand over (a oneshot in the hub's session
   entry). The old task stops and returns its queue receiver, ring and next sequence number, and its socket is
   dropped.
3. The old task may be stuck in a write for up to `SEND_TIMEOUT` (10 s). The handover must not wait behind it: either
   race the write against the handover signal, or give the takeover 3 s and answer with Ready. **Left to the builder,
   with a test.**
4. The new socket sends `Resumed`, replays the ring after `last_seq`, then serves the queue.

The connection id never changes, so the hub's per-connection state is still right, and the hub's ordering promises
still hold (ring frames are older than queue frames).

### What a resume checks, and what happens when it fails

A refused resume is never an error to the user: the server registers a new connection and sends a normal Ready, then
ends the old session (in that order, so no offline flicker).

| Situation | Result | Why |
|---|---|---|
| Server restarted (deploy, crash) | Ready | Sessions live in memory |
| Unknown session id, or the park ran out | Ready | |
| Session belongs to another user or another session token | Ready (the caller's own) | Privacy |
| Token revoked (logout, sign out others, owner tools) | 4001, as today | The kick already removed the session; the token fails first |
| `client_version` or app version differs from the session's | Ready | The app was updated in between |
| `last_seq + 1` is older than the ring | Ready | Too long gone, or too much traffic |
| The queue overflowed while parked (4003) | Ready | Session already gone |
| Takeover didn't complete in time | Ready | |
| The hub lost an event since this session's Ready | Ready | See below |
| Client sees a gap or a bad `s` | Client reconnects fresh, Ready | Guard against bugs |

**Losses.** Today a reconnect heals the rare events the hub drops (inbox overflow, `audience_for` failures), because
Ready resends everything. With resume, it wouldn't. So the hub keeps a global **loss counter**, bumped wherever it logs
"lost" or "dropped". Each session records the counter at its Ready; a resume with a different counter gets Ready.
Simple, and it keeps today's healing.

**Client-side.** After a 1012/1001 close (server restarting) the client drops its session id and doesn't try. After
4001, 4003 or 4005 it drops it too.

### Protocol and backwards compatibility

```
client → server   {"op":"Hello","d":{"token":"…","client_version":6,"resume":{"session":"9f2c…","seq":1234}}}
server → client   {"op":"Resumed","d":{"session":"9f2c…"}}
                  {"op":"Event","d":{"t":"MessageCreated","d":{…}},"s":1235}
                  {"op":"Event","d":{"t":"Typing","d":{…}},"s":1236}      … then live, numbered as before
or                {"op":"Ready","d":{…,"session":"7a01…"}}               a fresh session, numbering from 1
```

- **Resume rides inside Hello, never as its own first frame.** The issue suggested a separate `Resume` frame ("unknown
  frame ignored → Hello path"). That is wrong for the first frame: `authenticate` closes anything that isn't a Hello
  with **4001, and the client treats 4001 as signed out**. A new client against an old server would be logged out.
  **Measured:** a Hello with an extra `resume` field parses on today's server, which ignores it and sends Ready.
- Ready gains `session` (optional; old clients ignore unknown fields). `ServerFrame` gains `Resumed`, sent only to a
  client that asked to resume. **Measured:** today's client fails to parse an unknown `op` and, after Ready, skips it.
- **Version.** `PROTOCOL_VERSION` 5 → 6 means "understands `session`, `s` and `Resumed`". The server gives sessions
  and numbers only to connections with `client_version >= 6`; `MIN_CLIENT_VERSION` stays 5. **My call:** the house
  already negotiates through `client_version` (kept per connection, logged with every slow-client drop), and a single
  number is easier to reason about than a capability list. (Open question 4.)

| | Old server (≤ 0.2.30) | New server |
|---|---|---|
| **Old client (protocol 5)** | as today | as today: Ready, no session, no `s` |
| **New client (protocol 6)** | Ready has no `session`, so the client never tries to resume | resume |

No ts-rs changes reach the UI. Resume is handled entirely in the core.

### Client core

- The gateway task keeps `session: Option<(id, last_seq)>` across `session()` calls (the reconnect loop at
  `gateway.rs:384-447`), and sends it in Hello.
- The "first frame must be Ready" match (`:518`) gains `Resumed`: no `GatewayUpdate::Ready`, just
  `Connection(Connected)`, then the replayed events as ordinary `GatewayUpdate::Event`s.
- **The `after_ready` frames are re-sent after `Resumed` too.** The server kept the old values, but anything changed
  during the blip (a mute toggled while offline) was dropped by the core (`Cmd::Send` while offline). Re-declaring is
  cheap.
- `forward` does nothing Ready-specific on resume (no update check, clip jobs or pop-out re-check: nothing was missed).
  `Connected` still flushes the outbox.
- The reconnect tally (`reports/tally.rs`) records `resumed` and `resume_refused`, so bug reports show how often it
  works.

### UI

Nothing changes. A resumed reconnect is `conn: reconnecting → connected` with the missed events in between, so the
chat on screen, open threads, pins, profile cards and typing all stay. Whether the "Reconnecting" banner should wait a
moment before showing is a separate UI question (non-goal).

### Voice, LiveKit, calls and streams

- **Voice and streams don't ride on the gateway.** LiveKit has its own connection; who is in a room comes from
  LiveKit webhooks (`voice/routes.rs:143`). A gateway blip doesn't touch the call. Today Ready's `voice` list re-syncs
  the room lists; with resume, the `VoiceJoined/Left/StateChanged` events replay instead.
- Mute/deafen: kept by the server while parked, and re-declared after `Resumed` (above).
- Calls (#50): rings and ends are events, and replay. A ring that timed out during the blip has its end event in the
  queue.
- Stream viewers: the server keeps the viewer list (no restart), so the stream store's re-watch on Ready
  (`stream.svelte.ts:1024`) isn't needed and doesn't run.
- LiveKit grants are tied to the session token, not the gateway connection: no change.
- After a deploy, everything is exactly as today (Ready, voice restore from LiveKit, stream re-watch).

### Observability

One server log line per resume attempt: resumed (frames replayed, how long parked) or refused (the reason from the
table). One log line per Ready: bytes and build time (this is step 0). Client tally as above.

## Testing

Server (a new `server/tests/gateway_resume.rs`, raw sockets with tokio-tungstenite, as `tests/gateway.rs` does):

1. A protocol-6 Hello gets a Ready with `session`, then events numbered 1, 2, 3; a protocol-5 Hello gets neither.
2. Drop the TCP connection without a close frame, publish three messages, resume: `Resumed`, exactly those three
   frames in order with the right `s`, then live events.
3. Takeover: the old socket stays open and unread; a resume takes over within the time limit, and the old socket is
   closed.
4. Takeover while the old task is stuck in a write (a client that never reads, small socket buffer): no longer than
   the limit.
5. `last_seq` older than the ring; an unknown session; a server restarted (`spawn_copy`): Ready each time.
6. Privacy: sam with alex's session id gets sam's own Ready and none of alex's frames.
7. Logout while parked: the resume is closed with 4001 and the session is gone.
8. Version change: a resume with another `client_version` gets Ready.
9. The queue overflows while parked: Ready.
10. Park expiry: sam sees alex go offline after `PARK_TTL`, with `last_seen_at` = when the socket died. A clean close
    goes offline at once; a heartbeat timeout doesn't park.
11. Presence: alex blips and resumes; sam receives no `PresenceChanged`, and alex's listening/playing are still there.
12. Loss counter: an inbox overflow during the session makes the resume answer Ready.
13. A fresh Hello with the same token ends that token's parked connection at once, with no offline announcement.

Client core (`gateway.rs` tests against the real test server, like `connects_and_receives_ready_then_events`):

14. A forced drop is followed by `Connected` and the missed events, and **no second Ready**; the `after_ready` frames
    go out again.
15. A 1012 close: the next Hello carries no `resume`.
16. A gap in `s` (a test server hook): the client reconnects fresh and gets Ready.
17. Against a server that doesn't offer sessions (a test config switch standing in for an old server): Ready every
    time, no resume attempted.

Manual (Windows, the primary platform): Wi-Fi off for 3 s and 20 s; switch Wi-Fi ↔ Ethernet; sleep 10 s and 5 min;
quit the app and check friends see you offline at once; restart the server and check everyone gets a Ready. Check bug
report tallies show `resumed`.

## Non-goals

- Resume across server restarts or deploys (would need sessions on disk; the deploy case is C's).
- Resuming the voice/LiveKit connection (separate, and already self-healing, #355).
- Delta Ready (B), compressing individual events, and dropping duplicate data from Ready (that's C).
- Changing #329's "reload when shown" after a real Ready.
- Hiding or delaying the "Reconnecting" banner.
- More than one server process (sessions are local to the one process).

## Open questions for the owner

1. **Build it now, or after step 0?** My recommendation: ship step 0 (log Ready size and build time; read the
   `dropped` / `dropped_soon_after_ready` counts in recent bug reports) and C first. Build resume when the reports show
   blips are routine for someone (say, several a day), since it's the biggest and subtlest item here.
2. **Looking online while parked.** Up to 30 s after a real drop (when the server notices it at once). Fine for the
   group? Today a silent drop already looks online for up to 60 s.
3. **`PARK_TTL` 30 s, ring 60 s / 512 frames / 256 KiB.** Reasonable, or tie them to config?
4. **Protocol 6 or a capability flag** in Hello for "can resume"? (My call: 6.)
5. Should the server **refuse to resume** a session that is mid-way through something Ready-only (for example a
   server you were removed from while parked)? The events cover it today, so my answer is no; flagging it in case the
   owner knows a case they don't.

## Build order

0. **Measure (S).** A server log line per Ready: bytes and `build_ready` ms. Read reconnect reasons from recent bug
   reports. Go/no-go on 3-7.
1. **C: zstd Ready (S-M), independent.** Hello advertises `compress: ["zstd"]`; Ready goes as a binary frame. Helps
   cold start and the deploy wave, which resume can't.
2. **Close the gateway on quit (S), independent.** `wind_down` sends a close frame. Useful on its own, and resume needs
   it.
3. **Protocol (S).** `Hello.resume`, `Ready.session`, `ServerFrame::Resumed`, the `s` key, `PROTOCOL_VERSION = 6`.
   Unit tests for the compatibility facts above.
4. **Server numbering + ring (S-M).** Number and record frames in the socket task; Ready carries `session`; no
   resuming yet (sessions just end with the socket). Tests 1.
5. **Server sessions (M-L, the big one).** Session registry in the hub; park / expiry with the right `last_seen_at`;
   takeover with its time limit; the refusal table; the loss counter; same-token cleanup. Tests 2-13.
6. **Client core (M).** Keep session and `last_seq`, resume in Hello, handle `Resumed`, gap guard, `after_ready` after
   resume, drop the session on 1012/4001/4003/4005, tally. Tests 14-17.
7. **Windows manual pass (S).**

Resume itself (3-7) is **L** overall. C and the quit fix are worth doing whatever is decided about resume.

# Pulse server: load test and optimisation findings

Measured 2026-12-13 against `origin/develop` (worktree `designs`, server 0.2.30). The server ran locally, in
release, with no R2 and no LiveKit, on a seeded database much bigger than production. Nothing in the repo was
changed. The three prototyped fixes are in `2026-12-13-opt-server-patches/` next to this file. Each one applies
cleanly with `git apply`, and 15 integration suites (363 tests) pass with all three applied.

This builds on `research/opt-server.md` and `specs/2026-10-13-optimisation-design.md`, and skips what those
already did. Done since October: `synchronous=NORMAL`, `BEGIN IMMEDIATE` (`db::begin_write`), one-transaction
sends, set-based Ready (most of it), nonce dedupe and SIGTERM. Still open from October, and confirmed below: L1
(the fan-out serialises once per connection), the `latest_for` part of M4, the redundant `mentions_message`
index (L2) and the lack of `PRAGMA optimize` (L2).

## The short version

- **One query was burning most of the CPU: the inbox's thread count.** It walks the **whole `messages` table**
  on every inbox recount (`inbox/threads.rs:28`, `WATCHED`). A recount follows every send, every mark-read,
  every mention and every Ready, and costs about 75 ms per user on 300k messages. Run from the roots tables
  instead, it takes 7.7 ms, with identical results for all 30 users. **Patch 01, a clear win: merge it.**
- **The read-state counts** (`reads.rs:122`) counted each channel's mentions by walking every message after the
  read point. They now count from the user's own mentions in one pass: 42.6 → 20.8 ms per Ready on average,
  identical results. `latest_for` also loads the DM previews as one page, instead of about 19 statements per DM.
  **Patch 02.**
- **The builds word search** matched the word across all chat (20k+ docs for a common word) before narrowing to
  builds. Scoped to builds channels, it is 2-3x faster. **Patch 03.**
- **Results with all three, the server pinned to one core (like the 1-OCPU box):**
  - one Ready: 156 → 78 ms;
  - **a reconnect herd of 100 sockets: Ready p50 11.8 s → 2.0 s;**
  - total CPU for the whole load script: 57 → 21 s;
  - CPU 10 s after the load: 23% → 0.2%. The base server was still working off a backlog of inbox recounts.
- **Owner decision:** cap the unread count per channel at 100 in the SQL. The client never shows more than
  `99+` (see U1). That takes a full-Ready read-states query from 57.7 to 5.3 ms. Not in the patches.
- **No memory leak found.** RSS settles at 90-110 MB under this load. The growth across repeated reconnect herds
  is glibc arena fragmentation on a 32-core machine: it levels off at ~95 MB with `MALLOC_ARENA_MAX=2`. On a
  1-2 vCPU box it barely applies.

## Setup (reproducible)

The scripts are in `2026-12-13-opt-server-scripts/` (the seeded DB and binaries were scratch and are gone; `seed.py` rebuilds the DB).

```sh
# 1. build (package pulse-server, binary pulse-app-server)
CARGO_TARGET_DIR=/tmp/pulse-night/target nice -n 19 cargo build --release -p pulse-server -j 6
# 2. a migrated empty DB, then the seed (Python 3, stdlib only; about 30 s)
sqlite3 run/base.db 'select 1'; PULSE_DB_URL=sqlite://run/base.db ./pulse-app-server migrate
python3 seed.py run/base.db --messages 300000 && cp run/base.db seeded.db
# 3. one load run: fresh copy of seeded.db, start the server, run load.mjs (Node 22, global WebSocket/fetch),
#    stop the server. PIN=<core> pins the server with taskset (tokio then runs 1 worker, like prod).
PIN=5 ./run.sh "$PWD/pulse-app-server.base" 18126 base_1cpu all
LOG=warn,sqlx::query=debug ./run.sh ...   # logs every SQL statement with its time
python3 eqp.py seeded.db q/*.sql            # EXPLAIN QUERY PLAN + best-of-3 timing per query file
```

- **Running without R2 or LiveKit** works the way `server/tests/common/mod.rs` does it:
  - `PULSE_LIVEKIT_KEY=devkey`, `PULSE_LIVEKIT_SECRET=secret-secret-secret-secret-secret` and
    `PULSE_LIVEKIT_API_URL=http://127.0.0.1:1` (LiveKit unreachable, so voice restore just logs and retries);
  - no `PULSE_CLIPS_S3_*`;
  - `PULSE_MEDIA_DIR` and `PULSE_UPDATES_DIR` pointed at scratch dirs.
- **Free disk gotcha:** `media::writes_ok` (`media/mod.rs:402`) refuses every send with 507 once the DB's or the
  media dir's disk has less than 2 GiB free. `/tmp` is a nearly full tmpfs here, so the final runs keep the DB
  on the main disk (`/var/tmp`).
- **The seed** (`seed.py`):
  - 30 users (alex, sam, kim, jo, user05-30) with session tokens written straight into `sessions`;
  - 3 servers (30, 20 and 12 members), each with 8 text, 2 voice, quotes, clips and builds channels;
  - 15 DMs and 4 groups;
  - **300,000 messages over two years**, skewed toward a few busy channels: 6% replies, 4% with mentions
    (15k mentions), 10% with reactions (153k reaction rows), 1% deleted;
  - **5,000 builds** over 75 games (20% archived), with 6.6k comment replies;
  - 21.7k attachment rows;
  - read points for every member of every channel: 60% current, 25% 10-500 behind, 15% 2k-40k behind.
- **The DB** is 240 MB. Production is far smaller today, so treat these numbers as "a few years out", not "now".
- **Load** (`load.mjs`). Every request is within the real rate limits; per-IP limits are kept apart with
  `X-Forwarded-For`, which the server trusts (`limits.rs:563`). The phases:
  - **ready:** 20 Readies for alex (in all 3 servers) and 10 for a user in one server;
  - **gw:** 100 websockets (30 users, up to 4 each) Hello at once, then stay open, heartbeating;
  - **sends:** 30 users × 5 messages × 4 rounds into the 3 busiest channels, a quarter with an @mention, with
    the fan-out time measured at every socket;
  - **history:** 20 users page back 15 pages of 50;
  - **search:** server search by word, by `from:`+`has:media`, everywhere, and in DMs;
  - **builds:** all 4 sorts × 3 pages, facets with and without `q`, list `q`, `/builds/search`;
  - **reads:** mark-read on 6 channels for each of the 30 users at once;
  - **idle:** 10 s with 100 sockets open.
  RSS and CPU come from `/proc/<pid>` every 250 ms.
- **Machine:** 32 threads, Linux. Other sessions were compiling at the same time, so absolute numbers carry
  ±30% noise between runs. Base and patched were run back to back, and the direction of every claim below held
  on reruns unless marked otherwise.

## Measurements: base vs all three patches

Final runs (`run/*_d/result.json`). "1 core" = server pinned with `taskset -c 5`, the closest to prod's 1 OCPU.

| ms unless noted | base 1 core | patched 1 core | base 32 cores | patched 32 cores |
|---|---|---|---|---|
| Ready, alex (3 servers) p50 | 156 | **78** | 246 | **97** |
| Ready, alex p95 | 201 | 253 | 395 | 209 |
| Ready, one-server user p50 | 114 | **51** | 185 | **66** |
| Herd: 100 sockets connect at once, Ready p50 | 11,758 | **2,006** | 1,364 | **632** |
| Herd Ready p95 | 14,175 | **2,896** | 1,581 | 767 |
| Herd CPU (s) | 14.0 | **2.7** | 11.3 | 5.8 |
| Send p50 (30 users sending at once) | 683 | **385** | 169 | 415 (see below) |
| Send p95 | 815 | 565 | 220 | 673 |
| Fan-out send→event at the sockets, p50 | 670 | 377 | 167 | 407 |
| Sends phase CPU (s, 600 sends, 100 sockets) | 21.1 | **9.1** | 39.7 | 30.4 |
| History page (50) p50 | 295* | 14 | 52 | 50 |
| Server search ?q p50 | 190 | 52 | 84 | 103 |
| Server search from+has:media p50 | 330 | 420 | 119 | 113 |
| Builds sort=updated / comments p50 | 97 / 105 | 96 / 109 | 65 / 35 | 46 / 31 |
| Builds facets ?q p50 | 421 | 332 | 78 | 63 |
| Builds list ?q p50 | 578 | **276** | 100 | **53** |
| /builds/search p50 | 521 | **259** | 65 | **43** |
| Mark read p50 (180 at once) | 511 | **196** | 59 | 162 (see below) |
| CPU % in the 10 s after the load (100 sockets idle) | 23 | **0.2** | 27 | **0.3** |
| **Whole-run CPU (s)** | 57.0 | **21.5** | 88.6 | 66.9 |
| Peak RSS (MB) | 100 | 101 | 107 | 111 |

\* On one core the base server's history paging ran while it was still behind on inbox recounts from the send
burst, so it queued behind them. Uncontended, a page is 3-15 ms either way.

**About the 32-core sends and mark-reads (measured twice, alternating):** base 149-155 ms vs patched 343-354 ms
send p50; base 63-67 ms vs patched 205-216 ms mark-read p50. The SQL trace shows why:

- The base server ran **612** inbox recounts at **73 ms** each (45 s of SQL). The patched one ran **1,100** at
  **24 ms** (26 s). The statements on the send path itself took the same time in both.
- My reading (a guess, not proven): base's 4 inbox workers fall seconds behind, merge their backlog into fewer
  recounts, and leave the pool and CPU to the sends. Users pay with stale inbox badges for seconds, and the
  machine keeps working long after the burst (the 23-27% idle CPU).
- Patched workers keep up, so they hold 4 of the 8 pool connections while 150 sends queue for the other 4.
- On one core, which is what prod has, patched wins outright (385 vs 683 ms).
- Thirty people sending at the same instant is far beyond a friend group's real load. Single uncontended
  sends are 12-18 ms either way.
- The fix for the contention is S2 below, not reverting.

## Findings, ranked by value/effort

### S1. Inbox thread count scans the whole `messages` table, at least once per send. PROTOTYPED (patch 01)

- **Where:** `server/src/inbox/threads.rs:28` (`WATCHED`). It is used by `unseen_count_sql` (`:54`), and so by
  `inbox::unread` (`inbox/mod.rs:77`) and `threads::list`.
- **Plan:** `SCAN r USING INDEX sqlite_autoindex_messages_1`. The planner walks all 312k messages newest first to
  serve `ORDER BY root_id DESC LIMIT 500`, testing "is it a quote, clip or build?" on each one.
- **Cost:** 74-77 ms per call on the seed. The whole inbox `unread` query took 99 ms in the Ready trace.
- **What calls it:** an inbox recount runs for:
  - every Ready (`inbox::ready`);
  - the sender on every send (their `ReadStateUpdated`);
  - every mark-read;
  - every online mentioned user;
  - everyone in a thread on a reply.
  At 600 sends it was **45 s of CPU** in the base run.
- **Change:** drive from the roots, forcing the join order:
  `FROM (SELECT message_id AS id FROM quotes UNION ALL ... clips UNION ALL ... builds) k CROSS JOIN messages r ON
  r.id = k.id`. "I replied in it" becomes an `EXISTS` on `messages_thread`.
  - Without `CROSS JOIN` the planner goes back to the full scan, and gets slower (404 ms).
  - The cost now scales with the number of quotes, clips and builds, not with all of chat.
  - The `thread_root!` macro's re-export becomes unused, so the patch drops that line.
- **Measured:**
  - 76.6 → 7.7 ms;
  - identical counts for all 30 users at two cutoffs (`q/inbox_threads*.sql`);
  - `tests/inbox.rs`, `inbox_threads.rs` and the rest pass;
  - Ready p50 roughly halves, the reconnect herd is 4-6x faster, and idle CPU after a burst goes from 23% to 0%.
- **Risk:** low. Same SQL semantics, and the `LIMIT 500` still picks the newest roots.

### S2. Inbox recounts are still the top SQL cost under bursts. NOT PROTOTYPED (next step)

- **Measured:** even after S1, 1,100 recounts at 24 ms each under load (8 ms uncontended) during 600 sends. Most
  are the sender's own: `follow_ups` (`inbox/mod.rs:358`, `:416`) turns every `ReadStateUpdated` into a
  `Job::Recount`, including the sender's own read point moving onto their own message.
- **Change, cheapest first:**
  - (a) Skip the recount when the read point moved onto the user's own new message and their read point was
    already at the previous newest message. Nothing in their inbox can change then.
  - (b) Cap how many inbox workers can hold pool connections at once (a `Semaphore(2)`), or give them a separate
    2-connection read pool, so a burst of recounts can't starve request handlers of the 8 connections
    (`db.rs:28`).
  - (c) Coalesce per user over ~50 ms in the worker.
  Today's batching already counts each person once per batch.
- **Gain (estimated):** about 600 of the 1,100 recounts in this burst go away with (a), which removes the 32-core
  send regression described above.
- **Effort:** S-M. (a) needs the old point, which `advance` can return.

### S3. Read-state counts: per-channel mention counting walks every unread message. PROTOTYPED (patch 02)

- **Where:** `server/src/reads.rs:122` (`read_states`), used by Ready (`states_for`) and by `counts_for`
  (`counts_after_commit`) after every send and mark-read, under `Hub::in_order`.
- **Plan:** for each read point, `SEARCH m USING INDEX messages_channel (channel_id=? AND id>?)` twice: once for
  unread, once for mentions (a lookup on `mentions` per message). A user 40k messages behind in a channel costs
  80k row visits per Ready.
- **Change:** count main-list mentions in one grouped pass over the user's own mentions
  (`mentions_user_message`). The pass is bounded below by the oldest asked-for read point, so a one-channel count
  reads only the mentions after that point.
- **Measured:**
  - all channels: 42.6 → 20.8 ms average per user;
  - one channel: 2.48 → 1.93 ms;
  - identical rows for 30 users × 18 channel scopes (`q/read_states_v4_exact.sql`).
- **Also in patch 02, `latest_for`** (`reads.rs:204`, the M4 leftover): it called `messages::routes::load` per
  DM, about 19 statements each, so a Ready was 144 statements, 95 of them for 5 DM previews. Now it is one
  `SELECT … WHERE id IN (…)` plus one `fill(None, …)`, about 20 statements. The output is the same; it comes
  back ordered by id instead of by `channel_members` rowid.
- **Risk:** low. The bind order is easy to get wrong (three blocks; the patch comments them).

### U1. Unread count: cap it at 100 in SQL. OWNER DECISION

- **What:** the unread `COUNT(*)` is O(unread) per channel and is the rest of S3's 20 ms.
- **Change:** `SELECT COUNT(*) FROM (SELECT 1 … LIMIT 100)`.
- **Measured:** a full-Ready read-states query 57.7 → 5.3 ms together with S3; counts identical up to the cap.
- **Why it's probably safe:**
  - server channels only show a dot (`ChannelList.svelte:546`);
  - DMs and their category totals show `99+` past 99 (`ConversationList.svelte:192,229`, `inbox.ts:199`).
- **Why it needs your call:** I didn't audit every client path that does arithmetic on `unread` (for example, a
  delete decrementing it). A capped 100 minus 1 would show "99" instead of "99+".
- **My call:** do it, with the cap named in the protocol docs.

### S4. Builds word search matches all chat first. PROTOTYPED (patch 03)

- **Where:** `server/src/builds/routes.rs:320` (`push_match`), used by the list (`:335`), facets
  (`archive.rs:484`) and `/builds/search` (`:578`).
- **Problem:** `"build"*` matches 24,693 docs and `"raid"*` 20,549. All are materialised, then joined to the
  channel's ~3k builds.
- **Change:** restrict the doc list with `search_docs_channel`: `d.channel_id = ?` for one channel, or
  `d.channel_id IN (SELECT id FROM channels WHERE kind='builds')` for `/builds/search`.
- **Measured:**
  - SQL: 42.6 → 16.1 ms (facets `q=build`), 21.8 → 9.5 ms (list `q=raid`), 34 → 11 ms (`/builds/search`);
  - end to end, list `?q` p50 578 → 276 ms on one core and `/builds/search` 521 → 259 ms;
  - builds tests pass.
- **Not tried, and worse:** probing FTS per build (`EXISTS … MATCH … AND rowid=`) took 1.6-2.0 s.
- **Later:** a builds-only FTS table, a few thousand docs instead of all chat, would make this O(builds). That's
  for a design, not tonight.

### S5. Search with filters only (`from:` + `has:media`, no words) walks the doc list newest-first. NOT PROTOTYPED

- **Where:** `search/routes.rs` `push_from_where`, the `None` FTS arm. The page and the capped count (51) both
  scan `search_docs` backwards until enough rows pass the `from` and `EXISTS attachments` filters. At 1-in-750
  that's ~20-40k rows: 38 ms page + 29 ms count, 330-420 ms p50 on one core under load.
- **Change:** when `from` is set without words, drive from that author's messages. Use
  `messages_author_recent (author_id, created_at)` for the main list, plus a small union for thread replies and
  the quotes speaker branch, and order by `m.id`. Or skip the total when no words were given (show "50+").
- **Effort:** M (the quote-speaker semantics make the rewrite fiddly). It's rare in practice.

### S6. The send and mark-read path is serialised by `Hub::in_order`. KNOWN DESIGN, NOW MEASURED

- **Where:** `gateway/hub.rs:611`. `deliver` (`messages/routes.rs`) and `mark_read` (`dms/routes.rs:62`) hold the
  global mutex across:
  - the transaction;
  - `counts_after_commit` (S3's one-channel query, ~2 ms);
  - `audience_for`;
  - the `publish` fan-out;
  - and for sends, the badges engine.
- **Measured:** with 150 sends in flight, latency grows linearly (about 1-2 ms of hold per send on 32 cores,
  about 4 ms on one core). It is the throughput ceiling: about 250-500 sends/s here.
- **Not worth changing for a friend group.** S3 shrinks the hold. If it ever matters, compute the counts before
  taking the lock, or make the guard per channel (the ordering need is per channel plus per user).

### S7. Fan-out clones and serialises the frame per connection (October's L1, still open). NOT PROTOTYPED

- **Where:** `gateway/hub.rs:1057,1116` (`try_send(frame.clone())`) and `gateway/socket.rs:66-71`
  (`serde_json::to_string` per connection).
- **Measured context:** 60,800 events fanned out to 100 sockets in the sends phase. That is 100 serialisations
  of each ~700 B `MessageCreated`. No profiler is installed here (`perf` is missing), so I couldn't isolate its
  share. The October estimate (~0.3 ms per message at 40 recipients) is consistent with what's left of the CPU.
- **Change:** as in L1, serialise once into `Utf8Bytes` and queue that.
- **Effort:** S-M.

### M1. Memory: no leak; fragmentation on many-core machines

- **Soak** (`soak.sh`, five rounds of a 100-socket herd plus sends, history and builds on one server, measured
  after each round with all sockets closed):

  | Run | RSS after rounds 1-5 (MB) |
  |---|---|
  | Default | 85 → 101 → 108 → 132 → 144 |
  | SQL phases only (history, builds, search) | flat at 71-74 |
  | Herd only | +13-17 MB every round |
  | Herd only, `MALLOC_ARENA_MAX=2` | 70 → 86 → 89 → 92 → 96 → 97 → 96 → 99 over 8 rounds (levels off) |

- **Conclusion:** glibc per-thread arenas: tokio starts 32 workers here, so up to 256 arenas. Each holds freed
  Ready buffers (49 KB of JSON plus the structs) from 100 concurrent Readies.
- **Prod:** 1-2 vCPUs mean 8-16 arenas. Expect a plateau of about 70-100 MB.
- **Optional:** if prod RSS creeps, set `MALLOC_ARENA_MAX=2` in the compose environment (no code change).
- **The bounded parts I checked:** the hub's per-connection maps are cleaned in `unregister` (`hub.rs:327`); rate
  limiter maps are capped at `MAX_KEYS` (`limits.rs:406`); per-connection queues hold 256 frames (`hub.rs:32`);
  SQLite's page cache is 2 MB × 8 connections.

### Smaller items (all measured, all cheap)

- **Ready is 49 KB for alex.** The largest parts:

  | Part | Size |
  |---|---|
  | `games` | 13.6 KB (75 games, every one in each of your servers) |
  | `members` | 13.5 KB |
  | `people` | 7.1 KB |
  | `channels` | 5.2 KB |
  | `read_states` | 5.1 KB |

  October's M1 (zstd for Ready, deferred to "40+ users") still applies: it is now over 3x the initial congestion
  window. `games` could be sent with the builds view instead of in Ready.
- **`readable_server_channels`** (`access.rs:234-254`) runs `can_read` per channel: 14 `SELECT 1 FROM
  server_members` per server search. Each is 0.06 ms; one membership check up front would do.
- **No `sqlite_stat1`** (October L2, still open). Plans here were fine without it, but the CROSS JOIN in patch
  01 is what keeps S1 safe. `PRAGMA optimize` on close (`optimize_on_close(true, None)`) is still cheap insurance.
- **`mentions_message`** (`0002_dms.sql:21`) duplicates the PK prefix (October L2, still open): one wasted index
  write per mention.
- **New pool connections take 7-20 ms each** to open (the `PRAGMA journal_mode = WAL; …` batch). sqlx recycles
  them every 30 min (`max_lifetime`), which is harmless. Note it if you ever lower `max_lifetime`.
- **Builds `sort=updated` and `sort=comments`** (`builds/routes.rs:273`) sort by an expression over the whole
  channel (temp B-tree; comments as a correlated count per build): 8.7-10 ms SQL for 3k builds. That's fine
  until a channel has tens of thousands.
- **EXPLAIN over all 225 distinct statements** seen in the traces is in `2026-12-13-opt-server-scripts/eqp-all.txt`.
  Apart from the above, the flagged lines are scans of tiny whole tables read for Ready (blocks, status,
  `presence_hidden`, and so on) and temp B-trees ordering a handful of rows. None of them matter at this size.

## Patches

`docs/superpowers/research/2026-12-13-opt-server-patches/`:

| Patch | Contents |
|---|---|
| `01-inbox-watched-threads-from-roots.patch` | S1 |
| `02-read-states-mentions-and-latest.patch` | S3, plus `latest_for` in one page |
| `03-builds-word-match-scope.patch` | S4 |

- **Apply:** `git apply docs/superpowers/research/2026-12-13-opt-server-patches/*.patch`.
- **Verified with all three applied** (release profile):

  ```sh
  cargo test --release -p pulse-server --test inbox --test inbox_threads --test builds --test builds_archive \
    --test builds_favourites --test privacy --test notify_levels --test messages --test dms \
    --test block_enforcement --test quotes --test clips --test review_fixes --test search --test search_perf
  ```

  All 15 pass: 363 passed, 1 ignored.
- **Not run:** the full suite, clippy and the client.
- **No new tests:** none of the patches adds a test. The behaviour is unchanged, and the equivalence was checked
  in SQL against the seeded DB for every user. A regression test for S1 would be a `search_perf`-style timing
  test on a large thread-less table.

## What I didn't get to

- **CPU profile:** no `perf` or `heaptrack` on this machine. S7's share of CPU is estimated, not measured.
- **Mixed traffic with voice and LiveKit:** not covered (no LiveKit). Presence, typing, reactions, edits and
  deletes under load weren't exercised either; only their statements' plans were seen in Ready and sends.
- **Real fsync cost:** the final runs had the DB on NVMe. Prod's network block storage will add to every commit
  and checkpoint.
- **S2 and S5:** written up but not prototyped. Nor is the U1 cap, beyond the SQL measurement.
- **A prod-sized seed:** the conclusions are about growth. At today's size (tens of thousands of messages, a few
  hundred builds), S1's full scan is maybe 5-10 ms, not 75. It still runs at least once per send, so it is
  worth fixing before it grows.

All processes started for this run are stopped. Scratch data stays in `/tmp/pulse-night/server-opt/` (seeded DB,
scripts, the per-run `result.json` files, base and final binaries).

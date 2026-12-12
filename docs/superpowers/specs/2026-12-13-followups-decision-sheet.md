# Parked follow-ups: decision sheet (2026-12-13)

Status: for the owner to approve in one sitting. Each section ends in numbered questions with a **Recommended** pick;
"approve all recommendations" is a valid answer. Checked against `origin/develop` at `e8e9e410` (latest migration
`0094_build_cover.sql`, so new ones start at the next free number when built). Issue comments were read too: several
bullets in these issues were already done or dropped there, and that is said below.

## At a glance

| Issue | What's left | Size if recommended | Ready to build once approved | Owner-only steps |
| --- | --- | --- | --- | --- |
| #793 voice self-heal | Nothing: both bullets shipped | none | n/a: **close** | none |
| #85 backup dead-man ping | Nothing in code; ping reported set up (#350 comment, 23 Nov) | none | n/a: **close** | confirm the check is green in healthchecks.io |
| #402 Deadlock follow-ups | Only the prod API key | none | n/a: close after the key | put `PULSE_DEADLOCK_API_KEY` in prod `.env`, `just deploy` |
| #350 security hardening | R2 bucket lock on backups (2FA nudge dropped 2 Dec) | S (docs only) | yes (docs) | set the bucket lock in the Cloudflare dashboard |
| #485 invite failures view | An operator report of repeat failed sources | S | yes | none (run `just invite-failures` now and then) |
| #426 DND / filters / order | Hide channels; channel-list unread filter; view-once text | S (hide channels only) | yes | none |
| #291 per-person quotas | Whether to cap at all | S (report only) | yes | none |
| #412 scheduled attachments | Hold an upload until its send time | M | yes | Windows check: schedule a file, close the app, see it post |
| #74 quick reply | Reply box in the desktop notification | M | yes | Windows toast test (two accounts) |
| #283 music mode | One-touch "processing off" for playing music | M | yes | Windows ear test with an instrument or speakers |
| #136 Clips above 100 % | Quiet clips | S (loudness at encode) | yes | Windows: make a clip from a quiet recording |
| #71 yearly awards | "Pulse Wrapped" card | M | yes | pick the categories; trigger the post on the day |
| #70 Discord quote import | One-off import script | M | **no**: needs the export file first | export the old quotes channel from Discord |
| #438 badge brainstorm | Gentler badges for hidden viewers | none | n/a: **close** (recommended) | none |
| #388 ideas kept for later | Twitch / Last.fm / Just watched | none | n/a: stays parked | none |

---

## #793 Voice self-heal: follow-ups

**What it is:** the leftovers of the voice self-heal (#217).

**Current state: done.**
- "Can't hear someone? Rejoin" hint: `ab426962`. Core sends `heal_gave_up` (`client/src-tauri/src/voice/mod.rs`),
  UI state `client/ui/src/lib/voice.svelte.ts:316`, shown in `client/ui/src/components/VoiceStatus.svelte:111`,
  dismissible, with tests.
- Quieter "room close failed: already closed" log: `bfe5ac28` (debug level).
- Thresholds: `HEAL_AFTER` 45 s and `HEAL_EVERY` 10 min (`client/src-tauri/src/voice/heal.rs:22,24`). "Revisit with
  field logs" has no work attached until a report shows a heal firing too early or too late.

**Decide**
1. What to do with the issue?
   - a. Close it; open a fresh bug if a report shows the thresholds are wrong.
   - b. Keep it open for the thresholds.
   - **Recommended: a.** Both concrete bullets shipped; "revisit some day" doesn't need an open issue.

**Work:** none. **Owner:** none.

---

## #85 Backup dead-man ping

**What it is:** an alert when the nightly backup stops arriving.

**Current state:** code done long ago (`deploy/backup.sh:60-64` pings `BACKUP_PING_URL`, covered by
`deploy/backup-selftest.sh:57-79`). A comment on #350 (23 Nov) says "Backup alerting (BACKUP_PING_URL) is now set
up", but #85 itself was never closed.

**Decide**
1. Close it?
   - a. Close once the owner glances at the healthchecks.io check and sees recent green pings.
   - b. Keep open.
   - **Recommended: a.** Nothing left in the repo.

**Work:** none. **Owner:** look at the check (one minute), close.

---

## #402 Deadlock: follow-ups from v1

**What it is:** leftovers of Deadlock v1.

**Current state**
- Rank movers on a fixed weekday: done (`01ea4029`, Monday mornings).
- "First win with the squad" badge: built (`7ef2b684`, `1896a062`) then benched (`a9ce6aa1`, #807).
- Squad stats in the Leaderboard and the verified bot-invite link: dropped by the owner (2 Dec comment).
- Prod key: the server reads it at `server/src/config.rs:211-214`, documented at `deploy/README.md:163-169`,
  placeholder in `deploy/env.example:53`. Without it the server keeps to about 8 match-history reads an hour.

**Decide:** nothing. The owner already said "close once the key is set on prod".

**Work:** none. **Owner:** get a key (deadlock-api patron page), add it to prod `.env`, `just deploy`, close #402.

---

## #350 Security hardening: R2 bucket lock, push 2FA

**What it is:** the cheapest high-value steps from the E2EE research.

**Current state**
- 2FA nudge: dropped by the owner (2 Dec).
- #298 (R2 lifecycle rules): **done and closed** (rules set in the dashboard, `just clips-check` passes on prod). But
  `deploy/README.md:466` still says "Recommended (#298, still open)": stale.
- Bucket lock on `pulse-backups`: not set. `SECURITY.md:821-824` lists "Backups can be destroyed from the host" as an
  open gap. `deploy/backup.sh:94-95` prunes `daily/` at 14 days and `weekly/` at 56 days.
- The 23 Nov DR review also suggested an off-Cloudflare copy (weekly pull to a laptop, or B2); deferred then.

**Decide**
1. Lock retention?
   - a. 7 days on `daily/`, 30 days on `weekly/` (as the issue proposes; both under the prune ages, so pruning keeps
     working).
   - b. One rule, 7 days, whole bucket.
   - **Recommended: a.** It protects the weeklies, the ones you'd actually restore from after a slow-noticed breach.
2. The off-Cloudflare copy?
   - a. Leave it deferred (a new issue so it isn't lost).
   - b. Add a `just backup-pull` recipe that copies the newest weekly to the laptop (S).
   - **Recommended: a.** The lock closes the "host deletes backups" gap; the second copy is about Cloudflare itself,
     a smaller risk.

**Work (if recommended):** docs only, S: a step in `deploy/README.md` §9/backups describing the lock, fix the stale
"#298 still open" line at `deploy/README.md:466`, and move the `SECURITY.md:821` bullet to "closed by the operator"
once the lock is on. No code, no migration. Risk: if the lock is set longer than the prune ages, `rclone delete` in
`backup.sh` fails and the nightly backup reports failure (the dead-man ping catches it).

**Owner:** set the two bucket-lock rules in the Cloudflare dashboard. Then close #350.

---

## #485 Invite failures: an admin view of repeat sources

**What it is:** a way to see who keeps trying invite codes that don't work.

**Current state:** every failed lookup is logged (`server/src/servers/invites.rs:779-796`, table
`invite_failures` from `server/migrations/0070_invite_failure_kinds.sql:5-20`: time, address, account, user agent,
code, kind `unknown|expired|revoked|used_up|trap`). Blocks are automatic (`lookups_blocked`, `invites.rs:800`; 5
unknown codes in an hour block for a day, `server/src/limits.rs:72-74`). Rows are kept 90 days
(`limits.rs:76`, pruned at `invites.rs:1376`). Nothing reads the log for a person. The app has no instance-admin role:
operator views are server CLI subcommands run through `just` over ssh (`storage`, `versions`, `reports`;
`server/src/main.rs:10-58`, `justfile:220-229`).

**Decide**
1. Where does the view live?
   - a. A CLI subcommand `invite-failures` plus a `just invite-failures` recipe, like `just storage`.
   - b. An in-app list for server owners.
   - c. A weekly summary posted somewhere.
   - **Recommended: a.** Matches every other operator view; no admin role, no UI, no protocol change.
2. What does it show?
   - a. Grouped by source (address, and account when signed in): count by kind, first and last seen, the last user
     agent, and whether it's blocked right now; sorted by count; `--days N` (default 30).
   - b. The raw rows.
   - **Recommended: a**, with `--raw` for the rows. Codes are shown cut to 4 characters (a typo'd friend's code is
     still a code).
3. Hide friends' honest mistakes?
   - a. Show `expired` / `used_up` / `revoked` separately from `unknown` / `trap` (the suspicious ones), suspicious first.
   - b. Only `unknown` and `trap`.
   - **Recommended: a.** An old link failing over and over is useful to know too (someone needs a new invite).

**Work:** `server/src/servers/invites.rs` (a `failure_report(db, since)` query + formatter, unit tests on a seeded
table), `server/src/main.rs` (subcommand, read-only DB like `storage`), `justfile` (recipe), `deploy/README.md` (one
line). No migration, no protocol change. **Size S. Risk: low** (read-only).

**Owner:** none.

---

## #426 DND per person / unread filters / channel order / view-once: follow-ups

**What it is:** leftovers from the personal batch (#424).

**Current state**
- Per-person DND for ringing calls and go-lives: done (`5072b29f`, #491).
- Migration 0062 rollback note: done (`server/migrations/0062_personal_batch.sql:4-5`).
- **Collapsing** already exists for categories (`client/ui/src/lib/sidebarSections.svelte.ts`, used at
  `client/ui/src/components/ChannelList.svelte:544-546`): a collapsed category still shows the channel you're on,
  unread unmuted ones and your voice channel. So "collapse" is covered; **hiding** a single channel isn't.
- Personal order is `channel_orders.body` (JSON, `0062_personal_batch.sql:34`), protocol `ChannelOrder`
  (`protocol/src/rest.rs:1024-1028`), server `server/src/servers/personal_order.rs`.
- Archived channels already render as a collapsed "Archived" group at the bottom (`ChannelList.svelte:525-527`): a
  ready-made pattern for "Hidden".
- Unread filters for the channel list: unspecified. Muting a channel already removes its unread dot
  (`ChannelList.svelte:612`, `class:unread … && !muted`).
- View-once text: not built.

**Decide**
1. Hide channels in your personal order?
   - a. A "Hide" item in a channel's menu; hidden ones go to a collapsed "Hidden" group at the bottom (like
     Archived), synced through your personal order to every device. An unread mention still shows the channel.
   - b. Per device only (local storage).
   - c. Drop it: mute + collapse cover it.
   - **Recommended: a.** It reuses the Archived pattern and the existing sync, and it's the one piece of
     the bullet that mute and collapse don't already cover.
2. Channel-list unread filters?
   - a. Drop: muting already removes the dot, and the inbox has saved filters (#307).
   - b. A "Only unread" toggle on the channel list.
   - **Recommended: a.** No one has said what it would filter that mute doesn't.
3. View-once text?
   - a. Drop: the text would have to be hidden in search, previews, notifications, replies, forwards, the inbox and
     the scheduled list, for a promise a screenshot breaks anyway.
   - b. Design it properly (M-L).
   - **Recommended: a.** Files are the thing people send view-once.

**Work (if recommended):** protocol: `ChannelOrder` / `ChannelOrderRequest` gain `hidden: Vec<ChannelId>`
(`#[serde(default)]`, so older clients and stored bodies keep working); server: clean `hidden` like the rest in
`personal_order.rs` (this server's live channels, each once); client: menu item, a "Hidden" group in
`ChannelList.svelte` built like Archived, regenerate ts-rs types. No migration (the body is JSON). **Size S. Risk:
low**; watch that a hidden channel with a mention still shows (same rule as collapsed). Then close #426.

**Owner:** none.

---

## #291 Per-person storage quotas for attachments

**What it is:** a cap on how much one person can keep in attachments.

**Current state:** limits are per file and server-wide only: 50 MB per kept file, 2 GB per temporary send, a 20 GB
cap on live temporary sends, 4 GB of one person's unsent big uploads (`protocol/src/rest.rs:2813-2827`, enforced in
`server/src/attachments/routes.rs:119-160`). Kept files have no cap. `just storage` reports by kind, not by person
(`server/src/attachments/storage.rs:27`). Out of scope in the attachments design
(`docs/superpowers/specs/2026-11-11-attachments-design.md:42`).

**Decide**
1. Cap at all?
   - a. Report first: add a "by person" table to `just storage` (top 10: kept bytes, temp bytes, file count). Cap
     only if someone's share looks wrong.
   - b. A hard cap on kept files per person (for example 5 GB), refused at upload start with a clear message.
   - c. A cap plus a usage meter in Settings.
   - **Recommended: a.** Nobody knows today whether one person is a problem; a report answers it in one run. The cost
     report already prints the monthly estimate.
2. If a cap comes later, what counts?
   - a. Kept files only (temporary sends already have their own room).
   - b. Everything.
   - **Recommended: a.**

**Work (if recommended):** `server/src/attachments/storage.rs` (a per-person query on `attachments` by `user_id`,
split by `expires_at IS NULL`), `format_report`, test. No migration, no protocol change. **Size S. Risk: low.**
Keep #291 open (parked) for the cap itself.

**Owner:** run `just storage` after the deploy and decide whether a cap is needed.

---

## #412 Scheduled messages: schedule attachments

**What it is:** let a scheduled message carry files.

**Current state**
- Everything else in #412 is done: GIPHY links post as GIFs (#526), missed reminders on next launch and Remind me
  in quotes/clips (`c74792a7`), DM-block re-check (`71dd8fae`).
- Scheduled messages are text only by design (`server/src/scheduled.rs:3-4`); posting sends `attachments: vec![]`
  (`scheduled.rs:384`). Table: `server/migrations/0052_scheduled_reminders.sql:11-22`. Up to a year ahead
  (`protocol/src/rest.rs:1630`).
- The composer refuses: "Files can't be scheduled…" (`client/ui/src/components/Composer.svelte:380-386`).
- Why it's not trivial: an unsent upload lives 24 h (`server/src/attachments/mod.rs:24`). `claim` refuses older ones
  (`mod.rs:343-376`), the sweep deletes them (`server/src/attachments/sweep.rs:35-44`), and the open-upload count and
  temp room only count the last 24 h (`attachments/routes.rs:119,146`).

**Decide**
1. Which files can be scheduled?
   - a. Normal (kept) files only: no big temporary sends, no view-once.
   - b. Everything.
   - **Recommended: a.** A temporary send's expiry and the 20 GB temp room are counted from upload; holding one for
     months breaks both. View-once can come later if asked.
2. How is a file held?
   - a. A new column `attachments.scheduled_id` (references `scheduled_messages`, `ON DELETE SET NULL`). Saving a
     scheduled message with files claims them (same checks as a send: mine, this channel, stored whole); held rows
     are skipped by the sweep and the open-upload count; posting passes them to `send_as` with a "held by this
     scheduled id" pass in `claim`.
   - b. The client keeps the file and uploads at send time.
   - **Recommended: a.** b fails whenever the app is closed at send time, which is the whole point of scheduling.
3. A limit on held files?
   - a. Per person: at most 1 GB held and 20 scheduled messages with files (a guess, not measured; it bounds what a
     forgotten schedule costs).
   - b. No extra limit (each message is already 10 files × 50 MB).
   - **Recommended: a.**
4. Editing and deleting.
   - a. Edit can remove files but not add them; deleting the scheduled message, or it failing for good and then being
     deleted, deletes its files (released files go back to unsent and the sweep takes them).
   - b. Edit can add files too.
   - **Recommended: a.** Adding means a second claim path in edit for little gain; delete and reschedule works.

**Work (if recommended):** migration (one column + index, constant default, no rebuild); protocol:
`ScheduleMessageRequest.attachments: Vec<AttachmentId>` and `ScheduledMessage.attachments: Vec<Attachment>`
(`#[serde(default)]` both ways), `EditScheduledRequest.remove_attachments`; server: `scheduled.rs` (create, edit,
remove, `post_one`), `attachments/mod.rs` (`claim` held pass), `sweep.rs` (skip held), `routes.rs` (counts skip
held), `storage.rs` (a "held for scheduled" line); client: lift the composer refusal for kept files, show file chips
in the scheduled list. Tests: the sweep keeps a held file past 24 h, delete releases it, post sends it, a temp send is
refused. **Size M. Risk: medium** (touches the sweep that deletes objects: tests must prove a held file is never
swept, and a released one is).

**Owner:** Windows check: schedule a message with an image 5 minutes out, quit Pulse, see it post with the image.

---

## #74 Quick reply from a notification

**What it is:** type a reply in the desktop notification without opening Pulse.

**Current state:** notifications are message toasts with a click that opens the conversation
(`client/src-tauri/src/notify.rs`, Windows `client/src-tauri/src/notify/windows.rs:72-96`, toast XML
`client/src-tauri/src/notify/toast.rs:90-99`, Linux D-Bus `client/src-tauri/src/notify/linux.rs:123`, actions
`["default","Open"]`). Quick reply is a non-goal of `docs/superpowers/specs/2026-10-30-os-notifications-design.md:24`
("maybe later"). Pulse has no background service, so this is only while it's running (minimised or behind).

**Decide**
1. Which platforms?
   - a. Windows only (toast `<input>` + a Reply action; the in-process `Activated` handler gets the typed text);
     Linux keeps Open.
   - b. Windows and Linux (Linux `inline-reply` works only on some notification servers: KDE, swaync; GNOME has none).
   - **Recommended: a.** Windows is the primary platform; Linux can follow with a capability check.
2. Where does the reply go?
   - a. Through the offline outbox (`client/src-tauri/src/outbox.rs`) as a normal send in that conversation (a reply
     to that message in a thread or quote replies panel; plain in a DM).
   - b. A direct REST call.
   - **Recommended: a.** Retries and the nonce come for free; it shows in the chat like any send.
3. When is the reply box offered?
   - a. DMs, groups and mentions only; never when "hide message text" is on (the reply would be blind).
   - b. Every notification.
   - **Recommended: a.** Those are the ones people answer from a toast.
4. Mark as read?
   - a. Replying marks the conversation read; no separate "Mark read" button.
   - b. Also a "Mark read" button.
   - **Recommended: a.** One button keeps the toast small.

**Work (if recommended):** `toast.rs` (XML with `<actions><input id="reply" type="text"/><action content="Reply"
arguments="reply" hint-inputId="reply"/></actions>`, tests), `windows.rs` (read `ToastActivatedEventArgs.UserInput`,
emit a new `pulse://notification-reply` with channel, thread and message ids plus text), the page
(`client/ui/src/lib/notify.ts`) routes it to the send path; the notice gains a `can_reply` flag. No server change,
no migration. **Size M. Risk: medium**: toast input behaves differently for unpackaged apps (AppUserModelID from the
Start menu shortcut; a dev run borrows PowerShell's, `notify.rs` `POWERSHELL_APP_ID`), so it can only be proven on
Windows.

**Owner:** Windows test with two accounts: sam messages alex while alex's Pulse is minimised; alex replies from the
toast; check it lands once, and that the toast doesn't offer a reply with "hide message text" on.

---

## #283 Per-voice-channel music mode (no voice processing)

**What it is:** send music or an instrument into a call without the voice processing wrecking it.

**Current state**
- Mic chain: APM → denoiser → tone → gain → dynamics → limiter → gate (`client/src-tauri/src/voice/processor.rs:1,
  174-201`), all from the person's own Voice & Audio settings.
- Mic publish: `dtx: true, red: true`, mono, at the channel bitrate capped at 128 kbps
  (`client/src-tauri/src/voice/mod.rs:3425-3446`). Changing DTX/RED means a republish.
- Stream audio already publishes with `dtx: false, red: false`, stereo, 128 kbps
  (`client/src-tauri/src/stream/audio.rs:157-166`): the "share a program's sound" path is already music-shaped.
- Measured in #75 (issue comment): above 256 kbps with RED on sends about 260 kbps; RED off gave a bimodal ceiling.
  Stereo mic isn't available from vendored LiveKit (#587).

**Decide**
1. Whose setting is it?
   - a. A per-person "Music mode" toggle in the call controls: while on, your mic skips denoise, echo cancellation,
     auto gain, dynamics and the gate, and republishes with DTX and RED off; off again restores your settings. Others
     see a small note on your tile.
   - b. A per-channel setting (the issue as written): everyone publishing there loses processing.
   - c. Don't build: share the music player's sound through stream audio, which is already unprocessed stereo.
   - **Recommended: a.** One person plays music; making a whole channel unprocessed hurts everyone else's voice
     (keyboards, fans, echo). It also avoids the "why did my settings stop applying" UI the issue worries about.
2. Stereo and bitrate?
   - a. Mono, the channel's bitrate (up to 128 kbps): no new transport work.
   - b. Stereo at up to 256 kbps: needs a 2-channel mic source (#587) and the bimodal ceiling pinned down.
   - **Recommended: a.** Ship the processing switch; stereo is a separate, riskier step (keep parked).
3. Echo when someone uses speakers?
   - a. Show a one-line warning when turning it on ("Use headphones: echo cancellation is off").
   - b. Keep echo cancellation on in music mode.
   - **Recommended: a.** AEC is part of what mangles sustained notes.

**Work (if recommended):** core: a `music` flag on the mic chain that bypasses stages in `processor.rs` (the
denoiser can idle as it does when muted), a `mic_publish_options(kbps, music)` variant in `voice/mod.rs` and a
republish on toggle; command + event; UI: a toggle in the call controls, a tile note, and the warning. Protocol: a
`music` bit in the voice state others see (gateway event field, `#[serde(default)]`). No migration. **Size M. Risk:
medium**: the republish must not drop the call or trip the self-heal (#793), and the mic test should reflect it.

**Owner:** Windows ear test: play a song through speakers into the mic and an instrument with headphones, mode on and
off, listened to from a second account.

---

## #136 Volume mixer: let Clips go above 100 %

**What it is:** Clips' volume stops at 100 % while every other notch goes to 200 %.

**Current state:** the cap is `max: 100` on the Clips notch (`client/ui/src/lib/mixer.ts:45`), applied as
`Math.min(1, percentToGain(pct))` on the `<video>` (`client/ui/src/lib/clipPlayback.svelte.ts:28`). Clips play from
signed R2 links with no CORS rule (`deploy/README.md:476-477`), so a WebAudio gain would play silence; the owner
deferred the CORS rule (19 Nov). Clip export re-encodes audio to AAC through an ffmpeg filter graph
(`client/src-tauri/src/clips/encode.rs:120,247,277`); sharing clips is Windows-only.

**Decide**
1. How?
   - a. Make clips loud enough at the source: add loudness normalisation (ffmpeg `loudnorm` to about -16 LUFS,
     true-peak -1.5 dB) to the clip encode's audio graph. New clips only; the 100 % cap stays.
   - b. The R2 CORS rule plus WebAudio (`createMediaElementSource` → gain → limiter), with a Linux (GStreamer) and
     Windows (WebView2) spike first.
   - c. Close: nobody has complained since the mixer shipped.
   - **Recommended: a**, if quiet clips are the actual complaint; otherwise c. a needs no bucket change and no
     WebAudio risk on WebKitGTK (which has crashed the web process before, `client/src-tauri/src/sounds.rs:1-2`).
2. Old clips?
   - a. Left as they are.
   - b. A one-off re-encode.
   - **Recommended: a.** Clips are short-lived chatter.

**Work (if a):** `clips/encode.rs` `graph()` appends `loudnorm=I=-16:TP=-1.5:LRA=11` on the audio chain (single
pass), the graph-string tests at `encode.rs:625,639` updated. No server, protocol or migration. **Size S. Risk:
low-medium**: single-pass loudnorm can pump on very dynamic audio; check one gameplay clip by ear.

**Owner:** Windows: make a clip from a quiet recording and a loud one; compare.

---

## #71 Yearly awards show

**What it is:** "most time in voice, most streamed, and so on", once a year.

**Current state:** the design said it "needs extra tracking" (`docs/superpowers/specs/2026-10-22-quotes-design.md:44`),
but the data is mostly there already, kept forever with timestamps:
- time in voice: `voice_sessions` (`server/migrations/0001_init.sql:145-151`, never pruned);
- time streamed: `stream_sessions` (`server/migrations/0015_badges.sql:30-36`);
- Steam unlocks with rarity and 100 %s: `steam_unlocks` (`server/migrations/0043_steam.sql:43-52`);
- quotes, quote awards and Quote of the Year wins (`server/src/quotes/awards.rs`, `server/src/qoty/`);
- messages and reactions per server.

Gaps: rows of a hard-deleted channel go with it (`ON DELETE CASCADE`); DMs aren't counted (and shouldn't be). Pulse's
history starts in October 2026, so a "2026" show covers about three months.

**Decide**
1. What is it?
   - a. A "Pulse Wrapped" card per server: a system message with 6-8 categories, each a winner and a runner-up,
     posted when triggered.
   - b. A live event like Quote of the Year, with voting categories.
   - c. Each person's own private recap only.
   - **Recommended: a.** Uses the system-message card pattern (`server/src/messages/system.rs`, as `QotyCard`); no
     voting machinery.
2. Categories (pick 6-8)?
   - Recommended set: most time in voice; longest single call; most hours streamed; most messages; most reactions
     received; most quote awards; rarest Steam unlock; most 100 %s. All from data above, server members only, server
     activity only.
3. How does it get posted?
   - a. The owner runs `just awards <server> 2026` (preview), then `--post` into a channel they pick.
   - b. Automatically on 31 December.
   - **Recommended: a.** One post a year doesn't need a timer, and the preview catches a silly result.
4. People who hide their games?
   - a. Leave them out of the Steam categories.
   - b. Include them (badges already show to everyone).
   - **Recommended: a.** Matches "hide what I'm playing" keeping new posts about you out.

**Work (if recommended):** server: a `wrapped` module with one query per category over a year range, a CLI
subcommand (preview / post), a `WrappedCard` system payload; protocol: the card type (older clients show its fallback
text); client: a card component (art direction: the owner's call, or reuse QotY's layout). No migration. **Size M.
Risk: low** (read-only queries plus one post). Worth building before 31 December if wanted for 2026.

**Owner:** approve the category list; run the post on the day.

---

## #70 Import the old Discord quote history

**What it is:** bring the old Discord quotes into Pulse's quotes channel.

**Current state:** the door is open. Plain-name speakers and speaker links exist (`server/src/quotes/links.rs`,
design §3.4 at `docs/superpowers/specs/2026-10-22-quotes-design.md:129-137`); `quotes.said_on` backdates a line
(`server/migrations/0008_quotes.sql:44-49`), and the year is `COALESCE(said_on, posted_on)`. The owner said "not now,
kept" on 2 Dec.

**Decide**
1. Source format?
   - a. A DiscordChatExporter JSON export of the old quotes channel.
   - b. Copy-paste text.
   - **Recommended: a.** It keeps dates and authors; text loses them.
2. How are lines parsed into speakers?
   - a. Expect the common "quote" - name format, flag anything that doesn't parse into a review file the owner edits,
     then import.
   - b. Import each Discord message as a single unattributed line.
   - **Recommended: a**, but this can only be settled by looking at the export.
3. How does it run?
   - a. A server CLI subcommand `import-quotes <server> <file> --dry-run` (preview, then for real); posted as the
     server's system author with `said_on` set; plain-name speakers that people then link.
   - b. Through the API as the owner.
   - **Recommended: a.** One transaction, idempotent on Discord message id, no rate limits.
4. Should imported quotes count for Quote of the Year and badges?
   - a. QotY years only (by `said_on`); no badge credit, no awards backfill.
   - b. Everything.
   - **Recommended: a.** Badges are earned in Pulse.

**Work:** importer + parser + dry-run report, M. Migration likely (a `quotes.imported_from` id for idempotency).
**Not ready**: the parser depends on the real export.

**Owner:** export the channel (DiscordChatExporter, JSON) and hand it over privately (never committed: real names).

---

## #438 Hide what I'm playing: badges that reveal activity

**What it is:** the last open bullet: a gentler way for badge and stat progress not to reveal game activity to
people you hide your games from.

**Current state:** everything else is done or dropped (`ed954fd1` … `6c47c047`; Steam-only invites dropped 2 Dec).
Owner decisions: hiding covers only your live game and keeps new posts out of servers with hidden people
(`6c47c047`); badges show to everyone (`7dcfb286`, 17 Nov: "a vanishing badge is a clearer tell than one ticking
up").

**Decide**
1. What now?
   - a. Close: the owner's 17 Nov reasoning already answers it.
   - b. Delay visible badge/stat changes from games by a day for hidden viewers.
   - c. A per-person freeze of game-derived badges while you hide.
   - **Recommended: a.** b and c add per-viewer state to the badge engine for a leak that's at most "they earned an
     achievement sometime today".

**Work:** none. **Owner:** none.

---

## #388 Ideas kept for later: Twitch live, Last.fm, Just watched

**What it is:** three integration ideas from the 16 Nov research.

**Current state:** none started. Twitch appears only as a link embed (`server/src/embeds/providers.rs`); no Last.fm or
Letterboxd/Trakt/Jellyfin code.

**Decide**
1. What now?
   - a. Stay parked, as written (each says "if": someone streams, people want a chart, a Jellyfin server exists).
   - b. Spike the Last.fm weekly chart (S, needs a Last.fm API key and people linking accounts).
   - **Recommended: a.** None of the "if"s have happened.

**Work:** none. **Owner:** none.

---

## Suggested order for a night of building

Owner first (five minutes, any time): set the R2 bucket lock (#350), check healthchecks.io and close #85, close #793
and #438, add the Deadlock key and close #402.

Then, smallest and safest first so a short night still lands something:

1. **#485** invite failures report (S, server CLI only, read-only).
2. **#291** per-person lines in `just storage` (S, read-only). Ships with #485 in one deploy.
3. **#350** docs (S): bucket-lock step, stale #298 line, SECURITY.md note.
4. **#426** hide channels (S, protocol field + UI; no migration).
5. **#136** loudness at clip encode (S, client only; needs the owner's Windows check before release).
6. **#412** scheduled attachments (M, migration; the one with real data risk, so it gets the fresh hours and full
   tests around the sweep).
7. **#71** Pulse Wrapped (M) if it's wanted for 31 December; otherwise after the two below.
8. **#74** quick reply and **#283** music mode (M each, Windows-only proof): build on a branch, merge after the
   owner's Windows tests.

**#70** waits on the Discord export; **#388** stays parked.

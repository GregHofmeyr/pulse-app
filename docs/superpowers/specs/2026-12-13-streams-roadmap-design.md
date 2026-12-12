# Streams: roadmap and the next push

Status: design for review. Date: 2026-12-13. Read against `origin/develop` at `e8e9e410`.

Covers the parked stream issues (#64, #65, #66, #61, #67, #148, #228, #342, #344, #480, #766, #59, #345) and camera
tiles (#68). It maps what exists, rates each issue, groups them, and designs the next push in enough detail to plan
from. Inputs: `2026-10-15-screenshare-design.md` (the original spec, "the spec" below),
`research/screenshare-deep-summary.md` and its reports, `2026-11-06-stream-audio-design.md`,
`2026-12-08-multi-watch-design.md`, and the code.

## Why

Streaming works and the group uses it: Go Live, watch up to four at once (#62), ghosts, stream sound per app, a
reconnecting share (#343). What's parked is the part of the spec that makes a stream **look after itself**: lowering
quality when the PC struggles, saying whose fault a freeze is, and changing quality without Stop + Go Live. Those are
pains 1 and 2 from the spec (the streamer's game FPS, viewers' stutter). The rest is polish, sound, Linux and cameras.
The owner wants to pick the next push; this says which and why.

## 1. What the stack does today

### 1.1 The pipeline

```
 STREAMER (Windows)                                   SERVER                    VIEWER (Windows)
 ┌───────────────────────────────────────────┐                                  ┌──────────────────────────────┐
 │ WebView2 browser proc: WGC capture,       │                                  │ #v (JS): subscribe 1 layer   │
 │   GPU readback + CPU convert (not 0-copy) │        LiveKit SFU               │   GPU proc: HW H.264 decode  │
 │ GPU proc: Media Foundation H.264 (NVENC)  │──#v──▶ room <ch>~s  ──1 layer──▶ │   renderer: <video> paint    │
 │   up to 3 simulcast layers                │        forwards only,            │                              │
 │ renderer: livekit-client, stats, preview  │        picks a layer per         │ #a (Rust): Opus decode,      │
 │ pulse-app (Rust) #a: WASAPI loopback →    │──#a──▶ viewer, dynacast   ──#a──▶ │   downmix to mono, voice     │
 │   summer → Opus stereo 128 kbps           │        pauses unused layers      │   mixer → speakers + AEC ref │
 └───────────────────────────────────────────┘                                  └──────────────────────────────┘
                    REST + gateway: go_live / watch / preview PUT / StreamStarted|Updated|Ended|ViewersChanged
```

### 1.2 Where it lives

| Step | Where | Notes |
|---|---|---|
| Pick a source | `client/ui/src/lib/stream/room.ts:154-185` | `createScreenTracks`, capture opened at up to 60 fps, `crop-and-scale`; window grows for the picker (`src-tauri/src/stream/mod.rs:253`) |
| Go Live dialog | `components/GoLiveDialog.svelte:175-186` | Resolution 720/1080/1440, fps 15/30/60, Sound, Allow ghosts. Remembered (`prefs.ts:139-157`) |
| Encoder settings | `lib/stream/encodings.ts:1-55` | Bitrate table; **15 fps = text** (`contentHint 'detail'`, `maintain-resolution`), else `motion` / `maintain-framerate` |
| Capture narrowed | `encodings.ts:53`, `room.ts:198-201` | `applyConstraints({height max, frameRate max})` at publish (#340); logs what the capture delivers |
| Publish | `room.ts:196-212` | H.264, simulcast, `screenShareEncoding` + layers. No profile preference in the client |
| Simulcast layers | `encodings.ts:14-30` | 720p share: 360p30 (500 kbps) + top. 1080p/1440p: 360p30 + 720p30 (1.5 Mbps, 1 Mbps at 15 fps) + top |
| Server codecs | `deploy/livekit.yaml:31-44` | Full default list plus strict H.264 Main `4d001f` and Baseline `42001f` (the NVIDIA fix) |
| Encoder check | `lib/stream/diag.svelte.ts:82-101`, `stats.ts:164` | 5 s in, then every 30 s; software encoder → "GPU encoder not in use" on the card (`LiveCard.svelte:75`) |
| Diagnostics | `diag.svelte.ts:22-63`, `stats.ts`, `StreamDiagOverlay.svelte` | getStats every 5 s (2 s with the overlay on); a `share:` log line per sample; overlay is a Settings → Advanced toggle |
| Preview image | `stream.svelte.ts:385-418` | 480×270 WebP every 15 s; capture attached per shot only (#766/#769) |
| Own preview | `LiveCard.svelte:30-36`, `ownCapture.ts:9-34` | Plays only while on screen and the page is visible (#769) |
| UI freeze while live | `stream.svelte.ts:366-378` | `.streaming` class pauses CSS animation and animated emoji |
| Reconnect | `stream.svelte.ts:276-315` | Republish on a new `#v` with backoff for 50 s (#343) |
| Stream sound capture | `src-tauri/src/stream/loopback.rs`, `plan.rs`, `procs.rs` | WASAPI process loopback per process, summed (`summer.rs`); sender thread sleeps 10 ms (`loopback.rs:21,73`) |
| Stream sound publish | `stream/audio.rs:152-170` | Stereo Opus 128 kbps, no DTX, no RED (#587, #598) |
| Stream sound playback | `stream/audio.rs:383-399, 449` | Received as stereo, **downmixed to mono** for the voice mixer; mixer writes mono to L and R (`voice/mixer.rs:753`) |
| Watch | `room.ts:226-277`, `stream.svelte.ts:598-666` | Subscribes on the **low** layer, re-aims after the first frame (`applyLayer`, `:497-500`) |
| Layer choice | `viewer.ts:93-98`, `fit.ts` | Full view → high; tile → the layer its size needs (#582), capped at medium when >1 watched (#62); Data saver → low |
| Server state | `server/src/streams/state.rs:278-291`, `routes.rs:182-218` | A second `go_live` is an **update** (keeps viewers, sends `StreamUpdated`); limited by `mutate_user` (30 burst, 2/s) |
| Ghosts | `server/src/streams/ghosts.rs`, `ghost_ids.rs` | Per voice channel: any voice-only stream there removes every ghost (#148) |
| Minimised | `src-tauri/src/webview_memory.rs:102-116` | Rust already sees minimise (for the memory target). Watched streams **don't** pause |

### 1.3 Who pays CPU where

- **Streamer, measured** (#766, i5-10400F, max quality, 5 min, % of one core): WebView2 browser 32.8 avg / 48.4 max
  (capture and the readback), renderer 28.0 / 68.4 (livekit-client, stats, the preview and the UI), GPU process
  12.9 / 23.1 (hardware encode), pulse-app 9.9 / 26.9 (voice plus stream sound). Total 83.7 % of a core, about 7 % of
  the whole CPU. Steady, no memory creep. #769 has since removed the hidden full-rate `<video>`; not re-measured.
- **Game FPS cost: never measured.** The spike's S2 (PresentMon in a real game) has no results document in the repo.
  This is the number pain 1 depends on. *Guess:* small on the NVIDIA desktops, largest on the Ryzen 5 1600 + 3050.
- **Viewer: not measured.** Expected: hardware decode in the GPU process per watched stream (up to 4), the renderer
  painting the `<video>`s, Rust decoding stream sound.
- **Server: estimated, not measured.** 25-45 % of one OCPU for 2 streams × 6 viewers at 1080p60 (research). The SFU
  forwards packets; it never transcodes.

### 1.4 What #344 and #342 already got

- #344 (4) the hidden preview `<video>` is fixed (#769). The own preview still plays while Pulse is visible but
  unfocused (the spec said "focused only"): left as an open question below.
- #344 (1) half done: #582 added the middle layer for 1080p/1440p. Starting on the target layer is still open.
- #342 sending is done: stereo, 128 kbps, the `stereo=1` SDP fix (#587, #598,
  `vendor/livekit/src/rtc_engine/peer_transport.rs:397-408`). Still open: the **receive** path is mono, and the
  sender's 10 ms `thread::sleep` (15.6 ms on a default Windows timer) sends in bursts.

## 2. The issues, one by one

Value is to the group (everyone on Windows 11, NVIDIA, 50 Mbps+ upload, games first). Size: S ≈ a day or two, M ≈ a
week, L ≈ more.

| # | What | Value | Size | Risk | Depends on | Windows testing |
|---|---|---|---|---|---|---|
| **#66a** | Change resolution / fps / Game-Text while live | **High**: today a change means Stop + Go Live, which kicks every viewer back to "stopped streaming" | S-M | Medium: `setParameters` racing livekit-client's dynacast; layer sizes after a change | — | Yes: picture during a change, capture rate after it |
| #66b | Upload test + 70 % cap | **Low**: upload is 50 Mbps+, the largest preset 12 Mbps. Congestion control already backs off | S | Low | — | Little |
| **#64** | Automatic step-down | **High** for the weak PC, unknown for the rest (S2 never ran) | M | Medium: false triggers lower quality for nothing | #66a | **Yes, essential**: thresholds can only be tuned on real games |
| **#65** | Health dots + "whose fault" + stats overlay | **High**: "is it me or them?" is the most asked thing in a stutter | M | Low-medium: wrong blame is worse than none | Shares signals with #64 | Yes: shaped network (loss, bandwidth) and a loaded PC |
| #344.1 | Subscribe on the target layer first | Medium: no soft-then-sharp jump, one fewer keyframe request | S | Low | — | Light |
| #344.2 | Game / Text toggle | Medium: text at 30 fps today gets `motion` and goes blurry | S | Low | Folds into #66a | Light |
| #344.3 | Prefer H.264 Main in the client | Low-medium: the server offers Main; whether Chromium picks it is unverified | S | Low | — | Yes: read `encoderImplementation` and the SDP on each GPU |
| #344.5 | Viewer `jitterBufferTarget`, glass-to-glass in the overlay | Low: delay isn't the complaint | S | Medium (more freezes if too low) | #65 overlay | Yes |
| #344.6 | Ghosts see a voice-only stream briefly | Low: rare, needs a modified client | S | Low | Pairs with #148 | No |
| #342 | Stereo receive through the mixer; send pacing | Medium: story games and music in stereo; viewers hear mono today | M | **Medium-high**: touches the voice mixer and the echo canceller's reference | — | Yes: speakers + echo, headsets, Sonar 7.1 |
| #228 | Several apps by hand, per-app volume in the stream | Low-medium: "This app" and "Everything except Pulse" cover most | M | Medium | stream-audio plan | Yes |
| #480 | Minimised UWP app found by AppUserModelID | Low: rare (Store games minimised at Go Live) | S | Low | — | Yes: a Store app |
| #61 | Pop-out window | Medium: second-monitor watching | M | Medium: a second WebView2 page, `#v2` tickets, ghost accounting | Multi-watch (done) | Yes: second monitor, the handover blip |
| #67a | Pause watched streams after 5 s minimised | Medium: frees decode and download for a viewer who alt-tabs to a game | S | Low | Rust already sees minimise | Yes |
| #67b | WebGL Lanczos/FSR upscaling | Low: only helps when the layer is smaller than the tile | M | Medium (GPU cost on the viewer) | — | Yes |
| #67c | A/V sync correction | Unknown: never measured (spike S9) | S to measure, M to fix | Low | — | Yes: measure first |
| #67d | Opt-in AV1 | **Very low**: the 2080 Ti can't decode it | M | Medium | — | Yes |
| #148 | Ghosts per stream, not per channel | Low: two streamers, one voice-only, at once | M | Medium: privacy if it fails open | Track subscription permissions (both SDKs have them: `vendor/livekit/src/room/participant/local_participant.rs:761`) | Light |
| #766 | Profile the capture path | **Pre-work**: decides whether step-down's fps rung also narrows capture | S (owner runs a script) | None | — | **Only** Windows |
| #59 | Watch on Linux | Low for the group, real for the owner's own desktop | L | High: a second video stack (Rust decode → WebSocket → WebGL2) | Probably #86 (SDK upgrade) | Linux only |
| #345 | Go live from Linux | Low for the group | L | High: PipeWire portal, a Rust publish path with no hardware encode | #86 | Linux only |
| #68 | Camera tiles | Unknown: depends on whether the group wants cameras at all | L | Medium: privacy (ghosts), grid layout | The `#v` publish path, #582 fit | Yes: webcams, CPU with 6 cameras |

## 3. Clusters

Build these together; each shares code and a test session.

1. **Adapt and explain** (#66a, #64, #65, #344.1-3): the streamer's stats sampler, a "retune" path that changes
   encodings live, one set of strain signals feeding both the step-down and the health dot, a health field in
   `StreamInfo`. One Windows test session tunes both. **Pre-work:** #766's four measurements.
2. **Viewer comfort** (#67a minimise pause, #61 pop-out, #344.5, #67c measure A/V sync): all about the watching side
   and its `<video>`s; pop-out and minimise pause both need "this view is hidden" plumbing.
3. **Stream sound** (#342 receive + pacing, #228, #480): all in `stream/audio.rs`, `loopback.rs`, `plan.rs` and the
   mixer. One Windows audio test session.
4. **Ghost correctness** (#148, #344.6): track subscription permissions on `#v` and `#a`. Do it with cameras if
   cameras go in the stream room (§5 says they shouldn't, so this stays small and separate).
5. **Linux** (#59, #345): their own push, after #86.
6. **Cameras** (#68): its own push (§5).
7. **Drop or park harder:** #66b upload test (no value at the group's upload), #67d AV1 (blocked by the 2080 Ti),
   #67b upscaling (wait until the step-down shows how often a viewer sees a small layer).

## 4. The recommended next push: "Streams that adapt and say why"

Cluster 1. Three parts, in build order: **live retune** (#66a + Game/Text), **automatic step-down** (#64), **health**
(#65). Plus #344.1 (start on the target layer) as a warm-up, since it touches the same `room.ts`.

**Why this one:** it's the only cluster aimed at the group's two top pains, and the code is mostly there: the stats
sampler, the per-layer summaries, the `fpsNote` causes, the server's update path for `go_live`. What's missing is
acting on them. The other clusters improve things nobody has complained about yet.

### 4.0 Pre-work (owner, Windows, no code)

1. Run #766's four measurements (plan in PR #769's body). Item 1 decides **§4.1's capture rule**: if narrowing the
   capture to 30 fps barely lowers WebView2-browser CPU, the capture isn't slowed and the fps rung saves encode only.
2. Grep the `share:` lines in recent bug reports for `"note":"encoder-limited"`, `"capture-limited"` and
   `"network-limited"`. That shows how often strain happens in real sessions today, before thresholds are set.
3. If anyone is willing: one S2 run (PresentMon in a game, streaming vs not) on the weakest PC.

### 4.1 Live retune (#66a, #344.2)

**What it looks like.** The "You're live" card's `720p60` label becomes a button. It opens a small popover with the
Go Live dialog's controls: Resolution, Frame rate, and a new **Game / Text** toggle. Changes apply at once; the
viewers' picture carries on (a short softening, no "stopped streaming"). The Go Live dialog gets the same toggle.

- **Game / Text** replaces "15 fps means text". Game: `contentHint 'motion'`, `maintain-framerate`. Text:
  `'detail'`, `maintain-resolution` (fps drops before resolution does). **My call:** default Game; picking 15 fps in
  the dialog switches the toggle to Text once (it can be switched back), so today's behaviour is the default.
- **Data flow.** `streamApi.retune({res, fps, mode})` → `StreamRoom.retune` → (on success) `streamCmd.goLive` with the
  new settings (the server's existing update path; viewers get `StreamUpdated`) → `stream.live` updated → diag
  restarted with the new target fps.
- **`StreamRoom.retune(res, fps, mode)`** (in `room.ts`):
  1. `applyConstraints(captureConstraintsFor(res, fps))` on the live track. Raising works up to 60 fps because the
     capture was opened at 60 (`room.ts:51-53`). Log the `capture` line as publish does.
  2. `contentHint` set on the track.
  3. `sender.getParameters()`, then for each encoding by rid: `maxBitrate` and `maxFramerate` from
     `encodingFor`/`simulcastLayersFor`; `scaleResolutionDownBy = capturedHeight / layerHeight` (the low layer
     would otherwise follow the top down to 240p); `degradationPreference` on the parameters. `setParameters`.
  4. livekit-client serialises its own `setParameters` calls behind a private lock. Its dynacast path only flips
     `active` on the parameters it reads fresh (`node_modules/livekit-client/src/room/track/LocalVideoTrack.ts:753-790`),
     so our fields survive it, but two calls can still collide (`InvalidModificationError`). Retry once after 100 ms.
- **Fewer layers after a change.** A 1080p share stepped to 720p has a middle layer the same size as its top. Rather
  than disable it (dynacast would turn it back on), **viewers stop asking for it**: `layerFor` maps `medium` to
  `high` when the stream's current `settings.height` is 720. Nobody subscribes to it, so dynacast pauses it.
  The reverse (720p → 1080p) needs the middle layer to exist: a share published at 720p has only two encodings.
  **My call:** publish every share with three encodings (the middle one at 720p30 even for a 720p share; dynacast
  keeps it paused while no one asks for it), so any later resolution has its layers. Cost: none while paused.
  Builder checks this on Windows: a paused layer must show 0 fps in the `out` lines.
- **Protocol.** `StreamSettings` gains `content: Game | Text` (`#[serde(default)]` = Game), so viewers can show it
  and #67b can skip downscaling text later. Additive; older clients ignore it. No `PROTOCOL_VERSION` bump.
- **Guards.** No retune while `live.reconnecting` (a `go_live` update would flip the server's status to Live,
  `state.rs:288`). A retune during a retune supersedes it (the `generation()` pattern).
- **Out:** the upload test and the 70 % cap (#66b, see §6).

### 4.2 Automatic step-down (#64)

**What it looks like.** While live, when the PC can't keep up for 6 s, Pulse lowers one rung and shows a toast:
"Lowered to 30 fps to keep your game smooth. **Undo**". The card's quality label shows "720p30 (lowered)" with
**Try 60 again**. Settings → Voice & Audio (there is no Streaming section yet; **my call:** a "Streaming" group there rather than a new page): "Lower quality automatically when my PC struggles" (on by default).

- **Signals** (per sample, from `outboundSummary` on the top layer; sampling goes to every 2 s while live with the
  switch on, from 5 s today):
  - sent fps below 85 % of target **and** the capture isn't still (`fpsNote` already says `still`);
  - encode time above 70 % of the frame interval;
  - `qualityLimitationReason == 'cpu'`;
  - capture fps below 85 % of target with the source moving (capture-limited).

  **Strain** = any of these for 3 samples in a row (6 s). `network-limited` is **not** strain: that's the network,
  shown by the health dot, and the SFU already moves viewers to a lower layer.
- **The ladder.** Game: 60 → 30 fps, then 1440p → 1080p → 720p; floor 720p30. Text: fps only (60 → 30 → 15),
  resolution never. One rung per strain episode, then 20 s of cool-down before the next.
- **Undo** restores the previous rung and turns step-down off for the rest of this share. **Try 60 again** goes
  back up one rung and re-arms; a strain within 60 s steps down again and the button hides for the share. **My
  call:** no automatic step-up (the spec's rule): going up blind is how it would flap.
- **The state machine** is a pure function `step(state, sample, now) → {state, action}` in a new
  `lib/stream/stepdown.ts`, tested on recorded `out` summaries. Actions are `retune` (§4.1) and a toast.
- **Logging.** Every rung, undo and retry is a `share:` line with the signal that fired, so a bug report shows why.
- **If #766 item 1 says capture isn't slowed by narrowing**, the fps rung still helps the encoder; note it in the
  tuning results, no design change.

### 4.3 Health (#65)

**What it looks like.**

- **Streamer:** the card's red "live" dot becomes the health dot. Green: healthy. Amber/red with a cause line under
  the viewers: "Your upload is struggling" or "Your PC is struggling" (the latter next to the step-down state).
- **Viewer:** a small dot on each watched stream's tile and in full view's top bar, with a tooltip:
  "Smooth", "Your connection is struggling", "<name>'s upload is struggling", "<name>'s PC is struggling". **My call:**
  tiles show only the streamer's side (it comes free with `StreamInfo`); full view adds your own side, since only the
  focused watch runs inbound stats today (`syncInDiag`, `stream.svelte.ts:484-494`).
- **Stats overlay:** today's diagnostics overlay (`StreamDiagOverlay.svelte`) stays behind its Advanced toggle, and
  full view gains a **Stats** button that shows it for that view only, with the health sentence as its first line.

**Rules** (pure, `lib/stream/health.ts`, tested on fixtures):

- Streamer "your PC": the §4.2 strain signals (shared code). "Your upload": bitrate held under 70 % of target for
  10 s while the picture moves, round-trip time rising by 100 ms over its 30 s baseline, or loss above 2 % on
  `remote-inbound-rtp` (`outboundSummary` gains `lossPct`). Amber at one sample window, red at three.
- Viewer "your connection": freezes on a moving picture (`inboundTrouble`), loss above 2 %, or fps under half the
  stream's `settings.fps` while the streamer is green. Otherwise the streamer's health shows.

**Protocol.**

- `StreamInfo` gains `health: StreamHealth { level: good | strained | bad, cause: upload | pc | null }`,
  `#[serde(default)]` = good.
- A new gateway `ClientFrame::StreamHealth { channel_id, health }` (the `VoiceState` / `Idle` pattern,
  `protocol/src/gateway.rs:22-47`), sent on a change and held for at least 5 s before the next. Servers from before it
  ignore it. **My call:** a frame, not REST: it doesn't eat the `mutate_user` budget the retunes use.
- Server: accepts it only from the live streamer of that channel, stores it, and sends `StreamUpdated` (at most one
  per stream per 5 s). Health is never logged per change at info level (it would flood).

### 4.4 Start on the target layer (#344.1)

`room.watch(streamer, el, layer)` takes the first layer instead of always `low` (`room.ts:232,239`). The store passes
`layerFor(entry.view, entry.quality, fit, many)`; a watch opened straight into full view (toast, popover) asks for
high at once. Measure `first_frame` before and after (it's logged): a larger first keyframe may be slower to arrive.

### 4.5 Tests

- **Units:** `retune` encodings (scale factors per captured height, the three-layer rule, Game/Text); the step-down
  machine (ladder, cool-down, Undo locking it, Try again re-arming, Text never lowering resolution, no strain from a
  still screen or from the network); health rules on recorded `out`/`in` fixtures (from real `share:` lines in bug
  reports); `layerFor` mapping medium to high on a 720p stream.
- **Components:** the card's quality popover and its states (normal, lowered, retrying, reconnecting = disabled);
  the step-down toast with Undo; health dot wording on tile and full view; the Stats button.
- **Flow** (`streamFlow.test.ts`): a retune sends one `goLive` update and keeps viewers; a retune while reconnecting
  is refused; a step-down then Undo then strain does nothing.
- **Server:** `StreamHealth` from a non-streamer is ignored; the `StreamUpdated` debounce; `content` and `health`
  default when absent (an old client's `go_live`).
- **Windows (manual, the deciding test):**
  - retune 1080p60 → 720p30 → 1440p60 with a viewer watching: no black frame, no "stopped streaming", `out` lines
    show the new sizes and the paused middle layer at 0 fps;
  - the weak PC in a demanding game at 1440p60: does step-down fire, and before the game visibly stutters (spike
    S21)?
  - a shaped network on the streamer (clumsy: 2 % loss, then a 3 Mbps cap): "your upload", not "your PC"; on a
    viewer: "your connection", not the streamer;
  - a still desktop: no strain, green.

### 4.6 Build order

1. #344.1 (start on the target layer): small, alone.
2. `retune` in `room.ts` + Game/Text + `content` in the protocol + the card's popover.
3. Strain signals + step-down machine + toast + setting.
4. Health: protocol + server + streamer dot + viewer dot + Stats button.
5. Windows test session; tune thresholds; record the numbers in this file.

## 5. Camera tiles (#68): a sketch

**What it looks like.** A camera button in the call controls. On, your tile in the grid shows your camera (mirrored
for you) instead of your avatar; speaking rings, badges and the right-click menu stay. Others see your camera in your
tile with no Watch click: a camera is part of being in the call, unlike a stream. Full view of a stream shows cameras
in the bottom bar's people tiles.

**Reuses the publish path:** getUserMedia → livekit-client → hardware H.264 with simulcast (180p/360p/720p at 30
fps), the #582 fit observer to pick each tile's layer, dynacast to pause unused layers, the shell-owned `<video>`
pattern from multi-watch.

**Where it publishes.** The stream room `~s` is the obvious place (the `#v` connection exists) but **ghosts can
subscribe to anything in it**: an anonymous viewer could see a camera. **My call: a third room, `<channel>~c`**, with
tickets only for voice members (DM/group calls have no ghosts either way). LiveKit enforces it, as the voice/stream
split does, with no permission bookkeeping to fail open. Identity `<uid>#c`, `can_publish_sources: [camera]`,
`autoSubscribe` on (cameras are always shown) but layers capped by tile size. Cost: one more peer connection per
person while cameras are in use; the room exists only while someone's camera is on. The alternative (cameras in
`~s` with #148's subscription permissions) is listed for the owner below.

**Limits.** Windows only (WebKitGTK has no WebRTC, so Linux sees avatars). A cap on cameras decoded at once (**my
call:** all of them, but tiles off screen or in a scrolled bar unsubscribe). With a stream in full view, camera tiles
drop to the low layer. Camera off on minimise is not automatic (people keep it on while alt-tabbed).

**Size L.** Server: a room, tickets, webhook handling for `~c`, `camera` in voice state so others know to subscribe.
Client: `CameraRoom` (a slim `StreamRoom`), camera picker in Settings → Voice & Audio, tile rendering, the controls.
Tests: a ghost's ticket can't reach `~c` (integration, like the stream room's most important test), CPU with six
cameras on the weakest PC.

## 6. Non-goals

- The upload test and the 70 % cap (#66b): the group's upload is about 4× the largest preset, and congestion control
  already backs off. Keep the issue parked with that reason; revisit if someone with a slow uplink joins.
- Automatic step-**up**.
- AV1 (#67d) while the 2080 Ti is in the group.
- Upscaling (#67b) in this push.
- Linux watching or going live (#59, #345) in this push.
- Changing the source while live (spec §3.3's `replaceTrack`): not asked for; Stop + Go Live is fine there.

## 7. Open questions for the owner

1. **Pick the push.** This recommends cluster 1. If sound matters more to the group right now, cluster 3 (stereo
   stream sound) is the alternative; it's riskier because it touches the voice mixer.
2. **Can someone run the pre-work** (#766's measurements, and ideally one PresentMon run on the weakest PC)? Without
   S2 we're tuning step-down blind.
3. **Step-down on by default?** The spec says yes. With no S2 data, off by default for the first release (with the
   health dot saying "your PC is struggling" and offering it) is the cautious option.
4. **Game/Text:** keep "15 fps switches to Text" or make them fully independent?
5. **Own preview while unfocused:** #769 pauses it when hidden. Pause it whenever Pulse isn't focused (the spec's
   rule), or leave it?
6. **Do the friends want cameras at all?** If not, #68 stays parked. If yes: a separate `~c` room (my call) or
   cameras in the stream room behind subscription permissions (fewer connections, fails open if buggy)?
7. **Linux viewing (#59):** is the owner's own desktop reason enough for an L push, after #86?
8. **#66b:** close it as won't-do, or keep it parked?

## 8. Later (each already has an issue)

#61 pop-out, #67a minimise pause, #67c A/V sync measurement (cluster 2); #342, #228, #480 (cluster 3); #148 and
#344.6 (cluster 4); #344.3 H.264 Main preference and #344.5 jitter target (small, any time); #59, #345 (cluster 5);
#68 (§5). When this push merges, its own deferrals (thresholds left to tune, the three-layer check) get issues per
`CLAUDE.md`.

# Watch several streams at once (#62)

Status: design, approved approach A (extend the call view). Follows `2026-10-26-call-view-qol-design.md` §2.5, which
prepared the state for this and capped it at one.

## Why

The group watches several streams at once on Discord all the time: two or three friends each streaming a different
game, everyone else watching all of them, sound on for whichever they care about right now. In Pulse, Watch on a
second stream stops the first, so a game night with more than one streamer means switching back and forth. This makes
Pulse match the Discord habit.

## What it looks like (the owner's five states)

1. **Grid, people and streams.** Today's call grid; every watched stream plays live in its own tile. All tiles are the
   same size and the grid reflows as it does now (1, 2, 3 columns by width).
2. **Streams only.** The existing "Show non-streaming participants" toggle (call view §2.4) hides the user tiles; the
   stream tiles fill the stage as equal tiles.
3. **Focus one stream.** Clicking a watched stream's tile opens today's full view on it. The bar underneath shows the
   **other streams first, then the people**. Watched streams in the bar keep playing as small live tiles; clicking one
   moves focus to it (the one focused before drops into the bar). A stream you aren't watching shows its **Watch**
   button in the bar, as its grid tile does.
4. **Focus, bar hidden.** A new **Hide the bar** toggle in full view's top controls (beside Chat) hides the bottom
   bar, so the focused stream gets the room. The other watched streams keep playing (their sound too) while hidden.
   **My call:** remembered on this device, works the same in fullscreen, hides only the bottom bar (the top controls
   stay). Full view has no such control today (its bottom row of people always shows).
5. **3 and 4 fullscreen.** Full view's existing fullscreen button.

```
 state 1 / 2 (grid)                 state 3 (focus)                       state 4 (focus, bar hidden)
 ┌──────────┬──────────┐            ┌──────────────────────────────┐      ┌──────────────────────────────┐
 │ stream A │ stream B │            │                              │      │                              │
 │  ▶ live  │  ▶ live  │            │          stream A            │      │          stream A            │
 ├──────────┼──────────┤            │                              │      │                              │
 │ stream C │  (alex)  │            ├──────┬──────┬──────┬────┬────┤      │                              │
 │  Watch   │          │            │  B ▶ │ C    │ alex │ sam│ kim│      │                              │
 └──────────┴──────────┘            │      │Watch │      │    │    │      └──────────────────────────────┘
                                    └──────┴──────┴──────┴────┴────┘
```

## Goals

- Watch up to **4** streams at once, from the grid, the focus bar, toasts and the channel list.
- Every watched stream can play sound at the same time; each has its own volume and a one-click mute.
- The five states above, built on today's grid and full view.
- Moving a stream between the grid, the focus bar, full view and the mini-preview never restarts it.

## Non-goals

- A new layout engine for every mode (approach B below): later, with camera tiles (#68) or the customisable layout
  (#630).
- Watching streams in two different voice channels at once (see Constraints).
- Pop-out windows (#61), automatic quality step-down (#64), stream health dots (#65).
- Picking which stream the mini-preview shows (it follows a rule, below).

## Anti-goals

- **Heavier calls than needed.** Only the focused stream asks for the quality picked (Auto = high). With more than one
  stream watched, every grid and bar tile asks for the layer that fits its size (#582's fit observer) but **at most the
  medium layer**, so four tiles cost about one full-view stream even on a large or high-DPI window (where a 2×2 tile
  would otherwise fit the high layer). With one stream watched, today's fit rule is unchanged. **My call.** Nothing
  polls or animates more than today.
- **Breaking one-stream watching.** With one stream watched everything behaves exactly as now.
- **Spill or overflow** at any window width (the UI-fit rule): the focus bar scrolls sideways when it's full, tiles
  shrink, controls go icon-only when narrow.

## Constraints

- **One stream room at a time.** `stream.room` connects to one channel (`roomFor`); watches in another channel need a
  different room. So every watched stream is in **one** voice channel. Watching a stream in another channel (a ghost
  watch, or Join & watch) stops the watches you have, as switching does today, through the existing clash and admit
  paths. **My call:** keeps the room model; cross-channel multi-watch isn't something the group does.
- **The cap.** `MAX_WATCHED` goes from 1 to 4. At the cap, Watch on a fifth stops the oldest **other than** the
  focused stream and the one the mini-preview shows (`admit` gains a "keep" set). **My call:** a Watch in the bar adds
  a stream without moving focus, so it must never stop the one you're looking at.
  **My call:** each extra stream is another video to download and decode on a friend's PC; 4 covers a game night.
- **Your own stream** keeps its own tile and full view (#609) and never counts toward the cap, as today.
- Person actions stay in the right-click menu on every surface (the owner's rule); the per-stream volume stays there
  and in the tile's hover toolbar.

## Approaches considered

- **A. Extend the call view (chosen).** Raise the cap; the grid shows a live tile per watched stream; full view's bar
  gets stream tiles before the people; clicking one swaps focus; the bar toggle and fullscreen stay as they are.
  Moderate, low risk, uses what §2.5 prepared (per-watch entries, shell-owned `<video>`s via `hostVideo`, per-watch
  layer).
- **B. One new stage layout for every mode.** A single component laying out grid, streams-only, focus, focus without
  the bar and fullscreen, replacing today's grid and full view. Cleaner long term and the natural home for cameras and
  the custom layout, but a rewrite of the screen everyone spends calls in, risking the side chat, mini-preview, stats
  overlay and right-click menus. Saved for #68 / #630.

## Behaviour

### Focus

- `callView.full` stays the one focused stream. `openFull(k)` already sends the previous focus back to `preview`; that
  is the swap. With several watched, the focused one asks for the quality picked (Auto = high layer); the rest ask for
  the layer their tile fits.
- Leaving full view (Back / Esc) returns to the grid; every watched stream keeps playing.
- Stop watching the focused stream: full view moves focus to the next watched stream (the most recently watched), or
  goes back to the grid when none is left. **My call.**
- The focused streamer stopping their stream: the same, plus today's "<name> stopped streaming" notice.

### The focus bar

- Order: the other live streams (watched first, then not watched, each in the grid's order), then the people
  (`callRoster` order, as today).
- A watched stream's bar tile shows its live video (low layer), the streamer's name and a mute button; click = focus
  it; right-click = the stream's menu (volume, Stop watching, Full view).
- A not-watched stream's bar tile shows the streamer's avatar, LIVE and **Watch**; Watch starts it playing in the bar
  without moving focus. **My call:** clicking Watch is "add this one", not "switch to it"; clicking the tile once it
  plays switches.
- People tiles stay as today (speaking rings, badges, right-click menu).
- The bar is one row that scrolls sideways when it doesn't fit; stream tiles are 16:9 at the bar's height.

### Sound

- Each watched stream plays its own audio, at its own remembered volume (`stream.volumes`, per streamer), as today.
  Watching another stream never mutes or lowers the others.
- A **mute button** on every watched stream tile (grid, bar, mini-preview): toggles that stream's sound off and back
  to the volume it had. **My call:** a mute is volume 0 with the old volume remembered per streamer, so the volume
  slider and the mute button never disagree.

### Mini-preview (leaving the call view)

- All watched streams keep playing, sound included.
- It shows the focused stream when there is one; otherwise the most recently watched, and it stays on that one (it
  doesn't hop when another stream starts). **Owner's call.**
- A small "+N" badge when more streams are watched. Clicking it returns to the call view (to full view if that's where
  you left from). Its ✕ stops watching **all** of them. **My call:** the ✕ means "I'm done watching", and a ✕ that
  stopped one stream and then showed another would surprise.

### DM and group calls (owner's call: included)

- There's no grid there: full view takes over the conversation and Back returns to the chat (`convoFull` in
  `Shell.svelte`). Full view's bottom bar works exactly as in a server call (other streams first, then the people;
  Watch in the bar; click to focus), and so do the bar toggle and fullscreen.
- After Back with streams watched, the mini-preview shows over the conversation (the focused / most recent stream,
  "+N"), and clicking it reopens full view on that stream. Today the mini-preview only covers a call other than the
  one on screen; this extends it to the call's own conversation once full view is closed.
- The same cap of 4 and the same room rule (all watched streams in that one call).

### Toasts, channel list, menus

- "Watch" from a toast or the LIVE popover: adds the stream (up to the cap) and opens full view on it, as today.
- With 4 watched, Watch on a fifth stops the oldest; the Watch button's tooltip says so ("Stops watching <name>").
- Stream volume, Watch / Stop watching and Full view in the right-click menus work per stream, as today.

## Testing

- Units (pure, `viewer.ts` / `stream` helpers): admit with cap 4, focus fallback order on stop, the bar's order,
  mini-preview choice (focused → most recent, sticky), mute remembering the volume.
- Component tests: the grid with several watched tiles; full view's bar order and Watch-in-bar; swapping focus moves
  the `<video>` without recreating it; the bar toggle hides the bar while streams keep playing; mini-preview "+N" and
  ✕ stopping all.
- Flow tests (`streamFlow.test.ts`): `MAX_WATCHED` is 4; watching four in one channel keeps one room; a watch in
  another channel stops all of them.
- Manual (Windows): two to four real streams, focus swaps, sound from several at once, CPU/GPU with four tiles vs one
  full view, fullscreen.

## Left to the builder

- Exact tile sizes and spacing in the bar, the mute icon's placement on small tiles, and the "+N" badge's look, within
  the existing design tokens.
- Whether the bar's stream tiles reuse `StreamTile` with a compact variant or a small new component.
- Keeping `FullView` mounted across a focus swap (today it's keyed on the streamer, so a swap would remount it, leave
  fullscreen and reset the quality picker): a swap must keep fullscreen, the bar state and the side chat.

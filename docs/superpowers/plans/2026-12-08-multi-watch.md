# Watch several streams at once Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Watch up to 4 streams at once in a call: live tiles in the grid, a focus view whose bottom bar holds the other streams then the people, a hide-the-bar toggle, fullscreen, and a mini-preview that follows a fixed rule.

**Architecture:** Approach A from the spec. `stream.watching` already holds one entry per watch with its own `<video>` (moved between hosts by `hostVideo`) and layer; this raises `MAX_WATCHED` to 4 and teaches the pure helpers in `lib/stream/viewer.ts` about several watches (admit with kept entries, a medium-layer cap for tiles, focus fallback, mini-preview pick, bar order, mute). The UI changes are in `FullView.svelte` (bar), `StreamTile.svelte` (mute, cap tooltip), `MiniPreview.svelte` and `Shell.svelte` (pick, "+N", stop all).

**Tech Stack:** Svelte 5 runes, TypeScript, vitest + jsdom, LiveKit client (`lib/stream/room.ts`).

**Spec:** `docs/superpowers/specs/2026-12-08-multi-watch-design.md`

## Global Constraints

- `MAX_WATCHED = 4`.
- All watched streams are in one voice channel (one `stream.room`); a watch in another channel ends the others (existing `ensureRoom` behaviour, keep it).
- Your own stream never counts toward the cap.
- With more than one stream watched, a preview (grid or bar tile) asks for at most the `'medium'` layer; the focused stream (`view: 'full'`) asks for the quality picked (Auto = `'high'`, Data saver = `'low'`). One stream watched: today's rule unchanged.
- At the cap, the stream dropped is the oldest that is neither the focused stream nor the one the mini-preview shows.
- Person actions stay in right-click menus; no new buttons on people's avatars or cards.
- UI fits its container at every width: the bar scrolls sideways, never overflows; controls go icon-only when narrow.
- Repo rules: commits reference `#62`; the last one says `Closes #62`; test people are alex, sam, kim and jo.

## Review Focus

1. **The focused streamer stops streaming while others are watched:** focus moves to the most recently watched remaining stream (no empty full view); with none left, back to the grid / conversation. Test in Task 3.
2. **A watch in another channel while 3 are watched here:** all 3 end (no orphaned `<video>` or audio subscription), the new one plays. Test in Task 2.
3. **Five Watch clicks in quick succession (watches still connecting):** never more than 4 entries, the focused one is never dropped. Test in Task 2.
4. **A narrow window with 3 streams + 5 people in the bar:** the bar scrolls sideways, nothing overflows the full view. Test in Task 4 (CSS test, as `FullViewCss.test.ts` does).
5. **Leaving the voice call with several watched:** every watch ends and the mini-preview goes. Test in Task 2.

---

### Task 1: Pure helpers for several watches

**Files:**
- Modify: `client/ui/src/lib/stream/viewer.ts` (`layerFor`, `admit`, new helpers)
- Test: `client/ui/src/lib/stream/viewer.test.ts`

**Interfaces:**
- Produces:
  - `layerFor(view: View, quality: Quality, fit: Layer = 'low', many = false): Layer`: `many` true and `view === 'preview'` → at most `'medium'`.
  - `admit<T>(list: T[], next: T, max: number, keep: (t: T) => boolean = () => false): { list: T[]; dropped: T[] }`: drops the oldest entries for which `keep` is false; `next` itself is never dropped. If every older entry is kept, the list may exceed `max` by those kept ones only when `max` is smaller than the kept count (not reachable with max 4 and ≤ 2 kept).
  - `nextFocus(watching: WatchKey[], gone: WatchKey): WatchKey | null`: the most recently added entry other than `gone`.
  - `miniPick(watching: WatchKey[], full: WatchKey | null, stuck: WatchKey | null): WatchKey | null`: `full` if watched; else `stuck` if still watched; else the most recently added; null when none.
  - `barStreams(live: string[], watched: (streamer: string) => boolean, focused: string): { streamer: string; watched: boolean }[]`: `live` in the grid's order minus `focused`, watched ones first (each group keeps `live` order).
  - `muteToggle(volume: number, remembered: number | undefined): { volume: number; remembered: number | undefined }`: volume > 0 → `{ volume: 0, remembered: volume }`; volume 0 → `{ volume: remembered ?? 100, remembered: undefined }`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('several watches (#62)', () => {
  const k = (s: string): WatchKey => ({ channelId: 'c', streamer: s })
  it('caps a preview at the medium layer once several streams are watched', () => {
    expect(layerFor('preview', 'auto', 'high', true)).toBe('medium')
    expect(layerFor('preview', 'auto', 'low', true)).toBe('low')
    expect(layerFor('preview', 'auto', 'high', false)).toBe('high')
    expect(layerFor('full', 'auto', 'low', true)).toBe('high')
    expect(layerFor('full', 'saver', 'low', true)).toBe('low')
  })
  it('admit drops the oldest entry that is not kept', () => {
    const r = admit(['a', 'b', 'c', 'd'], 'e', 4, (t) => t === 'a')
    expect(r).toEqual({ list: ['a', 'c', 'd', 'e'], dropped: ['b'] })
    expect(admit(['a'], 'b', 4)).toEqual({ list: ['a', 'b'], dropped: [] })
  })
  it('focus falls back to the most recently watched other stream', () => {
    expect(nextFocus([k('alex'), k('sam'), k('kim')], k('kim'))).toEqual(k('sam'))
    expect(nextFocus([k('alex'), k('sam')], k('alex'))).toEqual(k('sam'))
    expect(nextFocus([k('alex')], k('alex'))).toBeNull()
  })
  it('the mini-preview shows the focused stream, else sticks to its pick, else the newest', () => {
    const w = [k('alex'), k('sam'), k('kim')]
    expect(miniPick(w, k('alex'), k('sam'))).toEqual(k('alex'))
    expect(miniPick(w, null, k('sam'))).toEqual(k('sam'))
    expect(miniPick(w, null, k('jo'))).toEqual(k('kim'))
    expect(miniPick([], null, null)).toBeNull()
  })
  it('the bar lists the other streams, watched first, in grid order', () => {
    const watched = (s: string) => s === 'kim' || s === 'alex'
    expect(barStreams(['alex', 'sam', 'kim', 'jo'], watched, 'alex')).toEqual([
      { streamer: 'kim', watched: true }, { streamer: 'sam', watched: false }, { streamer: 'jo', watched: false },
    ])
  })
  it('mute remembers the volume and unmute brings it back', () => {
    expect(muteToggle(140, undefined)).toEqual({ volume: 0, remembered: 140 })
    expect(muteToggle(0, 140)).toEqual({ volume: 140, remembered: undefined })
    expect(muteToggle(0, undefined)).toEqual({ volume: 100, remembered: undefined })
  })
})
```

- [ ] **Step 2: Run to see them fail**

Run: `cd client/ui && npx vitest run src/lib/stream/viewer.test.ts`
Expected: FAIL (`nextFocus`, `miniPick`, `barStreams`, `muteToggle` not exported; `layerFor`/`admit` assertions fail).

- [ ] **Step 3: Implement the helpers in `viewer.ts`** with the signatures above. `layerFor`'s cap: when `many && view === 'preview' && fit === 'high'` return `'medium'`. Keep every existing caller compiling (new parameters are optional).

- [ ] **Step 4: Run to see them pass**

Run: `cd client/ui && npx vitest run src/lib/stream/viewer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "Stream helpers for several watches: kept admit, tile layer cap, focus, mini pick, bar order, mute (#62)"`

---

### Task 2: Watch up to 4, per-stream mute, layers re-aimed as the count changes

**Files:**
- Modify: `client/ui/src/lib/stream/stream.svelte.ts` (`MAX_WATCHED`, `watch`, `applyLayer`, `endWatch`, `streamApi`)
- Test: `client/ui/src/lib/stream/streamFlow.test.ts` (update the `MAX_WATCHED` 1 expectations; add below)

**Interfaces:**
- Consumes: Task 1's `admit` (with `keep`), `layerFor` (with `many`), `muteToggle`.
- Produces:
  - `export const MAX_WATCHED = 4`
  - `export function setWatchKeep(f: (w: Watching) => boolean): void` — the predicate `watch` passes to `admit` (registered by Task 3's `viewer.svelte.ts`, which can't be imported here: it imports `streamApi`). Default: keep nothing.
  - `streamApi.toggleMute(streamer: string): void` — applies `muteToggle` to `stream.volumes[streamer]` through `setStreamVolume`; the remembered volume lives in a module `Map<string, number>` for the session.
  - `applyLayer` passes `many = stream.watching.length > 1`; whenever an entry is added or removed, every watch whose video is up is re-aimed (`applyLayer` for each).

- [ ] **Step 1: Write the failing tests** (use the file's existing `watching()` harness and fake room)

```ts
it('#62: watches up to four streams in one room', async () => {
  // MAX_WATCHED is 4; four watches in one channel → four entries, one room connect, four room.watch calls
})
it('#62: a fifth watch drops the oldest that is not kept', async () => {
  // setWatchKeep(w => w.streamer === 'alex'); watch alex, sam, kim, jo, then a fifth (u5) →
  // stream.watching streamers = ['alex', 'kim', 'jo', 'u5']; sam's endWatch ran (room.unwatch('sam'))
})
it('#62: five quick watches while connecting never pass four and keep the kept one', async () => {
  // fire five streamApi.watch calls without awaiting, keep alex; await all → length 4, alex present
})
it('#62: a watch in another channel ends every watch here', async () => {
  // watch three in channel c1, then one in c2 (ghost allowed) → only the c2 entry left, three room.unwatch + audioWatch(false)
})
it('#62: with two watched, previews ask for at most the medium layer', async () => {
  // two watches up; fake a 'high' fit on one → room.setLayer called with 'medium'; unwatch the other → re-aimed 'high'
})
it('#62: toggleMute mutes and restores a stream volume', () => {
  // volumes alex=140 → toggleMute → 0 and setVolume('alex', 0); toggleMute → 140
})
it('#62: leaving the call ends every watch', async () => {
  // three watched in the voice channel, voice leaves → stream.watching empty, room released
})
```

Write each body with the harness's real calls; the comments give the setup and the exact expectations.

- [ ] **Step 2: Run to see them fail**

Run: `cd client/ui && npx vitest run src/lib/stream/streamFlow.test.ts`
Expected: the new tests FAIL (cap is 1, no `setWatchKeep`/`toggleMute`).

- [ ] **Step 3: Implement** in `stream.svelte.ts` per the Interfaces block. Re-aim on count change at the two places the list changes (`watch` after `stream.watching = list`, and `endWatch` after removal). Check the existing "leaving the call" path already ends all watches; if it ends only one, make it end all.

- [ ] **Step 4: Run the stream tests**

Run: `cd client/ui && npx vitest run src/lib/stream/`
Expected: PASS (the old single-watch tests updated where they asserted `MAX_WATCHED === 1`).

- [ ] **Step 5: Commit** — `git commit -m "Watch up to four streams: kept admit, layers re-aimed, per-stream mute (#62)"`

---

### Task 3: Focus, the mini-preview pick, fullscreen and the bar state

**Files:**
- Modify: `client/ui/src/lib/stream/viewer.svelte.ts`
- Test: `client/ui/src/lib/stream/viewer.svelte.test.ts` (create if absent, following the existing `.svelte.test.ts` pattern)

**Interfaces:**
- Consumes: Task 1's `nextFocus`, `miniPick`; Task 2's `setWatchKeep`.
- Produces (new `callView` fields and functions):
  - `callView.mini: WatchKey | null` — the mini-preview's sticky pick; `export function miniWatch(): WatchKey | null` returns `miniPick(stream.watching, callView.full, callView.mini)` and stores it in `callView.mini`.
  - `callView.screen: boolean` — full view is fullscreen; survives a focus swap (FullView reads and writes it instead of a local variable).
  - `callView.barHidden: boolean` — the bottom bar is hidden; saved in `localStorage` under `pulse.fullbar` (`'hidden'` / absent), loaded at start.
  - `export function toggleBar(): void`
  - Focus fallback: when `callView.full` names a watch that has ended, `callView.full` becomes `nextFocus(...)` (and that watch's view becomes `'full'`), or null. Implemented in one place that runs on every change of `stream.watching` (an `$effect.root` in this module).
  - At import, `setWatchKeep((w) => same(w, callView.full) || same(w, callView.mini))`.

- [ ] **Step 1: Write the failing tests**

```ts
it('#62: stopping the focused stream moves focus to the most recently watched other', async () => {
  // watch alex, sam, kim; openFull(sam); unwatch(sam) → callView.full = kim, kim's view 'full'
})
it('#62: the focused streamer ending their stream moves focus the same way', async () => {
  // as above, but sam's stream leaves the live list (the server's StreamEnded path) → callView.full = kim
})
it('#62: the last focused stream ending goes back to no focus', async () => { /* → callView.full === null */ })
it('#62: the mini-preview sticks to its pick when another stream starts', () => {
  // watching [alex, sam], no focus → miniWatch() = sam; watch kim → miniWatch() still sam
})
it('#62: the bar state is remembered', () => { /* toggleBar() → localStorage pulse.fullbar = 'hidden'; again → removed */ })
it('#62: the focused and mini-preview streams are never dropped at the cap', async () => {
  // watch alex, sam, kim, jo; openFull(alex); watch u5, u6 → alex still watched; sam then kim dropped
})
```

- [ ] **Step 2: Run to see them fail** — `cd client/ui && npx vitest run src/lib/stream/viewer.svelte.test.ts` → FAIL.

- [ ] **Step 3: Implement** per the Interfaces block.

- [ ] **Step 4: Run** — `cd client/ui && npx vitest run src/lib/stream/` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "Focus follows the watches; mini-preview pick, fullscreen and bar state in callView (#62)"`

---

### Task 4: Full view's bar: streams first, then people; hide the bar; focus swap keeps fullscreen

**Files:**
- Create: `client/ui/src/components/BarStreamTile.svelte`
- Modify: `client/ui/src/components/FullView.svelte` (the `.strip` row; the top `.bar` controls; `screen` → `callView.screen`; teardown)
- Test: `client/ui/src/components/FullView.test.ts`, `client/ui/src/components/FullViewCss.test.ts`

**Interfaces:**
- Consumes: Task 1's `barStreams`; Task 2's `streamApi.toggleMute`, `streamApi.watch`; Task 3's `callView.screen`, `callView.barHidden`, `toggleBar`; existing `openFull`, `hostVideo`, `liveIn`, `findWatch`, `watchModeFor`.
- Produces: `BarStreamTile` props `{ channelId: string; streamer: string; watched: boolean; onMenu: (e: MouseEvent, anchor: HTMLElement) => void }`.
  - watched: the stream's `<video>` via `hostVideo`, the streamer's name, a mute button (`aria-label` "Mute <name>'s stream" / "Unmute <name>'s stream", calls `streamApi.toggleMute`); click (not on the button) → `openFull({ channelId, streamer })`.
  - not watched: avatar, LIVE tag, a **Watch** button (`streamApi.watch`, focus unchanged).
  - right-click → `onMenu` (FullView opens the existing `ParticipantMenu` for that streamer).

- [ ] **Step 1: Write the failing tests**

```ts
it('#62: the bar shows the other streams first, then the people', () => {
  // live: alex (focused), sam (watched), kim (not watched); roster alex, sam, kim, jo
  // .strip children in order: stream sam, stream kim, then user tiles alex, sam, kim, jo
})
it('#62: Watch in the bar adds the stream without moving focus', async () => { /* click Watch on kim → streamApi.watch(c, kim); callView.full still alex */ })
it('#62: clicking a watched bar stream focuses it', () => { /* click sam's tile → callView.full = sam */ })
it('#62: the mute button mutes that stream only', () => { /* click Mute sam's stream → toggleMute('sam') */ })
it('#62: Hide the bar hides it and the streams keep playing', () => {
  // click the "Hide the bar" toggle (aria-pressed) → .strip hidden (attribute), sam's <video> still in the DOM
})
it('#62: swapping focus keeps fullscreen', () => {
  // callView.screen = true; openFull(sam) → api.setFullscreen not called with false; callView.screen still true
})
it('#62: closing full view leaves fullscreen', () => { /* Back → setFullscreen(false) once */ })
```

FullViewCss test: `.strip` has `overflow-x: auto` and `flex-wrap` not `wrap`; bar stream tiles have `flex-shrink: 0` and a fixed 16:9 aspect.

- [ ] **Step 2: Run to see them fail** — `cd client/ui && npx vitest run src/components/FullView` → FAIL.

- [ ] **Step 3: Implement.** Hide the bar with the `hidden` attribute (not `{#if}`), so the bar tiles' `<video>`s stay mounted and keep playing. The toggle sits in the top `.bar` beside Chat (icon button, `aria-pressed`, label "Hide the bar" / "Show the bar"). The parents (`VoicePanel.svelte:270`, `Shell.svelte:990`) may keep their `{#key}`: a remount must read `callView.screen` and stay fullscreen; teardown leaves fullscreen only when `callView.full` is null (full view really closed) — or drop the `{#key}` and make FullView follow its `streamer` prop; either satisfies the tests.

- [ ] **Step 4: Run** — `cd client/ui && npx vitest run src/components/FullView src/components/VoicePanel` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "Full view: other streams then people in the bar, hide the bar, focus swap keeps fullscreen (#62)"`

---

### Task 5: Grid tiles: mute button and the cap's Watch tooltip

**Files:**
- Modify: `client/ui/src/components/StreamTile.svelte`
- Test: `client/ui/src/components/StreamTile.test.ts` (or the existing grid test that covers stream tiles)

**Interfaces:**
- Consumes: Task 2's `streamApi.toggleMute`, `MAX_WATCHED`; Task 3's `callView` (for the stream that would be dropped).
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing tests**

```ts
it('#62: a watched tile has a mute button for its stream', () => { /* click → toggleMute(streamer); label flips to Unmute */ })
it('#62: two watched streams both play in the grid', () => { /* two watched → two tiles each holding a <video> */ })
it('#62: at four watched, Watch says which stream it stops', () => {
  // four watched (oldest non-kept = sam) → the fifth tile's Watch has title "Stops watching sam"
})
```

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.** The mute button sits in the existing hover toolbar next to the volume slider; the tooltip uses the same keep rule as Task 2's `admit` (oldest watched not focused / not the mini-preview's).
- [ ] **Step 4: Run** — `cd client/ui && npx vitest run src/components/StreamTile src/components/VoicePanel` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Stream tiles: mute button, Watch says which stream it stops at four (#62)"`

---

### Task 6: Mini-preview: the pick, "+N", ✕ stops all

**Files:**
- Modify: `client/ui/src/routes/Shell.svelte` (`mini` at ~line 688), `client/ui/src/components/MiniPreview.svelte`
- Test: `client/ui/src/components/MiniPreview.test.ts`

**Interfaces:**
- Consumes: Task 3's `miniWatch()`; existing `streamApi.unwatchAll`.
- Produces: `MiniPreview` gains a prop `more: number` (watched streams besides the one shown).

- [ ] **Step 1: Write the failing tests**

```ts
it('#62: shows "+2" with three streams watched', () => { /* more=2 → a badge reading "+2", hidden at 0 */ })
it('#62: ✕ stops every watch', () => { /* click Stop watching → streamApi.unwatchAll() (label "Stop watching all" when more > 0) */ })
it('#62: a DM call shows the mini-preview over the conversation after Back', () => {
  // Shell test: DM call, two watched, full view closed → MiniPreview rendered with the miniWatch() stream
})
```

- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement.** `Shell.svelte`'s `mini` = `miniWatch()` when that stream's channel isn't the call on screen (`shownCall`), as today's `find` does; `more = stream.watching.length - 1`.
- [ ] **Step 4: Run** — `cd client/ui && npx vitest run src/components/MiniPreview src/routes` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Mini-preview: follows the focus, +N badge, ✕ stops all (#62)"`

---

### Task 7: Whole-suite check and close

- [ ] **Step 1:** `cd client/ui && npx vitest run` → all pass; `npx svelte-check --threshold error` → no errors in `src/`.
- [ ] **Step 2:** Final commit references `Closes #62`; open the PR into `develop` with a Windows manual checklist: two to four real streams, focus swaps, sound from several at once, hide the bar, fullscreen across swaps, CPU/GPU with four tiles vs one full view, DM call with two streamers.

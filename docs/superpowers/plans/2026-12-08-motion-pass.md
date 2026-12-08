# Motion pass Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spatial transitions across Pulse: shared-element grows (images, profile card, stream focus), edge slides (panels, chat strip, toasts, mini-preview), rises (live messages), chip slides and bounces (reactions).

**Architecture:** One toolkit, `lib/motion.ts`: timing constants matching new app.css tokens, a `mayMove` gate (reduced motion / live / background), a pure `flipDelta`, WAAPI helpers (`growFrom`, `shrinkTo`, `bounce`) and Svelte transition functions (`slideEdge`, `rise`, `chipIn`, `fromOrigin`). Each surface attaches one of these. Svelte's local `in:`/`out:` transitions don't play when their parent block is first created, so a reaction chip or panel only animates on a live change; messages add an explicit freshness check.

**Tech Stack:** Svelte 5 runes, TypeScript, Web Animations API, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-08-motion-pass-design.md`

## Global Constraints

- Timings: `--dur-shared: 280ms`, `--dur-slide: 220ms`, `--dur-exit-move: 160ms`, `--dur-bounce: 320ms`; `--ease-bounce: cubic-bezier(.34, 1.56, .64, 1)`; entrances `--ease`, exits `--ease-exit` (both exist).
- No motion when `motion.reducedMotion`, `motion.streaming` (you're broadcasting) or the window is unfocused, or `element.animate` is missing (jsdom): duration 0 / immediate.
- Only opacity is a fade on the image backdrop; every other move is transform plus the deliberate space-making (width / height).
- Nothing loops; nothing over 320 ms; input never blocked.
- Commits reference `#845`.

## Review Focus

1. **History load / channel open with many messages and reactions**: nothing rises, slides or bounces. Test in Tasks 4 and 5.
2. **Closing the image viewer after paging with ←/→ to an image whose thumbnail is scrolled away or not in the message**: plain exit, no fly-off to a wrong spot. Test in Task 2.
3. **Toggling a panel twice quickly** (open then close mid-entrance): ends closed, no stuck half-width column. Test in Task 3.
4. **Reduced motion on**: every surface appears/disappears instantly. Covered by `mayMove` tests in Task 1 plus one per surface where cheap.
5. **A stream playing in the main area while the right panel toggles**: the main area snaps, only the panel slides. Test in Task 3.

---

### Task 1: Motion toolkit and tokens

**Files:** Create `client/ui/src/lib/motion.ts`, `client/ui/src/lib/motion.test.ts`; modify `client/ui/src/app.css` (motion tokens block, ~line 858) and its tokens test (`motionCss.test.ts` or wherever `DUR_EXIT` equality is pinned).

**Produces:**
- `DUR_SHARED = 280`, `DUR_SLIDE = 220`, `DUR_EXIT_MOVE = 160`, `DUR_BOUNCE = 320`, `EASE`, `EASE_EXIT`, `EASE_BOUNCE` (CSS strings).
- `mayMove(el?: Element | null): boolean`.
- `flipDelta(from: {left,top,width,height}, to: same): { dx: number; dy: number; sx: number; sy: number }`.
- `growFrom(el: HTMLElement, from: DOMRect | null): void` (no-op on null or !mayMove).
- `shrinkTo(el: HTMLElement, to: DOMRect | null): Promise<void>` (resolves at once on null / !mayMove).
- `bounce(el: HTMLElement): void` (cancels a running bounce on el first).
- Svelte transitions, each `(node, params, { direction })`, intro = entrance easing/duration, outro = exit:
  - `slideEdge(node, { side: 'left' | 'right' | 'bottom'; space?: boolean })`: translate from the full size off that edge; `space` also eases the node's width (left/right) or height (bottom) from 0, content clipped.
  - `rise(node)`: height 0 → own, content from translateY(100%).
  - `chipIn(node)`: width 0 (margin-right −6px) → own, content from translateX(−14px).
  - `fromOrigin(node, { x: number; y: number })`: transform-origin x,y px, from scale(.1), radius 40px.

- [ ] Step 1: tests: `flipDelta` math (source 100×50 at 10,20 → target 400×200 at 0,0 gives dx 10, dy 20, sx .25, sy .25); every transition returns `{ duration: 0 }` when `element.animate` is missing and when `motion.reducedMotion`; `shrinkTo` resolves immediately under jsdom; tokens in app.css equal the TS constants.
- [ ] Step 2: run, see FAIL. `cd client/ui && npx vitest run src/lib/motion.test.ts`
- [ ] Step 3: implement. Easing functions for Svelte: an out-curve for entrances, `t*t` for exits (as exit.ts).
- [ ] Step 4: run, PASS.
- [ ] Step 5: commit `Motion toolkit: tokens, shared-element, edge slide, rise, chip, bounce (#845)`.

### Task 2: Images grow from their thumbnail

**Files:** `components/MessageFiles.svelte`, `components/ImageViewer.svelte`; tests `MessageFiles.test.ts` / `ImageViewer` tests.

**Consumes:** `growFrom`, `shrinkTo`.
**Produces:** ImageViewer prop `source?: (index: number) => HTMLElement | null`.

- [ ] Tests: opening hides the clicked thumbnail (`visibility: hidden` / class) and shows it again after close; closing calls `onClose` (after `shrinkTo`, immediate in jsdom); after ←/→ to an image with no thumbnail in view (`source` returns null or an element not connected / off-screen), close still works and `shrinkTo` gets `null`.
- [ ] Implement: MessageFiles keeps a `Map` of thumbnail buttons (bind per attachment), passes `source`. ImageViewer: on mount `growFrom(imgEl, source?.(index)?.getBoundingClientRect())` once the image box is laid out; every close path (Esc, X, backdrop) goes through `close()` = `await shrinkTo(imgEl, rectOf(index))` then `onClose()`. The backdrop fades with the move (opacity on `.viewer` background via its own short animation).
- [ ] Run `npx vitest run src/components/MessageFiles src/components/ImageViewer`; commit `Images grow from their thumbnail and shrink back (#845)`.

### Task 3: Side panels and the chat strip slide from their edge

**Files:** `routes/Shell.svelte` (left/right `aside`s ~line 980), `components/FullView.svelte` (`.side-chat`); tests `Shell.test.ts` / `FullView.test.ts`.

**Consumes:** `slideEdge`.

- [ ] Tests: hiding then showing the right panel twice quickly leaves it shown with its full width (no inline width left behind once done); when a watched stream's video is on screen in the main area, the panel's transition is called with `space: false`.
- [ ] Implement: `in:slideEdge|out:slideEdge={{ side, space: !videoOnScreen }}` on the asides (the column handle stays instant); FullView's chat strip replaces its fade-in/exitFade with `slideEdge({ side: 'right', space: false })` (the stream is playing there).
- [ ] Run Shell/FullView tests; commit `Panels slide in from their edge (#845)`.

### Task 4: Reactions slide in; stacking bounces

**Files:** `components/ReactionRow.svelte`; test `ReactionRow.test.ts`.

**Consumes:** `chipIn`, `bounce`.

- [ ] Tests: on first render with 3 reactions, `bounce` is not called; a live count increase on one chip calls `bounce` on that chip only; a count decrease doesn't.
- [ ] Implement: `in:chipIn|out:chipIn` on each chip's `.wrap` (local transition: plays only for chips added after the row rendered); per-chip previous count in a Map, `$effect` compares and calls `bounce(button)` on increase.
- [ ] Run; commit `Reactions slide in, stacked reactions bounce (#845)`.

### Task 5: Live messages rise into place

**Files:** `components/TextChannel.svelte`, `components/ThreadChat.svelte` (their `<MessageItem>` loops), `lib/motion.ts` (`isFresh`); tests.

**Produces:** `isFresh(createdAt: string, now: number, windowMs = 10_000): boolean`.

- [ ] Tests: `isFresh` true within 10 s, false for older; in TextChannel, loading history (older messages) doesn't attach `rise` (wrapper without the rising marker); a message arriving now does.
- [ ] Implement: wrap each message row; `in:rise` only when `isFresh(m.created_at, Date.now())` and it's the newest (appended at the bottom), else no transition (use a conditional transition function returning `{ duration: 0 }`).
- [ ] Run; commit `New messages rise into place (#845)`.

### Task 6: Profile card grows from what opened it

**Files:** `components/ProfileCardPopover.svelte` (+ its opener anchor); test `ProfileCard.test.ts`.

- [ ] Test: the popover computes its transform origin from the anchor's centre relative to itself (pure helper or attribute), falls back to centre without an anchor.
- [ ] Implement `in:fromOrigin|out:fromOrigin` replacing `.pop-in`. Commit `Profile card grows from its opener (#845)`.

### Task 7: Toasts and the mini-preview slide from their corner

**Files:** `StreamToast.svelte`, `ClipDropToast.svelte`, `BadgeToast.svelte`, `MiniPreview.svelte`; their tests.

- [ ] Replace their entrance fade / `exitFade` with `slideEdge({ side })` (toasts from their side, mini-preview from its corner's side). Tests: existing behaviour tests still pass; the exit still removes the element (jsdom immediate).
- [ ] Commit `Toasts and the mini-preview slide from their corner (#845)`.

### Task 8: Stream focus grows from its tile

**Files:** `lib/stream/viewer.svelte.ts` (`callView.from: DOMRect | null`), `components/StreamTile.svelte`, `components/BarStreamTile.svelte`, `components/FullView.svelte`; tests.

- [ ] Tests: clicking a grid tile's full view (or a bar tile) records its rect in `callView.from` before `openFull`; FullView consumes it once (cleared after the grow); the bar tiles carry a staggered delay (index × 40 ms).
- [ ] Implement: FullView's stage host `growFrom(host, callView.from)` when the focused streamer changes; Back: `shrinkTo` toward the grid tile when the grid is about to show (best effort; plain exit if not measurable); bar tiles `in:slideEdge={{ side: 'bottom' }}` with delay.
- [ ] Commit `Stream focus grows from its tile, the bar rises in (#845)`.

### Task 9: Whole suite, notes, PR

- [ ] `npx vitest run` all green; `svelte-check --tsconfig ./tsconfig.app.json` 0 errors.
- [ ] Add motion lines to 0.2.28's patch notes; anything not built goes on #845 (comment) or a new issue.
- [ ] PR into develop, `Closes #845` only if every surface landed; Windows checklist per surface, with reduce motion on/off.

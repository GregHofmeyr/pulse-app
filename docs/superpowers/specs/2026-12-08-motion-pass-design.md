# Motion pass: spatial transitions (#845)

## Intent

Pulse should feel premium: fast, smooth motion everywhere the view changes. The principle is **object permanence /
spatial context**. Something that appears either grows out of the thing that opened it (shared element / FLIP) or moves
into view from where it lives (edge-anchored slide). It doesn't just fade in from nowhere. Fades stay only where nothing
has a source (a dimmed backdrop).

The owner signed off on the interactive mockup: https://claude.ai/artifact/9T6VEsVGk2qexq4CzNmv9o. It is the reference
for each move's look and timing. Ship tonight with multi-watch (0.2.28).

## Goals

| Feeling | Move | Surfaces |
|---|---|---|
| "The same thing, bigger" | **Shared element**: grows from the source's rect, shrinks back into it on close | Images in a message → ImageViewer; avatar → profile card; stream tile → full view focus |
| "Comes from somewhere" | **Edge slide**: slides in from its own edge; the content beside it makes room; leaves the same way | Side panels (left/right columns), full view's chat strip, toasts from their corner, the mini-preview from its corner |
| "New arrival" | **Rise**: the list makes room (height grows) and the item slides up from below into it | Live new messages |
| "Joins the group" | **Chip slide**: a new reaction opens its own space and slides into it (Phoenix style) | New reaction on a message |
| "One more" | **Bounce**: scale to ~1.22 and settle with a small overshoot | Adding to an existing reaction (its count went up) |
| Bar under a focused stream | **Staggered rise**: the bar's tiles come up from below, ~40 ms apart | Full view's bar (multi-watch) |

Exits are the entrance in reverse: quicker and accelerating away.

### The moves, exactly (from the mockup)

- **Shared element**: the big element is laid out at its final rect and starts at the source's rect via
  `translate(dx, dy) scale(sx, sy)` from a top-left origin (dx/dy = source minus final position, sx/sy = source size over
  final size), corner radius from the source's to its own. Close: the same transform in reverse. The source is hidden
  (`visibility: hidden`) while the big one is open, so there's only ever one of it.
- **Profile card from its opener**: `transform-origin` at the opener's centre (relative to the card), from `scale(.1)`
  with a round 40 px radius to its own. Close reverses.
- **Edge slide**: from `translateX(100%)` (right edge) / `-100%` (left), i.e. its full width, to 0. Toasts exit to
  `translateX(calc(100% + 16px))` so they clear their margin. The neighbouring content's width eases at the same time
  (see the panel rule below).
- **Rise**: the row's height grows from 0 to its own (max-height 0 → its height) while its content slides from
  `translateY(100%)` to 0 inside the row's clip.
- **Chip slide**: the chip's wrapper grows from width 0 (with the row gap pulled in, `margin-right: -6px`) to its own
  width, while the chip slides from `translateX(-14px)` to 0 inside it.
- **Bounce**: `scale(1.22)` at 40 % of 320 ms, back to 1, on `--ease-bounce`. A second bump while one is running
  restarts it.
- **Bar stagger**: each bar tile rises from `translateY(100%)`, 40 ms after the previous one; exit to `translateY(130%)`.
- No opacity change on any of these except the image viewer's backdrop (fades in/out with the move).

### Timings (from the mockup, signed off)

| Token | Value | For |
|---|---|---|
| `--dur-shared` | 280 ms, `--ease` (cubic-bezier(.2,.8,.2,1)) | shared element entrance |
| `--dur-slide` | 220 ms, `--ease` | edge slide, rise, chip slide, bar tiles |
| `--dur-exit-move` | 160 ms, `--ease-exit` (cubic-bezier(.4,0,1,1)) | every exit of the above |
| `--dur-bounce` | 320 ms, `--ease-bounce` (cubic-bezier(.34,1.56,.64,1)) | reaction stack bounce |

Added to app.css's motion tokens (#173), with TS constants kept equal by the existing `motionCss.test.ts` pattern. The
current `--dur`, `--dur-fast`, `--dur-slow`, `--dur-exit` and the `.pop-in`/`.fade-in` entrances stay as they are
(menus, popovers, dialogs aren't changed in this pass).

## Approach (picked: A)

- **A. Shared motion toolkit on Svelte transitions (picked).** A `lib/motion.ts` with Svelte transition functions
  (`slideEdge`, `rise`, `chipIn`) and a `growFrom` / `shrinkTo` pair for shared elements that takes the source element
  or rect. It uses Svelte's `in:`/`out:` (Svelte waits for `out:` before removing the node, so exits come for free;
  the app already does this with `exitFade`) and the Web Animations API for FLIP (as `lib/flip.ts` `glideFrom` does).
  One place for every timing.
- B. CSS-only classes extending `.pop-in`: can't animate removal and can't measure a source rect, so no exits and no
  grow-from-thumbnail. Loses most of the mockup.
- C. The browser's View Transitions API: native shared-element morphs in Chromium, but it snapshots the whole window on
  every change, fights Svelte's updates, is hard to test, and is risky for a same-day ship.

## Rules every move follows

- **Only live changes animate.** A message list loading history, a channel opening with its reactions, a first render:
  no rise, no chip slide, no bounce. Only something that arrives while you're looking (a new message, a reaction added
  now, a panel you just toggled).
- **Same motion rules as today** (`exit.ts` / `flip.ts` `mayMove`): no movement under reduced motion, while you're live
  (`motion.streaming` = you are broadcasting, not watching), or with the window in the background. The element just
  appears or goes. This covers the space-making too: when a move isn't allowed, the column/row/chip snaps to its
  size. Watching streams doesn't stop motion, so stream focus animates.
- **Never block input.** Clicks during an animation work (the element is interactive from its first frame); a second
  toggle mid-animation reverses or restarts cleanly, never stacks.
- **Transform and opacity only** for the moving element. The one deliberate layout change is the space-making: a
  panel's column width, a new message's row height, a new reaction's chip width. That is what makes neighbours move
  smoothly instead of jumping.
- **Short and finite**: nothing runs past ~320 ms, nothing loops (#806).
- **Linux (WebKitGTK)**: best effort. The owner is fine with it not being perfect. Where a move drops frames there
  (scale-based shared element, #103), fall back to the edge slide/rise or no motion; the builder picks per move.

## Surfaces and what changes

1. **Images**: `MessageFiles.svelte` thumbnails → `ImageViewer.svelte`. The viewer's image grows from the clicked
   thumbnail; the source thumbnail is hidden while open. Closing (Esc, X, backdrop) shrinks it into the thumbnail of the
   image currently shown (after ←/→, into that one's thumbnail if it's in the message; else a plain exit). The backdrop
   fades. Zoom / original-size behaviour is unchanged. Other ImageViewer callers (BuildPage, PinnedBuild) get the same
   if they pass a source; otherwise the plain entrance.
2. **Profile card**: `ProfileCardPopover.svelte` grows out of the avatar/name that opened it (transform-origin at the
   source's centre, from scale ~0.1 and round), folds back into it on close.
3. **Side panels**: the shell's left and right columns (`Shell.svelte` `showLeft`/`showRight`) and FullView's chat
   strip slide in from their edge while the main area's width eases to make room; they leave the same way. Column
   resizing by drag stays instant. *(Builder's call, made here:* when the main area is showing a playing stream (call
   stage with watched streams, or full view), the main area snaps to its new width and only the panel slides, so the
   video isn't relaid out every frame.)
4. **Toasts and mini-preview**: `StreamToast`, `ClipDropToast`, `BadgeToast` (its confetti stays as is) and
   `MiniPreview` slide in from their own corner/edge and back out (replacing their current fades).
5. **Messages**: in the text channel's message list, a message that arrives live (others' or your own send) rises into
   place; the list makes room smoothly. History loads, jumps and the first render don't animate.
6. **Reactions**: `ReactionRow.svelte`. A reaction that's new on a message (added live) slides in; a count that goes up
   live bounces. Removing a reaction collapses its space in reverse.
7. **Stream focus (multi-watch)**: opening full view from a grid tile grows the stream out of that tile; swapping from
   a bar tile grows from the bar tile; the bar's tiles rise in staggered. Back shrinks the stream into its grid tile.
   The `<video>` element keeps playing throughout (it's moved, not recreated; `hostVideo`).

## Order and cut line *(call made here: the owner wants as much as possible tonight)*

Multi-watch is already merged into develop; this branch is cut from develop, so surface 7 builds on it directly.

Order: toolkit + tokens → images → side panels → reactions → messages (the **must-haves** for tonight's release) →
profile card → toasts and mini-preview → stream focus. Whatever isn't done when the release goes out stays on #845 (or
gets its own issue) and ships in the next bundle.

## Non-goals (this pass)

Dialogs, menus and popovers other than the profile card (they keep `.pop-in`); route/channel switch transitions;
drag-and-drop; celebration animations (badges' confetti, Quote of the Year). Anything left out goes on #845 or a new
issue before merge.

## Anti-goals

Anything that feels slow or makes you wait; motion on history or initial load; layout jumps at the start or end of a
move; a move that eats a click; any looping animation.

## Testing

- Pure helpers (FLIP deltas from two rects, which moves are allowed now) get unit tests.
- jsdom has no `element.animate`: the transitions return `duration: 0` there (as `exitFade` does), so component tests
  assert the wiring: the right transition is attached on live changes and not on history / initial render; the source
  thumbnail is hidden while open; a toggle mid-exit restores.
- CSS tests for the new tokens (as `motionCss.test.ts`).
- Windows manual checklist in the PR: each surface, with "reduce motion" on and off, and with a stream live.

## Left to the builder

The exact Svelte/WAAPI mechanics per move; where a surface's markup needs a wrapper for the space-making; the Linux
fallback per move; the order of the surfaces (the plan should put the shared toolkit first, then the surfaces by
impact: images, panels, reactions, messages, profile card, toasts and mini-preview, stream focus).

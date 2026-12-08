# Motion pass part 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Motion for the builds filter panel, build actions, and the opening and closing of the plan, poll and wheel popovers.
**Architecture:** New helpers in `client/ui/src/lib/motion.ts`, used by the components. List motion is gated by marks set when this client acts.
**Tech Stack:** Svelte 5, TypeScript, vitest + jsdom.
**Spec:** `docs/superpowers/specs/2026-12-08-motion-builds-design.md`

## Global Constraints
- Same gate as part 1: `mayMove(el)` decides; no motion means duration 0 or no WAAPI call.
- Exits use `DUR_EXIT_MOVE` and `EASE_EXIT`; entrances use `DUR_SLIDE` or `DUR_SHARED`.
- WebKitGTK popovers fade without scale (`onWebKitGtk()`).
- Never run prettier. Run tests with `nice`.

## Review Focus
1. Filter change or infinite scroll while marks exist: only marked ids animate.
2. A popover closed twice quickly (Escape then click outside): `onClose` runs once.
3. A channel switch with a composer open: nothing holds the old channel on screen.
4. The first favourite (the Favourites section is created) still flies in, and so does the last unfavourite.
5. Reduced motion: popovers close at once, with no WAAPI call.

### Task 1: motion helpers
Files: `lib/motion.ts`, `lib/motion.test.ts`
- `markMotion(keys: string[], ms = 3000)`, `hasMotion(key): boolean`
- `popOut(node, {from: Element | null}, o)`: transition; scale .2→1 from `from`'s centre plus opacity; WebKitGTK opacity only
- `popFrom(node, from)` action (WAAPI entrance), `popBack(node, from): Promise<void>` (exit, `fill: 'forwards'`)
- `dropIn(node, _p, o)`: translateY(-u·100%) + clip-path inset(u·100% 0 0 0)
- `shrinkAway(node, _p, o)`: scale 1→.8 + opacity, out only
- `bumpWhen(node, {on, key})` action: bounce when `on` turns true, or on mount when on and `hasMotion(key)`
Tests: gate off means no motion; marks expire; popBack resolves; frames start at the anchor centre.

### Task 2: popovers
WheelPopover, PollComposer, PlanComposer: drop `pop-in`, `use:popFrom={anchor}`, every close path goes through a once-only `leave()` = `popBack(root, anchor).then(onClose)`. BuildActions menu and prompt: `in:popOut out:popOut` from `opener`, no `pop-in`.

### Task 3: filter panel
GameFilterPanel's aside gets `in:slideEdge={{ side: 'right', space: true }} out:slideEdge={…}`.

### Task 4: builds list
BuildsChannel marks ids in `toggleFavourite`, `pickMenu` archive/delete and `runBulk`. Each card or row is wrapped in a `.cell` with `in:receive|global`, `out:send|global` (crossfade gated on `fav:` marks, falling back to `shrinkAway` for `gone:` marks) and `animate:` (a FLIP that runs only while marks exist). The star uses `bumpWhen`. BuildsSelectBar's root uses `in:dropIn out:dropIn`.

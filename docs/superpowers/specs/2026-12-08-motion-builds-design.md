# Motion pass, part 2: builds, plans, polls and wheels (#845 follow-on)

Approved in conversation on 2026-12-08, after the owner tested 0.2.28. The same principles as
`2026-12-08-motion-pass-design.md`: things keep their place, they come out of what opened them, closing reverses the
entrance and is quicker, and nothing moves under reduced motion, while live, or with the window in the background.

## What the owner asked for

- The builds filter panel opens and closes with motion.
- Build actions (favouriting and so on) have motion.
- Plans, polls and wheels: their **opening and closing** (the composers and the wheel popover). The RSVP and vote
  bumps that were proposed alongside are not wanted for now.

## Design

| Surface | Motion |
| --- | --- |
| Builds and clips filter panel (shared `GameFilterPanel`) | `slideEdge` from the right with `space`: the gallery widens or narrows over the slide instead of jumping. |
| Star on a build card or row | Bounces when it turns on (`bounce`), on the card in place or on its copy that lands in Favourites. |
| A build moving into or out of Favourites | Flies from its old spot to its new one (Svelte `crossfade`, keyed by build id). Its neighbours slide into the gap (`animate`). |
| A build archived or deleted from the browse view | Shrinks away (quick scale-down) while its neighbours close the gap. |
| Selection bar over the header | Drops in from the header's top edge like a shutter and goes back up. |
| Build page Actions menu and its delete prompt | Grow out of the Actions button and shrink back into it. |
| Plan, poll and wheel popovers (new and edit) | Grow out of the button that opened them and shrink back into it when they close (sent, cancelled, Escape, click outside). |

**Only your own actions animate the builds list.** A build leaves or joins a list for many reasons (a filter change, a
page loading, someone else's edit). Animating all of them would make a filter change shimmer, so a card animates only
when this client just asked for that change: favouriting, archiving or deleting it (one or many). The request marks the
build ids for a few seconds (`markMotion` / `hasMotion` in `lib/motion.ts`), long enough for the server's event to come
back. Anything unmarked appears and goes at once, as today.

**Popovers that live in a portal close themselves.** The composers are mounted under `{#if}{#key}` in the composer and
portalled to the body, where Svelte's local transitions don't play, and a global outro would hold the old channel on
screen during a channel switch (part 1's lesson). So they grow in with a WAAPI action (`popFrom`) and their close paths
run `popBack` first, then `onClose`. The build page's Actions menu sits in its own `{#if}`, so it uses a plain Svelte
transition (`popOut`).

On WebKitGTK the popovers fade without the scale, as `.pop-in` does there (#103).

## Approaches considered

- **Mark-gated list motion (picked).** Only builds you just acted on move. A filter change or page load stays still.
- Animate every list change with `animate:flip` and crossfade. Simpler, but a filter change or infinite scroll would
  set dozens of cards moving, against the "nothing moves for no reason" rule.
- Keep `.pop-in` for the popovers and only change its origin. Cheaper, but it doesn't reverse on close, which the
  owner asked for.

## Left to the builder

Exact scale factors and the length of the mark window. The cursor-opened build menu already grows from the cursor
(`.pop-in` with `--pop-origin`), and that stays.

## From the hunt (owner asked for more places, 2026-12-08)

Built in the same pass, all following patterns the owner already approved:
- The emoji/GIF, reaction emoji, soundboard, forward, inbox and pins popovers grow out of their button and shrink back (`popOut`).
- In the composer, the "Replying to" bar and the attachments strip open their height (`rise`), and each attachment chip opens its space (`chipIn`).

The other candidates went to the owner as a list to pick from (the replies panel, voice occupants, the notice toast,
the call band, the ring stack, the portalled pickers, the remove-and-shrink lists, the count bumps).

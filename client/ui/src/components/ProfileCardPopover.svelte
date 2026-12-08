<script module lang="ts">
  import { fromOrigin, originIn } from '../lib/motion'
  const GLOW_PAD = 26
  /** How long an uncached card waits, unseen, for its profile before showing the loading skeleton (#182): a quick
   *  load then pops in as the real card, instead of a skeleton that grows (and, low in the window, moves). */
  export const CARD_HOLD_MS = 150
</script>

<script lang="ts">
  // The quick card next to the name or avatar that opened it (profileUi.card). The person comes from
  // the store and the card from the profile cache, so a ProfileUpdated restyles an open card without
  // a second fetch; a cache cleared on reconnect refetches.
  import { untrack } from 'svelte'
  import ProfileCard from './ProfileCard.svelte'
  import { containsOwned } from '../lib/actions'
  import { app, loadProfile, revalidateProfile } from '../lib/store.svelte'
  import { displayName, userOf } from '../lib/selectors'
  import { SKELETON_THEME } from '../lib/cardTheme'
  import { errorText } from '../lib/tauri'
  import { closeCard, openFull, profileUi } from '../lib/profileCard.svelte'
  import type { CardProfile } from '../lib/protocol/CardProfile'

  /** The card's width if the token can't be read: 300px x 1.12 (app.css --card-w). */
  const FALLBACK_WIDTH = 336
  /** The quick card's width: the --card-w token (a registered <length>, so it computes to px), read once. */
  const WIDTH = (() => {
    const w = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--card-w'))
    return Number.isFinite(w) && w > 0 ? w : FALLBACK_WIDTH
  })()
  const GAP = 8
  /** Room round the card for its glow (the .pop padding): a scrolling box clips shadows at its edge. */
  const GLOW_ROOM = 26

  const target = $derived(profileUi.card)
  const cached = $derived(target ? app.state.profiles[target.userId] : undefined)
  const user = $derived(target ? (userOf(app.state, target.userId) ?? cached?.user ?? null) : null)
  const PLACEHOLDER: CardProfile = { banner_hash: null, banner_still: null, theme_top: SKELETON_THEME.top, theme_bottom: SKELETON_THEME.bottom, pronouns: null, bio: null }
  let failed = $state<string | null>(null)
  /** The card's measured height: it grows when the skeleton becomes the loaded card. */
  let height = $state(0)

  // Beside the anchor: to its right, or its left when that doesn't fit; kept inside the window.
  const pos = $derived.by(() => {
    if (!target) return { left: 0, top: 0 }
    const r = target.anchor
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = r.right + GAP + WIDTH <= vw - GAP ? r.right + GAP : Math.max(GAP, r.left - GAP - WIDTH)
    const top = Math.max(GAP, Math.min(r.top, vh - height - GAP))
    return { left: Math.round(left), top: Math.round(top) }
  })

  // #845: it grows out of the avatar or name that opened it, and folds back into it (the box starts GLOW_PAD before pos)
  const origin = $derived(target ? originIn(target.anchor, { left: pos.left - GLOW_PAD, top: pos.top - GLOW_PAD }) : { x: 0, y: 0 })
  // closing clears the target before the exit starts (Svelte reads its params then): it folds into where it came from
  const fold = { x: 0, y: 0 }
  $effect.pre(() => {
    if (target) Object.assign(fold, origin)
  })

  const has = $derived(!!cached)
  /** Opened uncached, and neither loaded nor CARD_HOLD_MS gone yet: in place and focused, but not shown. */
  let held = $state(false)
  $effect(() => {
    const t = target
    if (!t || untrack(() => has)) return
    held = true
    const timer = setTimeout(() => (held = false), CARD_HOLD_MS)
    return () => {
      clearTimeout(timer)
      held = false
    }
  })
  $effect(() => {
    if (has || failed) held = false
  })
  // On each open: fetch when there is nothing cached (shared with any load already in flight), else
  // show the cached card and refresh it in the background if it is over 5 minutes old.
  $effect(() => {
    const t = target
    if (!t) return
    if (has) return untrack(() => revalidateProfile(t.userId))
    const id = t.userId
    untrack(() => {
      failed = null
      loadProfile(id).catch((e) => {
        if (profileUi.card?.userId === id) failed = errorText(e)
      })
    })
  })

  let pop = $state<HTMLElement>()
  let returnTo: HTMLElement | null = null
  let shown: HTMLElement | null = null // the card's element, still known while it is being removed
  // On open (the attachment below): remember what had focus, the name or avatar that opened it, and
  // focus the card. On close, however it closes: give focus back, unless it has moved elsewhere meanwhile.
  function opened(el: HTMLElement) {
    const a = document.activeElement
    if (!returnTo && a instanceof HTMLElement && a !== document.body && !el.contains(a)) returnTo = a
    shown = el
    el.focus()
    const measure = () => (height = el.offsetHeight - 2 * GLOW_ROOM)
    measure()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }
  // Re-measure once the loaded card replaces the skeleton (where there is no ResizeObserver).
  $effect(() => {
    void cached
    if (shown) height = shown.offsetHeight - 2 * GLOW_ROOM
  })
  $effect(() => {
    if (target) return
    untrack(() => {
      const el = returnTo
      returnTo = null
      const a = document.activeElement
      if (el?.isConnected && (!a || a === document.body || shown?.contains(a))) el.focus()
      shown = null
    })
  })

  function onKey(e: KeyboardEvent) {
    if (!target || e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    closeCard()
  }
  function onDown(e: PointerEvent | Event) {
    const t = e.target as Node
    // a press on the name or avatar that opened it is left to its click, which closes it (openCard toggles); one in a
    // menu opened on the card (drawn out at the page, #763) is a press on the card
    if (!target || !pop || containsOwned(pop, t) || target.opener.contains(t)) return
    closeCard()
  }
  function viewFull() {
    if (!target) return
    const { userId, serverId } = target
    closeCard()
    openFull(userId, serverId)
  }
</script>

<!-- the position is a snapshot of the anchor: a resize closes rather than leaving it adrift -->
<svelte:window onkeydown={onKey} onpointerdowncapture={onDown} onresize={() => target && closeCard()} />

{#if target && user}
  <div bind:this={pop} class="pop" class:grow-in={!held} class:held out:fromOrigin={fold} style:--card-origin="{origin.x}px {origin.y}px" role="dialog" aria-label="Profile of {displayName(app.state, target.serverId, user.id)}" tabindex="-1" {@attach opened} style:left="{pos.left}px" style:top="{pos.top}px">
    <ProfileCard {user} card={cached?.card ?? PLACEHOLDER} badges={cached?.badges ?? []} showcase={cached?.showcase ?? []} stats={cached?.stats ?? null} serverId={target.serverId}
      loading={!cached && !failed} onViewFull={viewFull} onClose={closeCard} />
    {#if failed && !cached}<p class="err" role="alert">{failed}</p>{/if}
  </div>
{/if}

<style>
  /* above every modal and the full profile (stacking.test.ts) */
  /* padding: room for the card's glow (GLOW_ROOM), given back by the margin so the card sits at pos; the room
     isn't a target, so a press there is outside the card */
  .pop { position: fixed; z-index: 55; outline: none; max-height: calc(100vh - 16px + 52px); overflow: auto; padding: 26px; margin: -26px; pointer-events: none; }
  .pop > :global(*) { pointer-events: auto; }
  /* held (CARD_HOLD_MS): there and focused but not seen; its pop-in plays once it shows */
  .pop.held { opacity: 0; }
  .pop.grow-in { animation: card-grow var(--dur-shared) var(--ease) both; transform-origin: var(--card-origin); }
  @keyframes card-grow { from { transform: scale(.1); } }
  /* WebKitGTK drops frames on large scales (#103): the plain entrance there */
  :global(.webkitgtk) .pop.grow-in { animation-name: fade-in; }
  .pop.held > :global(*) { pointer-events: none; }
  .err { margin: 6px 0 0; padding: 6px 10px; border-radius: var(--radius-sm); background: var(--bg-3); color: var(--text-2); font-size: 12px; max-width: var(--card-w); }
</style>

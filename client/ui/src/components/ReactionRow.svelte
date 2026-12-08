<script lang="ts">
  import { bumpOnRise, chipIn, rise } from '../lib/motion'
  // #845: a reaction slides in only when it arrives while the row is on screen, the first one too (it creates the
  // row, so the intro is global); never the ones there when the message first draws
  let live = $state(false)
  $effect(() => {
    live = true
  })
  import { untrack } from 'svelte'
  import { isBlocked, isHidden, shownCount } from '../lib/blocks'
  import type { Message } from '../lib/protocol/Message'
  import type { CustomEmoji } from '../lib/protocol/CustomEmoji'
  import type { Std } from '../lib/emoji'
  import { reactionKey, twemojiUrl } from '../lib/emoji'
  import { animatedEmoji, stillSrc } from '../lib/animate.svelte'
  import { blockedReason, pickAdds, react, tooltipText } from '../lib/reactions'
  import { app } from '../lib/store.svelte'
  import { api } from '../lib/tauri'
  import { tipIsWarm, tipTiming } from '../lib/tooltip'
  import EmojiPopover from './EmojiPopover.svelte'
  import PeoplePopover from './PeoplePopover.svelte'
  import { isMenuKey, menuPoint } from '../lib/participantMenu'
  import Icon from './Icon.svelte'

  let { message, meId, nameOf, onError = () => {}, onePerPerson = false, suggest = [], alwaysAdd = false }: {
    message: Message
    meId: string
    nameOf: (userId: string | null) => string
    /** Where a failed add/remove is reported (the channel's error line). */
    onError?: (msg: string) => void
    /** A quote: adding a reaction takes back my other one. */
    onePerPerson?: boolean
    /** Reaction keys offered as faded one-click chips (a quote's most-used picks you haven't used on it). */
    suggest?: string[]
    /** Keep the "Add reaction" chip with no reactions at all (a clip has no other way to add the first). */
    alwaysAdd?: boolean
  } = $props()

  let tipFor = $state<string | null>(null)
  let tipText = $state('')
  let picking = $state(false)
  // The chip that opened the picker. Kept apart from the row's markup: a Shift-pick can remove your
  // only reaction, which empties the row and unmounts the chip, but the picker must stay open.
  let anchor: HTMLElement | undefined = $state()
  $effect(() => { if (message.deleted) picking = false })

  const customOf = (key: string): CustomEmoji | undefined => app.state.customEmoji[key.slice(7)]

  /** Its channel is archived (#303, #418): read-only, so its pills only show who reacted (the server refuses a
   *  toggle anyway), and there's nothing to add. */
  const archived = $derived(!!app.state.channels[message.channel_id]?.archived_at)
  const ARCHIVED = "This channel is archived, so it's read-only"
  const blocked = (key: string) => (archived ? ARCHIVED : blockedReason(app.state, key))
  $effect(() => { if (archived) picking = false })

  function toggle(key: string, add: boolean) {
    void react(() => app.state, (s) => (app.state = s), message.channel_id, message.id, key, add, meId, onError, onePerPerson)
  }

  let tipReq = 0
  let hoverOn: string | null = null
  let focusOn: string | null = null

  let tipFailed = false
  const reaction = (key: string) => message.reactions.find((r) => r.emoji === key)
  // Hide completely (#508): the count leaves out the people you hide, and a chip only they reacted with doesn't show
  const chips = $derived(message.reactions.map((r) => ({ r, n: shownCount(app.state, r) })).filter((x) => x.n > 0))

  // Fetched fresh each time the tip opens: a cache could not tell "one left, one joined" from no
  // change. Only the newest request may fill it; a slow earlier one would show an older list.
  // `keep` refreshes in place when the chip changes under an open tip. Nothing shows until the names arrive (no "…"
  // that then resizes, #173): the shared tooltip shows the chip's data-tip once it is set.
  async function loadTip(key: string, count: number, keep = false) {
    const req = ++tipReq
    tipFor = key
    tipFailed = false
    if (!keep) tipText = ''
    try {
      const ids = await api.listReactors(message.id, key)
      // someone you've blocked (#474): counted, never named (Hide completely: not counted either)
      const hidden = ids.filter((id) => isHidden(app.state, id)).length
      const named = ids.filter((id) => !isBlocked(app.state, id))
      if (req === tipReq) tipText = tooltipText(named.map((id) => nameOf(id)), count - hidden)
    } catch (err) {
      console.warn('could not load reactors', err)
      if (req === tipReq) {
        tipFailed = true
        tipText = "Couldn't load reactors"
      }
    }
  }
  function showTip(key: string, count: number) {
    if (tipFor === key && !tipFailed) return // already shown or loading
    void loadTip(key, count)
  }
  // The tip stays while the chip is hovered or focused. A click is a hover then a focus, so only the
  // first of them is a "show": a failed tip is retried by the next show, not by its own focus.
  // A hover waits the shared tooltip delay before asking the server (#173), so sweeping across the chips asks for
  // nothing; focus, or a tip that is already up, asks at once, as the tooltip itself shows at once then.
  let hoverTimer: ReturnType<typeof setTimeout> | undefined
  $effect(() => () => clearTimeout(hoverTimer))
  function enter(key: string, count: number, how: 'hover' | 'focus') {
    const engaged = hoverOn === key || focusOn === key
    if (how === 'hover') hoverOn = key
    else focusOn = key
    if (engaged && tipFor === key) return
    clearTimeout(hoverTimer)
    const wait = how === 'focus' || engaged || tipIsWarm() ? 0 : tipTiming.delay
    if (!wait) return showTip(key, count)
    hoverTimer = setTimeout(() => { if (hoverOn === key && focusOn !== key) showTip(key, count) }, wait)
  }
  function leave(key: string, how: 'hover' | 'focus') {
    if (how === 'hover') clearTimeout(hoverTimer)
    if (how === 'hover') hoverOn = null
    else focusOn = null
    if (tipFor === key && hoverOn !== key && focusOn !== key) {
      tipReq++
      tipFor = null
      // Another chip still has keyboard focus (or the pointer): its tip comes back.
      const back = focusOn ?? hoverOn
      const r = back && reaction(back)
      if (r) showTip(r.emoji, r.count)
    }
  }
  // A click (or someone else's reaction) changes the list under an open tip: refetch it.
  let seen = ''
  $effect(() => {
    const r = tipFor ? reaction(tipFor) : undefined
    const sig = r ? `${r.emoji}|${r.count}|${r.me}` : ''
    untrack(() => {
      const prev = seen
      seen = sig
      if (!r || !prev || prev.split('|')[0] !== r.emoji || prev === sig) return
      void loadTip(r.emoji, r.count, true)
    })
  })
  // Keyed by emoji so it stays put if the chips reorder; ids are alphanumeric, Unicode goes by code point.
  const tipId = (key: string) =>
    `reactors-${message.id}-${key.startsWith('custom:') ? 'custom-' + key.slice(7) : [...key].map((c) => c.codePointAt(0)!.toString(16)).join('-')}`

  // Who reacted (#335): a right-click on a chip (or ContextMenu / Shift+F10 on it) lists its reactors, each opening
  // their person menu. Fetched fresh, as the tip is; someone you've blocked is counted, never named.
  let who = $state<{ key: string; label: string; icon?: { text: string; src: string }; people: string[] | null; note: string; x: number; y: number; opener: HTMLElement } | null>(null)
  let whoReq = 0
  async function openWho(e: MouseEvent | KeyboardEvent, key: string, count: number) {
    if (e instanceof KeyboardEvent && !isMenuKey(e)) return
    e.preventDefault()
    e.stopPropagation()
    const opener = e.currentTarget as HTMLElement
    const c = key.startsWith('custom:') ? customOf(key) : undefined
    const label = `Reacted with ${key.startsWith('custom:') ? `:${c?.name ?? key.slice(7)}:` : key}`
    // the heading draws the emoji as the chip does; a custom one that's gone keeps its :name: in words
    const src = !key.startsWith('custom:') ? twemojiUrl(key) : c?.hash ? stillSrc(c) : null
    const icon = src ? { text: 'Reacted with', src } : undefined
    const req = ++whoReq
    who = { key, label, icon, people: null, note: '', ...menuPoint(e, opener), opener }
    try {
      const ids = await api.listReactors(message.id, key)
      const hidden = ids.filter((id) => isHidden(app.state, id)).length
      const named = ids.filter((id) => !isBlocked(app.state, id))
      const rest = count - hidden - named.length
      if (req === whoReq && who) who = { ...who, people: named, note: rest > 0 ? `and ${rest} other${rest === 1 ? '' : 's'}` : '' }
    } catch (err) {
      console.warn('could not load reactors', err)
      if (req === whoReq && who) who = { ...who, people: [], note: "Couldn't load reactors" }
    }
  }
  const serverId = $derived(app.state.channels[message.channel_id]?.server_id ?? null)

  function pick(e: Std | CustomEmoji, { keep }: { keep: boolean }) {
    if (!keep) picking = false
    const key = reactionKey(e)
    toggle(key, pickAdds(message.reactions, key, keep))
  }
</script>

{#if !message.deleted && (chips.length > 0 || (!archived && (suggest.length > 0 || alwaysAdd)))}
  <div class="reactions" in:rise out:rise>
    {#each chips as { r, n } (r.emoji)}
      {@const c = r.emoji.startsWith('custom:') ? customOf(r.emoji) : undefined}
      {@const custom = r.emoji.startsWith('custom:')}
      {@const why = r.me && !archived ? null : blocked(r.emoji)}
      <span class="wrap" in:chipIn|global={{ on: live }} out:chipIn>
        <button use:bumpOnRise={n}
          class="chip" class:mine={r.me} class:locked={!!why} type="button" aria-pressed={r.me}
          aria-disabled={why ? 'true' : undefined} data-tip-live
          data-tip={tipFor === r.emoji && tipText ? (why ? `${tipText}\n${why}` : tipText) : undefined}
          aria-describedby={tipFor === r.emoji && tipText ? tipId(r.emoji) : undefined}
          onclick={() => { if (!why) toggle(r.emoji, !r.me) }}
          onpointerenter={() => enter(r.emoji, r.count, 'hover')}
          onpointerleave={() => leave(r.emoji, 'hover')}
          onfocus={() => enter(r.emoji, r.count, 'focus')}
          onblur={() => leave(r.emoji, 'focus')}
          oncontextmenu={(e) => void openWho(e, r.emoji, r.count)}
          onkeydown={(e) => void openWho(e, r.emoji, r.count)}
        >
          {#if !custom}
            <img src={twemojiUrl(r.emoji)} alt={r.emoji} draggable="false" />
          {:else if c?.hash}
            <img src={stillSrc(c)} alt={`:${c.name}:`} draggable="false" {@attach animatedEmoji(c)} />
          {:else}
            <span class="gone">:{c?.name ?? r.emoji}:</span>
          {/if}
          <span class="n">{n}</span>
        </button>
        <!-- the names for a screen reader; the shared tooltip shows them (data-tip above) -->
        {#if tipFor === r.emoji && tipText}<span class="tip sr-only" id={tipId(r.emoji)}>{tipText}{#if why}<span class="why"> {why}</span>{/if}</span>{/if}
      </span>
    {/each}
    {#each archived ? [] : suggest as key (key)}
      {@const c = key.startsWith('custom:') ? customOf(key) : undefined}
      {#if !blocked(key)}
        <button class="chip suggest" type="button" aria-label={c ? `React with :${c.name}:` : `React with ${key}`} onclick={() => toggle(key, true)}>
          {#if !key.startsWith('custom:')}
            <img src={twemojiUrl(key)} alt="" draggable="false" />
          {:else if c?.hash}
            <img src={stillSrc(c)} alt="" draggable="false" {@attach animatedEmoji(c)} />
          {/if}
        </button>
      {/if}
    {/each}
    {#if !archived}
      <button class="chip add" type="button" aria-label="Add reaction" data-menu-toggle onclick={(ev) => { anchor = ev.currentTarget; picking = !picking }}>
        <Icon name="smile" size={16} />
      </button>
    {/if}
  </div>
{/if}
{#if picking && anchor}
  <EmojiPopover {anchor} onPick={pick} onClose={() => (picking = false)} />
{/if}
{#if who}
  {#key who.key + who.x + who.y}
    <PeoplePopover label={who.label} icon={who.icon} people={who.people} note={who.note} {serverId} x={who.x} y={who.y} opener={who.opener} onClose={() => { whoReq++; who = null }} />
  {/key}
{/if}

<style>
  .reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .wrap { position: relative; display: inline-flex; }
  .chip { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border-radius: var(--radius-sm); border: 1px solid var(--bg-4); background: var(--bg-3); color: var(--text-2); font-size: 13px; }
  .chip:hover { border-color: var(--text-3); }
  .chip.locked { cursor: default; opacity: .7; }
  .chip.locked:hover { border-color: var(--bg-4); }
  .chip.mine { border-color: var(--focus-ring); background: var(--accent-soft); color: var(--text); }
  /* light themes edge emoji so white details show on the chip (#182; --emoji-edge is transparent on dark ones) */
  .chip img { width: 16px; height: 16px; filter: drop-shadow(0 0 1px var(--emoji-edge)); }
  .gone { color: var(--text-3); font-size: 12px; }
  .suggest { opacity: .45; padding: 0 6px; }
  .suggest:hover, .suggest:focus-visible { opacity: .9; }
  .add { padding: 0 6px; }
</style>

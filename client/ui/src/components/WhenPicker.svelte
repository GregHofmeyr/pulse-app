<script lang="ts">
  // A custom time for Send later (#299) or Remind me (#300): a day and a time in your own time (the server keeps it in
  // UTC), checked to be ahead and within a year, then `onPick` with the instant. Placed by its anchor, as the plan form.
  // Enter confirms, Escape or a press outside closes it.
  import { onMount, tick, untrack } from 'svelte'
  import DateField from './DateField.svelte'
  import { clickOutside, portal, tabWrap } from '../lib/actions'
  import { toDay } from '../lib/calendar'
  import { defaultStart, fieldsToIso, isoToFields } from '../lib/plan'
  import { popoverStyle } from '../lib/reactions'
  import { whenLabel, whenReady } from '../lib/schedule'
  import { clock } from '../lib/store.svelte'
  import { errorText } from '../lib/tauri'
  import { closeBack, popFrom, rise } from '../lib/motion'

  let { anchor, title, confirm, initial = null, portalled = false, onPick, onClose }: {
    anchor: HTMLElement
    /** Its heading, e.g. "Send later". */
    title: string
    /** The button's words, e.g. "Schedule". */
    confirm: string
    /** The time it starts at (an instant); none: the next whole hour after an hour from now. */
    initial?: string | null
    /** Drawn out at the page (Send later's, #775), Tab kept inside it: at the end of the page, Tab off it would land
     *  nowhere near where it opened. */
    portalled?: boolean
    /** The time picked (an instant); a rejection's words show and it stays open. */
    onPick: (at: string) => Promise<unknown> | unknown
    onClose: () => void
  } = $props()

  const SIZE = { width: 300, height: 190 }
  const style = untrack(() => popoverStyle(anchor.getBoundingClientRect(), SIZE, { width: window.innerWidth, height: window.innerHeight }))
  const start = untrack(() => (initial ? isoToFields(initial) : defaultStart(Date.now())))
  let date = $state(start.date)
  let time = $state(start.time)
  let busy = $state(false)
  let error = $state('')
  let first: HTMLButtonElement | undefined = $state()
  let el: HTMLElement | undefined = $state()
  /** Every close shrinks back into what opened it (#845). */
  const leave = () => closeBack(el, anchor, onClose)
  onMount(() => void tick().then(() => first?.focus()))

  const at = $derived(fieldsToIso(date, time))
  const nowMs = $derived(Date.parse(clock.nowIso))
  const ready = $derived(whenReady(at, Date.now()) && !busy)
  const hint = $derived(!at ? 'Pick a day and a time.' : Date.parse(at) <= nowMs ? 'That time has passed.' : whenReady(at, nowMs) ? whenLabel(at, nowMs) : "That's more than a year away.")

  async function go() {
    if (!ready || !at) return
    busy = true
    error = ''
    try {
      await onPick(at)
      leave()
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }
  function key(e: KeyboardEvent) {
    if (portalled && el && tabWrap(e, el)) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      // read first: closing can take the anchor away (a parent's `remindCustom = null`)
      const back = anchor
      leave()
      // drawn out at the page, nothing near takes the focus back: its button does. Opened from a message's right-click
      // menu, the anchor is the message, which doesn't take the focus (#792): the message's own menu button does
      if (portalled && back?.isConnected) {
        back.focus()
        if (document.activeElement !== back) back.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus()
      }
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      void go()
    }
  }
</script>

<div use:portal={portalled} bind:this={el} class="when menu-surface" use:popFrom={anchor} role="dialog" aria-label={title} tabindex="-1" use:clickOutside={leave} onkeydown={key} {style}>
  <h3 class="popover-title">{title}</h3>
  <div class="row">
    <div class="field"><span class="menu-label" aria-hidden="true">Day</span><DateField bind:button={first} bind:value={date} label="Day" min={toDay(new Date())} /></div>
    <label class="field"><span class="menu-label">Time</span><input class="input input-sm" type="time" bind:value={time} aria-label="Time" /></label>
  </div>
  <small class="hint" aria-live="polite">{hint}</small>
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
  <div class="foot">
    <button type="button" class="btn btn-sm btn-quiet" onclick={leave}>Cancel</button>
    <button type="button" class="btn btn-sm btn-primary" disabled={!ready} onclick={() => void go()}>{confirm}</button>
  </div>
</div>

<style>
  .when { width: 300px; max-width: calc(100vw - 12px); padding: 12px; gap: 8px; color: var(--text); --pop-origin: bottom left; }
  .row { display: flex; gap: 8px; }
  .field { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .field .menu-label { padding: 0 2px; }
  .hint { color: var(--text-3); font-size: 12px; }
  .foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>

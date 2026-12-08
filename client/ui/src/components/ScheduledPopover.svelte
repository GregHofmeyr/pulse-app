<script lang="ts">
  // This chat's scheduled messages (#299), from the line above its composer (or Send later's menu): the list, styled as
  // the pins popover, just above where it opened from. Every chat's are in the inbox's Scheduled tab. Drawn out at the
  // page (#775), so it takes the focus as it opens (Tab from its button would no longer reach it), and Escape, or Tab
  // off either end, closes it back on its button.
  import { onMount, tick, untrack } from 'svelte'
  import { clickOutside, portal, tabLeaves } from '../lib/actions'
  import { scheduledIn } from '../lib/scheduled.svelte'
  import ScheduledList from './ScheduledList.svelte'
  import { closeBack, popFrom } from '../lib/motion'

  let { anchor, channelId, onClose }: { anchor: HTMLElement; channelId: string; onClose: () => void } = $props()

  const items = $derived(scheduledIn(channelId))
  const pos = untrack(() => {
    const r = anchor.getBoundingClientRect()
    return `position: fixed; left: ${Math.max(6, Math.round(r.left))}px; bottom: ${Math.round(window.innerHeight - r.top + 6)}px; z-index: 50;`
  })
  let el: HTMLElement | undefined = $state()
  /** Every close shrinks back into what opened it (#845). */
  const leave = () => closeBack(el, anchor, onClose)
  onMount(() => void tick().then(() => el?.focus()))
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' || (el && tabLeaves(e, el))) {
      e.preventDefault()
      e.stopPropagation()
      leave()
      if (anchor.isConnected) anchor.focus()
    }
  }
</script>

<div use:portal bind:this={el} class="sched-pop menu-surface" use:popFrom={anchor} role="dialog" aria-label="Scheduled messages" tabindex="-1" style={pos} use:clickOutside={leave} onkeydown={key}>
  <h2 class="popover-title">Scheduled</h2>
  <div class="list"><ScheduledList {items} empty="Nothing scheduled here." emptyTip="Use the clock beside the message box to send one later." /></div>
</div>

<style>
  .sched-pop { width: min(380px, calc(100vw - 24px)); max-height: min(60vh, 520px); padding: 12px 6px 6px; gap: 6px; color: var(--text); --pop-origin: bottom left; }
  h2 { margin: 0 8px; }
  .list { min-height: 0; overflow-y: auto; }
</style>

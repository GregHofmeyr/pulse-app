<script lang="ts" generics="T">
  // A row of mutually exclusive options (a radio group) for settings panes and popovers. Too many options for its
  // box (the inbox's six tabs, #454): the row scrolls sideways instead of spilling out, the wheel scrolls it too,
  // a soft fade marks the side with more, and the picked option is always scrolled into view.
  // With `tabs` it is a tablist instead (Settings → Profile's five tabs, #716): roving tab order, arrows / Home / End
  // move and pick, and each tab controls its panel. As a radiogroup it keeps a native radio group's keys: one tab stop,
  // arrows move and pick (wrapping), Home / End go to the ends.
  // Two looks, one per kind of choice: a setting's value is the bordered row with the pick in the accent; tabs that
  // switch what a panel shows (`track`, and always with `tabs`) are app.css's quieter `.tab-track`, as the right
  // panel's tabs and the leaderboard's periods are.
  import { slidePick } from '../lib/motion'

  let { label, options, value, onchange, size = 'md', fill = false, tabs, track = false }: {
    label: string
    options: { value: T; label: string }[]
    value: T
    onchange: (v: T) => void
    /** `sm`: tighter padding and 13px text, for a popover's tab row. */
    size?: 'md' | 'sm'
    /** Stretch across its box with every option the same width (the emoji/GIF picker's tabs, #461). */
    fill?: boolean
    /** A tablist: tab `v` is `#${tabs}-tab-${v}` and controls `#${tabs}-panel-${v}`. */
    tabs?: string
    /** Switches a view rather than setting a value: the `.tab-track` look. */
    track?: boolean
  } = $props()

  const tracked = $derived(track || !!tabs)
  /** The one option in the tab order: the picked one, or the first while none is. */
  const stop = $derived(Math.max(0, options.findIndex((o) => o.value === value)))

  let el: HTMLDivElement | undefined = $state()
  let more = $state({ start: false, end: false })

  function edges() {
    if (!el) return
    more = { start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 }
  }

  // The picked look slides from the old option to the new one (#845, day 2)
  let lastOn: HTMLElement | null = null
  // Keep the picked option in view: only the row's own scroll moves (scrollIntoView would scroll a settings pane).
  $effect(() => {
    void value
    const on = el?.querySelector<HTMLElement>('.on')
    if (el && on && lastOn !== on) slidePick(el, lastOn, on)
    lastOn = on ?? null
    if (el && on) {
      const l = on.offsetLeft
      const r = l + on.offsetWidth
      if (l < el.scrollLeft) el.scrollLeft = Math.max(0, l - 24)
      else if (r > el.scrollLeft + el.clientWidth) el.scrollLeft = r - el.clientWidth + 24
    }
    edges()
  })

  function keys(e: KeyboardEvent) {
    const i = stop
    const n = options.length
    // a radio group's arrows go both ways (Up / Down too); a tab row's go sideways only
    const next = e.key === 'ArrowRight' || (!tabs && e.key === 'ArrowDown')
    const prev = e.key === 'ArrowLeft' || (!tabs && e.key === 'ArrowUp')
    const to = next ? (i + 1) % n : prev ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (to < 0) return
    e.preventDefault()
    onchange(options[to].value)
    el?.querySelectorAll<HTMLElement>('button')[to]?.focus()
  }

  $effect(() => {
    if (!el) return
    const node = el
    // A vertical wheel scrolls the row sideways while it has more to show (a mouse has no sideways wheel).
    const wheel = (e: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      e.preventDefault()
      node.scrollLeft += e.deltaY
    }
    node.addEventListener('wheel', wheel, { passive: false })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(edges)
    ro?.observe(node)
    return () => {
      node.removeEventListener('wheel', wheel)
      ro?.disconnect()
    }
  })
</script>

{#if tabs}
  <div bind:this={el} class="seg tab-track" class:sm={size === 'sm'} class:fill class:more-start={more.start} class:more-end={more.end}
    role="tablist" aria-label={label} tabindex="-1" onscroll={edges} onkeydown={keys}>
    {#each options as o, i}
      <button type="button" role="tab" id="{tabs}-tab-{o.value}" aria-selected={value === o.value} aria-controls="{tabs}-panel-{o.value}"
        tabindex={i === stop ? 0 : -1} class:on={value === o.value} onclick={() => onchange(o.value)}>{o.label}</button>
    {/each}
  </div>
{:else}
  <div bind:this={el} class="seg" class:tab-track={tracked} class:sm={size === 'sm'} class:fill class:more-start={more.start} class:more-end={more.end}
    role="radiogroup" aria-label={label} onscroll={edges} onkeydown={keys}>
    {#each options as o, i}
      <button type="button" role="radio" aria-checked={value === o.value} tabindex={i === stop ? 0 : -1} class:on={value === o.value} onclick={() => onchange(o.value)}>{o.label}</button>
    {/each}
  </div>
{/if}

<style>
  /* max-width + overflow-x: never wider than its box; it scrolls instead, and the fade says there's more. The mask
     only reads alpha: --bg-1 is just an opaque colour token here (every theme's is solid). The value look's border,
     padding and colours are scoped to :not(.tab-track), so app.css's track look applies as it is. */
  .seg { --fade-start: 0px; --fade-end: 0px; position: relative; display: inline-flex; align-self: flex-start; max-width: 100%; min-width: 0; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain;
    mask-image: linear-gradient(to right, transparent 0, var(--bg-1) var(--fade-start), var(--bg-1) calc(100% - var(--fade-end)), transparent 100%); }
  .seg.more-start { --fade-start: 28px; }
  .seg.more-end { --fade-end: 28px; }
  .seg button { flex: none; white-space: nowrap; }
  .seg.fill { display: flex; align-self: stretch; }
  .seg.fill button { flex: 1 1 0; }
  .seg:not(.tab-track) { border: 1px solid var(--bg-4); border-radius: var(--radius-md); }
  .seg:not(.tab-track) button { padding: 8px 14px; border: 0; background: transparent; color: var(--text-2); font-weight: 600; }
  .seg.sm:not(.tab-track) button { padding: 6px 10px; font-size: 13px; }
  .seg:not(.tab-track) button:not(.on):hover { background: var(--bg-3); color: var(--text); }
  .seg:not(.tab-track) button.on { background: var(--accent); color: var(--on-accent); }
</style>

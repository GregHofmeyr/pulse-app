<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { clickOutside, portal } from '../lib/actions'
  import { placeMenu } from '../lib/menuPlace'
  import { suggest, type Mentionable } from '../lib/mentions'
  import { PIN_FOR } from '../lib/pins'
  import { remindPicks } from '../lib/schedule'
  import MenuFlyout from './MenuFlyout.svelte'
  import type { PinDuration } from '../lib/protocol/PinDuration'

  let {
    x,
    y,
    opener,
    award = null,
    link = null,
    members = [],
    onAward,
    onCopy,
    onSave = null,
    pin = null,
    onPin = () => {},
    onUnpin = () => {},
    onRemind = null,
    onLink,
    onUnlink,
    onClose,
  }: {
    x: number
    y: number
    /** What had focus (or was clicked): focus goes back to it when the menu closes from the keyboard. */
    opener: HTMLElement
    /** The award entry: none on your own line. */
    award?: 'give' | 'take' | null
    /** The plain-name entry: none on a member's line. */
    link?: 'link' | 'unlink' | null
    /** Who a plain name can be linked to. */
    members?: Mentionable[]
    onAward: () => unknown
    /** Null where there is nothing to copy (an image without a caption). */
    onCopy: (() => unknown) | null
    /** Save image (#206): only on an image line. */
    onSave?: (() => unknown) | null
    /** The whole quote's pin (#257): 'pin' offers Pin quote, a flyout of lengths (as the message menu's); 'unpin'
     *  offers Unpin quote; null (a QotY option) neither. */
    pin?: 'pin' | 'unpin' | null
    onPin?: (duration: PinDuration) => unknown
    onUnpin?: () => unknown
    /** Remind me (#412), about the whole quote, a flyout of times: one of them (an instant), or `null` for Custom… (the
     *  caller asks). Absent: no such entry. */
    onRemind?: ((at: string | null) => unknown) | null
    onLink: (userId: string) => unknown
    onUnlink: () => unknown
    onClose: () => void
  } = $props()

  let el = $state<HTMLElement>()
  const x0 = untrack(() => x)
  const y0 = untrack(() => y)
  let left = $state(x0)
  let top = $state(y0)
  /** where its pop-in grows from: the corner nearest the cursor (#181) */
  let origin = $state('top left')
  let closed = false
  let picking = $state(false)
  let query = $state('')
  const matches = $derived(suggest(members, query))

  function place() {
    if (!el) return
    // the layout size: the .pop-in entrance scales the box while it runs
    const r = { width: el.offsetWidth, height: el.offsetHeight }
    ;({ left, top, origin } = placeMenu(x0, y0, r.width, r.height))
  }
  onMount(() => {
    place()
    focusItem(0)
  })

  // the menu's own items (the flyouts' choices sit inside it, under their own menus)
  const items = () => (el ? [...el.querySelectorAll<HTMLElement>('[data-item]')] : [])
  let flyout = $state<ReturnType<typeof MenuFlyout>>()
  let remindFlyout = $state<ReturnType<typeof MenuFlyout>>()
  const flyouts = () => [flyout, remindFlyout]
  const closeSub = () => flyouts().forEach((f) => f?.close(false))
  const remindChoices = untrack(() => remindPicks(Date.now()))
  function focusItem(i: number) {
    const list = items()
    if (list.length) list[(i + list.length) % list.length].focus()
  }
  function startPicking() {
    picking = true
    // the picker is taller than the menu: re-fit it once drawn, then type-ahead gets the focus
    queueMicrotask(() => {
      if (closed) return
      place()
      el?.querySelector<HTMLInputElement>('input')?.focus()
    })
  }

  function close(restoreFocus: boolean) {
    if (closed) return
    closed = true
    if (restoreFocus && opener.isConnected) opener.focus()
    onClose()
  }
  /** Focus goes back first, then it acts, then the menu goes (same order as the participant menu). */
  function pick(action: () => unknown) {
    if (closed) return
    if (opener.isConnected) opener.focus()
    void action()
    close(false)
  }

  function keydown(e: KeyboardEvent) {
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLElement)
    // the pin and remind flyouts (as the message menu's): ArrowLeft closes them, and a hover-opened one takes the first Escape
    if (e.key === 'ArrowLeft' && !picking) { e.preventDefault(); closeSub(); return }
    if (e.key === 'Escape' && flyouts().some((f) => f?.isOpen())) { e.preventDefault(); e.stopPropagation(); closeSub(); return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) closeSub()
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(at + 1); break
      case 'ArrowUp': e.preventDefault(); focusItem(at < 0 ? -1 : at - 1); break
      // in the search box Home/End move the caret
      case 'Home': if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); focusItem(0) } break
      case 'End': if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); focusItem(-1) } break
      case 'Escape': e.preventDefault(); close(true); break
      case 'Tab': e.preventDefault(); close(true); break
      case 'Enter': {
        const t = e.target as HTMLElement
        if (t instanceof HTMLButtonElement) {
          e.preventDefault()
          t.click()
        } else if (t instanceof HTMLInputElement && matches[0]) {
          e.preventDefault()
          pick(() => onLink(matches[0].id))
        }
        break
      }
    }
  }
</script>

<div use:portal bind:this={el} class="menu menu-surface pop-in" role="menu" aria-label="Line actions" tabindex="-1" style:position="fixed" style:left="{left}px" style:top="{top}px" style:--pop-origin={origin}
  onkeydown={keydown} use:clickOutside={(e) => close(e.type === 'keydown')}
  onpointerover={(e) => {
    // another of the menu's own items under the pointer closes the other flyouts
    const t = (e.target as Element).closest?.('[data-item]')
    if (!t || t.parentElement !== el) return
    for (const f of flyouts()) if (t !== f?.trigger()) f?.closeSoon()
  }}>
  {#if picking}
    <input type="text" class="input input-sm find" data-item aria-label="Find a member" placeholder="Find a member" autocomplete="off" bind:value={query} />
    <div role="group" aria-label="Members">
      {#each matches as m (m.id)}
        <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(() => onLink(m.id))}>{m.name}</button>
      {:else}
        <span class="none">No one by that name</span>
      {/each}
    </div>
  {:else}
    <!-- #756: this line (award, image, name), then the whole quote (copy, pin, remind) after a line; app.css hides a
         line left at an edge -->
    {#if award}
      <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onAward)}>{award === 'give' ? 'Give quote award' : 'Take back award'}</button>
    {/if}
    {#if onSave}<button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onSave)}>Save image</button>{/if}
    {#if link === 'link'}
      <button type="button" class="menu-item" role="menuitem" data-item onclick={startPicking}>Link to a member…</button>
    {:else if link === 'unlink'}
      <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onUnlink)}>Unlink</button>
    {/if}
    <span class="menu-sep" role="separator"></span>
    {#if onCopy}<button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onCopy)}>Copy quote</button>{/if}
    {#if pin === 'pin'}
      <MenuFlyout bind:this={flyout} label="Pin quote" flyoutLabel="Pin quote for" menuLeft={left} menuTop={top} item="pin"
        choices={PIN_FOR} onPick={(i) => pick(() => onPin(PIN_FOR[i].duration))} />
    {:else if pin === 'unpin'}
      <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onUnpin)}>Unpin quote</button>
    {/if}
    {#if onRemind}
      <MenuFlyout bind:this={remindFlyout} label="Remind me" flyoutLabel="Remind me about this" menuLeft={left} menuTop={top} item="remind"
        choices={[...remindChoices, { label: 'Custom…' }]} onPick={(i) => pick(() => onRemind?.(remindChoices[i]?.at ?? null))} />
    {/if}
  {/if}
</div>

<style>
  .menu { position: fixed; z-index: 60; width: max-content; min-width: 220px; max-width: 280px; gap: 2px; font-size: 13px; outline: none; --pop-origin: top left; }
  .find { margin-bottom: 2px; }
  [role='group'] { display: flex; flex-direction: column; gap: 2px; }
  .none { padding: 6px 10px; color: var(--text-3); }
</style>

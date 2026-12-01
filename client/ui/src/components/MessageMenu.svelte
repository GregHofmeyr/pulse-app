<script lang="ts">
  // A message's menu (#178): from its action bar's More, or a right-click (Shift+F10, the menu key) on the message.
  // Pin message, with its lengths as the shared hover flyout (MenuFlyout, as Mute's), or Unpin message on a pinned
  // one; End poll on your own open poll (#157); Edit plan and Cancel plan on your own plan (#387); Show previews again on your own message with a removed one (#94); and Add to quotes (#316), a flyout of the server's quotes channels when
  // it has several; Remind me (#300), a flyout of times; and Save message (#315), or Remove from saved on one you saved; and Forward… (#302), which opens the chat picker; and Edit history (#415) on an edited message, which opens its versions (as "(edited)" does); and Delete comment (#622) on someone else's comment on a build you may remove. Built like the channel menu: placed by placeMenu, arrows move, Escape closes a hover-opened flyout first.
  import { onMount, untrack } from 'svelte'
  import { clickOutside, portal } from '../lib/actions'
  import { placeMenu } from '../lib/menuPlace'
  import { PIN_FOR } from '../lib/pins'
  import { remindPicks } from '../lib/schedule'
  import MenuFlyout from './MenuFlyout.svelte'
  import type { PinDuration } from '../lib/protocol/PinDuration'

  let { pinned, x, y, opener, onPin, onUnpin, onRemind, saved = false, onSave, onUnsave, onForward, onEditHistory, onEndPoll, onEditPoll, onEditPlan, onCancelPlan, onShowPreviews, quotesChannels = [], onQuote, onDeleteComment, onClose }: {
    /** The message is pinned: Unpin message instead of Pin message. */
    pinned: boolean
    x: number
    y: number
    /** What it opened from: focus goes back to it when the menu closes from the keyboard. */
    opener: HTMLElement
    /** Pin message / Unpin message; both absent where messages aren't pinned (a reply in a quote's or clip's thread,
     *  #412, whose menu is Remind me alone). */
    onPin?: (duration: PinDuration) => unknown
    onUnpin?: () => unknown
    /** Remind me (#300), a flyout of times: one of them (an instant), or `null` for Custom… (the caller asks). */
    onRemind?: (at: string | null) => unknown
    /** You saved this message (#315): Remove from saved instead of Save message. */
    saved?: boolean
    /** Save message (#315), private to you. */
    onSave?: () => unknown
    onUnsave?: () => unknown
    /** Forward… (#302): the caller opens the chat picker. */
    onForward?: () => unknown
    /** Set on an edited message (#415): Edit history, which opens its versions (as its "(edited)" does). */
    onEditHistory?: () => unknown
    /** Set on your own open poll (#157): End poll. */
    onEndPoll?: () => unknown
    /** Your open poll's Edit poll (#265). */
    onEditPoll?: () => unknown
    /** Set on your own plan, not cancelled (#387): Edit plan and Cancel plan. */
    onEditPlan?: () => unknown
    onCancelPlan?: () => unknown
    /** Set on your own message with a removed link preview (#94): Show previews again. */
    onShowPreviews?: () => unknown
    /** Add to quotes (#316): the server's quotes channels this message can become a quote in (none: no item). One
     *  is a plain item; several, a flyout to pick from. */
    quotesChannels?: readonly { id: string; name: string }[]
    onQuote?: (channelId: string) => unknown
    /** Set on someone else's comment on a build you may remove (#622): Delete comment, which the caller asks about
     *  first. */
    onDeleteComment?: () => unknown
    onClose: () => void
  } = $props()
  const quoteChoices = $derived(quotesChannels.map((c) => ({ label: `#${c.name}` })))
  // read when the menu opens: "in 20 minutes" is from now
  const remindChoices = untrack(() => remindPicks(Date.now()))

  let el = $state<HTMLElement>()
  let left = $state(untrack(() => x))
  let top = $state(untrack(() => y))
  /** where its pop-in grows from: the corner nearest the cursor (#181) */
  let origin = $state('top left')
  let closed = false

  onMount(() => {
    if (!el) return
    // the layout size: the .pop-in entrance scales the box while it runs
    ;({ left, top, origin } = placeMenu(x, y, el.offsetWidth, el.offsetHeight))
    focusItem(0)
  })

  // the menu's own items (the flyout's sit inside it, under their own menu)
  const items = () => (el ? [...el.querySelectorAll<HTMLButtonElement>(':scope > [data-item]:not(:disabled)')] : [])
  function focusItem(i: number) {
    const list = items()
    if (list.length) list[(i + list.length) % list.length].focus()
  }

  let flyout = $state<ReturnType<typeof MenuFlyout>>()
  let quoteFlyout = $state<ReturnType<typeof MenuFlyout>>()
  let remindFlyout = $state<ReturnType<typeof MenuFlyout>>()
  const flyouts = () => [flyout, quoteFlyout, remindFlyout]
  const closeSub = (refocus: boolean | 'if-inside') => flyouts().forEach((f) => f?.close(refocus))

  function close(restoreFocus: boolean) {
    if (closed) return
    closed = true
    if (restoreFocus && opener.isConnected) opener.focus()
    onClose()
  }
  /** Focus goes back first, then it acts, then the menu goes (as the channel menu). */
  function pick(action: () => unknown) {
    if (closed) return
    if (opener.isConnected) opener.focus()
    void action()
    close(false)
  }

  function keydown(e: KeyboardEvent) {
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowLeft') { e.preventDefault(); closeSub(false); return }
    // a flyout opened by hover: the first Escape closes just it (and not, from the window, the menu)
    if (e.key === 'Escape' && flyouts().some((f) => f?.isOpen())) { e.preventDefault(); e.stopPropagation(); closeSub(false); return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) closeSub(false)
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(at + 1); break
      case 'ArrowUp': e.preventDefault(); focusItem(at < 0 ? -1 : at - 1); break
      case 'Home': e.preventDefault(); focusItem(0); break
      case 'End': e.preventDefault(); focusItem(-1); break
      case 'Escape': e.preventDefault(); close(true); break
      case 'Tab': e.preventDefault(); close(true); break
    }
  }
</script>

<div use:portal bind:this={el} class="menu menu-surface pop-in" role="menu" aria-label="Message actions" tabindex="-1" style:left="{left}px" style:top="{top}px" style:--pop-origin={origin}
  onkeydown={keydown} use:clickOutside={(e) => close(e.type === 'keydown')}
  onpointerover={(e) => {
    // another of the menu's own items under the pointer closes the flyout
    const t = (e.target as Element).closest?.('[data-item]')
    if (!t || t.parentElement !== el) return
    for (const f of flyouts()) if (t !== f?.trigger()) f?.closeSoon()
  }}>
  {#if pinned && onUnpin}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onUnpin)}>Unpin message</button>
  {:else if !pinned && onPin}
    <MenuFlyout bind:this={flyout} label="Pin message" flyoutLabel="Pin message for" menuLeft={left} menuTop={top} item="pin"
      choices={PIN_FOR} onPick={(i) => pick(() => onPin(PIN_FOR[i].duration))} />
  {/if}
  {#if onRemind}
    <MenuFlyout bind:this={remindFlyout} label="Remind me" flyoutLabel="Remind me about this" menuLeft={left} menuTop={top} item="remind"
      choices={[...remindChoices, { label: 'Custom…' }]} onPick={(i) => pick(() => onRemind(remindChoices[i]?.at ?? null))} />
  {/if}
  {#if saved && onUnsave}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onUnsave)}>Remove from saved</button>
  {:else if !saved && onSave}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onSave)}>Save message</button>
  {/if}
  {#if onForward}
    <button type="button" class="menu-item" role="menuitem" aria-haspopup="dialog" data-item onclick={() => pick(onForward)}>Forward…</button>
  {/if}
  <!-- in groups: keep it (pin, remind, save, forward), edit it, then the rest; a line before each that shows -->
  <span class="menu-sep" role="separator"></span>
  {#if onEditHistory}
    <button type="button" class="menu-item" role="menuitem" aria-haspopup="dialog" data-item onclick={() => pick(onEditHistory)}>Edit history</button>
  {/if}
  {#if onEditPoll}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onEditPoll)}>Edit poll</button>
  {/if}
  {#if onEndPoll}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onEndPoll)}>End poll</button>
  {/if}
  {#if onEditPlan}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onEditPlan)}>Edit plan</button>
  {/if}
  {#if onCancelPlan}
    <button type="button" class="menu-item danger" role="menuitem" data-item onclick={() => pick(onCancelPlan)}>Cancel plan</button>
  {/if}
  <span class="menu-sep" role="separator"></span>
  {#if onShowPreviews}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(onShowPreviews)}>Show previews again</button>
  {/if}
  {#if onQuote && quotesChannels.length === 1}
    <button type="button" class="menu-item" role="menuitem" data-item onclick={() => pick(() => onQuote(quotesChannels[0].id))}>Add to quotes</button>
  {:else if onQuote && quotesChannels.length > 1}
    <MenuFlyout bind:this={quoteFlyout} label="Add to quotes…" flyoutLabel="Add to quotes in" menuLeft={left} menuTop={top} item="quote"
      choices={quoteChoices} onPick={(i) => pick(() => onQuote(quotesChannels[i].id))} />
  {/if}
  {#if onDeleteComment}
    <span class="menu-sep" role="separator"></span>
    <button type="button" class="menu-item danger" role="menuitem" aria-haspopup="dialog" data-item onclick={() => pick(onDeleteComment)}>Delete comment</button>
  {/if}
</div>

<style>
  .menu { position: fixed; z-index: 60; width: max-content; min-width: 220px; max-width: 280px; gap: 2px; outline: none; --pop-origin: top left; }
</style>

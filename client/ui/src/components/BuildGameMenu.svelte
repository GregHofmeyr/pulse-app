<script lang="ts">
  // A game's right-click menu in the builds panel's Games list (#626; or the menu key / Shift+F10 on its row): "Build
  // template…", which opens the game's notes template. Placed and driven as a build's menu is (BuildMenu.svelte).
  import { onMount, untrack } from 'svelte'
  import Icon from './Icon.svelte'
  import { clickOutside, portal } from '../lib/actions'
  import { placeMenu } from '../lib/menuPlace'

  let { gameName, x, y, opener, onTemplate, onClose }: {
    gameName: string
    x: number
    y: number
    /** What it opened from: the focus goes back there when it closes from the keyboard. */
    opener: HTMLElement
    onTemplate: () => void
    onClose: () => void
  } = $props()

  let el = $state<HTMLElement>()
  let left = $state(untrack(() => x))
  let top = $state(untrack(() => y))
  let origin = $state('top left')
  let closed = false
  onMount(() => {
    if (!el) return
    ;({ left, top, origin } = placeMenu(x, y, el.offsetWidth, el.offsetHeight))
    el.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
  })
  function close(restoreFocus: boolean) {
    if (closed) return
    closed = true
    if (restoreFocus && opener.isConnected) opener.focus()
    onClose()
  }
  function pick() {
    if (closed) return
    onTemplate()
    close(false)
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      close(true)
    }
  }
</script>

<div use:portal bind:this={el} class="game-menu menu menu-surface pop-in" role="menu" aria-label="Actions for {gameName}" tabindex="-1"
  style:left="{left}px" style:top="{top}px" style:--pop-origin={origin} onkeydown={keydown} use:clickOutside={(e) => close(e.type === 'keydown')}>
  <button type="button" class="menu-item" role="menuitem" onclick={pick}><Icon name="pencil" size={14} />Build template…</button>
</div>

<style>
  .menu { position: fixed; z-index: 60; width: max-content; min-width: 180px; max-width: 280px; gap: 2px; outline: none; --pop-origin: top left; }
</style>

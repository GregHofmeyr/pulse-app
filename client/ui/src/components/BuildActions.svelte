<script lang="ts">
  // A build page's Actions menu (#618): Pin to side (#619) for anyone, Edit for its author, Archive (or Restore) and Delete for its author or the
  // server's owner (spec §5.1; the server refuses anyone else anyway). Delete asks first. It sits in the build page's top row. `items` adds the quick-access
  // entries (Pin to side #619, Pop out #620) above them. Copy link (#621) is there for everyone, so the menu always is.
  import { tick } from 'svelte'
  import Icon from './Icon.svelte'
  import { clickOutside } from '../lib/actions'
  import { popOut } from '../lib/motion'
  import { isArchived, type BuildActionItem } from '../lib/builds'
  import { buildLink } from '../lib/buildLinks'
  import { isPinned } from '../lib/pinnedBuild.svelte'
  import { api, errorText } from '../lib/tauri'
  import type { Message } from '../lib/protocol/Message'

  let { message, canEdit, canArchive, canDelete, items, onEdit = () => {}, onItem = () => {}, onDeleted = () => {} }: {
    message: Message
    canEdit: boolean
    canArchive: boolean
    canDelete: boolean
    /** Quick-access entries, in this order. `pin` reads Unpin while this build is the pinned one (#619). */
    items: BuildActionItem[]
    onEdit?: () => void
    onItem?: (item: BuildActionItem) => void
    /** The delete went through (its MessageDeleted also arrives). */
    onDeleted?: () => void
  } = $props()

  const ITEM: Record<BuildActionItem, { label: string; icon: 'pin' | 'expand' | 'message' }> = {
    pin: { label: 'Pin to side', icon: 'pin' },
    popout: { label: 'Pop out', icon: 'expand' },
    forward: { label: 'Forward…', icon: 'message' },
  }

  let opener: HTMLButtonElement | undefined = $state()
  let keep: HTMLButtonElement | undefined = $state()
  let menu = $state(false)
  let asking = $state(false)
  let busy = $state(false)
  let error = $state('')
  const archived = $derived(isArchived(message))
  const pinned = $derived(isPinned(message.id))
  // Copy link (#621): `pulse://build/…`, opens in Pulse for anyone in this server; the Actions button says so for a moment
  let copied = $state(false)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  $effect(() => () => clearTimeout(copiedTimer))
  const copyLink = () => pick(() => void run(async () => {
    await navigator.clipboard.writeText(buildLink(message.channel_id, message.id))
    copied = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied = false), 2000)
  }))

  function closeMenu(e?: Event) {
    menu = false
    if (e instanceof KeyboardEvent) opener?.focus()
  }
  function pick(f: () => void) {
    menu = false
    f()
  }
  async function run(f: () => Promise<unknown>, done: () => void = () => {}) {
    if (busy) return
    busy = true
    error = ''
    try {
      await f()
      done()
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }
  // The MessageUpdated (or BuildsArchived) that follows changes the copies everywhere; nothing is applied here.
  const archive = () => pick(() => void run(() => api.setBuildArchived(message.id, !archived)))
  async function askDelete() {
    menu = false
    error = ''
    asking = true
    await tick()
    keep?.focus()
  }
  function askKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || busy) return
    e.preventDefault()
    e.stopPropagation()
    asking = false
    opener?.focus()
  }
  const remove = () => run(() => api.deleteBuild(message.id), () => {
    asking = false
    onDeleted()
  })
</script>

<div class="build-actions">
  <button bind:this={opener} type="button" class="btn btn-secondary" aria-haspopup="menu" aria-expanded={menu} data-menu-toggle
    onclick={() => (menu = !menu)}>{copied ? 'Link copied' : 'Actions'}</button>
  {#if menu}
    <div class="menu menu-surface" role="menu" tabindex="-1" in:popOut={{ from: opener }} out:popOut={{ from: opener }} use:clickOutside={closeMenu}
      onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(e) } }}>
      {#each items as it (it)}
        <button type="button" class="menu-item" role="menuitem" onclick={() => pick(() => onItem(it))}><Icon name={ITEM[it].icon} size={14} />{it === 'pin' && pinned ? 'Unpin' : ITEM[it].label}</button>
      {/each}
      <button type="button" class="menu-item" role="menuitem" onclick={copyLink}><Icon name="copy" size={14} />Copy link</button>
      {#if canEdit}
        <button type="button" class="menu-item" role="menuitem" onclick={() => pick(onEdit)}><Icon name="pencil" size={14} />Edit</button>
      {/if}
      {#if canArchive}
        <button type="button" class="menu-item" role="menuitem" onclick={archive}><Icon name="inbox" size={14} />{archived ? 'Restore' : 'Archive'}</button>
      {/if}
      {#if canDelete}
        <button type="button" class="menu-item danger" role="menuitem" onclick={() => void askDelete()}><Icon name="trash" size={14} />Delete</button>
      {/if}
    </div>
  {/if}
  {#if asking}
    <div class="ask menu-surface" role="alertdialog" in:popOut={{ from: opener }} out:popOut={{ from: opener }} aria-label="Delete build" tabindex="-1"
      use:clickOutside={() => { if (!busy) asking = false }} onkeydown={askKey}>
      <p>Delete this build? Its screenshots and comments go too.</p>
      {#if error}<p class="ask-err" role="alert">{error}</p>{/if}
      <button bind:this={keep} type="button" class="btn btn-secondary" disabled={busy} onclick={() => (asking = false)}>Cancel</button>
      <button type="button" class="btn btn-danger" disabled={busy} onclick={() => void remove()}>Delete</button>
    </div>
  {/if}
  <!-- over the page, not in the row: the top row never grows (#618 testing); the question shows its own. Escape
       (clickOutside's), a click away or its close button dismisses it (#645 review) -->
  {#if error && !asking}
    <div class="err menu-surface" role="alert" use:clickOutside={() => (error = '')}>
      <span class="err-text">{error}</span>
      <button type="button" class="icon-btn icon-btn-xs" aria-label="Dismiss error" data-tip="Dismiss" onclick={() => (error = '')}><Icon name="x" size={12} /></button>
    </div>
  {/if}
</div>

<style>
  .build-actions { position: relative; display: flex; align-items: center; }
  .menu { position: absolute; z-index: 6; right: 0; top: calc(100% + 4px); min-width: 160px; outline: none; --pop-origin: top right; }
  .ask { position: absolute; z-index: 6; right: 0; top: calc(100% + 4px); width: 260px; padding: 10px; flex-direction: row; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
  .ask p { flex-basis: 100%; margin: 0 0 4px; font-size: 13px; color: var(--text); }
  .ask p.ask-err { color: var(--danger-text); font-size: 12px; overflow-wrap: anywhere; }
  .err { position: absolute; z-index: 6; right: 0; top: calc(100% + 4px); display: flex; flex-direction: row; align-items: flex-start; gap: 6px; width: max-content; max-width: 260px; margin: 0; padding: 4px 4px 4px 10px; box-sizing: border-box; }
  .err-text { flex: 1; min-width: 0; color: var(--danger-text); font-size: 12px; line-height: 18px; padding: 3px 0; overflow-wrap: anywhere; }
  .err .icon-btn { flex-shrink: 0; }
</style>

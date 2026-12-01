<script lang="ts">
  // A person's menu (#113, #137): from a member-list row, a message author, or a right-click on their profile card
  // (where the server may be none and View profile is left out: you're on it), or a message author in a DM or group
  // (#189: no server, so no server nickname). The profile, a message, server mute / deafen (#144: as the voice
  // participant menu's), and the nickname items, Appear offline to them (#45), and in a DM muting it (the DM list's
  // flyout, #190), and in a group's member list Remove from group (#335), Invite to server (#80); in a server you own, Remove from server (#371), Ban (#80) and Make owner (#418, handing it
  // over, asked in the shell with the server's name), and on someone banned from it Unban (#80, from Server settings ›
  // Bans). Keyboard and focus work as in the voice participant menu.
  import { onMount, untrack } from 'svelte'
  import { app, clock, ui } from '../lib/store.svelte'
  import { placeMenu } from '../lib/menuPlace'
  import { api, errorText } from '../lib/tauri'
  import { muteUntil } from '../lib/muteDurations'
  import { displayName, inServerVoice, isMember, serverVoiceOf } from '../lib/selectors'
  import { memberVoiceItems } from '../lib/participantMenu'
  import ServerVoiceItem from './ServerVoiceItem.svelte'
  import { clickOutside, portal } from '../lib/actions'
  import { openCard } from '../lib/profileCard.svelte'
  import NicknameItems from './NicknameItems.svelte'
  import AppearOfflineItem from './AppearOfflineItem.svelte'
  import BlockItem from './BlockItem.svelte'
  import GameInviteItem from './GameInviteItem.svelte'
  import ServerInviteItem from './ServerInviteItem.svelte'
  import HideGameItem from './HideGameItem.svelte'
  import LiveNotifyItem from './LiveNotifyItem.svelte'
  import JoinSoundMuteItem from './JoinSoundMuteItem.svelte'
  import JoinGameItem from './JoinGameItem.svelte'
  import MessageSoundItem from './MessageSoundItem.svelte'
  import MuteFlyout from './MuteFlyout.svelte'
  import PersonDndItem from './PersonDndItem.svelte'

  let { serverId, userId, x, y, opener, onClose, onMessage, onRemove, onUnban, onViewProfile, onPicked, fromCard = false, muteChannelId = null, escapeStays = false }: {
    /** The server it opens in, or null (a card opened outside servers). */
    serverId: string | null
    userId: string
    x: number
    y: number
    /** What had focus (or was clicked): focus goes back to it when the menu closes from the keyboard. */
    opener: HTMLElement
    onClose: () => void
    onMessage?: (userId: string) => void
    /** Opened on a group's member list (#335): Remove from group, for anyone but you. */
    onRemove?: (userId: string) => void
    /** Opened on someone banned from a server you own (#80): Unban. */
    onUnban?: (userId: string) => void
    /** Opened on their profile card: no View profile. */
    fromCard?: boolean
    /** View profile, where their card can't open (inside a full profile, #335): what to do instead. */
    onViewProfile?: (userId: string) => void
    /** Opened on a message in your DM with them: Mute conversation mutes that DM. */
    muteChannelId?: string | null
    /** After any entry acts (#335): opened inside a modal an entry's next step can't sit under (the quick switcher),
     *  which then closes. */
    onPicked?: () => void
    /** Its Escape goes no further than the menu (PersonMenu, #349): a popover or panel it opened in (the inbox,
     *  search) stays open. It's drawn out at the page (#763), so this is said here, not by a wrapper round it. */
    escapeStays?: boolean
  } = $props()

  const self = $derived(userId === app.state.me?.id)
  // Remove from server (#371) and Make owner (#418): the server's owner, on anyone else in it (asked first, in the shell)
  const canRemove = $derived(
    !!serverId && !self && app.state.servers.find((s) => s.id === serverId)?.owner_id === app.state.me?.id
      && (app.state.members[serverId] ?? []).some((m) => m.user.id === userId) && isMember(app.state, serverId),
  )
  const name = $derived(displayName(app.state, serverId, userId))
  const muted = $derived(
    !!muteChannelId && app.state.mutes.some((m) => m.target_kind === 'channel' && m.target_id === muteChannelId && (m.until === null || m.until > clock.nowIso)),
  )
  // Server mute / deafen (#144): the undo for one they still have, even out of voice; both while in this server's voice
  const voiceIds = $derived.by(() => {
    const held = serverVoiceOf(app.state, serverId, userId)
    return memberVoiceItems({
      self,
      server: !!serverId,
      inVoice: !!serverId && inServerVoice(app.state, serverId, userId),
      muted: !!held.serverMutedBy,
      deafened: !!held.serverDeafenedBy,
    })
  })
  const reportMute =(f: () => Promise<unknown>) => () => f().catch((e: unknown) => (ui.notice = errorText(e)))
  // the mute flyout (the channel menu's, #131) and the message sound one (#312)
  let flyout = $state<ReturnType<typeof MuteFlyout>>()
  let soundFlyout = $state<ReturnType<typeof MessageSoundItem>>()
  // per-person Do Not Disturb's (#310)
  let dndFlyout = $state<ReturnType<typeof PersonDndItem>>()
  // Invite to server's (#80)
  let inviteFlyout = $state<ReturnType<typeof ServerInviteItem>>()
  const flyouts = () => [flyout, soundFlyout, dndFlyout, inviteFlyout]
  const closeSub = (refocus: boolean | 'if-inside') => { for (const f of flyouts()) f?.close(refocus) }

  let el = $state<HTMLElement>()
  let left = $state(untrack(() => x))
  let top = $state(untrack(() => y))
  /** where its pop-in grows from: the corner nearest the cursor (#181) */
  let origin = $state('top left')
  let closed = false

  onMount(() => {
    if (!el) return
    const r = { width: el.offsetWidth, height: el.offsetHeight }
    ;({ left, top, origin } = placeMenu(x, y, r.width, r.height))
    focusItem(0)
  })

  // the menu's own items (the flyout's sit inside it, under their own menu)
  const items = () => (el ? [...el.querySelectorAll<HTMLElement>(':scope > [data-item]')] : [])
  function focusItem(i: number) {
    const list = items()
    if (list.length) list[(i + list.length) % list.length].focus()
  }

  function close(restoreFocus: boolean) {
    if (closed) return
    closed = true
    if (restoreFocus && opener.isConnected) opener.focus()
    onClose()
  }
  /** Focus goes back first (so a dialog the action opens remembers the right place), then it acts, then the menu goes. */
  function pick(action: () => unknown) {
    if (closed) return
    if (opener.isConnected) opener.focus()
    void action()
    close(false)
    onPicked?.()
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && escapeStays) e.stopPropagation()
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLElement)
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
      case 'Enter': {
        // a button's own Enter would click it too; one path keeps it to a single activation
        const t = e.target as HTMLElement
        if (t instanceof HTMLButtonElement) {
          e.preventDefault()
          t.click()
        }
        break
      }
    }
  }
</script>

<div use:portal bind:this={el} class="menu menu-surface pop-in" role="menu" aria-label="Actions for {name}" tabindex="-1" style:left="{left}px" style:top="{top}px" style:--pop-origin={origin}
  onkeydown={keydown} use:clickOutside={(e) => close(e.type === 'keydown')}
  onpointerover={(e) => {
    // another of the menu's own items under the pointer closes the flyout
    const t = (e.target as Element).closest?.('[data-item]')
    if (t && t.parentElement === el) for (const f of flyouts()) if (t !== f?.trigger()) f?.closeSoon()
  }}>
  <!-- the card opens beside the row the menu came from -->
  {#if !fromCard}
    <button type="button" class="menu-item" role="menuitem" data-item="profile" onclick={() => pick(() => (onViewProfile ? onViewProfile(userId) : openCard(userId, serverId, opener)))}>View profile</button>
  {/if}
  {#if onMessage && !self}
    <button type="button" class="menu-item" role="menuitem" data-item="message" onclick={() => pick(() => onMessage(userId))}>Message</button>
  {/if}
  <JoinGameItem {userId} {pick} />
  <GameInviteItem {userId} {pick} />
  <ServerInviteItem bind:this={inviteFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
  <!-- in groups, each after a line: the server's say over their voice, what you call them and hear from them, Block -->
  {#if serverId && voiceIds.length}
    <span class="menu-sep" role="separator"></span>
    {#each voiceIds as id (id)}<ServerVoiceItem {id} {serverId} {userId} {pick} />{/each}
  {/if}
  <NicknameItems {serverId} {userId} {pick} />
  <LiveNotifyItem {userId} {pick} />
  <JoinSoundMuteItem {userId} {pick} />
  <MessageSoundItem bind:this={soundFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
  <PersonDndItem bind:this={dndFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
  <AppearOfflineItem {userId} {pick} />
  <HideGameItem {userId} {pick} />
  <span class="menu-sep" role="separator"></span>
  <BlockItem {userId} {pick} />
  {#if muteChannelId && !self}
    <span class="menu-sep" role="separator"></span>
    {#if muted}
      <button type="button" class="menu-item" role="menuitem" data-item="mute" onclick={() => pick(reportMute(() => api.clearMute('channel', muteChannelId)))}>Unmute conversation</button>
    {:else}
      <MuteFlyout bind:this={flyout} item="mute" label="Mute conversation" flyoutLabel="Mute {name} for" menuLeft={left} menuTop={top}
        onPick={(m) => pick(reportMute(() => api.setMute('channel', muteChannelId, muteUntil(m))))} />
    {/if}
  {/if}
  {#if canRemove && serverId}
    {@const sid = serverId}
    <span class="menu-sep" role="separator"></span>
    <button type="button" class="menu-item danger" role="menuitem" data-item="make-owner" onclick={() => pick(() => (ui.serverAction = { kind: 'transfer', serverId: sid, userId }))}>Make owner</button>
    <button type="button" class="menu-item danger" role="menuitem" data-item="remove-server" onclick={() => pick(() => (ui.serverAction = { kind: 'remove', serverId: sid, userId }))}>Remove from server</button>
    <button type="button" class="menu-item danger" role="menuitem" data-item="ban" onclick={() => pick(() => (ui.serverAction = { kind: 'ban', serverId: sid, userId }))}>Ban</button>
  {/if}
  {#if onUnban && !self}
    <span class="menu-sep" role="separator"></span>
    <button type="button" class="menu-item" role="menuitem" data-item="unban" onclick={() => pick(() => onUnban(userId))}>Unban</button>
  {/if}
  {#if onRemove && !self}
    <span class="menu-sep" role="separator"></span>
    <button type="button" class="menu-item danger" role="menuitem" data-item="remove" onclick={() => pick(() => onRemove(userId))}>Remove from group</button>
  {/if}
</div>

<style>
  .menu { position: fixed; z-index: 60; width: max-content; min-width: 220px; max-width: 280px; gap: 2px; font-size: 13px; outline: none; --pop-origin: top left; }
  /* on a card the nickname items come first: no line above them */
  .menu > :global(.menu-sep:first-child) { display: none; }
</style>

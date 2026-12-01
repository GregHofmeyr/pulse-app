<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { app } from '../lib/store.svelte'
  import { placeMenu } from '../lib/menuPlace'
  import { displayName, liveIn } from '../lib/selectors'
  import { voice, voiceApi } from '../lib/voice.svelte'
  import { clampVolume, volumeLabel } from '../lib/voiceui'
  import { clickOutside, portal } from '../lib/actions'
  import { menuItems, type MenuCtx, type MenuItemId } from '../lib/participantMenu'
  import { isWindows } from '../lib/stream/platform'
  import { findWatch, stream, streamApi } from '../lib/stream/stream.svelte'
  import { callView, joinAndWatch, openFull, watchModeFor } from '../lib/stream/viewer.svelte'
  import { pickSource } from '../lib/stream/golive.svelte'
  import { watchDisabledReason } from '../lib/stream/viewer'
  import { openCard } from '../lib/profileCard.svelte'
  import { setSoundMute, soundboard } from '../lib/soundboard.svelte'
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
  import PersonDndItem from './PersonDndItem.svelte'
  import ServerVoiceItem from './ServerVoiceItem.svelte'
  import WatchPartyItem from './WatchPartyItem.svelte'

  let {
    channelId,
    serverId,
    userId,
    x,
    y,
    opener,
    onClose,
    onMessage,
    onVoiceSettings,
  }: {
    channelId: string
    serverId: string | null
    userId: string
    x: number
    y: number
    /** What had focus (or was clicked): focus goes back to it when the menu closes from the keyboard. */
    opener: HTMLElement
    onClose: () => void
    onMessage: (userId: string) => void
    onVoiceSettings: () => void
  } = $props()

  const windows = isWindows()
  const self = $derived(userId === app.state.me?.id)
  const name = $derived(displayName(app.state, serverId, userId))
  const live = $derived(!!liveIn(app.state, channelId)[userId])
  const watching = $derived(!!findWatch(channelId, userId))
  const full = $derived(callView.full?.channelId === channelId && callView.full.streamer === userId)
  const inChannel = $derived(voice.channelId === channelId)
  const inCall = $derived(inChannel && voice.connection === 'connected')
  const ctx: MenuCtx = $derived({
    self,
    live,
    watching,
    full,
    inCall,
    // streaming is for server voice channels only (in DM and group calls: #51)
    canGoLive: inCall && !stream.live && !!serverId,
    streamingSelf: stream.live?.channelId === channelId,
    serverCall: !!serverId,
  })
  const ids = $derived(menuItems(ctx))
  // Message sits under View profile, as in every other person menu; the rest come in groups with a line between:
  // their sound, their stream, your own call controls, the server's say over their voice
  const GROUP: Record<MenuItemId, string> = {
    volume: 'sound', 'local-mute': 'sound', 'sound-mute': 'sound', message: 'person',
    'stream-volume': 'stream', watch: 'stream', 'stop-watching': 'stream', 'full-view': 'stream',
    mute: 'self', deafen: 'self', 'go-live': 'self', 'stop-streaming': 'self', 'voice-settings': 'self',
    'server-mute': 'server', 'server-deafen': 'server', disconnect: 'server',
  }
  const grouped = $derived(ids.filter((id) => id !== 'message'))
  const volume = $derived(voice.volumes[userId] ?? 100)
  const streamVolume = $derived(stream.volumes[userId] ?? 100)
  const muted = $derived(!!voice.localMutes[userId])
  const soundMuted = $derived(!!soundboard.mutes[userId])
  const watchReason = $derived(windows ? null : watchDisabledReason({ windows, voiceChannelId: voice.channelId, channelId }))

  let el = $state<HTMLElement>()
  // seeded once, then clamped into the window once it has a size
  let left = $state(untrack(() => x))
  let top = $state(untrack(() => y))
  /** where its pop-in grows from: the corner nearest the cursor (#181) */
  let origin = $state('top left')
  let closed = false

  onMount(() => {
    if (!el) return
    // the layout size: the .pop-in entrance scales the box while it runs
    const r = { width: el.offsetWidth, height: el.offsetHeight }
    ;({ left, top, origin } = placeMenu(x, y, r.width, r.height))
    focusItem(0)
  })

  const items = () => (el ? [...el.querySelectorAll<HTMLElement>('[data-item]')] : [])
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
  /** Focus goes back first (so a dialog the action opens remembers the right place), then it acts, then the menu goes:
   *  the action reads this menu's props, which end with it. */
  function pick(action: () => unknown) {
    if (closed) return
    if (opener.isConnected) opener.focus()
    void action()
    close(false)
  }
  function step(input: HTMLInputElement, dir: 1 | -1) {
    const next = clampVolume(Math.round((+input.value + dir * 5) / 5) * 5)
    input.value = String(next)
    if (input.dataset.item === 'stream-volume') streamApi.setStreamVolume(userId, next)
    else void voiceApi.setVolume(userId, next)
  }

  // the message sound flyout (#312)
  let soundFlyout = $state<ReturnType<typeof MessageSoundItem>>()
  // and per-person Do Not Disturb's (#310)
  let dndFlyout = $state<ReturnType<typeof PersonDndItem>>()
  let inviteFlyout = $state<ReturnType<typeof ServerInviteItem>>()
  const flyouts = () => [soundFlyout, dndFlyout, inviteFlyout]

  function keydown(e: KeyboardEvent) {
    // a flyout opened by hover: the first Escape closes just it (and not, from the window, the menu)
    const open = flyouts().find((f) => f?.isOpen())
    if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); open.close(false); return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft'].includes(e.key)) for (const f of flyouts()) f?.close(false)
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLElement)
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(at + 1); break
      case 'ArrowUp': e.preventDefault(); focusItem(at < 0 ? -1 : at - 1); break
      case 'Home': e.preventDefault(); focusItem(0); break
      case 'End': e.preventDefault(); focusItem(-1); break
      case 'Escape': e.preventDefault(); close(true); break
      case 'Tab': e.preventDefault(); close(true); break
      case 'ArrowLeft':
      case 'ArrowRight': {
        const t = e.target as HTMLElement
        if (t instanceof HTMLInputElement) {
          e.preventDefault()
          step(t, e.key === 'ArrowRight' ? 1 : -1)
        }
        break
      }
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

<div use:portal bind:this={el} class="menu menu-surface pop-in" role="menu" aria-label="Actions for {name}" tabindex="-1" style:position="fixed" style:left="{left}px" style:top="{top}px" style:--pop-origin={origin}
  onkeydown={keydown} use:clickOutside={(e) => close(e.type === 'keydown')}
  onpointerover={(e) => {
    // another of the menu's own items under the pointer closes the flyout
    const t = (e.target as Element).closest?.('[data-item]')
    if (t && t.parentElement === el) for (const f of flyouts()) if (t !== f?.trigger()) f?.closeSoon()
  }}>
  <!-- the card opens beside the row or tile the menu came from -->
  <button type="button" class="menu-item" role="menuitem" data-item="profile" onclick={() => pick(() => openCard(userId, serverId, opener))}>View profile</button>
  {#if ids.includes('message')}
    <button type="button" class="menu-item" role="menuitem" data-item="message" onclick={() => pick(() => onMessage(userId))}>Message</button>
  {/if}
  <JoinGameItem {userId} {pick} />
  <GameInviteItem {userId} {pick} />
  <ServerInviteItem bind:this={inviteFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
  {#each grouped as id, i (id)}
    {#if i === 0 || GROUP[id] !== GROUP[grouped[i - 1]]}<span class="menu-sep" role="separator"></span>{/if}
    {#if id === 'volume'}
      <div class="slider" role="none">
        <span class="lbl">User volume</span><strong>{volumeLabel(volume)}</strong>
        {#if muted}<span class="hint">Muted for you</span>{/if}
        <input data-item="volume" type="range" min="0" max="200" step="5" value={volume} aria-label="User volume" aria-valuetext={volumeLabel(volume)}
          oninput={(e) => voiceApi.setVolume(userId, clampVolume(+e.currentTarget.value))} />
      </div>
    {:else if id === 'local-mute'}
      <button type="button" class="menu-item" role="menuitem" data-item="local-mute" onclick={() => pick(() => voiceApi.setLocalMute(userId, !muted))}>{muted ? 'Unmute for me' : 'Mute for me'}</button>
    {:else if id === 'sound-mute'}
      <button type="button" class="menu-item" role="menuitem" data-item="sound-mute" onclick={() => pick(() => setSoundMute(userId, !soundMuted))}>{soundMuted ? 'Unmute soundboard' : 'Mute soundboard'}</button>
      <JoinSoundMuteItem {userId} {pick} />
      <MessageSoundItem bind:this={soundFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
    {:else if id === 'stream-volume'}
      <div class="slider" role="none">
        <span class="lbl">Stream volume</span><strong>{volumeLabel(streamVolume)}</strong>
        <input data-item="stream-volume" type="range" min="0" max="200" step="5" value={streamVolume} aria-label="Stream volume" aria-valuetext={volumeLabel(streamVolume)}
          oninput={(e) => streamApi.setStreamVolume(userId, +e.currentTarget.value)} />
      </div>
    {:else if id === 'watch'}
      {#if watchReason}
        <button type="button" class="menu-item off" role="menuitem" data-item="watch" aria-disabled="true">Watch <small>{watchReason}</small></button>
      {:else if inChannel}
        <button type="button" class="menu-item" role="menuitem" data-item="watch" onclick={() => pick(() => streamApi.watch(channelId, userId))}>Watch</button>
      {:else if watchModeFor(channelId, userId) === 'ghost'}
        <!-- from outside the call: as a ghost, counted but not named -->
        <button type="button" class="menu-item" role="menuitem" data-item="watch" onclick={() => pick(() => streamApi.watch(channelId, userId))}>Watch <small>as a ghost</small></button>
      {:else}
        <button type="button" class="menu-item" role="menuitem" data-item="watch" onclick={() => pick(() => joinAndWatch(channelId, userId))}>Join &amp; watch</button>
      {/if}
    {:else if id === 'stop-watching'}
      <button type="button" class="menu-item" role="menuitem" data-item="stop-watching" onclick={() => pick(() => streamApi.unwatch(channelId, userId))}>Stop watching</button>
    {:else if id === 'full-view'}
      <button type="button" class="menu-item" role="menuitem" data-item="full-view" onclick={() => pick(() => { openFull({ channelId, streamer: userId }); callView.goTo = channelId })}>Full view</button>
    {:else if id === 'mute'}
      <button type="button" class="menu-item" role="menuitem" data-item="mute" onclick={() => pick(() => voiceApi.toggleMute())}>{voice.controls.muted ? 'Unmute' : 'Mute'}</button>
    {:else if id === 'deafen'}
      <button type="button" class="menu-item" role="menuitem" data-item="deafen" onclick={() => pick(() => voiceApi.toggleDeafen())}>{voice.controls.deafened ? 'Undeafen' : 'Deafen'}</button>
    {:else if id === 'go-live'}
      {#if windows}
        <button type="button" class="menu-item" role="menuitem" data-item="go-live" onclick={() => pick(() => pickSource(channelId))}>Go Live</button>
      {:else}
        <button type="button" class="menu-item off" role="menuitem" data-item="go-live" aria-disabled="true">Go Live <small>Streaming from Linux isn't supported yet</small></button>
      {/if}
    {:else if id === 'stop-streaming'}
      <button type="button" class="menu-item" role="menuitem" data-item="stop-streaming" onclick={() => pick(() => streamApi.stop())}>Stop streaming</button>
    {:else if (id === 'server-mute' || id === 'server-deafen' || id === 'disconnect') && serverId}
      <ServerVoiceItem {id} {serverId} {userId} {pick} />
    {:else if id === 'voice-settings'}
      <button type="button" class="menu-item" role="menuitem" data-item="voice-settings" onclick={() => pick(onVoiceSettings)}>Voice settings</button>
    {/if}
  {/each}
  <span class="menu-sep" role="separator"></span>
  <WatchPartyItem {channelId} {userId} {pick} />
  <NicknameItems {serverId} {userId} {pick} />
  <LiveNotifyItem {userId} {pick} />
  <PersonDndItem bind:this={dndFlyout} {userId} {pick} menuLeft={left} menuTop={top} />
  <AppearOfflineItem {userId} {pick} />
  <HideGameItem {userId} {pick} />
  <span class="menu-sep" role="separator"></span>
  <BlockItem {userId} {pick} />
</div>

<style>
  .menu { position: fixed; z-index: 60; width: max-content; min-width: 220px; max-width: 280px; gap: 2px; font-size: 13px; outline: none; --pop-origin: top left; }
  .menu-item { justify-content: space-between; }
  .menu-item.off { color: var(--text-3); cursor: not-allowed; height: auto; min-height: 32px; flex-direction: column; align-items: flex-start; justify-content: center; padding: 6px 10px; gap: 2px; }
  .menu-item.off small { font-size: 11px; }
  .slider { padding: 6px 10px 8px; display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; color: var(--text-2); }
  .slider input { grid-column: 1 / -1; accent-color: var(--accent); }
  .slider input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
  .slider strong { color: var(--text); font-weight: 600; }
  .hint { grid-column: 1 / -1; font-size: 11px; color: var(--text-3); }
</style>

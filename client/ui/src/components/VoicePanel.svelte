<script lang="ts">
  import { tick, untrack } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import Icon from './Icon.svelte'
  import { app, clock } from '../lib/store.svelte'
  import { chatBadge } from '../lib/conversations'
  import { myServerTips, selfVoice, voice, voiceApi } from '../lib/voice.svelte'
  import { callRoster, liveIn } from '../lib/selectors'
  import { gridTiles, nobodyStreaming } from '../lib/callgrid'
  import { stageLabel } from '../lib/voicestage'
  import { flipInverse, stageLayout, type Rect } from '../lib/stagelayout'
  import { motion, watchMotion } from '../lib/animate.svelte'
  import FullView from './FullView.svelte'
  import QotyStrip from './QotyStrip.svelte'
  import ParticipantMenu from './ParticipantMenu.svelte'
  import SoundboardPopover from './SoundboardPopover.svelte'
  import SoundDialog from './SoundDialog.svelte'
  import SoundTidy from './SoundTidy.svelte'
  import type { Sound } from '../lib/protocol/Sound'
  import StreamTile from './StreamTile.svelte'
  import UserTile from './UserTile.svelte'
  import { loadShowEveryone, saveShowEveryone } from '../lib/stream/prefs'
  import { menuPoint } from '../lib/participantMenu'
  import { goLiveUi, pickSource } from '../lib/stream/golive.svelte'
  import { isWindows } from '../lib/stream/platform'
  import { findWatch, stream } from '../lib/stream/stream.svelte'
  import { selfPreview, setSelfPreviewHidden } from '../lib/stream/selfTile.svelte'
  import { callView, openFull } from '../lib/stream/viewer.svelte'
  import { PANEL_ID } from '../lib/stream/fullPanels'
  import { CHAT_TOGGLE_ID, STRIP_ID, toggleVoiceChat, voiceChat } from '../lib/voiceChat.svelte'
  import { isRightViewHidden } from '../lib/rightViews.svelte'
  import SpotifyIcon from './SpotifyIcon.svelte'
  import StageShareBox from './StageShareBox.svelte'
  import StageSpotify from './StageSpotify.svelte'
  import { stageShareIn } from '../lib/state'
  import { modeFor, setMode } from '../lib/stageShareView.svelte'
  import WatchPartyPanel from './WatchPartyPanel.svelte'
  import { partyIn, watchPrefs } from '../lib/watchParty.svelte'

  let { channelId, serverId, onMessage, onVoiceSettings }: {
    channelId: string
    serverId: string | null
    onMessage: (userId: string) => void
    onVoiceSettings: () => void
  } = $props()

  const channel = $derived(app.state.channels[channelId])
  // whether the chat is on screen: open, and not hidden behind another right-panel tab (#638)
  const chatShown = $derived(voiceChat.open && !isRightViewHidden('chat'))
  // the chat's unreads and mentions, as on its row's chat icon, while it isn't on screen (#230)
  const badge = $derived(channel && !chatShown ? chatBadge(app.state, channel, clock.nowIso) : null)
  const inHere = $derived(voice.channelId === channelId)
  const tips = $derived(myServerTips())
  const meId = $derived(app.state.me?.id ?? '')
  const roster = $derived(callRoster(app.state, serverId, channelId, selfVoice()))
  let showEveryone = $state(true)
  // the choice is per signed-in user: load it when the user is known (and again if it changes)
  $effect(() => {
    showEveryone = loadShowEveryone(meId)
  })
  let menu = $state<{ userId: string; x: number; y: number; opener: HTMLElement } | null>(null)
  const myLive = $derived(stream.live?.channelId === channelId)
  // your own stream's tile, hidden for you (#603): the stream goes on, the controls get a button that brings it back
  const mineHidden = $derived(myLive && selfPreview.hidden)
  const tiles = $derived(gridTiles({ roster, streams: liveIn(app.state, channelId), meId, showEveryone, myLive, hideMine: mineHidden }))
  // the control you used goes with the change: hiding hands focus to the restore button, restoring to the tile's toggle
  let wasHidden = untrack(() => mineHidden)
  $effect(() => {
    const now = mineHidden
    const changed = now !== wasHidden
    wasHidden = now
    if (!changed) return
    void tick().then(() => {
      const at = document.activeElement
      if (at && at !== document.body) return
      const to = now ? document.querySelector<HTMLElement>('[data-show-my-stream]') : document.querySelector<HTMLElement>(`[data-stream="${CSS.escape(meId)}"] [data-hide-preview]`)
      to?.focus()
    })
  })

  const tileKey = (t: (typeof tiles)[number]) => (t.kind === 'user' ? `u:${t.entry.userId}` : `s:${t.streamer}`)

  // The stage (#222): every tile, a person's or a stream's, sized and placed by stageLayout to fill it.
  let stageEl = $state<HTMLElement>()
  let innerEl = $state<HTMLElement>()
  let stageW = $state(0)
  let stageH = $state(0)
  $effect(() => {
    const el = stageEl
    if (!el) return
    const measure = () => {
      stageW = el.clientWidth
      stageH = el.clientHeight
    }
    measure()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  })
  // until it's measured the tiles stay hidden: they'd show at the smallest size for a frame, then jump
  const measured = $derived(stageW > 0 && stageH > 0)
  const layout = $derived(stageLayout({ count: tiles.length, width: stageW, height: stageH }))

  // FLIP when tiles join, leave or the stage resizes: each slot is put at its new place, drawn back where it was by a
  // transform, then let go to glide in on the stylesheet's transition (motion tokens). One measure before the change
  // and one after, transforms only in between: nothing re-lays out per frame.
  watchMotion()
  const slots = new Map<string, HTMLElement>()
  // not $state: the first layout on screen doesn't animate, and the tiles that arrive after it fade in
  let ready = false
  let before: Map<string, Rect> | null = null
  const animates = () => ready && !motion.reducedMotion && !motion.streaming
  // This reruns when a tile's entry changes (someone mutes): only a slot new to its key is an arrival. Keys that left
  // are pruned after each layout, below.
  const slot = (key: string): Attachment<HTMLElement> => (el) => {
    if (slots.get(key) === el) return
    slots.set(key, el)
    if (ready && animates()) el.classList.add('fade-in')
  }
  $effect.pre(() => {
    void layout
    untrack(() => {
      if (!animates()) {
        before = null
        return
      }
      before = new Map()
      for (const [k, el] of slots) {
        const r = el.getBoundingClientRect()
        before.set(k, { x: r.left, y: r.top, w: r.width, h: r.height })
      }
    })
  })
  $effect(() => {
    const { rects } = layout
    const keys = tiles.map(tileKey)
    untrack(() => {
      for (const [k, el] of slots) if (!keys.includes(k) || !el.isConnected) slots.delete(k)
      if (!measured || !innerEl) return
      const from = before
      before = null
      if (!ready) {
        ready = true
        return
      }
      if (!from) return
      const origin = innerEl.getBoundingClientRect()
      const moves: [HTMLElement, string][] = []
      keys.forEach((k, i) => {
        const el = slots.get(k)
        const was = from.get(k)
        const to = rects[i]
        if (!el || !was || !to) return
        const inv = flipInverse(was, { x: origin.left + to.x, y: origin.top + to.y, w: to.w, h: to.h })
        if (inv) moves.push([el, `translate(${inv.dx}px, ${inv.dy}px) scale(${inv.sx}, ${inv.sy})`])
      })
      if (!moves.length) return
      for (const [el, t] of moves) {
        el.classList.add('snap')
        el.style.transform = t
      }
      void innerEl.offsetWidth // the one reflow: the drawn-back place is where the glide starts
      for (const [el] of moves) {
        el.classList.remove('snap')
        el.style.transform = ''
      }
    })
  })

  function setShowEveryone(on: boolean) {
    showEveryone = on
    if (meId) saveShowEveryone(meId, on)
  }
  function openMenu(userId: string, e: MouseEvent | KeyboardEvent, anchor: HTMLElement) {
    // clicking the opener again closes its menu
    if (e.type === 'click' && menu?.opener === anchor) menu = null
    else menu = { userId, ...menuPoint(e, anchor), opener: anchor }
  }
  /** The watch in full view, when it's in this channel and still being watched. */
  const fullStreamer = $derived.by(() => {
    const f = callView.full
    return f && f.channelId === channelId && findWatch(f.channelId, f.streamer) ? f.streamer : null
  })

  /** Your own stream in full view (#609), while you're live here. */
  const ownFull = $derived(!fullStreamer && myLive && callView.own === channelId)

  // Leaving full view unmounts whatever had keyboard focus there: hand it to that stream's grid tile.
  let wasFull: string | null = null
  $effect(() => {
    const now = fullStreamer ?? (ownFull ? meId : null)
    const left = wasFull
    wasFull = now
    if (!left || now) return
    void tick().then(() => {
      const at = document.activeElement
      if (at && at !== document.body) return // something else already has it
      const tile = `[data-stream="${CSS.escape(left)}"]`
      document.querySelector<HTMLElement>(`${tile} .host, ${tile} [data-own-full]`)?.focus()
    })
  })

  let sbOpen = $state(false)
  let sbBtn = $state<HTMLButtonElement>()
  // The dialogs live outside the popover (its click-outside would otherwise close it under them),
  // so opening one closes the popover.
  let sbDialog = $state<{ kind: 'add'; serverId: string } | { kind: 'edit'; sound: Sound } | { kind: 'tidy'; serverId: string } | null>(null)
  const openDialog = (d: NonNullable<typeof sbDialog>) => {
    sbOpen = false
    sbDialog = d
  }
  // leaving the call takes the button away, and the popover with it
  $effect(() => {
    if (!inHere) {
    sbOpen = false
    sbDialog = null
  }
  })

  const inCall = $derived(inHere && voice.connection === 'connected')

  // Spotify on the stage (#234): what's shared here, and the header button that shares a link or, while you've
  // hidden the card, brings it back.
  const share = $derived(stageShareIn(app.state, channelId))
  const shareHidden = $derived(!!share && modeFor(share.id) === 'hidden')
  let shareBoxOpen = $state(false)
  $effect(() => {
    if (!inCall) shareBoxOpen = false
  })
  function spotifyButton() {
    if (share && shareHidden) setMode(share.id, 'strip')
    else shareBoxOpen = !shareBoxOpen
  }
  // A YouTube watch party here (#384): shown unless you've turned watch parties off on this device.
  const party = $derived(watchPrefs.on ? partyIn(channelId) : null)
  const canGoLive = $derived(inCall && !stream.live)
  const windows = isWindows()
</script>

<div class="panel">
  <div class="head">
    <Icon name="speaker" /> <span class="title">{channel?.name}</span>
    {#if inHere}
      <span class="status" class:warn={voice.stage.stage !== 'connected'}>
        {stageLabel(voice.stage)}
      </span>
    {/if}
    <button type="button" class="icon-btn eye" aria-pressed={showEveryone} aria-label="Show non-streaming participants" data-tip="Show non-streaming participants" onclick={() => setShowEveryone(!showEveryone)}>
      <Icon name={showEveryone ? 'eye' : 'eyeOff'} size={18} />
    </button>
    {#if inCall || shareHidden}
      <!-- Spotify on the stage (#234): share a link, or bring back the card you hid (the button is tinted then) -->
      <button type="button" class="icon-btn spotify" data-stage-spotify class:waiting={shareHidden} aria-haspopup={shareHidden ? undefined : 'dialog'} aria-expanded={shareHidden ? undefined : shareBoxOpen}
        aria-label={shareHidden ? 'Show what’s shared from Spotify' : 'Share Spotify to the stage'} data-tip={shareHidden ? 'Show what’s shared from Spotify' : 'Share Spotify to the stage'} data-menu-toggle
        onclick={spotifyButton}><SpotifyIcon /></button>
    {/if}
    <!-- its chat (#226): the panel on the right (beside a stream in full view, the strip there, #63); a click opens it
         with the message box focused (#202) -->
    <button type="button" id={CHAT_TOGGLE_ID} class="icon-btn chat" aria-pressed={chatShown} aria-controls={fullStreamer || ownFull ? STRIP_ID : PANEL_ID.right} aria-label="Chat{badge?.label ?? ''}" data-tip={chatShown ? 'Hide chat' : 'Show chat'} onclick={() => toggleVoiceChat(true)}>
      <Icon name="message" size={18} />
      {#if badge?.mentions}<span class="pill chat-pill">{badge.mentions}</span>{:else if badge?.unread}<span class="chat-dot"></span>{/if}
    </button>
    {#if shareBoxOpen && inCall}<StageShareBox {channelId} onClose={() => (shareBoxOpen = false)} />{/if}
  </div>

  {#if voice.error}<p class="error" role="alert">{voice.error}</p>{/if}
  {#if voice.stalled && inHere}<p class="error" role="alert">Your audio device stopped responding. Check it's connected, then rejoin.</p>{/if}

  {#if fullStreamer}
    {#key fullStreamer}<FullView {channelId} streamer={fullStreamer} {serverId} {onMessage} {onVoiceSettings} />{/key}
  {:else if ownFull}
    <FullView {channelId} streamer={meId} {serverId} {onMessage} {onVoiceSettings} mine />
  {:else}
    <!-- a stream in full view keeps the room: the share stays hidden for you until you leave it, then comes back as it was -->
    {#if share}<StageSpotify {share} {serverId} {inCall} place="top" />{/if}
    {#if party}<WatchPartyPanel {party} {serverId} {inCall} />{/if}
    <div class="stage-area">
    <div class="grid-wrap" bind:this={stageEl}>
      {#if mineHidden && (!tiles.length || nobodyStreaming(tiles, showEveryone))}
        <p class="empty">Your stream is hidden from your view — <button type="button" class="link-btn" onclick={() => setSelfPreviewHidden(false)}>show it</button></p>
      {:else if nobodyStreaming(tiles, showEveryone)}
        <p class="empty">Nobody's streaming — <button type="button" class="link-btn" onclick={() => setShowEveryone(true)}>show everyone</button></p>
      {:else if !tiles.length}
        <p class="empty">Nobody's here yet.</p>
      {:else}
        <div class="stage" class:measuring={!measured} bind:this={innerEl} style:height="{layout.height}px">
          {#each tiles as t, i (tileKey(t))}
            {@const r = layout.rects[i]}
            <div class="slot" style:left="{r.x}px" style:top="{r.y}px" style:width="{r.w}px" style:height="{r.h}px" {@attach slot(tileKey(t))}>
              {#if t.kind === 'user'}
                <UserTile entry={t.entry} {serverId} height={r.h} onMenu={(e, a) => openMenu(t.entry.userId, e, a)} />
              {:else}
                <StreamTile {channelId} {serverId} streamer={t.streamer} mine={t.mine} onMenu={(e, a) => openMenu(t.streamer, e, a)} onFull={openFull} height={r.h} />
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
    {#if share}<StageSpotify {share} {serverId} {inCall} place="corner" />{/if}
    </div>
  {/if}

  {#if serverId}<QotyStrip {serverId} />{/if}

  {#if goLiveUi.error && goLiveUi.channelId === channelId}<p class="error" role="alert">{goLiveUi.error}</p>{/if}

  <div class="bar-wrap">
    {#if inHere}
      <div class="controls">
        <!-- your own mute still toggles while server muted (#140); the tip says why the mic stays shut -->
        <button class="ctl" class:on={voice.controls.muted} class:server={!!tips.mute} data-tip={tips.mute ?? undefined} aria-pressed={voice.controls.muted} aria-label={(voice.controls.muted ? "Unmute" : "Mute") + (tips.mute ? ` (${tips.mute})` : "")} onclick={() => voiceApi.toggleMute()}>
          <Icon name={voice.controls.muted || tips.mute ? 'micOff' : 'mic'} size={20} />
        </button>
        <button class="ctl" class:on={voice.controls.deafened} class:server={!!tips.deafen} data-tip={tips.deafen ?? undefined} aria-pressed={voice.controls.deafened} aria-label={(voice.controls.deafened ? "Undeafen" : "Deafen") + (tips.deafen ? ` (${tips.deafen})` : "")} onclick={() => voiceApi.toggleDeafen()}>
          <Icon name={voice.controls.deafened || tips.deafen ? 'headphonesOff' : 'headphones'} size={20} />
        </button>
        <button bind:this={sbBtn} class="ctl" class:open={sbOpen} aria-label="Soundboard" aria-haspopup="dialog" aria-expanded={sbOpen} data-tip="Soundboard" data-menu-toggle onclick={() => (sbOpen = !sbOpen)}>
          <Icon name="soundboard" size={20} />
        </button>
        {#if canGoLive}
          <!-- aria-disabled, not disabled: a disabled button swallows the hover that shows the tooltip -->
          <!-- its words when there's room, its icon alone when the stage is narrow (never two lines) -->
          <button class="golive" class:off={!windows} aria-label="Go Live" aria-disabled={!windows} data-tip={windows ? 'Go Live' : "Streaming from Linux isn't supported yet"} onclick={() => pickSource(channelId)}><Icon name="screen" size={20} /><span class="golive-label">Go Live</span></button>
        {/if}
        {#if mineHidden}
          <!-- small and always here while you're live with your tile hidden; it only changes your own view -->
          <button type="button" class="ctl show-mine" data-show-my-stream aria-label="Show my stream" data-tip="Show my stream" onclick={() => setSelfPreviewHidden(false)}>
            <Icon name="eye" size={20} />
          </button>
        {/if}
        <button class="leave" aria-label="Leave voice" onclick={() => voiceApi.leave()}><Icon name="hangup" size={22} /></button>
      </div>
    {:else}
      <button class="primary" onclick={() => voiceApi.join(channelId)}>Join voice</button>
    {/if}
  </div>
</div>

{#if sbOpen && sbBtn}
  <SoundboardPopover
    anchor={sbBtn}
    onClose={() => (sbOpen = false)}
    onAdd={(serverId) => openDialog({ kind: 'add', serverId })}
    onEdit={(sound) => openDialog({ kind: 'edit', sound })}
    onTidy={(serverId) => openDialog({ kind: 'tidy', serverId })}
  />
{/if}

{#if sbDialog?.kind === 'tidy'}
  <SoundTidy serverId={sbDialog.serverId} onClose={() => (sbDialog = null)} />
{:else if sbDialog}
  <SoundDialog mode={sbDialog} onClose={() => (sbDialog = null)} />
{/if}

{#if menu}
  {#key menu}<ParticipantMenu {channelId} {serverId} userId={menu.userId} x={menu.x} y={menu.y} opener={menu.opener} {onMessage} {onVoiceSettings} onClose={() => (menu = null)} />{/key}
{/if}

<style>
  .panel { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .head { position: relative; height: 52px; flex-shrink: 0; padding: 0 18px; display: flex; align-items: center; gap: 10px; border-bottom: 1px solid var(--bg-3); color: var(--ok-text); }
  /* Spotify's single-colour icon in the header's quiet grey; tinted green (behind it, never on it) while you've
     hidden what's shared */
  .spotify { color: var(--text-3); }
  .spotify:hover { color: var(--text); }
  .spotify.waiting { color: var(--text); background: var(--ok-soft); box-shadow: inset 0 0 0 1px var(--ok); }
  .stage-area { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  /* a narrow stage: the name, then the status, give way (ellipsis); the header's buttons keep their size and place */
  .head > :global(svg) { flex-shrink: 0; }
  .title { color: var(--text); font-size: 15px; font-weight: 600; flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .status { min-width: 0; flex-shrink: 100; font-size: 12px; font-weight: 600; color: var(--ok-text); padding: 4px 10px; border-radius: var(--radius-lg); background: var(--ok-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .status.warn { color: var(--warn-text); background: var(--warn-soft); }
  .error { margin: 12px 18px 0; color: var(--danger-text); font-size: 13px; }
  .eye[aria-pressed='true'], .chat[aria-pressed='true'] { color: var(--text); }
  /* the chat's dot and count (#230): the row's chat icon's (ChannelList.svelte), ringed in the header's colour */
  .chat { position: relative; --ring: var(--bg-2); }
  .chat:hover { --ring: var(--bg-3); }
  .chat-dot { position: absolute; top: 4px; right: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--text); box-shadow: 0 0 0 2px var(--ring); }
  .pill { min-width: 16px; height: 16px; border-radius: var(--radius-sm); background: var(--danger); color: var(--on-danger); font-size: 10px; font-weight: 700; display: inline-block; box-sizing: border-box; text-align: center; line-height: normal; text-box: trim-both cap alphabetic; padding: calc((16px - 1cap) / 2) 4px; }
  .chat-pill { position: absolute; top: -2px; right: -4px; box-shadow: 0 0 0 2px var(--ring); }
  /* the stage (#222): stageLayout places each slot (its 20px padding and 14px gap are the grid's were); a crowd too
     big for it scrolls */
  .grid-wrap { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; }
  .stage { position: relative; }
  .stage.measuring { visibility: hidden; }
  .slot { position: absolute; transform-origin: 0 0; transition: transform var(--dur-slow) var(--ease); }
  /* set from script for the FLIP start, so global (Svelte would drop it as unused) */
  .slot:global(.snap) { transition: none; }
  .slot > :global(.tile) { width: 100%; height: 100%; }
  .empty { margin: 20px; color: var(--text-3); }
  /* The controls fit the stage at any width (the stage squeezes when the window is narrow): past a point they ran out
     of the column, clipped, with Go Live wrapped onto two lines and the click areas off from the painted buttons in
     the Linux app. Narrower, Go Live drops its words, then the gaps and the buttons tighten, and the buttons may still
     shrink (to 28px) rather than spill. The bar is a size container, so all this follows the stage's width. */
  .bar-wrap { height: 84px; flex-shrink: 0; display: grid; place-items: center; padding: 0 8px; container-type: inline-size; }
  .controls { box-sizing: border-box; min-width: 0; max-width: 100%; padding: 8px; background: var(--bg-inset); border-radius: var(--radius-xl); display: flex; gap: 8px; }
  .controls > button { flex: 0 1 auto; min-width: 28px; }
  .ctl { width: 48px; height: 48px; border: 0; border-radius: 14px; background: var(--bg-3); color: var(--text); display: grid; place-items: center; }
  .ctl:hover { background: var(--bg-4); }
  .ctl.open { background: var(--bg-4); }
  /* the quiet one: it only brings your own hidden stream tile back (#603) */
  .ctl.show-mine { color: var(--text-2); }
  .ctl.show-mine:hover { color: var(--text); }
  .ctl.on { background: var(--danger); color: var(--on-danger); }
  /* server muted / deafened (#140): filled, with a ring, whatever your own toggle says */
  .ctl.server { background: var(--danger); color: var(--on-danger); box-shadow: 0 0 0 2px var(--ring), 0 0 0 4px var(--danger); }
  .leave { width: 64px; height: 48px; border: 0; border-radius: 14px; background: var(--danger); color: var(--on-danger); display: grid; place-items: center; }
  .golive { height: 48px; padding: 0 16px; border: 0; border-radius: 14px; background: var(--accent); color: var(--on-accent); font-weight: 600; display: grid; place-items: center; white-space: nowrap; overflow: hidden; }
  .golive :global(svg) { display: none; }
  @container (max-width: 400px) {
    .golive { width: 48px; padding: 0; }
    .golive :global(svg) { display: block; }
    .golive-label { display: none; }
  }
  @container (max-width: 300px) {
    .controls { padding: 6px; gap: 4px; }
    .ctl, .golive { width: 40px; }
    .leave { width: 48px; }
  }
  .golive.off { opacity: .5; cursor: not-allowed; }
  .ctl.on:hover, .leave:hover, .golive:not(.off):hover { filter: brightness(1.1); }
  .primary { height: 44px; padding: 0 22px; border: 0; border-radius: var(--radius-lg); background: var(--accent); color: var(--on-accent); font-weight: 600; }
  .primary:hover { filter: brightness(1.08); }
</style>

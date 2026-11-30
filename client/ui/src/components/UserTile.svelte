<script lang="ts">
  import Icon from './Icon.svelte'
  import { voice } from '../lib/voice.svelte'
  import { soundboard } from '../lib/soundboard.svelte'
  import { app } from '../lib/store.svelte'
  import { serverVoiceTip, type RosterEntry } from '../lib/selectors'
  import Avatar from './Avatar.svelte'
  import Name from './Name.svelte'
  import { volumeLabel } from '../lib/voiceui'
  import { tileScale } from '../lib/stagelayout'
  import { gameArt, playingOf } from '../lib/game'
  import SpeakingRing from './SpeakingRing.svelte'
  import { userOf } from '../lib/selectors'
  import { ringColorOf, speakCss } from '../lib/speakingRing'
  import { nameBg } from '../lib/theme.svelte'

  let {
    entry,
    serverId = null,
    compact = false,
    height,
    onMenu,
  }: {
    entry: RosterEntry
    /** The server whose voice channel this is (null in DMs and groups): names use its nicknames and role colours. */
    serverId?: string | null
    /** The small tile in the full view's strip. */
    compact?: boolean
    /** On the stage (#222): the tile's height, which its avatar, name and mute badge grow with. */
    height?: number
    onMenu: (e: MouseEvent | KeyboardEvent, anchor: HTMLElement) => void
  } = $props()

  const isMe = $derived(entry.userId === app.state.me?.id)
  /** "Mute for me": only you don't hear them (they aren't muted for anyone else). */
  const mutedForMe = $derived(!isMe && !!voice.localMutes[entry.userId])
  const volume = $derived(voice.volumes[entry.userId] ?? 100)
  /** Server deafened / muted (#140), and by whom: shown over their own mute, in a squared badge. */
  const serverTip = $derived(serverVoiceTip(app.state, serverId, entry))
  const bars = $derived.by(() => {
    const q = voice.quality[entry.userId]
    return q === 'excellent' ? 3 : q === 'good' ? 2 : q === 'poor' ? 1 : q === 'lost' ? 0 : 3
  })
  // the avatar button is what has focus, so it's what the menu opens from and hands focus back to
  let avatar = $state<HTMLElement>()
  const scale = $derived(height === undefined ? null : tileScale(height))
  const badgeIcon = $derived(scale ? scale.icon : compact ? 11 : 14)
  // a joining entry (yours) has no menu yet
  const locked = $derived(entry.pending)
  // the game they're playing (#380): its wide art dimmed behind the avatar, when the server has some
  const game = $derived(playingOf(app.state, entry.userId))
  const backdrop = $derived(game ? gameArt(game).wide : null)
  const size = $derived(scale ? scale.avatar : compact ? 36 : 84)
  const lit = $derived(voice.speaking.has(entry.userId) || soundboard.playing.has(entry.userId))
  // the speaking ring's colour (#651), which the tile's speaking border takes too
  const speak = $derived.by(() => {
    const u = userOf(app.state, entry.userId)
    return speakCss(u, ringColorOf(u), nameBg('side'))
  })
  // the avatar animates while the pointer is over the tile
  let over = $state(false)

  function ask(e: MouseEvent | KeyboardEvent) {
    if (avatar && !locked) onMenu(e, avatar)
  }
  function contextMenu(e: MouseEvent) {
    e.preventDefault()
    ask(e)
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      ask(e)
    }
  }
</script>

<!-- the context menu is a pointer shortcut; the keyboard route is the avatar button's ContextMenu / Shift+F10 -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="tile" class:compact class:pending={entry.pending} class:speaking={lit} data-user={entry.userId} style:--badge={scale ? `${scale.badge}px` : undefined} style:--speak={speak} oncontextmenu={contextMenu}
  onpointerenter={() => (over = true)} onpointerleave={() => (over = false)}>
  {#if backdrop}<img class="backdrop" src={backdrop} alt="" aria-hidden="true" data-game={game?.name} />{/if}
  <button bind:this={avatar} type="button" class="avatar-btn" style:--d="{size}px" data-menu-toggle aria-disabled={locked} aria-haspopup="menu" aria-label={entry.name} data-tip={isMe ? undefined : `Options for ${entry.name}`}
    onkeydown={key} onclick={ask}>
    <Avatar id={entry.userId} name={entry.name} {size} hovered={() => over} />
    <SpeakingRing userId={entry.userId} d={size} speaking={lit} place={compact ? 'strip' : 'stage'} />
    {#if serverTip}<span class="badge server" data-tip={serverTip}><Icon name={entry.serverDeafenedBy ? 'headphonesOff' : 'micOff'} size={badgeIcon} label={serverTip} /></span>
    {:else if entry.deafened}<span class="badge"><Icon name="headphonesOff" size={badgeIcon} label="Deafened" /></span>
    {:else if entry.muted}<span class="badge"><Icon name="micOff" size={badgeIcon} label="Muted" /></span>{/if}
  </button>
  <div class="name" style:font-size={scale ? `${scale.font}px` : undefined}>
    <span class="text name-room"><Name userId={entry.userId} {serverId} text={entry.name} surface="side" /></span>
    {#if entry.pending}
      <span class="joining">Joining…</span><span class="spinner" role="progressbar" aria-label="Joining"></span>
    {:else}
      <span class="bars" aria-label="Connection {voice.quality[entry.userId] ?? 'good'}">
        {#each [1, 2, 3] as b}<span class="bar" class:on={b <= bars} style:height="{b * (compact ? 3 : 4)}px"></span>{/each}
      </span>
    {/if}
  </div>
  {#if mutedForMe}
    <!-- the text names it; the icon alone (compact strip) carries the label -->
    <span class="for-me" data-tip="Muted for you (they don't know)"><Icon name="speakerOff" size={compact ? 12 : 14} label={compact ? 'Muted for you' : undefined} />{#if !compact}Muted for you{/if}</span>
  {:else if !entry.pending && volume !== 100}<span class="vol">{volumeLabel(volume)}</span>{/if}
</div>

<style>
  .tile { position: relative; aspect-ratio: 16 / 9; min-width: 0; background: var(--bg-1); border-radius: var(--radius-xl); border: 2px solid transparent; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
  /* overflow: a tile too small for the ring box (#651) clips it on purpose at its rounded border, never spills */
  .tile { overflow: hidden; }
  .tile.speaking { border-color: var(--speak); }
  /* game art (#380): behind everything, dimmed by the tile's own colour over it, so the avatar and name stay clear */
  .tile { isolation: isolate; }
  .backdrop { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; opacity: .3; z-index: -1; pointer-events: none; }
  .avatar-btn, .name { z-index: 1; }
  .name { position: relative; }
  .tile.pending { opacity: .6; }
  /* the ring box (#651): 0.16 D of margin round the avatar for every style, Classic included, so switching style never
     moves anything; margin, not padding, keeps the button's focus ring and badge on the avatar disc. Its own stacking
     context: rings behind the avatar stay inside it. */
  .avatar-btn { position: relative; border: 0; padding: 0; background: none; border-radius: 50%; margin: calc(var(--d) * .16); isolation: isolate; }
  .avatar-btn[aria-disabled='true'] { cursor: default; }
  .badge { z-index: 2; position: absolute; right: -4px; bottom: -4px; width: var(--badge, 28px); height: var(--badge, 28px); border-radius: 50%; background: var(--danger); color: var(--on-danger); border: 4px solid var(--ring); display: grid; place-items: center; }
  /* the server's mute (#140), not theirs: squared, with a second ring */
  .badge.server { border-radius: var(--radius-sm); box-shadow: 0 0 0 2px var(--danger); }
  .name { display: flex; align-items: center; gap: 8px; font-weight: 600; max-width: 90%; }
  .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .joining { font-size: 12px; font-weight: 400; color: var(--text-2); }
  .spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--text-3); border-top-color: transparent; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
  .bars { display: flex; align-items: flex-end; gap: 2px; }
  .bar { width: 3px; border-radius: 1px; background: var(--bg-4); }
  .bar.on { background: var(--ok); }
  .vol { position: absolute; top: 10px; right: 12px; font-size: 11px; color: var(--text-3); }
  /* amber, a speaker crossed out: not their red mute badge */
  .for-me { position: absolute; top: 8px; right: 10px; display: flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 999px; background: var(--warn-soft); color: var(--warn-text); font-size: 11px; font-weight: 600; }
  .compact .for-me { top: 4px; right: 6px; padding: 2px 4px; }
  .compact { gap: 4px; border-radius: var(--radius-md); }
  .compact .avatar-btn { margin: max(6px, calc(var(--d) * .16)); }
  .compact .badge { width: 16px; height: 16px; border-width: 2px; right: -3px; bottom: -3px; }
  .compact .name { font-size: 12px; gap: 5px; }
  .compact .vol { top: 4px; right: 6px; font-size: 10px; }
</style>

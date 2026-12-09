<script lang="ts">
  import { noteSource, settleThenGrow, takeSource } from '../lib/motion'
  import { untrack } from 'svelte'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import LiveCard from './LiveCard.svelte'
  import Select from './Select.svelte'
  import { app } from '../lib/store.svelte'
  import { displayName, liveIn } from '../lib/selectors'
  import { avatarColor } from '../lib/avatar'
  import { volumeLabel } from '../lib/voiceui'
  import { tileScale } from '../lib/stagelayout'
  import { voice } from '../lib/voice.svelte'
  import { isWindows } from '../lib/stream/platform'
  import { findWatch, MAX_WATCHED, stream, streamApi } from '../lib/stream/stream.svelte'
  import { watchHooks } from '../lib/stream/watchHooks'
  import { hostVideo } from '../lib/stream/videoHost'
  import { ghostCount, watchDisabledReason } from '../lib/stream/viewer'
  import { joinAndWatch, watchModeFor } from '../lib/stream/viewer.svelte'
  import { exitFade } from '../lib/exit'

  let {
    channelId,
    serverId,
    streamer,
    mine,
    onMenu,
    onFull,
    height,
  }: {
    channelId: string
    serverId: string | null
    streamer: string
    mine: boolean
    onMenu: (e: MouseEvent | KeyboardEvent, anchor: HTMLElement) => void
    onFull: (k: { channelId: string; streamer: string }) => void
    /** On the stage (#222): the tile's height, which a not-watched tile's avatar grows with, like a person's. */
    height?: number
  } = $props()

  const windows = isWindows()
  const name = $derived(displayName(app.state, serverId, streamer))
  const info = $derived(liveIn(app.state, channelId)[streamer])
  const viewers = $derived(info?.viewers.length ?? 0)
  const ghosts = $derived(ghostCount(info?.ghosts))
  const watch = $derived(findWatch(channelId, streamer))
  const allowGhosts = $derived(!!info?.settings.allow_ghosts)
  const reason = $derived(watchDisabledReason({ windows, voiceChannelId: voice.channelId, channelId, allowGhosts }))
  // out of the call: a stream that allows ghosts is watched as one, the others by joining
  const mode = $derived(watchModeFor(channelId, streamer))
  let tile = $state<HTMLElement>()
  // seeded once: the grid keys tiles by streamer, so these props never change for a tile
  const volume = $derived(stream.volumes[streamer] ?? 100)
  /** #62: at the cap, Watch says which stream it stops (the oldest that isn't focused or in the mini-preview). */
  const bumps = $derived.by(() => {
    if (stream.watching.length < MAX_WATCHED) return null
    const w = stream.watching.find((x) => x.channelId === channelId && !watchHooks.keep(x))
    return w ? displayName(app.state, serverId, w.streamer) : null
  })
  const capTip = $derived(bumps ? `Stops watching ${bumps}` : undefined)
  let quality = $state<string | null>(untrack(() => findWatch(channelId, streamer)?.quality ?? 'auto'))

  // A click anywhere on a not-watching tile watches; the Watch button is the keyboard route into the same click.
  function clicked(e: MouseEvent) {
    // the second click of a double-click (e.g. one that left full view onto this tile) does nothing
    if (watch || reason || e.detail > 1) return
    void streamApi.watch(channelId, streamer)
  }
  // #846: back from full view, this tile shrinks out of the stage it left (once the grid has placed it)
  let cameBack = false
  $effect(() => {
    const el = tile
    if (!el || cameBack) return
    cameBack = true
    settleThenGrow(el, takeSource(`back:${channelId}:${streamer}`))
  })
  // #845: full view grows out of this tile
  function full() {
    noteSource(`${channelId}:${streamer}`, tile)
    onFull({ channelId, streamer })
  }
  function hostKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    full()
  }
  function contextMenu(e: MouseEvent) {
    e.preventDefault()
    if (tile) onMenu(e, tile)
  }
  // the keyboard route: the menu key or Shift+F10 on anything focused in the tile; focus returns to that control
  function menuKey(e: KeyboardEvent) {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    e.preventDefault()
    const from = e.target instanceof HTMLElement && tile?.contains(e.target) ? e.target : tile
    if (from) onMenu(e, from)
  }
</script>

{#if mine}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tile own" data-stream={streamer} bind:this={tile} tabindex="-1" oncontextmenu={contextMenu} onkeydown={menuKey}>
    <LiveCard {channelId} {serverId} tile />
    <!-- not while our own Stop waits for the server's list to drop us -->
    {#if !stream.live && stream.stopping !== channelId}<p class="reason">You're live from another device</p>{/if}
  </div>
{:else if watch}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_static_element_interactions -->
  <div class="tile watching" data-stream={streamer} bind:this={tile} tabindex="-1" oncontextmenu={contextMenu} onkeydown={menuKey}>
    <div class="host" role="button" tabindex="0" aria-label="Open {name}'s stream in full view" onclick={(e) => { if (e.detail <= 1) full() }} onkeydown={hostKey} {@attach hostVideo(channelId, streamer)}></div>
    {#if info?.status === 'reconnecting'}<div class="overlay fade-in" out:exitFade role="status">Reconnecting…</div>{/if}
    <div class="name-tag video-label">{name}</div>
    <div class="toolbar">
      <div class="vol">
        <!-- #62: the speaker mutes this stream (and brings its volume back) -->
        <button type="button" class="mute" aria-label="{volume === 0 ? 'Unmute' : 'Mute'} {name}'s stream" aria-pressed={volume === 0} data-tip={volume === 0 ? 'Unmute' : 'Mute'}
          onclick={(e) => { e.preventDefault(); streamApi.toggleMute(streamer) }}><Icon name={volume === 0 ? 'volumeOff' : 'speaker'} size={14} /></button>
        <input type="range" min="0" max="200" step="5" value={volume} aria-label="Stream volume" oninput={(e) => streamApi.setStreamVolume(streamer, +e.currentTarget.value)} />
        <span class="pct">{volumeLabel(volume)}</span>
      </div>
      <div class="quality">
        <Select bind:value={quality} label="Quality" drop="up" options={[{ value: 'auto', label: 'Auto' }, { value: 'saver', label: 'Data saver' }]}
          onchange={() => streamApi.setQuality(channelId, streamer, quality === 'saver' ? 'saver' : 'auto')} />
      </div>
      <span class="spacer"></span>
      <button type="button" class="tb btn btn-overlay" onclick={() => full()}>Full view</button>
      <button type="button" class="tb btn btn-danger stop" onclick={() => void streamApi.unwatch(channelId, streamer)}>Stop watching</button>
    </div>
  </div>
{:else}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
  <div class="tile idle" class:blocked={!!reason} data-stream={streamer} bind:this={tile} tabindex={windows ? -1 : 0} onclick={clicked} oncontextmenu={contextMenu} onkeydown={menuKey}>
    <div class="backdrop" style:background={avatarColor(streamer)}></div>
    <span class="live-tag live-badge">LIVE</span>
    {#if viewers > 0 || ghosts}<span class="viewers">{#if viewers > 0}<Icon name="eye" size={14} label="Viewers" /> {viewers}{/if}{#if ghosts}<span data-tip="Ghost viewers">{ghosts}</span>{/if}</span>{/if}
    <Avatar id={streamer} {name} size={height === undefined ? 64 : tileScale(height).avatar} />
    <div class="who">{name}</div>
    {#if windows && mode === 'self'}
      <button type="button" class="btn btn-lg btn-primary watch" aria-label="Watch {name}'s stream" data-tip={capTip}>Watch</button>
    {:else if windows && mode === 'ghost'}
      <!-- the tile's click watches: from outside the call, as a ghost -->
      <button type="button" class="btn btn-lg btn-primary watch" aria-label="Watch {name}'s stream as a ghost" data-tip={capTip ?? "Watch without joining: you're counted, not named"}>Watch</button>
    {:else if windows}
      <!-- joins that voice channel (leaving yours), then opens the stream in full view -->
      <button type="button" class="btn btn-lg btn-primary watch" aria-label="Join and watch {name}'s stream" onclick={() => joinAndWatch(channelId, streamer)}>Join &amp; watch</button>
    {:else}
      <p class="reason">{reason}</p>
    {/if}
  </div>
{/if}

<style>
  .tile { position: relative; aspect-ratio: 16 / 9; min-width: 0; border-radius: var(--radius-xl); overflow: hidden; background: var(--bg-1); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; }
  /* the keyboard sees where it is (#173): the shared ring, drawn inside (the tile clips what's outside it) */
  .tile:focus { outline: none; }
  .tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .idle { cursor: pointer; }
  .idle.blocked { cursor: default; }
  .backdrop { position: absolute; inset: 0; opacity: .22; }
  .idle > :global(*:not(.backdrop)) { position: relative; }
  /* the shared LIVE mark (app.css .live-badge), in the corner */
  .live-tag { position: absolute; top: 10px; left: 12px; }
  .viewers { position: absolute; top: 10px; right: 12px; display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-2); }
  .who { font-weight: 600; }
  .reason { margin: 0; font-size: 12px; color: var(--text-2); text-align: center; padding: 0 12px; }
  .watching { background: #000; }
  .host { position: absolute; inset: 0; cursor: default; }
  .host :global(video) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
  .overlay { position: absolute; inset: 0; display: grid; place-items: center; background: var(--video-chrome); color: var(--on-video); font-size: 16px; font-weight: 600; pointer-events: none; }
  .name-tag { position: absolute; left: 10px; bottom: 8px; max-width: calc(100% - 20px); overflow: hidden; text-overflow: ellipsis; transition: opacity var(--dur-fast) var(--ease); }
  .toolbar { position: absolute; left: 0; right: 0; bottom: 0; padding: 8px 10px; display: flex; align-items: center; gap: 10px; background: linear-gradient(transparent, var(--video-chrome-strong)); opacity: 0; transition: opacity var(--dur-fast) var(--ease); }
  .watching:hover .toolbar, .watching:focus-within .toolbar { opacity: 1; }
  .watching:hover .name-tag, .watching:focus-within .name-tag { opacity: 0; }
  .spacer { flex: 1; }
  .vol { display: flex; align-items: center; gap: 6px; color: var(--on-video); font-size: 12px; }
  .vol input { width: 90px; accent-color: var(--accent); }
  .mute { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: var(--radius-sm); background: transparent; color: inherit; flex-shrink: 0; }
  .mute:hover { background: var(--video-chrome); }
  .mute[aria-pressed='true'] { color: var(--danger, var(--on-video)); }
  .pct { min-width: 38px; }
  .quality { width: 120px; }
  .quality :global(.trigger) { height: 30px; font-size: 12px; }
  /* the select's height (30px); a narrow tile wraps the words rather than spill */
  .tb { height: 30px; font-size: 12px; white-space: normal; line-height: 1.1; }
</style>

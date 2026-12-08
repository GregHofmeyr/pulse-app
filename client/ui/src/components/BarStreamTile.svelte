<script lang="ts">
  import { noteSource, slideEdge } from '../lib/motion'
  const STAGGER_MS = 40
  // #62: another stream in full view's bar, under the focused one. Watched: its video keeps playing here, a click
  // focuses it, and it has a mute button. Not watched: the streamer's avatar and a Watch button (focus stays put).
  // Right-click: the streamer's menu, as everywhere.
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import { app } from '../lib/store.svelte'
  import { displayName } from '../lib/selectors'
  import { stream, streamApi } from '../lib/stream/stream.svelte'
  import { hostVideo } from '../lib/stream/videoHost'
  import { joinAndWatch, openFull, watchModeFor } from '../lib/stream/viewer.svelte'

  let { channelId, serverId, streamer, watched, onMenu, index = 0 }: {
    channelId: string
    serverId: string | null
    streamer: string
    watched: boolean
    onMenu: (e: MouseEvent, anchor: HTMLElement) => void
    /** Its place in the bar: the tiles rise in one after another (#845). */
    index?: number
  } = $props()

  const name = $derived(displayName(app.state, serverId, streamer))
  // as on its grid tile: from out of the call, a stream that doesn't allow ghosts is watched by joining
  const mode = $derived(watchModeFor(channelId, streamer))
  const muted = $derived((stream.volumes[streamer] ?? 100) === 0)
  let tile = $state<HTMLElement>()

  function focus(e: MouseEvent) {
    if (!watched || e.detail > 1 || (e.target as HTMLElement).closest('button:not(.cover)')) return
    noteSource(`${channelId}:${streamer}`, tile)
    openFull({ channelId, streamer })
  }
  function menu(e: MouseEvent) {
    e.preventDefault()
    if (tile) onMenu(e, tile)
  }
</script>

<!-- the cover button is the keyboard's way to focus it; a click anywhere on the tile does the same -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="bar-stream" in:slideEdge|global={{ side: 'bottom', delay: index * STAGGER_MS }} class:watched data-bar-stream={streamer} bind:this={tile} onclick={focus} oncontextmenu={menu}>
  {#if watched}
    <div class="host" {@attach hostVideo(channelId, streamer)}></div>
    <button type="button" class="cover" aria-label="Focus {name}'s stream"></button>
    <button type="button" class="mute" aria-label="{muted ? 'Unmute' : 'Mute'} {name}'s stream" data-tip={muted ? 'Unmute' : 'Mute'}
      aria-pressed={muted} onclick={() => streamApi.toggleMute(streamer)}><Icon name={muted ? 'volumeOff' : 'volume'} size={14} /></button>
  {:else}
    <div class="idle"><Avatar id={streamer} {name} size={28} /></div>
    <span class="live-tag live-badge">LIVE</span>
    {#if mode === 'join'}
      <button type="button" class="btn btn-primary watch" aria-label="Join and watch {name}'s stream" onclick={() => joinAndWatch(channelId, streamer)}>Join &amp; watch</button>
    {:else}
      <button type="button" class="btn btn-primary watch" aria-label="Watch {name}'s stream" onclick={() => void streamApi.watch(channelId, streamer)}>Watch</button>
    {/if}
  {/if}
  <span class="name">{name}</span>
</div>

<style>
  /* a fixed 16:9 tile: the bar scrolls sideways when they don't all fit, the tile never squeezes */
  .bar-stream { position: relative; flex: 0 0 160px; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); overflow: hidden; background: var(--bg-2); }
  .bar-stream.watched { background: #000; cursor: pointer; }
  .host { position: absolute; inset: 0; }
  .host :global(video) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
  .cover { position: absolute; inset: 0; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .cover:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .idle { position: absolute; inset: 0; display: grid; place-items: center; }
  .live-tag { position: absolute; top: 4px; left: 6px; }
  .watch { position: absolute; right: 6px; bottom: 6px; padding: 2px 10px; min-height: 0; font-size: 12px; }
  .mute { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; padding: 0; border: 0; border-radius: var(--radius-sm); display: grid; place-items: center;
    background: var(--video-chrome); color: var(--on-video); }
  .mute[aria-pressed='true'] { background: var(--danger, var(--video-chrome)); }
  .name { position: absolute; left: 6px; bottom: 4px; max-width: calc(100% - 12px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;
    color: var(--on-video); text-shadow: 0 1px 2px var(--video-chrome-strong); pointer-events: none; }
  .bar-stream:not(.watched) .name { max-width: calc(100% - 80px); color: var(--text); text-shadow: none; }
</style>

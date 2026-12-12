<script lang="ts">
  import StreamDiagOverlay from './StreamDiagOverlay.svelte'
  import { app } from '../lib/store.svelte'
  import { liveIn, displayName } from '../lib/selectors'
  import { selfPreview, setSelfPreviewHidden } from '../lib/stream/selfTile.svelte'
  import { showOwnCapture } from '../lib/stream/ownCapture'
  import { liveMediaTrack, stream, streamApi } from '../lib/stream/stream.svelte'
  import { ghostCount } from '../lib/stream/viewer'
  import { openOwnFull } from '../lib/stream/viewer.svelte'
  import { LAST_RESORT_TIP, showNoSoundYet, soundLabel } from '../lib/stream/sound'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import { messagePerson } from '../lib/messagePerson'
  import PersonMenu from './PersonMenu.svelte'

  /** `tile`: fills a 16:9 grid tile, the preview behind a compact overlay of the controls. */
  let { channelId, serverId, tile = false }: { channelId: string; serverId: string | null; tile?: boolean } = $props()

  const live = $derived(stream.live)
  // a DM or group call has no ghost viewers (#51, #285)
  const convo = $derived(['dm', 'group'].includes(app.state.channels[channelId]?.kind ?? ''))
  const mine = $derived(liveIn(app.state, channelId)[app.state.me?.id ?? ''])
  const viewers = $derived(mine?.viewers ?? [])
  const ghosts = $derived(ghostCount(mine?.ghosts))
  const sound = $derived(live ? soundLabel(live.audio, stream.sound) : '')
  const noSoundYet = $derived(!!live?.audio && showNoSoundYet(stream.sound))
  // in the grid (`tile`) hiding takes the whole tile away, so a tile only ever shows with its preview (#603)
  const hidden = $derived(!tile && selfPreview.hidden)
  let video = $state<HTMLVideoElement>()

  $effect(() => {
    // the element this run set up: by teardown the binding may already be cleared (the preview went with Stop)
    const v = video
    if (!v) return
    // plays only while it can be seen (#766)
    return showOwnCapture(v, liveMediaTrack())
  })

  // a viewer's name opens their person menu on a right-click (#335); plain text, so it stays readable over the video
  let menu = $state<PersonMenuAt | null>(null)
  const toggleHidden = () => setSelfPreviewHidden(!hidden)
  // your own stream larger or full screen (#609), as anyone's: the button, or the preview itself (Enter or Space)
  const openFull = () => openOwnFull(channelId)
  function previewKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    openFull()
  }
</script>

{#if live}
  <section class="card" class:tile aria-label="You're live">
    <div class="row">
      <span class="dot"></span>
      <strong>You're live</strong>
      {#if live.reconnecting}<span class="pill" role="status" data-tip="The connection dropped: your share goes out again as soon as it's back">Reconnecting…</span>{/if}
      <span class="meta" class:video-label={tile}>{live.res}p{live.fps}{#if sound}{' · '}<span data-tip={stream.sound?.tier === 'lastResort' && live.audio ? LAST_RESORT_TIP : undefined}>{sound}</span>{/if}</span>
      <span class="spacer"></span>
      {#if !hidden}<button type="button" class="btn btn-secondary ghost" data-own-full aria-label="Open your stream in full view" data-tip="Check what you're sending, larger or full screen" onclick={openFull}>Full view</button>{/if}
      <button type="button" class="btn btn-secondary ghost" data-hide-preview data-tip={tile ? 'Take your stream off your grid. It keeps going for everyone watching' : undefined} onclick={toggleHidden}>{hidden ? 'Show preview' : 'Hide preview'}</button>
    </div>
    {#if !hidden}
      <div class="preview">
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="open" role="button" tabindex="0" aria-label="Open your stream in full view" onclick={(e) => { if (e.detail <= 1) openFull() }} onkeydown={previewKey}>
          <video bind:this={video} muted autoplay playsinline></video>
        </div>
        <StreamDiagOverlay kind="out" />
      </div>
    {/if}
    <p class="viewers">
      {#if viewers.length}Watching: {#each viewers as u, i (u)}{i ? ', ' : ''}<span class="viewer" role="presentation" oncontextmenu={(e) => (menu = personMenuAt(e, u, serverId, e.currentTarget) ?? menu)}>{displayName(app.state, serverId, u)}</span>{/each}{#if ghosts}<span class="ghosts" data-tip="Ghost viewers: people in the server outside this call"> · {ghosts}</span>{/if}
      {:else if ghosts}Watching: <span class="ghosts" data-tip="Ghost viewers: people in the server outside this call">{ghosts}</span>
      {:else}Nobody is watching yet{/if}
    </p>
    {#if live.encoderWarning}<p class="warn" role="status">GPU encoder not in use, so this costs game FPS</p>{/if}
    {#if noSoundYet}
      <!-- informational: the switch is theirs to make, never made for them -->
      <div class="row note" role="status" data-note="no-sound">
        <span>No sound from this app yet</span>
        <span class="spacer"></span>
        <button type="button" class="btn btn-secondary ghost" onclick={() => streamApi.switchSound('everything')}>Use everything except Pulse and Discord</button>
      </div>
    {/if}
    <div class="row">
      {#if live.audio}
        <button type="button" class="btn btn-secondary ghost" aria-pressed={live.audioMuted} onclick={() => streamApi.setAudioMuted(!live.audioMuted)}>
          {live.audioMuted ? 'Unmute stream audio' : 'Mute stream audio'}
        </button>
      {/if}
      <!-- off mid-stream: the ghosts watching now are removed ("<you> switched to voice-only") -->
      {#if !convo}<label class="allow" data-tip="People in the server who aren't in this call can watch without showing up">
        <input type="checkbox" checked={live.allowGhosts} onchange={(e) => streamApi.setAllowGhosts(e.currentTarget.checked)} /> Allow ghost viewers
      </label>{/if}
      <span class="spacer"></span>
      <button type="button" class="btn btn-danger" onclick={() => streamApi.stop()}>Stop</button>
    </div>
  </section>
  <PersonMenu {menu} onMessage={messagePerson} onClose={() => (menu = null)} />
{/if}

<style>
  .card { margin: 0 20px 8px; padding: 12px; border-radius: var(--radius); background: var(--bg-1); border: 1px solid var(--bg-3); display: flex; flex-direction: column; gap: 8px; max-width: 420px; align-self: center; width: calc(100% - 40px); }
  .row { display: flex; align-items: center; gap: 10px; }
  .spacer { flex: 1; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--danger); }
  .meta { color: var(--text-3); font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .note { font-size: 13px; color: var(--text-2); }
  .preview { position: relative; }
  .open { cursor: default; border-radius: var(--radius-md); }
  .open:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .tile .open { position: absolute; inset: 0; border-radius: 0; }
  .tile .open:focus-visible { outline-offset: -2px; }
  video { display: block; width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: var(--radius-md); object-fit: contain; }
  .viewers { margin: 0; font-size: 13px; color: var(--text-2); }
  .allow { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-2); }
  .allow input { accent-color: var(--accent); }
  .tile .allow { color: var(--on-video); font-size: 12px; }
  .warn { margin: 0; font-size: 13px; color: var(--warn-text); }
  .pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--warn-bg, var(--bg-3)); color: var(--warn-text); white-space: nowrap; }
  /* the tile variant: the preview fills the tile; the rows float over it as top and bottom bars */
  .card.tile { position: absolute; inset: 0; margin: 0; padding: 0; max-width: none; width: auto; gap: 0; border: 0; border-radius: 0; background: #000; align-self: stretch; }
  .tile .preview { position: absolute; inset: 0; }
  .tile video { height: 100%; border-radius: 0; }
  /* the bars over the video: app.css's video chrome (the strong one fades out from the top, as StreamTile's toolbar
     fades in at the bottom) */
  .tile .row, .tile .viewers, .tile .warn { position: relative; z-index: 1; padding: 6px 10px; background: var(--video-chrome); color: var(--on-video); }
  .tile .row:first-child { background: linear-gradient(var(--video-chrome-strong), transparent); }
  .tile .viewers { margin-top: auto; font-size: 12px; padding-bottom: 0; }
  .tile .warn { font-size: 12px; }
  /* over the video: white, and shorter to fit the bars */
  .tile .ghost { color: var(--on-video); border-color: var(--island-line); height: 26px; }
  /* over a bright picture the gradient alone left it faint (#826): on video it's a chip like a clip's duration
     (app.css .video-label), still hoverable for the sound's tip */
  .tile .meta { color: var(--on-video); pointer-events: auto; }
</style>

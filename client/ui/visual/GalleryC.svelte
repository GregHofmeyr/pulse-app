<script lang="ts">
  // Consistency pass C: the pickers and tab rows the harness had no view for, one at a time (`c` = Inbox | EmojiGif |
  // GoLive | ClipEditor | ImageEdit | Wheel | RightTabs (at the box's width and at 220 px, icons only)). Each sits in a box of `w` px (default 420) so narrow
  // widths can be checked.
  import InboxPopover from '../src/components/InboxPopover.svelte'
  import EmojiGifPopover from '../src/components/EmojiGifPopover.svelte'
  import GoLiveDialog from '../src/components/GoLiveDialog.svelte'
  import ClipEditor from '../src/components/ClipEditor.svelte'
  import ImageEditDialog from '../src/components/ImageEditDialog.svelte'
  import RightViewTabs from '../src/components/RightViewTabs.svelte'
  import WheelPopover from '../src/components/WheelPopover.svelte'
  import { app } from '../src/lib/store.svelte'

  const q = new URLSearchParams(location.search)
  const c = q.get('c') ?? 'Inbox'
  const w = Number(q.get('w') ?? 420)
  const noop = () => {}

  // the image editor reads its picture from the core: answer with a small generated PNG
  const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, o?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__
  const invoke = internals.invoke.bind(internals)
  internals.invoke = async (cmd, args, o) => {
    if (cmd === 'staged_image_bytes') {
      const cv = document.createElement('canvas')
      cv.width = 640
      cv.height = 400
      const g = cv.getContext('2d')!
      const grad = g.createLinearGradient(0, 0, 640, 400)
      grad.addColorStop(0, '#3b6fd8')
      grad.addColorStop(1, '#d85f3b')
      g.fillStyle = grad
      g.fillRect(0, 0, 640, 400)
      const blob = await new Promise<Blob>((r) => cv.toBlob((b) => r(b!), 'image/png'))
      return blob.arrayBuffer()
    }
    return invoke(cmd, args, o)
  }

  // Go Live previews a capture: a canvas stream stands in for it
  const cv = document.createElement('canvas')
  cv.width = 320
  cv.height = 180
  cv.getContext('2d')!.fillRect(0, 0, 320, 180)
  const track = cv.captureStream().getVideoTracks()[0]
  let picked = $state({ track: { mediaStreamTrack: track, stop: noop } as never, label: 'A game window with a long title', surface: 'window', width: 1920, height: 1080 })

  const channelId = 'T1'
  app.state = {
    ...app.state,
    channels: { ...app.state.channels, T1: { id: 'T1', server_id: 'S1', kind: 'text', name: 'general', position: 0 } },
  } as never

  const clip = { id: 'C1', path: '/clips/a.mp4', file_name: 'a-long-clip-name.mp4', size: 48_000_000, duration_ms: 30_000, width: 1920, height: 1080, fps: 60, video_codec: 'h264', game_guess: null, preview: 'direct' as const }
  const image = { id: 'F1', name: 'picture.png', size: 1000, content_type: 'image/png', kind: 'image', width: 640, height: 400, preview: null } as never


  const rightViews = [{ id: 'members', label: 'Members', icon: 'users' }, { id: 'chat', label: 'Chat', icon: 'message' }, { id: 'build', label: 'Pinned build', icon: 'pin', badge: { label: ', new' } }] as never

  let anchor = $state<HTMLElement>()
</script>

<div class="gallery" style:width="{w}px">
  <button type="button" class="anchor" bind:this={anchor} data-menu-toggle>anchor</button>
  {#if c === 'Inbox'}
    <div class="slot"><InboxPopover onClose={noop} /></div>
  {:else if c === 'EmojiGif' && anchor}
    <EmojiGifPopover {anchor} onPick={noop} onPickGif={noop} onClose={noop} />
  {:else if c === 'Wheel' && anchor}
    <WheelPopover {anchor} {channelId} serverId="S1" onClose={noop} />
  {:else if c === 'RightTabs'}
    {#each [w - 32, 220] as tw (tw)}
      <div class="right" style:width="{tw}px"><RightViewTabs views={rightViews} current="chat" width={tw} panelId="p" onPick={noop} /></div>
    {/each}
  {:else if c === 'GoLive'}
    <GoLiveDialog {channelId} bind:picked onClose={noop} />
  {:else if c === 'ClipEditor'}
    <ClipEditor source={clip} {channelId} serverId="S1" onClose={noop} />
  {:else if c === 'ImageEdit'}
    <ImageEditDialog file={image} onSave={noop} onCancel={noop} />
  {/if}
</div>

<style>
  .gallery { position: relative; min-height: 100vh; padding: 16px; box-sizing: border-box; }
  .right { display: flex; flex-direction: column; margin-bottom: 16px; padding: 8px; background: var(--bg-2); }
  .slot { position: relative; height: 0; }
  .anchor { position: absolute; top: 4px; left: 4px; opacity: 0; }
</style>

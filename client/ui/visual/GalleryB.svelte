<script lang="ts">
  // Consistency pass B: surfaces the main harness doesn't mount, one at a time by `c` (view=gallery-b&c=<Name>), over
  // the fixtures and the mocked core (a mock gap shows as the surface's error line).
  import MemberList from '../src/components/MemberList.svelte'
  import GroupMembers from '../src/components/GroupMembers.svelte'
  import CustomStatusDialog from '../src/components/CustomStatusDialog.svelte'
  import PatchNotes from '../src/components/PatchNotes.svelte'
  import QuickSwitcher from '../src/components/QuickSwitcher.svelte'
  import Soundboard from '../src/components/Soundboard.svelte'
  import BuildsChannel from '../src/components/BuildsChannel.svelte'
  import WatchQueue from '../src/components/WatchQueue.svelte'
  import ForwardPicker from '../src/components/ForwardPicker.svelte'
  import WhenPicker from '../src/components/WhenPicker.svelte'
  import EditHistoryDialog from '../src/components/EditHistoryDialog.svelte'
  import PinsPopover from '../src/components/PinsPopover.svelte'
  import InboxPopover from '../src/components/InboxPopover.svelte'
  import ScheduledPopover from '../src/components/ScheduledPopover.svelte'
  import StageShareBox from '../src/components/StageShareBox.svelte'
  import ImageEditDialog from '../src/components/ImageEditDialog.svelte'
  import QotyStart from '../src/components/QotyStart.svelte'
  import BlockDialog from '../src/components/BlockDialog.svelte'
  import GoLiveDialog from '../src/components/GoLiveDialog.svelte'
  import InviteDialog from '../src/components/InviteDialog.svelte'
  import BuildForm from '../src/components/BuildForm.svelte'
  import DeleteChannelDialog from '../src/components/DeleteChannelDialog.svelte'
  import { app } from '../src/lib/store.svelte'
  import { me, people, servers } from './fixtures'

  const c = new URLSearchParams(location.search).get('c') ?? 'MemberList'
  const noop = () => {}
  const ids = Object.keys(people)
  const ch = (id: string, kind: string, name: string | null, server_id: string | null) => ({ id, server_id, kind, name, position: 0 })
  app.state = {
    ...app.state,
    channels: { T1: ch('T1', 'text', 'general', 'S1'), V1: ch('V1', 'voice', 'Lounge', 'S1'), G1: ch('G1', 'group', 'Weekend crew', null), B1: ch('B1', 'builds', 'builds', 'S1') },
    dmMembers: { G1: ids.slice(0, 5) },
  } as never
  const message = { id: 'M1', channel_id: 'T1', author_id: 'U2', content: 'see you at eight', created_at: '2026-11-30T10:00:00Z' } as never
  const party = { channel_id: 'V1', host_id: me.id, source: 'youtube', video_id: 'abc', title: 'A long video title that goes on', position_ms: 0, playing: true, set_at_ms: 0, everyone_controls: true, viewers: [me.id], queue: [{ source: 'youtube', video_id: 'q1', title: 'Next up: the queue item', added_by: 'U2' }] } as never
  const file = { id: 'F1', name: 'shot.png', size: 1000, content_type: 'image/png', kind: 'image', width: 64, height: 64, preview: null } as never
  const notes = { version: '0.2.25', date: '2 Dec 2026', new: ['Voice got clearer'], fixes: ['A fix'], qol: ['Nicer menus'], soon: ['Mobile'] } as never
  const qctx = { call: null, muted: false, deafened: false, voiceChannels: [{ id: 'V1', name: 'Lounge', server: 'Main' }], sounds: [], goLiveOff: null, join: noop, play: noop, toggleMute: noop, toggleDeafen: noop, leave: noop, goLive: noop, openSettings: noop, openProfileEditor: noop, openInbox: noop } as never
  let anchor = $state<HTMLElement>()
  const canvas = document.createElement('canvas')
  let picked = $state({ track: { mediaStreamTrack: canvas.captureStream().getVideoTracks()[0] }, label: 'Screen 1', surface: 'monitor', width: 1920, height: 1080 } as never)
</script>

<div class="anchor" bind:this={anchor}></div>
<div class="box">
  {#if c === 'MemberList'}<aside class="side"><MemberList serverId="S1" /></aside>
  {:else if c === 'GroupMembers'}<aside class="side"><GroupMembers channelId="G1" /></aside>
  {:else if c === 'CustomStatusDialog'}<CustomStatusDialog onClose={noop} />
  {:else if c === 'PatchNotes'}<PatchNotes {notes} onClose={noop} />
  {:else if c === 'QuickSwitcher'}<QuickSwitcher context={() => qctx} recents={['T1']} here={null} onGo={noop} onClose={noop} />
  {:else if c === 'Soundboard'}<Soundboard onClose={noop} onAdd={noop} onEdit={noop} onTidy={noop} {servers} memberOf={new Set(['S1', 'S2'])} />
  {:else if c === 'BuildsChannel'}<div class="tall"><BuildsChannel channelId="B1" serverId="S1" /></div>
  {:else if c === 'WatchQueue'}<WatchQueue {party} me={me.id} nameOf={(id) => people[id]?.user.display_name ?? id} opener={undefined} onClose={noop} />
  {:else if c === 'ForwardPicker' && anchor}<ForwardPicker {anchor} {message} author="sam" onClose={noop} />
  {:else if c === 'WhenPicker' && anchor}<WhenPicker {anchor} title="Send later" confirm="Schedule" onPick={noop} onClose={noop} />
  {:else if c === 'EditHistoryDialog' && anchor}<EditHistoryDialog {anchor} messageId="M1" onClose={noop} />
  {:else if c === 'PinsPopover'}<div class="rel"><PinsPopover channelId="T1" serverId="S1" onJump={noop} onClose={noop} /></div>
  {:else if c === 'InboxPopover'}<div class="rel"><InboxPopover onClose={noop} /></div>
  {:else if c === 'ScheduledPopover' && anchor}<ScheduledPopover {anchor} channelId="T1" onClose={noop} />
  {:else if c === 'StageShareBox'}<div class="rel"><StageShareBox channelId="V1" onClose={noop} /></div>
  {:else if c === 'ImageEditDialog'}<ImageEditDialog {file} onSave={noop} onCancel={noop} />
  {:else if c === 'QotyStart'}<QotyStart serverId="S1" onClose={noop} />
  {:else if c === 'BlockDialog'}<BlockDialog userId="U2" onClose={noop} />
  {:else if c === 'GoLiveDialog'}<GoLiveDialog channelId="V1" bind:picked onClose={noop} />
  {:else if c === 'InviteDialog'}<InviteDialog serverId="S1" onClose={noop} />
  {:else if c === 'BuildForm'}<BuildForm channelId="B1" serverId="S1" onClose={noop} />
  {:else if c === 'DeleteChannelDialog'}<DeleteChannelDialog channel={app.state.channels.T1 as never} onClose={noop} />
  {/if}
</div>

<style>
  .anchor { position: fixed; left: 40px; top: 40px; width: 24px; height: 24px; }
  .box { padding: 80px 24px 24px; }
  .side { width: 240px; height: 600px; overflow: auto; background: var(--bg-1); }
  .tall { display: flex; flex-direction: column; height: 760px; background: var(--bg-2); }
  .rel { position: relative; width: 460px; height: 600px; margin-left: auto; }
</style>

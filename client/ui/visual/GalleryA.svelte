<script lang="ts">
  // Consistency pass A: the surfaces whose buttons, dialog closes and menus it moved onto the shared styles, each on its
  // own (`view=gallery-a&c=<name>`): ring | band | gameinvite | playing | clipeditor | clipactions | linkembed | trophy
  // | when | forward | qotyvote | qotystart | golive | reportbug | patchnotes | invitedialog | channelsettings | viewonce
  // | invitelink | soundtidy | composer | selectbar (`w`: its width, default 900). Dialogs open as they would; a
  // popover that opens from a click (clip actions' Delete, More) is opened by the screenshot script.
  import { mockIPC } from '@tauri-apps/api/mocks'
  import CallRingPopover from '../src/components/CallRingPopover.svelte'
  import CallBand from '../src/components/CallBand.svelte'
  import GameInviteCard from '../src/components/GameInviteCard.svelte'
  import PlayingPanel from '../src/components/PlayingPanel.svelte'
  import ClipEditor from '../src/components/ClipEditor.svelte'
  import ClipActions from '../src/components/ClipActions.svelte'
  import LinkEmbed from '../src/components/LinkEmbed.svelte'
  import TrophyCase from '../src/components/TrophyCase.svelte'
  import WhenPicker from '../src/components/WhenPicker.svelte'
  import ForwardPicker from '../src/components/ForwardPicker.svelte'
  import QotyVoting from '../src/components/QotyVoting.svelte'
  import QotyStart from '../src/components/QotyStart.svelte'
  import GoLiveDialog from '../src/components/GoLiveDialog.svelte'
  import ReportBug from '../src/components/ReportBug.svelte'
  import PatchNotes from '../src/components/PatchNotes.svelte'
  import InviteDialog from '../src/components/InviteDialog.svelte'
  import ChannelSettingsDialog from '../src/components/ChannelSettingsDialog.svelte'
  import ViewOnceFiles from '../src/components/ViewOnceFiles.svelte'
  import InviteLinkDialog from '../src/components/InviteLinkDialog.svelte'
  import SoundTidy from '../src/components/SoundTidy.svelte'
  import Composer from '../src/components/Composer.svelte'
  import BuildsSelectBar from '../src/components/BuildsSelectBar.svelte'
  import { app } from '../src/lib/store.svelte'
  import { calls } from '../src/lib/calls.svelte'
  import { patchNotes, previousPatchNotes } from '../src/patchNotes'
  import { me, profile } from './fixtures'

  const q = new URLSearchParams(location.search)
  const c = q.get('c') ?? 'ring'
  const w = Number(q.get('w')) || 900
  const noop = () => {}
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()

  const msg = (over: object) => ({
    id: 'M1', channel_id: 'T1', author_id: 'U2', kind: 'default', content: '', reply_to_id: null, created_at: iso(now - 60_000), edited_at: null, deleted: false,
    mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], ...over,
  }) as never

  const ch = (id: string, kind: string, name: string | null, server: string | null) => ({ id, server_id: server, kind, name, position: 0, bitrate: 64000 })
  const quote = (id: string, content: string, author: string) => msg({ id, channel_id: 'Q1', author_id: author, content, quote: { said_by: author, said_name: null } })
  app.state = {
    ...app.state,
    channels: { T1: ch('T1', 'text', 'general', 'S1'), V1: ch('V1', 'voice', 'Lounge', 'S1'), D1: ch('D1', 'dm', null, null), G1: { ...ch('G1', 'group', 'Friday quiz', null) } },
    dmMembers: { D1: [me.id, 'U2'], G1: [me.id, 'U2', 'U3', 'U4'] },
    calls: { G1: { id: 'C2', channel_id: 'G1', started_by: 'U3', started_at: iso(now - 600_000), line_id: null } },
    voice: { G1: [{ user_id: 'U3', flags: { muted: false, deafened: false } }, { user_id: 'U4', flags: { muted: true, deafened: false } }] },
    streams: { G1: { U3: { channel_id: 'G1', user_id: 'U3', settings: {}, status: 'live', viewers: [], ghosts: 0, started_at: iso(now - 300_000) } } },
    qoty: {
      S1: {
        id: 'E1', server_id: 'S1', year: 2026, started_by: 'U2', started_at: iso(now - 86_400_000), ends_at: iso(now + 2 * 86_400_000), ended_at: null, ended_by: null, end_reason: null, reopen_until: null,
        voters: 3, members: 12,
        options: [
          { message: quote('QA', 'I am not lost, the map is wrong.', 'U2'), added_by: 'U3', votes: 2, voters: ['U3', 'U4'] },
          { message: quote('QB', 'Five more minutes means at least forty.', 'U3'), added_by: null, votes: 1, voters: [me.id] },
        ],
      },
    },
  } as never
  // the invite dialog lists people you know who aren't in the server yet: only you are in S1 here
  if (c === 'invitedialog') app.state = { ...app.state, members: { ...app.state.members, S1: [{ user: me, nickname: null }] } } as never
  if (c === 'ring' || c === 'band') calls.rings = [{ call_id: 'C1', channel_id: 'D1', caller_id: 'U2', expires_at: iso(now + 600_000) }]

  // what the core answers here (the harness's own mock answers null)
  mockIPC((cmd) => {
    switch (cmd) {
      case 'stage_attachment_paths':
        return [
          { status: 'refused', name: 'Saves', error: 'A folder', folder: '/home/jo/Saves' },
          { status: 'staged', file: { id: 'F1', name: 'match-replay.mkv', size: 80 * 1024 * 1024, content_type: 'video/x-matroska', kind: 'file', width: null, height: null, duration_ms: null } },
        ]
      case 'view_once_state':
        return { opened: false, viewers: [] }
      case 'open_view_once':
        return []
      case 'list_sounds':
      case 'sound_tidy':
        return []
      case 'invite_preview':
        return { code: 'OPEN', server_id: 'S9', name: 'Night Shift', member_count: 42, online_count: 7, faces: [], inviter_id: 'U2', inviter_name: 'sam', state: 'valid' }
      case 'plugin:window|is_focused':
        return true
      default:
        return null
    }
  }, { shouldMockEvents: true })

  const source = { id: 'S1', path: '/clips/clutch.mp4', file_name: 'clutch-round-overtime.mp4', size: 48_000_000, duration_ms: 42_000, width: 1920, height: 1080, fps: 60, video_codec: 'h264', game_guess: null, preview: 'direct' as const }
  const spotify = { url: 'https://open.spotify.com/track/abc', provider: 'spotify', kind: 'player', provider_id: 'track:abc', title: 'Night Drive', description: null, site_name: 'Spotify', author: 'The Test Band', thumb: null, start: null, vertical: false } as never
  const clipMsg = msg({ id: 'M2', channel_id: 'T1', author_id: me.id, clip: { thumb_hash: 'x', duration_ms: 30000, width: 1920, height: 1080, size: 1, game_id: null, reply_count: 0, last_reply_id: null, replies_seen: null } })
  const onceMsg = msg({ id: 'M3', attachments: [{ id: 'A1', name: 'secret.png', content_type: 'image/png', kind: 'image', size: 1000, width: 10, height: 10, duration_ms: null, expires_at: null, expired: false, view_once: true }] })
  const actions = [
    { key: 'archive', label: 'Archive', icon: 'archive', run: noop },
    { key: 'fav', label: 'Favourite', icon: 'star', run: noop },
    { key: 'delete', label: 'Delete', icon: 'trash', danger: true, run: noop },
  ] as never

  let anchor = $state<HTMLElement>()
  let composer = $state<{ addPaths: (p: string[]) => Promise<void> }>()
  let added = false
  $effect(() => {
    if (c !== 'composer' || !composer || added) return
    added = true
    void composer.addPaths(['/home/jo/Saves', '/home/jo/match-replay.mkv'])
  })
</script>

<div class="gallery" data-gallery={c}>
  {#if c === 'ring'}
    <CallRingPopover />
  {:else if c === 'band'}
    <div class="col" style:width="{w}px">
      <CallBand channelId="D1" />
      <div class="gap"></div>
      <CallBand channelId="G1" />
    </div>
  {:else if c === 'gameinvite'}
    <div class="col chat">
      <GameInviteCard message={msg({ game_invite: { name: 'Hat Game', steam_app_id: null, art: null, joinable: true, ended: false } })} nameOf={() => 'sam'} />
      <GameInviteCard message={msg({ id: 'M9', game_invite: { name: 'Hat Game', steam_app_id: null, art: null, joinable: false, ended: true } })} nameOf={() => 'sam'} />
    </div>
  {:else if c === 'playing'}
    <div class="card"><PlayingPanel playing={{ name: 'Hat Game', steam_app_id: 440, started_at: iso(now - 3_600_000), art: null, join: { kind: 'server', app_id: 440, address: '203.0.113.7:27015' } } as never} userId="U2" /></div>
  {:else if c === 'clipeditor'}
    <ClipEditor {source} channelId="T1" serverId="S1" onClose={noop} />
  {:else if c === 'clipactions'}
    <div class="col chat right"><ClipActions message={clipMsg} serverId="S1" mine onDownload={noop} /></div>
  {:else if c === 'linkembed'}
    <div class="col chat"><LinkEmbed embed={spotify} messageId="M1" mine={false} /></div>
  {:else if c === 'trophy'}
    <div class="card"><TrophyCase badges={profile.badges} showcase={profile.showcase} showcaseChosen mine /></div>
  {:else if c === 'when' || c === 'forward'}
    <div class="col chat"><span bind:this={anchor} class="anchor">anchor</span></div>
    {#if anchor && c === 'when'}<WhenPicker {anchor} title="Send later" confirm="Schedule" onPick={noop} onClose={noop} />{/if}
    {#if anchor && c === 'forward'}<ForwardPicker {anchor} message={msg({ content: 'The quiz starts at eight, bring snacks.' })} author="sam" onClose={noop} />{/if}
  {:else if c === 'qotyvote'}
    <QotyVoting serverId="S1" onClose={noop} />
  {:else if c === 'qotystart'}
    <QotyStart serverId="S1" onClose={noop} />
  {:else if c === 'golive'}
    <GoLiveDialog channelId="V1" picked={{ kind: 'screen', id: 'scr1', label: 'Screen 1', width: 1920, height: 1080 } as never} onClose={noop} />
  {:else if c === 'reportbug'}
    <ReportBug onClose={noop} />
  {:else if c === 'patchnotes'}
    <PatchNotes notes={patchNotes} previous={previousPatchNotes} onClose={noop} />
  {:else if c === 'invitedialog'}
    <InviteDialog serverId="S1" onClose={noop} />
  {:else if c === 'channelsettings'}
    <ChannelSettingsDialog channel={app.state.channels.V1} onClose={noop} />
  {:else if c === 'viewonce'}
    <div class="col chat"><ViewOnceFiles message={onceMsg} files={(onceMsg as { attachments: never[] }).attachments} mine={false} /></div>
  {:else if c === 'invitelink'}
    <InviteLinkDialog code="OPEN" onClose={noop} />
  {:else if c === 'soundtidy'}
    <SoundTidy serverId="S1" onClose={noop} />
  {:else if c === 'composer'}
    <div class="col chat composer"><Composer bind:this={composer} placeholder="Message #general" draftKey="T1" replyingTo={null} onCancelReply={noop} onSend={noop} onTyping={noop} serverId="S1" files /></div>
  {:else if c === 'selectbar'}
    <div class="bar-box" style:width="{w}px"><BuildsSelectBar count={3} notYours={1} {actions} onClear={noop} onCancel={noop} /></div>
  {/if}
</div>

<style>
  .gallery { min-height: 100vh; padding: 24px; box-sizing: border-box; background: var(--bg-0); }
  .col { display: flex; flex-direction: column; gap: 12px; }
  .chat { width: 560px; padding: 16px; background: var(--bg-2); border-radius: var(--radius-lg); }
  .chat.right { align-items: flex-end; min-height: 220px; }
  .chat.composer { width: 640px; }
  .gap { height: 12px; }
  .card { width: 320px; padding: 12px; border-radius: var(--radius-lg); background: linear-gradient(#4a3f8c, #1b1630); --card-panel: rgba(0, 0, 0, .35); --card-text: #fff; --card-text-2: rgba(255, 255, 255, .7); color: #fff; }
  .anchor { align-self: flex-start; padding: 4px 8px; color: var(--text-3); font-size: 12px; }
  .bar-box { position: relative; height: 52px; background: var(--bg-2); }
</style>

<script lang="ts">
  // Consistency pass D (view=gallery-d): the surfaces it touches that the other views don't show, over fixtures.
  //   c=video: the controls and labels over video (stream tiles, your live tile, the mini-preview, clips, a link's
  //            player, full view), over a bright picture: the worst case for white on dark glass. `dark` for a black one.
  //   c=lists: a server's invites, a few of them (Server settings' list shows none: the harness core has none)
  //   c=pills: the red counts in the Shell (tabs, inbox, a DM's row) and, with `side`, a server's channel list (mentions
  //            and a LIVE badge)
  //   c=busy:  the joining spinner on a stage tile, and a picture uploading in the profile editor (the big spinner);
  //            `tiles` for the tiles alone (the editor covers them)
  import ServerInvites from '../src/components/ServerInvites.svelte'
  import Shell from '../src/routes/Shell.svelte'
  import ChannelList from '../src/components/ChannelList.svelte'
  import { inbox } from '../src/lib/inbox.svelte'
  import ClipCard from '../src/components/ClipCard.svelte'
  import ClipPlayer from '../src/components/ClipPlayer.svelte'
  import FullView from '../src/components/FullView.svelte'
  import LinkEmbed from '../src/components/LinkEmbed.svelte'
  import LiveCard from '../src/components/LiveCard.svelte'
  import MiniPreview from '../src/components/MiniPreview.svelte'
  import PendingClip from '../src/components/PendingClip.svelte'
  import StreamTile from '../src/components/StreamTile.svelte'
  import UserTile from '../src/components/UserTile.svelte'
  import ProfileEditor from '../src/components/profileEditor/ProfileEditor.svelte'
  import { profileEditor, ProfileEditorState } from '../src/lib/profileEditor.svelte'
  import { app } from '../src/lib/store.svelte'
  import { stream } from '../src/lib/stream/stream.svelte'
  import { voice } from '../src/lib/voice.svelte'
  import { me, people, profile, servers, twin } from './fixtures'

  const q = new URLSearchParams(location.search)
  const c = q.get('c') ?? 'video'
  const noop = () => {}
  const HASH = 'a'.repeat(64)

  const info = (user: string, status: string) => ({ channel_id: 'V1', user_id: user, settings: { allow_ghosts: true }, status, viewers: ['U3', 'U4'], ghosts: 2, started_at: '2026-12-01T10:00:00Z' })
  if (c === 'video') {
    const ch = (id: string, kind: string, name: string | null) => ({ id, server_id: 'S1', kind, name, position: 0 })
    app.state = {
      ...app.state,
      channels: { V1: ch('V1', 'voice', 'Lounge'), C1: ch('C1', 'clips', 'clips') },
      streams: { V1: { U2: info('U2', 'live'), U3: info('U3', 'reconnecting'), U4: info('U4', 'live'), [me.id]: info(me.id, 'live') } },
      voice: { V1: [me.id, 'U2', 'U3', 'U4'].map((u) => ({ user_id: u, flags: { muted: false, deafened: false } })) },
    } as never
    voice.channelId = 'V1'
    stream.watching = [
      { channelId: 'V1', streamer: 'U2', quality: 'auto', view: 'grid' },
      { channelId: 'V1', streamer: 'U3', quality: 'auto', view: 'full' },
    ] as never
    stream.live = { channelId: 'V1', res: 1080, fps: 60, audio: true, allowGhosts: true, audioMuted: false, label: 'Screen', encoderWarning: false } as never
  }
  const clip = { thumb_hash: HASH, duration_ms: 83_000, width: 1920, height: 1080, size: 1, game_id: null, reply_count: 0, last_reply_id: null, replies_seen: null }
  const message = { id: 'M1', channel_id: 'C1', author_id: 'U2', kind: 'default', content: 'that jump', reply_to_id: null, created_at: '2026-12-01T10:00:00Z', edited_at: null, deleted: false, mentions: [], reactions: [], attachments: [], embeds: [], clip } as never
  const embed = { url: 'https://www.youtube.com/watch?v=abc', provider: 'youtube', kind: 'player', provider_id: 'abc', title: 'A test video', description: null, site_name: 'YouTube', author: 'sam', thumb: { hash: HASH, width: 1280, height: 720 }, start: null, vertical: false } as never
  const job = { id: 'J1', channel_id: 'C1', stage: 'uploading', progress: 0.4, error: null, caption: 'uploading one', game_id: null, kept_ms: 41_000, thumb_path: null, message_id: null } as never

  // c=lists: a server's invites (the harness core answers null; this one answers the invite list)
  if (c === 'lists') {
    const core = (window as never as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown, o?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__
    const inner = core.invoke.bind(core)
    const inv = (code: string, by: string, state: string, extra = {}) => ({ code, server_id: 'S1', created_by: by, created_at: '2026-11-30T10:00:00Z', uses: 2, max_uses: 10, expires_at: '2026-12-20T10:00:00Z', state, ...extra })
    const list = [inv('aB3dE9xk', me.id, 'valid'), inv('Qw7rT2pp', 'U3', 'valid', { for_user: 'U2' }), inv('Zz1yX0ww', 'U4', 'expired'), inv('Mm5nB6vv', 'U2', 'revoked')]
    core.invoke = (cmd, args, o) => (cmd === 'list_server_invites' ? Promise.resolve(list) : inner(cmd, args, o))
  }
  // c=pills: the red counts (Home's and a server's tab, the inbox's on the title bar, a DM's row, a channel's mentions)
  // and the sidebar's LIVE badge, in the Shell (`side` for the server's channel list alone)
  if (c === 'pills') {
    const ch = (id: string, kind: string, name: string | null, server: string | null, position = 0) => ({ id, server_id: server, kind, name, position })
    const read = (id: string, unread: number, mentions: number) => ({ channel_id: id, last_read_message_id: null, unread, mentions })
    app.state = {
      ...app.state,
      channels: { T1: ch('T1', 'text', 'general', 'S1'), T2: ch('T2', 'text', 'clips-and-memes', 'S1', 1), V1: ch('V1', 'voice', 'Lounge', 'S1', 2), D1: ch('D1', 'dm', null, null), D2: ch('D2', 'dm', null, null) },
      reads: { T1: read('T1', 4, 2), T2: read('T2', 120, 12), D1: read('D1', 3, 0), D2: read('D2', 140, 0) },
      dmMembers: { D1: [me.id, twin.id], D2: [me.id, 'U2'] },
      voice: { V1: ['U2', 'U3'].map((u) => ({ user_id: u, flags: { muted: false, deafened: false } })) },
      streams: { V1: { U2: info('U2', 'live') } },
    } as never
    inbox.unread = 7
  }
  const st = new ProfileEditorState(profile)
  if (c === 'busy') {
    st.uploading.avatar = true
    st.uploading.banner = true
    profileEditor.section = 'looks'
    profileEditor.open = true
  }
</script>

{#if c === 'video'}
  <div class="g" class:dark={q.has('dark')}>
    <div class="cell"><StreamTile channelId="V1" serverId="S1" streamer="U2" mine={false} onMenu={noop} onFull={noop} /></div>
    <div class="cell"><StreamTile channelId="V1" serverId="S1" streamer="U3" mine={false} onMenu={noop} onFull={noop} /></div>
    <div class="cell"><StreamTile channelId="V1" serverId="S1" streamer="U4" mine={false} onMenu={noop} onFull={noop} /></div>
    <div class="cell"><StreamTile channelId="V1" serverId="S1" streamer={me.id} mine onMenu={noop} onFull={noop} /></div>
    <div class="cell clip"><ClipCard {message} serverId="S1" meId={me.id} nameOf={() => 'sam'} playing={false} onPlay={noop} isNew /></div>
    <div class="cell clip"><ClipPlayer {message} onDownload={noop} downloadKey="k" /></div>
    <div class="cell clip"><PendingClip {job} /></div>
    <div class="cell clip"><LinkEmbed {embed} messageId="M1" mine={false} /></div>
    <div class="cell wide"><LiveCard channelId="V1" serverId="S1" /></div>
    <div class="full"><FullView channelId="V1" streamer="U3" serverId="S1" onMessage={noop} onVoiceSettings={noop} /></div>
    <div class="mini" style:--area-top="0px" style:--area-right="0px" style:--area-bottom="0px" style:--area-left="0px"><MiniPreview channelId="V1" streamer="U2" /></div>
  </div>
{:else if c === 'pills' && q.has('side')}
  <aside class="side"><ChannelList serverId="S1" activeChannelId="T1" voiceChannelId={null} speaking={new Set()} onSelect={noop} onJoinVoice={noop} onMessage={noop} onVoiceSettings={noop} /></aside>
{:else if c === 'pills'}
  <Shell user={me as never} onLogout={noop} />
{:else if c === 'lists'}
  <div class="lists"><ServerInvites server={{ ...servers[0], owner_id: me.id } as never} /></div>
{:else if c === 'busy'}
  <div class="busy">
    <div class="tile"><UserTile entry={{ userId: twin.id, name: twin.display_name ?? '', muted: false, deafened: false, pending: true }} serverId="S1" height={160} onMenu={noop} /></div>
    <div class="tile"><UserTile entry={{ userId: 'U2', name: people.U2.user.display_name ?? '', muted: false, deafened: false, pending: true }} serverId="S1" height={64} onMenu={noop} /></div>
  </div>
  {#if !q.has('tiles')}<ProfileEditor state={st} />{/if}
{/if}

<style>
  /* a bright frame behind every picture and video: white glyphs must still read on it */
  .g { --pic: linear-gradient(120deg, #fff 0%, #fff6c8 45%, #d8f0ff 100%); display: grid; grid-template-columns: repeat(3, 420px); gap: 12px; padding: 12px; }
  .g.dark { --pic: #000; }
  .g :global(video), .g :global(.host), .g :global(.thumb), .g :global(.media), .g :global(.clip video) { background: var(--pic) !important; }
  .g :global(img) { visibility: hidden; }
  /* the hover-only controls, shown */
  .g :global(.toolbar), .g :global(.fs), .g :global(.clip-dl), .g :global(.x), .g :global(.vol-pop) { opacity: 1 !important; visibility: visible !important; }
  .cell { position: relative; aspect-ratio: 16 / 9; }
  .cell.clip { aspect-ratio: auto; }
  .cell.wide { aspect-ratio: auto; }
  .full { grid-column: 1 / -1; position: relative; height: 420px; display: flex; flex-direction: column; }
  .mini { position: relative; height: 200px; }
  .side { width: 260px; height: 100vh; overflow: auto; background: var(--bg-1); }
  .lists { width: 720px; padding: 32px; background: var(--bg-1); }
  .busy { display: flex; gap: 12px; padding: 12px; }
  .busy .tile { position: relative; width: 260px; height: 160px; background: var(--bg-2); border-radius: var(--radius-lg); }
</style>

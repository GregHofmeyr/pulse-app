<script lang="ts">
  // The visual harness's page (#727): one view at a time, picked by the query string, with a small control bar (bottom
  // left; `shot` in the query hides it for screenshots). Every choice reloads the page with the new query, so a view
  // can be linked and screenshotted as it is.
  //   open:   (full views) open the full profile this many ms after load, to measure opening it
  //   view:   looks | badges | stats | typing | namestyle | ring | showup | matrix | full | full-server | leaderboard | rows
  //   (rows: a styled name in the real rows that clip: a voice channel's occupants, stage tiles, a DM's header and list)
  //   theme:  any theme key;  font, effect: a name font / effect key or none;  colors: none | solid | gradient
  //   name:   short | long | swash (capitals and f's that reach past their letter);   ring: a speaking ring style key;   webkit: clip as WebKitGTK does (no overflow-clip-margin)
  //   settings: Settings on `section` (voice, chat, notifications, ...);   server: Server settings (you own it) on `section`
  //   (its nav label, e.g. Overview, Emoji);   menu: a right-click menu, `menu` = participant | member | message | comment | conversation | line | people
  //   (people: a reaction chip's who-reacted list, #335, with every fixture person in it: your styled name among them, and a scroll)
  //   mixer: Settings' Volume mixer on its own (#755: its section titles must fit at every width)
  //   (`transformed`: opened inside a transformed box, as a grid tile or a popover mid-entrance; the cross is the cursor, #763)
  //   (comment: someone else's comment on your build, #622);   builds: a builds channel's right panel (#623);   popout: the build
  //   pop-out window, its video playing in place (#627)
  //   voice: a voice stage of four tiles, `speakers` (1-4, default 2) of them talking with the `ring` style, their levels
  //   faked at the core's ~14 Hz (#806: what an endless ring costs on WebKitGTK)
  //   call: a voice stage in a call (its controls bar) beside the voice chat panel (its header), the stage `stage` px wide
  //   (default 500) and the chat `chat` px (default 360): their buttons' click areas must match where they're painted
  //   at every width, and no bar may spill out of its column (Go Live on two lines, the leave button clipped). With
  //   `probe` (here or on `shell`) the page checks every bar button and writes the result to #hit-report and the
  //   title (hit:pass | hit:fail); visual/hit-targets.py runs it in WebKitGTK with real pointer events
  //   shell: the whole app's Shell over the fixtures (open Main, then Lounge, to get the call)
  //   invite: a server invite card in a chat, `pack` = sealed (yours to open) | open (#806: its endless shine)
  import { tick } from 'svelte'
  import ProfileEditor from '../src/components/profileEditor/ProfileEditor.svelte'
  import ShowUp from '../src/components/profileEditor/ShowUp.svelte'
  import FullProfile from '../src/components/FullProfile.svelte'
  import Leaderboard from '../src/components/Leaderboard.svelte'
  import ChannelList from '../src/components/ChannelList.svelte'
  import ConversationList from '../src/components/ConversationList.svelte'
  import TextChannel from '../src/components/TextChannel.svelte'
  import UserTile from '../src/components/UserTile.svelte'
  import Settings, { type Section } from '../src/components/Settings.svelte'
  import ServerSettings from '../src/components/ServerSettings.svelte'
  import ParticipantMenu from '../src/components/ParticipantMenu.svelte'
  import MemberMenu from '../src/components/MemberMenu.svelte'
  import MessageMenu from '../src/components/MessageMenu.svelte'
  import LineMenu from '../src/components/LineMenu.svelte'
  import ConversationMenu from '../src/components/ConversationMenu.svelte'
  import PeoplePopover from '../src/components/PeoplePopover.svelte'
  import { twemojiUrl } from '../src/lib/emoji'
  import BuildsPanel from '../src/components/BuildsPanel.svelte'
  import BuildPopout from '../src/BuildPopout.svelte'
  import VolumeMixer from '../src/components/VolumeMixer.svelte'
  import ServerInviteCard from '../src/components/ServerInviteCard.svelte'
  import { voice } from '../src/lib/voice.svelte'
  import VoicePanel from '../src/components/VoicePanel.svelte'
  import Shell from '../src/routes/Shell.svelte'
  import GalleryC from './GalleryC.svelte'
  import GalleryD from './GalleryD.svelte'
  import { apply as applyLevels } from '../src/lib/ringLevels.svelte'
  import { profileEditor, ProfileEditorState, type EditorSection } from '../src/lib/profileEditor.svelte'
  import { app } from '../src/lib/store.svelte'
  import { emptyState } from '../src/lib/state'
  import { setTheme } from '../src/lib/theme.svelte'
  import { THEMES, type ThemeKey } from '../src/lib/themes'
  import { NAME_FONTS } from '../src/lib/nameFonts'
  import { NAME_EFFECTS } from '../src/lib/nameEffects'
  import { RING_STYLES } from '../src/lib/speakingRing'
  import { me, people, profile, servers, twin } from './fixtures'
  import GalleryA from './GalleryA.svelte'
  import GalleryB from './GalleryB.svelte'

  const q = new URLSearchParams(location.search)
  const view = q.get('view') ?? 'looks'
  const shot = q.has('shot')
  // `webkit`: clip as WebKitGTK does, which has no overflow-clip-margin (a name gets only the room inside its box)
  if (q.has('webkit')) {
    const css = document.createElement('style')
    css.textContent = '*, *::before, *::after { overflow-clip-margin: 0px !important; }'
    document.head.append(css)
  }
  const themeKey = (q.get('theme') ?? 'dark') as ThemeKey
  setTheme(themeKey)

  // everyone is a member of both servers, so the leaderboard and the archive find their names
  const members = Object.values(people).map((p) => ({ user: p.user, nickname: null }))
  app.state = { ...emptyState(), me, servers, people, members: { S1: members, S2: members }, profiles: { [me.id]: profile } } as never
  if (view === 'rows' || view === 'menu' || view === 'call' || view === 'shell') {
    const ch = (id: string, kind: string, name: string | null, position: number) => ({ id, server_id: kind === 'dm' ? null : 'S1', kind, name, position })
    app.state = {
      ...app.state,
      channels: { T1: ch('T1', 'text', 'general', 0), V1: ch('V1', 'voice', 'Lounge', 1), D1: { ...ch('D1', 'dm', null, 0), server_id: null } },
      voice: { V1: [twin, ...Object.values(people).map((p) => p.user).filter((u) => u.id !== twin.id).slice(0, 3)].map((u) => ({ user_id: u.id, flags: { muted: false, deafened: false } })) },
      dmMembers: { D1: [me.id, twin.id] },
    } as never
  }

  if (view === 'call' || view === 'shell') {
    voice.channelId = 'V1'
    voice.connection = 'connected'
    voice.stage = { stage: 'connected', attempt: null } as never
  }
  const stageW = Number(q.get('stage')) || 500
  // `probe`: each bar button must be what's under its own centre (elementFromPoint, the hit test the pointer uses)
  // and lie wholly inside every box that clips it; Go Live's words stay on one line
  let hitReport = $state('')
  function probeBars(): string[] {
    const fails: string[] = []
    const lines: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('.controls > button, .head button')) {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const name = el.getAttribute('aria-label') || el.textContent?.trim() || '?'
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button')
      let clipped = ''
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a)
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
        const c = a.getBoundingClientRect()
        if (r.left < c.left - 0.5 || r.right > c.right + 0.5) clipped = `clipped by ${a.tagName.toLowerCase()}.${[...a.classList][0] ?? ''}`
      }
      const label = el.querySelector('.golive-label')
      const wrapped = label && label.getClientRects().length > 1 ? 'wraps' : ''
      const bad = [hit === el ? '' : `hit ${hit?.getAttribute('aria-label') || hit?.textContent?.trim() || 'nothing'}`, clipped, wrapped].filter(Boolean)
      const line = `${name}: x ${Math.round(r.left)}..${Math.round(r.right)} ${bad.length ? 'FAIL ' + bad.join(', ') : 'ok'}`
      lines.push(line)
      if (bad.length) fails.push(line)
    }
    document.title = fails.length ? 'hit:fail' : 'hit:pass'
    return lines
  }
  if (q.has('probe')) setTimeout(() => (hitReport = probeBars().join('\n')), Number(q.get('probe')) || 1500)
  ;(window as never as { probeBars: typeof probeBars }).probeBars = probeBars
  const chatW = Number(q.get('chat')) || 360

  // `voice`: four people on a stage, the first `speakers` talking, every one with the query's ring style
  const VOICE_IDS = ['U2', 'U3', 'U4', 'U5']
  const speakers = VOICE_IDS.slice(0, Math.min(4, Math.max(1, Number(q.get('speakers')) || 2)))
  if (view === 'voice') {
    const ring = q.get('ring') ?? 'classic'
    const ringed = Object.fromEntries(Object.entries(people).map(([id, p]) => [id, { ...p, user: { ...p.user, ring_style: ring, ring_color: 'green' } }]))
    app.state = { ...app.state, people: ringed } as never
    voice.speaking = new Set(speakers)
    // the core's speaking_levels, ~14 Hz: a reactive ring (Liquid, Wave of dots, Bars) moves with them
    setInterval(() => applyLevels(Object.fromEntries(speakers.map((id) => [id, Math.round(Math.random() * 20) / 20]))), 70)
  }

  // Server settings and the menus: you own the first server (every owner's section shows) and sit in its Lounge
  const owned = { ...servers[0], owner_id: me.id }
  if (view === 'server') app.state = { ...app.state, servers: [owned, servers[1]] } as never
  const settingsSection = (q.get('section') ?? 'voice') as Section
  // Server settings keeps its section to itself: its nav button is clicked
  $effect(() => {
    if (view !== 'server' || !q.get('section')) return
    void tick().then(() => [...document.querySelectorAll<HTMLElement>('nav button')].find((b) => b.textContent?.trim() === q.get('section'))?.click())
  })
  const menu = q.get('menu') ?? 'participant'
  const transformed = q.has('transformed')
  const opener = document.body
  const noop = () => {}

  const EDITOR: Record<string, EditorSection> = { looks: 'looks', badges: 'badges', stats: 'stats', typing: 'typing', namestyle: 'looks', ring: 'looks' }
  const section = EDITOR[view]
  if (section) {
    profileEditor.section = section
    profileEditor.open = true
  }
  const st = new ProfileEditorState(profile)
  // the plain pages scroll as a page (the app's html and body never do), so a full-page screenshot takes them whole
  if (view === 'showup' || view === 'matrix') document.documentElement.classList.add('page')

  // the worst cases for "matrix": tall and wide fonts, each with every effect
  const MATRIX_FONTS = ['pacifico', 'kaushan-script', 'caveat', 'cormorant-garamond', 'press-start-2p', 'bungee', 'orbitron']
  const matrix = view === 'matrix'
    ? MATRIX_FONTS.flatMap((font) => [null, ...NAME_EFFECTS.map((e) => e.key)].map((effect) => {
        const s = new ProfileEditorState(profile)
        s.draft.font = font
        s.draft.effect = effect
        return { font, effect, s }
      }))
    : []

  // the popovers open from their Looks tile
  $effect(() => {
    const label = view === 'namestyle' ? 'Name style' : view === 'ring' ? 'Ring style' : null
    if (!label) return
    void tick().then(() => setTimeout(() => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click(), 50))
  })

  // `open=<ms>`: the full profile opens that long after the page loads, so opening it can be measured on its own
  // (the Linux stutter: its name effect playing on)
  let fullOpen = $state(!q.has('open'))
  if (!fullOpen) setTimeout(() => (fullOpen = true), Number(q.get('open')) || 0)

  function go(k: string, v: string) {
    const next = new URLSearchParams(location.search)
    next.set(k, v)
    location.search = next.toString()
  }
  const sel = (k: string, d: string) => q.get(k) ?? d
</script>

{#if section}
  <ProfileEditor state={st} />
{:else if view === 'showup'}
  <div class="pad"><div class="col"><ShowUp state={st} /></div></div>
{:else if view === 'matrix'}
  <div class="pad matrix">
    {#each matrix as m (`${m.font}-${m.effect}`)}
      <figure><figcaption>{m.font} · {m.effect ?? 'none'}</figcaption><ShowUp state={m.s} /></figure>
    {/each}
  </div>
{:else if view === 'leaderboard'}
  <!-- the panel sits at the right of a quotes channel, under its header -->
  <div class="quotes"><Leaderboard serverId="S1" onOpen={() => {}} onClose={() => {}} /></div>
{:else if view === 'rows'}
  <div class="rows">
    <aside class="side"><ChannelList serverId="S1" activeChannelId="T1" voiceChannelId={null} speaking={new Set()} onSelect={() => {}} onJoinVoice={() => {}} onMessage={() => {}} onVoiceSettings={() => {}} /></aside>
    <aside class="side"><ConversationList activeId="D1" onOpen={() => {}} onNew={() => {}} onLeft={() => {}} /></aside>
    <section class="stage">
      {#each [120, 64] as h (h)}<div class="tile" style:height="{h}px"><UserTile entry={{ userId: twin.id, name: twin.display_name ?? '', muted: false, deafened: false, pending: false }} serverId="S1" height={h} onMenu={() => {}} /></div>{/each}
    </section>
    <section class="dm"><TextChannel channelId="D1" serverId={null} /></section>
  </div>
{:else if view === 'settings'}
  <Settings section={settingsSection} onClose={noop} onLogout={noop} />
{:else if view === 'server'}
  <ServerSettings server={owned as never} onClose={noop} />
{:else if view === 'mixer'}
  <div class="pad"><VolumeMixer /></div>
{:else if view === 'menu'}
  {#if transformed}<span class="cursor" aria-hidden="true"></span>{/if}
  <div class="menu-box" class:transformed>
  {#if menu === 'participant'}
    <ParticipantMenu channelId="V1" serverId="S1" userId="U2" x={24} y={24} {opener} onClose={noop} onMessage={noop} onVoiceSettings={noop} />
  {:else if menu === 'member'}
    <MemberMenu serverId="S1" userId="U2" x={24} y={24} {opener} onClose={noop} onMessage={noop} onViewProfile={noop} />
  {:else if menu === 'message'}
    <MessageMenu pinned={false} x={24} y={24} {opener} onPin={noop} onRemind={noop} onSave={noop} onForward={noop} onEditHistory={noop} onEditPoll={noop} onEndPoll={noop} onShowPreviews={noop} onQuote={noop} quotesChannels={[{ id: 'Q1' }] as never} onClose={noop} />
  {:else if menu === 'comment'}
    <MessageMenu pinned={false} x={24} y={24} {opener} onRemind={noop} onEditHistory={noop} onForward={noop} onDeleteComment={noop} onClose={noop} />
  {:else if menu === 'line'}
    <!-- a quote line's menu with every entry: a picture by someone else, with a name to link -->
    <LineMenu x={24} y={24} {opener} award="give" link="link" pin="pin" onAward={noop} onCopy={noop} onSave={noop} onRemind={noop} onLink={noop} onUnlink={noop} onClose={noop} />
  {:else if menu === 'people'}
    <PeoplePopover label="Reacted with 👍" icon={{ text: 'Reacted with', src: twemojiUrl('👍') }} people={Object.keys(people)} note="and 3 others" serverId="S1" x={24} y={24} {opener} onClose={noop} />
  {:else if menu === 'conversation'}
    <ConversationMenu channel={{ id: 'D1', server_id: null, kind: 'dm', name: null, position: 0 } as never} muted={false} show="all" at={{ x: 24, y: 24 }} onClose={noop} onLeft={noop} />
  {/if}
  </div>
{:else if view === 'builds'}
  <div class="builds"><BuildsPanel channelId="B1" serverId="S1" facets={{ total: 12, games: [] }} game={undefined} onGame={noop} archived={false} onArchived={noop} sort={(q.get('sort') ?? 'comments') as never} /></div>
{:else if view === 'popout'}
  <div class="popout"><BuildPopout /></div>
{:else if view === 'voice'}
  <div class="voice">
    {#each VOICE_IDS as id (id)}<div class="slot"><UserTile entry={{ userId: id, name: people[id].user.display_name ?? '', muted: false, deafened: false, pending: false }} serverId="S1" height={380} onMenu={noop} /></div>{/each}
  </div>
{:else if view === 'shell'}
  <Shell user={me as never} onLogout={noop} />
{:else if view === 'call'}
  <!-- the Shell's columns: the stage (main.panel.content) and the right panel's voice chat -->
  <div class="call">
    <main class="call-stage" style:width="{stageW}px"><VoicePanel channelId="V1" serverId="S1" onMessage={noop} onVoiceSettings={noop} /></main>
    <aside class="call-chat" style:width="{chatW}px"><TextChannel channelId="V1" serverId="S1" panel={{ onClose: noop, shown: true }} /></aside>
  </div>
{:else if view === 'gallery-c'}
  <GalleryC />
{:else if view === 'gallery-d'}
  <GalleryD />
{:else if view === 'gallery-b'}
  <GalleryB />
{:else if view === 'invite'}
  <div class="pad"><ServerInviteCard code={q.get('pack') === 'open' ? 'OPEN' : 'SEALED'} /></div>
{:else if view === 'gallery-a'}<GalleryA />
{:else if (view === 'full' || view === 'full-server') && fullOpen}
  <FullProfile userId={me.id} serverId={view === 'full-server' ? 'S1' : null} onClose={() => {}} />
{/if}

{#if hitReport}<pre id="hit-report">{hitReport}</pre>{/if}

{#if !shot}
  <div class="bar">
    <select aria-label="View" value={view} onchange={(e) => go('view', e.currentTarget.value)}>
      {#each ['looks', 'badges', 'stats', 'typing', 'namestyle', 'ring', 'showup', 'matrix', 'full', 'full-server', 'leaderboard', 'rows', 'settings', 'server', 'menu', 'builds', 'popout', 'mixer', 'voice', 'call', 'shell', 'invite'] as v (v)}<option>{v}</option>{/each}
    </select>
    <select aria-label="Theme" value={themeKey} onchange={(e) => go('theme', e.currentTarget.value)}>
      {#each THEMES as t (t.key)}<option value={t.key}>{t.label}</option>{/each}
    </select>
    <select aria-label="Font" value={sel('font', 'none')} onchange={(e) => go('font', e.currentTarget.value)}>
      <option value="none">default font</option>
      {#each NAME_FONTS as f (f.key)}<option value={f.key}>{f.key}</option>{/each}
    </select>
    <select aria-label="Effect" value={sel('effect', 'none')} onchange={(e) => go('effect', e.currentTarget.value)}>
      <option value="none">no effect</option>
      {#each NAME_EFFECTS as e (e.key)}<option value={e.key}>{e.key}</option>{/each}
    </select>
    <select aria-label="Colours" value={sel('colors', 'gradient')} onchange={(e) => go('colors', e.currentTarget.value)}>
      {#each ['none', 'solid', 'gradient'] as c (c)}<option>{c}</option>{/each}
    </select>
    <select aria-label="Name" value={sel('name', 'long')} onchange={(e) => go('name', e.currentTarget.value)}>
      {#each ['short', 'long', 'swash'] as n (n)}<option>{n}</option>{/each}
    </select>
    <label><input type="checkbox" checked={q.has('webkit')} onchange={(e) => { const n = new URLSearchParams(location.search); if (e.currentTarget.checked) n.set('webkit', ''); else n.delete('webkit'); location.search = n.toString() }} /> WebKit clip</label>
    <select aria-label="Ring" value={sel('ring', 'classic')} onchange={(e) => go('ring', e.currentTarget.value)}>
      {#each RING_STYLES as r (r.key)}<option value={r.key}>{r.label}</option>{/each}
    </select>
  </div>
{/if}

<style>
  :global(body) { background: var(--bg-0); }
  :global(html.page), :global(html.page body), :global(html.page #app) { height: auto; overflow: visible; }
  .pad { padding: 24px; }
  .quotes { position: relative; height: 100vh; max-width: 760px; margin-left: auto; background: var(--bg-2); }
  .rows { display: grid; grid-template-columns: 240px 240px 260px 1fr; gap: 12px; height: 100vh; padding: 12px; box-sizing: border-box; }
  .side { min-width: 0; overflow: auto; background: var(--bg-1); }
  .stage { display: flex; flex-direction: column; gap: 12px; }
  .stage .tile { position: relative; background: var(--bg-2); border-radius: var(--radius-lg); }
  .dm { min-width: 0; display: flex; flex-direction: column; background: var(--bg-2); }
  .voice { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 12px; max-width: 1100px; }
  .voice .slot { position: relative; height: 380px; }
  .call { display: flex; gap: 8px; height: 100vh; padding: 0 8px 8px; box-sizing: border-box; }
  .call-stage { position: relative; flex-shrink: 0; min-width: 0; display: flex; flex-direction: column; border-radius: var(--radius); overflow: hidden; background: var(--bg-2); }
  .call-chat { flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; border-radius: var(--radius); overflow: hidden; background: var(--bg-1); }
  #hit-report { position: fixed; right: 8px; top: 8px; z-index: 1000; margin: 0; padding: 6px; background: var(--bg-3); font-size: 11px; pointer-events: none; }
  .builds { display: flex; height: 100vh; justify-content: flex-end; }
  .popout { width: min(420px, 100vw); height: 640px; overflow: hidden; }
  .popout :global(.build-popout) { height: 640px; }
  .col { width: 420px; padding: 16px; background: var(--bg-1); }
  .matrix { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 16px; }
  figure { margin: 0; padding: 12px; border-radius: var(--radius-md); background: var(--bg-1); }
  figcaption { margin-bottom: 8px; font-size: 11px; color: var(--text-3); }
  .bar { position: fixed; left: 8px; bottom: 8px; z-index: 1000; display: flex; flex-wrap: wrap; gap: 4px; max-width: calc(100vw - 16px); padding: 6px; border-radius: 8px; background: var(--bg-3); box-shadow: var(--shadow-2); font-size: 12px; }
  select { font-size: 12px; }
  .menu-box.transformed { position: absolute; left: 0; top: 0; width: 300px; height: 200px; transform: translate(240px, 160px); outline: 1px dashed var(--text-3); }
  .cursor { position: fixed; left: 16px; top: 16px; width: 16px; height: 16px; background: linear-gradient(var(--danger, red), var(--danger, red)) center / 2px 100% no-repeat, linear-gradient(var(--danger, red), var(--danger, red)) center / 100% 2px no-repeat; pointer-events: none; z-index: 1001; }
</style>

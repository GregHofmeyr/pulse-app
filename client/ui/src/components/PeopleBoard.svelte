<script lang="ts">
  // "Your people" (#45): everyone else, online first, each card with Message, then Join (their server voice room) or
  // Call. The one place person actions are buttons on a card (elsewhere they're in the right-click menu). Join game
  // (#397): their public Steam lobby or game server, in the accent (a live action), on its own row so it never reads
  // as the voice Join.
  import Icon from './Icon.svelte'
  import Avatar from './Avatar.svelte'
  import Name from './Name.svelte'
  import { app, clock, openDm } from '../lib/store.svelte'
  import { isOn, presenceOf, presenceRank } from '../lib/presence'
  import { relativeTime } from '../lib/conversations'
  import { errorText } from '../lib/tauri'
  import { displayName } from '../lib/selectors'
  import { callUser } from '../lib/calls.svelte'
  import { isMenuKey, rowMenuAt } from '../lib/participantMenu'
  import MemberMenu from './MemberMenu.svelte'
  import { joinOf } from '../lib/steamJoin'
  import CustomStatusLine from './CustomStatusLine.svelte'
  import { customStatusOf } from '../lib/customStatus'
  import { api } from '../lib/tauri'
  import { rise } from '../lib/motion'
  import { glideOn } from '../lib/motionOn.svelte'

  let { onOpen, onJoinVoice }: {
    onOpen: (channelId: string) => void
    onJoinVoice: (channelId: string, serverId: string) => void
  } = $props()

  let error = $state('')
  // the card under the pointer: its avatar animates
  let hovered = $state<string | null>(null)

  // by the name you see them by (#47); on (online or DND) first, then idle (#53), then the most recently seen (#45:
  // presenceOf)
  const people = $derived(
    Object.values(app.state.people)
      .filter((p) => p.user.id !== app.state.me?.id)
      .map((p) => ({ ...p, name: displayName(app.state, null, p.user.id), presence: presenceOf(app.state, p.user.id, clock.nowIso) }))
      .sort((a, b) => presenceRank(b.presence) - presenceRank(a.presence)
        || (b.presence.lastSeen ?? '').localeCompare(a.presence.lastSeen ?? '')
        || a.name.localeCompare(b.name)),
  )
  const online = $derived(people.filter((p) => isOn(p.presence)))
  const offline = $derived(people.filter((p) => !isOn(p.presence)))
  // someone coming online or going offline glides to their new place rather than jumping (#854); cards out of sight
  // just land
  let boardEl: HTMLElement | undefined = $state()
  const order = $derived(`${online.map((p) => p.user.id).join(' ')}|${offline.map((p) => p.user.id).join(' ')}`)
  glideOn(() => boardEl, () => order, '.card', 'data-person')

  /** A server voice room this person is in (DM/group calls never show here). */
  function voiceOf(userId: string): { channelId: string; serverId: string; label: string } | null {
    for (const [channelId, members] of Object.entries(app.state.voice)) {
      const ch = app.state.channels[channelId]
      if (!ch?.server_id || !members.some((m) => m.user_id === userId)) continue
      const server = app.state.servers.find((s) => s.id === ch.server_id)
      return { channelId, serverId: ch.server_id, label: `in ${server?.name ?? 'a server'} · ${ch.name ?? 'voice'}` }
    }
    return null
  }

  /** Unread in your 1:1 DM with this person. */
  function dmUnread(userId: string): number {
    for (const [id, members] of Object.entries(app.state.dmMembers)) {
      if (app.state.channels[id]?.kind === 'dm' && members.includes(userId)) return app.state.reads[id]?.unread ?? 0
    }
    return 0
  }

  /** Call them (#50): your DM with them opens and its call starts, ringing them. */
  async function call(userId: string) {
    error = ''
    try {
      await callUser(userId)
    } catch (e) {
      error = errorText(e)
    }
  }

  // A card's person menu (#135): MemberMenu outside servers. Right-click, or ContextMenu / Shift+F10 on its name or avatar.
  let menu = $state<{ userId: string; x: number; y: number; opener: HTMLElement } | null>(null)
  function openMenu(userId: string, e: MouseEvent | KeyboardEvent, card: HTMLElement) {
    e.preventDefault()
    menu = { userId, ...rowMenuAt(e, card) }
  }

  /** Join game (#397): Steam opens on their lobby or game server (the core builds the steam:// URL from checked parts). */
  let joining = $state<string | null>(null)
  async function joinGame(userId: string) {
    const join = joinOf(app.state, userId)
    if (!join || joining) return
    error = ''
    joining = userId
    try {
      await api.joinSteamGame(join)
    } catch (e) {
      error = errorText(e)
    } finally {
      joining = null
    }
  }

  async function message(userId: string) {
    error = ''
    try {
      onOpen(await openDm(userId))
    } catch (e) {
      error = errorText(e)
    }
  }
</script>

<div class="board" bind:this={boardEl}>
  <div class="head">Your people</div>
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
  {#each [{ label: 'ONLINE', list: online }, { label: 'OFFLINE', list: offline }] as section (section.label)}
    {#if section.list.length}
      <div class="lbl">{section.label} — {section.list.length}</div>
      <div class="grid">
        {#each section.list as p (p.user.id)}
          {@const voice = voiceOf(p.user.id)}
          {@const unread = dmUnread(p.user.id)}
          {@const game = joinOf(app.state, p.user.id)}
          {@const custom = customStatusOf(app.state, p.user.id, clock.nowIso)}
          <div class="card" data-person={p.user.id} class:unread={unread > 0} class:away={!isOn(p.presence)} role="presentation"
            onpointerenter={() => (hovered = p.user.id)} onpointerleave={() => { if (hovered === p.user.id) hovered = null }}
            oncontextmenu={(e) => openMenu(p.user.id, e, e.currentTarget)} onkeydown={(e) => { if (isMenuKey(e)) openMenu(p.user.id, e, e.currentTarget) }}>
            <div class="who">
              <Avatar id={p.user.id} name={p.name} size={36} presence={p.presence} interactive serverId={null} hovered={() => hovered === p.user.id} />
              <div class="text">
                <strong><Name userId={p.user.id} serverId={null} text={p.name} /></strong>
                <span class="status">
                  {#if voice}<Icon name="speaker" size={12} /> {voice.label}
                  {:else if unread > 0}{unread} new message{unread === 1 ? '' : 's'}
                  {:else if isOn(p.presence)}{p.presence.label.toLowerCase()}
                  {:else if p.presence.lastSeen}last seen {relativeTime(p.presence.lastSeen, Date.parse(clock.nowIso))}
                  {:else}offline{/if}
                </span>
                <!-- their custom status (#152), on its own line: the server sends it only while they look online -->
                {#if custom}<CustomStatusLine status={custom} />{/if}
              </div>
            </div>
            <div class="acts">
              <button class="btn btn-quiet" onclick={() => message(p.user.id)}><Icon name="message" size={14} /> Message</button>
              {#if voice}
                <button class="btn btn-quiet" onclick={() => onJoinVoice(voice.channelId, voice.serverId)}><Icon name="speaker" size={14} /> Join</button>
              {:else}
                <button class="btn btn-quiet" onclick={() => call(p.user.id)}><Icon name="phone" size={14} /> Call</button>
              {/if}
              {#if game}
                <button class="btn btn-primary join-game" disabled={joining === p.user.id} data-tip={game.kind === 'lobby' ? 'Join their Steam lobby' : 'Join their game server'}
                  onclick={() => void joinGame(p.user.id)}><Icon name="play" size={14} /> Join game</button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  {:else}
    <p class="empty">Nobody else is here yet. Invite your friends!</p>
  {/each}
</div>
{#if menu}
  {#key menu}<MemberMenu serverId={null} userId={menu.userId} x={menu.x} y={menu.y} opener={menu.opener} onMessage={message} onClose={() => (menu = null)} />{/key}
{/if}

<style>
  .board { flex: 1; min-height: 0; overflow-y: auto; padding: 0 18px 18px; }
  .head { height: 52px; display: flex; align-items: center; font-size: 15px; font-weight: 600; border-bottom: 1px solid var(--bg-3); margin: 0 -18px 4px; padding: 0 18px; }
  .lbl { padding: 14px 2px 8px; font-size: 11px; font-weight: 600; letter-spacing: .06em; color: var(--text-3); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .card { background: var(--bg-2); border-radius: var(--radius-lg); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  /* unread as the channel and DM lists show it (bright, bold text), not an accent ring that reads as keyboard focus */
  .card.unread .status { color: var(--text); font-weight: 600; }
  .card.away { opacity: .6; }
  .who { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .text { display: flex; flex-direction: column; min-width: 0; }
  .text strong { font-size: 14px; }
  .status { font-size: 12px; color: var(--text-3); display: flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acts { display: flex; flex-wrap: wrap; gap: 6px; }
  .acts .btn { flex: 1; gap: 5px; }
  .acts .join-game { flex-basis: 100%; }
  .empty { padding: 24px 2px; color: var(--text-3); }
</style>

<script lang="ts">
  // Server settings → Members (#418): everyone in the server, with their avatar, name and when they joined, oldest
  // first (as the server lists them), the owner marked. Nothing to click on a row but the avatar's card: a person's
  // actions are on their right-click menu (ContextMenu / Shift+F10 on the avatar from the keyboard), the same menu as
  // the member list's, so the owner finds Remove from server, Ban and Make owner there. (Who is kept out is under Bans:
  // servers are invite-only, #80.)
  import Avatar from './Avatar.svelte'
  import InfoTip from './InfoTip.svelte'
  import Name from './Name.svelte'
  import PersonMenu from './PersonMenu.svelte'
  import { app } from '../lib/store.svelte'
  import { displayName } from '../lib/selectors'
  import { formatMemberSince } from '../lib/profileFormat'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import type { Server } from '../lib/protocol/Server'

  let { server }: { server: Server } = $props()

  const members = $derived(
    (app.state.members[server.id] ?? []).map((m) => ({
      id: m.user.id,
      name: displayName(app.state, server.id, m.user.id),
      joined: m.joined_at ? formatMemberSince(m.joined_at) : null,
    })),
  )
  let hovered = $state<string | null>(null)
  let menu = $state<PersonMenuAt | null>(null)
  function openMenu(userId: string, e: MouseEvent | KeyboardEvent, row: HTMLElement) {
    menu = personMenuAt(e, userId, server.id, row, { row: true }) ?? menu
  }

</script>

<section class="settings-pane">
  <header>
    <h2>Members<InfoTip label="About members" tip="Right-click someone for what you can do." /></h2>
    <span class="count" aria-label="Members">{members.length}</span>
  </header>
  <ul class="settings-list" aria-label="Members of {server.name}">
    {#each members as m (m.id)}
      <li><div class="row settings-list-item" role="presentation" data-user={m.id} onpointerenter={() => (hovered = m.id)} onpointerleave={() => { if (hovered === m.id) hovered = null }}
        oncontextmenu={(e) => openMenu(m.id, e, e.currentTarget)} onkeydown={(e) => openMenu(m.id, e, e.currentTarget)}>
        <Avatar id={m.id} name={m.name} size={32} interactive serverId={server.id} hovered={() => hovered === m.id} />
        <span class="who">
          <span class="nm name-room"><Name userId={m.id} serverId={server.id} text={m.name} />{#if m.id === app.state.me?.id}<small> (you)</small>{/if}</span>
          {#if m.joined}<small class="joined">Joined {m.joined}</small>{/if}
        </span>
        {#if m.id === server.owner_id}<span class="owner">Owner</span>{/if}
      </div></li>
    {/each}
  </ul>
</section>
<PersonMenu {menu} onClose={() => (menu = null)} />

<style>
  header { display: flex; align-items: baseline; gap: 12px; }
  h2 { margin: 0; font-size: 20px; font-weight: 600; }
  .count { color: var(--text-3); font-size: 13px; }
  /* the shared list item (app.css .settings-list-item); the avatar's ring is cut from its fill */
  .row { --ring: var(--bg-2); }
  .who { flex: 1; min-width: 0; display: flex; flex-direction: column; font-size: 14px; font-weight: 500; }
  .nm { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm small { color: var(--text-3); font-weight: 400; }
  .joined { color: var(--text-3); font-size: 12px; font-weight: 400; }
  .owner { flex-shrink: 0; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--bg-3); color: var(--text-2); font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
</style>

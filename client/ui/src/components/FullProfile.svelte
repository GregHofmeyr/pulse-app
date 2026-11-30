<script lang="ts">
  // The full profile (spec §3.2, plan reconciliation 15): a centred modal with the card on the left and
  // Board panels on the right. The profile comes from the cache; a ProfileUpdated restyles it live.
  import { untrack } from 'svelte'
  import ProfileCard from './ProfileCard.svelte'
  import TrophyCase from './TrophyCase.svelte'
  import Name from './Name.svelte'
  import Icon from './Icon.svelte'
  import { modal } from '../lib/actions'
  import { app, loadProfile, revalidateProfile } from '../lib/store.svelte'
  import { displayName, serverNick, userOf } from '../lib/selectors'
  import { DEFAULT_THEME, cardTheme, nameStop } from '../lib/cardTheme'
  import { cardLook } from '../lib/theme.svelte'
  import { twemojiUrl } from '../lib/emoji'
  import { animatedEmoji, stillSrc } from '../lib/animate.svelte'
  import { api, errorText } from '../lib/tauri'
  import { openFull } from '../lib/profileCard.svelte'
  import { messagePerson } from '../lib/messagePerson'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import PersonMenu from './PersonMenu.svelte'
  import type { NameChange } from '../lib/protocol/NameChange'
  import { statShown } from '../lib/cardStats'
  import { formatMemberSince, formatVoice } from '../lib/profileFormat'
  import type { CardProfile } from '../lib/protocol/CardProfile'

  let { userId, serverId, onClose }: { userId: string; serverId: string | null; onClose: () => void } = $props()

  const PLACEHOLDER: CardProfile = { banner_hash: null, banner_still: null, theme_top: DEFAULT_THEME.top, theme_bottom: DEFAULT_THEME.bottom, pronouns: null, bio: null }
  const cached = $derived(app.state.profiles[userId])
  const user = $derived(userOf(app.state, userId) ?? cached?.user ?? null)
  const card = $derived(cached?.card ?? PLACEHOLDER)
  const stats = $derived(cached?.stats ?? null)
  const showVoice = $derived(!!stats && statShown(stats.shown, 'voice'))
  const showSince = $derived(!!stats && statShown(stats.shown, 'member_since'))
  const hasStats = $derived(showVoice || showSince || !!stats?.top_reaction || (stats?.times_renamed ?? 0) > 0)
  // the card's own colours, its text light or dark from them (#156); the boards' names are made readable on the boards
  const look = $derived(cardTheme(card.theme_top, card.theme_bottom, cardLook()))
  const vars = $derived(Object.entries(look.vars).map(([k, v]) => `${k}: ${v}`).join('; '))
  const boardBg = $derived(nameStop(look.vars['--panel-top'], look.vars['--panel-bottom'], look.light))
  let failed = $state<string | null>(null)

  function load(id: string) {
    failed = null
    loadProfile(id).catch((e) => {
      if (userId === id) failed = errorText(e)
    })
  }
  const has = $derived(!!cached)
  // Fetch when nothing is cached (shared with any load already in flight); a cached profile shows at
  // once and is refreshed in the background if it is over 5 minutes old.
  $effect(() => {
    const id = userId
    if (has) return untrack(() => revalidateProfile(id))
    untrack(() => load(id))
  })

  // Opened outside a server: the newest renames everywhere, from the profile, newest first whatever
  // order the server sent.
  const archive = $derived([...(cached?.name_archive ?? [])].sort((a, b) => b.changed_at.localeCompare(a.changed_at)))
  // Opened in a server: that server's whole Name Archive (#48), paged, resets included.
  let serverArchive = $state<{ key: string; entries: NameChange[]; total: number; next: string | null } | null>(null)
  let archiveError = $state<string | null>(null)
  let archiveBusy = $state(false)
  // Only the newest load lands: a reload (a rename) supersedes a page still on its way, whose
  // cursor belongs to the list the reload replaced.
  let archiveSeq = 0
  async function loadArchive(sid: string, uid: string, cursor: string | null) {
    const key = `${sid}\t${uid}`
    const seq = ++archiveSeq
    archiveBusy = true
    archiveError = null
    try {
      const page = await api.nameArchive(sid, uid, cursor)
      if (seq !== archiveSeq) return
      const before = cursor && serverArchive?.key === key ? serverArchive.entries : []
      serverArchive = { key, entries: [...before, ...page.entries], total: page.total, next: page.next_cursor }
    } catch (e) {
      if (seq === archiveSeq) archiveError = errorText(e)
    } finally {
      if (seq === archiveSeq) archiveBusy = false
    }
  }
  // their nickname here: a rename while this is open (the gateway's MemberUpdated) reloads the archive
  const nickHere = $derived(serverId ? serverNick(app.state, serverId, userId) : null)
  $effect(() => {
    const [sid, uid] = [serverId, userId]
    void nickHere
    if (sid) untrack(() => loadArchive(sid, uid, null))
    else serverArchive = null
  })
  const serverName = (id: string) => app.state.servers.find((s) => s.id === id)?.name ?? 'a server'
  const customOf = (key: string) => app.state.customEmoji[key.slice(7)]

  // Who made a Name Archive change (#335): their name is a button that opens their full profile here (their card
  // can't open over this one), and right-click (or ContextMenu / Shift+F10 on it) opens their person menu, drawn
  // inside this dialog so it isn't inert. Message closes the profile and goes to your DM with them.
  let menu = $state<PersonMenuAt | null>(null)
  function byMenu(e: MouseEvent | KeyboardEvent, who: string, sid: string | null) {
    menu = personMenuAt(e, who, sid, e.currentTarget as HTMLElement) ?? menu
  }
  const viewHere = (sid: string | null) => (who: string) => openFull(who, sid)
  function messageFromHere(who: string) {
    onClose()
    messagePerson(who)
  }
</script>

{#snippet by(who: string, sid: string | null)}
  <span>by <button type="button" class="by" aria-label="{displayName(app.state, sid, who)}'s profile" onclick={() => openFull(who, sid)}
    oncontextmenu={(e) => byMenu(e, who, sid)} onkeydown={(e) => byMenu(e, who, sid)}><Name userId={who} serverId={sid} interactive={false} bg={boardBg} /></button></span>
{/snippet}

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={onClose}></div>
  <div class="modal pop-in" role="dialog" aria-modal="true" aria-label="Profile of {user ? displayName(app.state, serverId, user.id) : 'user'}" tabindex="-1" use:modal={onClose} style={vars}>
    <button class="close icon-btn round modal-close" aria-label="Close profile" onclick={onClose}><Icon name="x" size={16} /></button>
    <div class="left">
      {#if user}
        <ProfileCard {user} {card} badges={cached?.badges ?? []} showcase={cached?.showcase ?? []} {stats} {serverId} size="full" loading={!cached && !failed} {onClose} />
      {/if}
      {#if failed && !cached}<p class="err" role="alert">{failed} <button type="button" class="retry" onclick={() => load(userId)}>Retry</button></p>{/if}
    </div>
    <div class="right">
      {#if stats && hasStats}
        <section class="board">
          <h2>Stats</h2>
          <dl>
            {#if showVoice}<div><dt>Voice</dt><dd>{formatVoice(stats.voice_seconds)}</dd></div>{/if}
            {#if showSince}<div><dt>Member since</dt><dd>{formatMemberSince(stats.member_since)}</dd></div>{/if}
            {#if stats.top_reaction}
              {@const key = stats.top_reaction}
              {@const c = key.startsWith('custom:') ? customOf(key) : undefined}
              <div>
                <dt>Most-used reaction</dt>
                <dd class="react">
                  {#if !key.startsWith('custom:')}
                    <img src={twemojiUrl(key)} alt={key} draggable="false" />
                  {:else if c?.hash}
                    <img src={stillSrc(c)} alt={`:${c.name}:`} draggable="false" {@attach animatedEmoji(c)} />
                  {:else}
                    <span>:{c?.name ?? key}:</span>
                  {/if}
                </dd>
              </div>
            {/if}
            {#if stats.times_renamed > 0}<div><dt>Times renamed</dt><dd>{stats.times_renamed}</dd></div>{/if}
          </dl>
        </section>
      {/if}
      {#if serverId}
        {#if serverArchive && serverArchive.total > 0}
          <section class="board">
            <h2>Name Archive</h2>
            <p class="count">Renamed {serverArchive.total} {serverArchive.total === 1 ? 'time' : 'times'}</p>
            <ul class="archive">
              {#each serverArchive.entries as e, i (`${i}\t${e.changed_at}\t${e.changed_by}`)}
                <li>
                  {#if e.name}<strong class="name-clip">{e.name}</strong>{:else}<strong class="reset">Reset</strong>{/if}
                  {@render by(e.changed_by, serverId)}
                  <time datetime={e.changed_at}>{formatMemberSince(e.changed_at)}</time>
                </li>
              {/each}
            </ul>
            {#if serverArchive.next}<button type="button" class="retry more" disabled={archiveBusy} onclick={() => serverId && loadArchive(serverId, userId, serverArchive!.next)}>Load more</button>{/if}
          </section>
        {/if}
        {#if archiveError}<p class="err" role="alert">{archiveError}</p>{/if}
      {:else if archive.length > 0}
        <section class="board">
          <h2>Name Archive</h2>
          <ul class="archive">
            {#each archive as e, i (`${i}\t${e.changed_at}\t${e.name}\t${e.server_id}\t${e.changed_by}`)}
              <li>
                <strong class="name-clip">{e.name}</strong>
                <span>{serverName(e.server_id)}</span>
                {@render by(e.changed_by, e.server_id)}
                <time datetime={e.changed_at}>{formatMemberSince(e.changed_at)}</time>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      <section class="board">
        <h2>Trophy case</h2>
        <TrophyCase badges={cached?.badges ?? []} showcase={cached?.showcase ?? []} showcaseChosen={cached?.showcase_chosen ?? false} mine={userId === app.state.me?.id} />
      </section>
    </div>
    <!-- inside the dialog, so it isn't inert; its Esc goes no further than the menu -->
    <PersonMenu {menu} onMessage={messageFromHere} onViewProfile={viewHere(menu?.serverId ?? null)} onClose={() => (menu = null)} />
  </div>
</div>

<style>
  /* Above every other modal (it opens from names inside them, e.g. QOTY voting); the quick card
     sits above it (stacking.test.ts). */
  .overlay { position: fixed; inset: 0; z-index: 50; padding: 32px 16px; }
  /* the Board background: the theme's tinted surface (spec §3.2) */
  .modal { width: min(880px, calc(100vw - 32px)); height: min(600px, calc(100vh - 64px)); flex-direction: row; gap: 16px; padding: 16px; background: linear-gradient(var(--card-top), var(--card-bottom)); background: linear-gradient(in oklab, var(--card-top), var(--card-bottom)); overflow: hidden; }
  /* padding: room for the card's glow (a scrolling box clips shadows at its edge), given back by the margin */
  /* the card's width (ProfileCard: --card-w, app.css, #330) and its glow's room */
  .left { flex: 0 0 calc(var(--card-w) + 52px); overflow-y: auto; padding: 26px; margin: -26px; }
  /* A board scrolled half out of view (the trophy case, mostly) keeps its round corners (#131): the column's
     edge is cut with the boards' 12px radius, over the boards' area only (left of the 4px gap and the 10px
     scrollbar, whose room is kept even when nothing scrolls); the strip at the right stays whole for the bar.
     #000 here is only a mask's alpha. Only where the gutter can be kept: without it the boards reach past the cut. */
  .right { flex: 1; min-width: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; padding-right: 4px; }
  @supports (scrollbar-gutter: stable) and (mask: none) {
    .right {
      --gutter: 14px;
      scrollbar-gutter: stable;
      mask:
        linear-gradient(#000 0 0) right top / var(--gutter) 100% no-repeat,
        linear-gradient(#000 0 0) left 12px top 0 / calc(100% - var(--gutter) - 24px) 100% no-repeat,
        linear-gradient(#000 0 0) left 0 top 12px / calc(100% - var(--gutter)) calc(100% - 24px) no-repeat,
        radial-gradient(circle 12px at 12px 12px, #000 98%, transparent) left top / 24px 24px no-repeat,
        radial-gradient(circle 12px at 12px 12px, #000 98%, transparent) right var(--gutter) top / 24px 24px no-repeat,
        radial-gradient(circle 12px at 12px 12px, #000 98%, transparent) left bottom / 24px 24px no-repeat,
        radial-gradient(circle 12px at 12px 12px, #000 98%, transparent) right var(--gutter) bottom / 24px 24px no-repeat;
    }
  }
  /* on the card's colours: its own greys (#156) */
  .close { position: absolute; top: 12px; right: 12px; z-index: 1; background: var(--card-panel); color: var(--card-text-2); }
  .close:hover:not(:disabled) { background: var(--card-hover); color: var(--card-text); }
  /* the boards: the card's translucent panel over its gradient (#156) */
  .board { border-radius: var(--radius-lg); padding: 14px 16px; background: var(--card-panel); color: var(--card-text); }
  h2 { margin: 0 0 10px; font-size: 12px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--card-text-2); }
  dl { margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
  dt { font-size: 12px; color: var(--card-text-2); }
  dd { margin: 2px 0 0; font-size: 16px; font-weight: 600; }
  .react img { width: 22px; height: 22px; vertical-align: middle; }
  .archive { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
  .archive li { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
  .archive span, .archive time { color: var(--card-text-2); }
  .archive .by { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  .archive .by:hover { text-decoration: underline; }
  .archive .reset { font-style: italic; font-weight: 500; color: var(--card-text-2); }
  .count { margin: -4px 0 10px; font-size: 13px; color: var(--card-text-2); }
  .more { margin: 10px 0 0; }
  .err { margin: 6px 0 0; padding: 6px 10px; border-radius: var(--radius-sm); background: var(--bg-3); color: var(--text-2); font-size: 12px; }
  .retry { margin-left: 6px; padding: 2px 10px; border-radius: var(--radius-xs); border: 1px solid var(--bg-4); background: var(--bg-2); color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
  @media (max-width: 760px) {
    .modal { flex-direction: column; overflow-y: auto; }
    .left { flex: none; }
    .right { overflow: visible; mask: none; scrollbar-gutter: auto; }
  }
</style>

<script lang="ts">
  // The quick switcher (#309): one floating search bar, its results unfolding underneath on the same surface (no
  // dialog header). Jump to a server, channel, DM or group; `>` for quick actions. The rules are in lib/quickSwitch.ts
  // and lib/quickActions.ts; the shell opens it (Ctrl+K, `/` outside a text field, or the global keybind from anywhere
  // on the desktop, #319) and does the going. Messages (#320) are the one slow section (lib/quickMessages.ts): searched
  // once typing pauses, listed under the instant ones: where you are first, then everywhere else you can read (#331).
  // Builds (#619) are another slow section, first under the instant ones; `builds:` lists only them (lib/quickBuilds.ts),
  // and Space on a build picked with the arrows peeks at it (BuildPeek, at the switcher's foot).
  import { onDestroy, tick } from 'svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import Avatar from './Avatar.svelte'
  import BuildPeek from './BuildPeek.svelte'
  import GroupIcon from './GroupIcon.svelte'
  import PersonMenu from './PersonMenu.svelte'
  import { isMenuKey, menuPoint, type PersonMenuAt } from '../lib/participantMenu'
  import { messagePerson } from '../lib/messagePerson'
  import { openFull } from '../lib/profileCard.svelte'
  import { modal } from '../lib/actions'
  import { app } from '../lib/store.svelte'
  import { avatarColor, initial } from '../lib/avatar'
  import { allActions, type ActionContext } from '../lib/quickActions'
  import { buildResults, isBuildsOnly, placesFrom, type Place, type ResultSection, type Row } from '../lib/quickSwitch'
  import { messageQuery, messageSearcher, NO_MESSAGES, type MessageResults } from '../lib/quickMessages'
  import { lineWithHit, segments } from '../lib/highlight'
  import { hitShown } from '../lib/mentionStyles'
  import { channelLabel, displayName } from '../lib/selectors'
  import { conversationName } from '../lib/conversations'
  import { buildGameName } from '../lib/builds'
  import { BUILDS_SHOWN, buildsQuery, parseBuildsQuery, sortBuildHits } from '../lib/quickBuilds'
  import type { Message } from '../lib/protocol/Message'
  import type { InboxItem } from '../lib/protocol/InboxItem'
  import { isRecentOnly, recentHit, recentInbox, recentMessages, recentWords } from '../lib/quickRecent'
  import type { SearchHit } from '../lib/protocol/SearchHit'

  let { context, recents, here, messages = null, everywhere = null, builds = null, recent = null, onGo, onClose }: {
    /** What the quick actions can see and do, read when the list builds (so Mute turns to Unmute). */
    context: () => ActionContext
    /** Recently visited place keys, newest first. */
    recents: readonly string[]
    /** Where you are now (left out of the recents). */
    here: string | null
    /** Message search where you are (a server, or a DM or group), or null for none: `label` heads its section,
     *  `search` asks the search route for a query, `open` shows a hit where it lives. */
    messages?: { label: string; serverId: string | null; search: (query: string) => Promise<SearchHit[]>; open: (hit: SearchHit) => void } | null
    /** Message search everywhere else you can read (#331), or null: listed after `messages` as "Messages everywhere",
     *  each hit saying where it is. `search` already leaves out `messages`' scope. */
    everywhere?: { search: (query: string) => Promise<SearchHit[]>; open: (hit: SearchHit) => void } | null
    /** Build search across your servers (#619), or null: `search` asks the search route (text, a game's key), `open`
     *  shows a build's page. */
    builds?: { search: (q: string, game: string | null, tag?: string) => Promise<Message[]>; open: (m: Message) => void } | null
    /** `recent:` (#835), or null: `inbox` fetches your inbox's newest page (mentions and replies, read or not),
     *  `openItem` opens one of its items (and reads it, as the inbox does), `open` any other recent message. */
    recent?: { inbox: () => Promise<InboxItem[]>; openItem: (item: InboxItem) => void; open: (hit: SearchHit) => void } | null
    /** Go to `place`; `join` also joins a voice channel (its row's Join). */
    onGo: (place: Place, join: boolean) => void
    onClose: () => void
  } = $props()

  let raw = $state('')
  let active = $state(0)

  const places = $derived(placesFrom(app.state))
  const ctx = $derived(context())
  const actions = $derived(allActions(ctx))
  const instant = $derived(buildResults({ places, actions, raw, recents, here }))

  // ---- messages (#320): debounced, the newest query only, a few hits; never in the way of the instant ones ----
  let found = $state.raw<MessageResults>(NO_MESSAGES)
  const searcher = messageSearcher({ search: (q) => (messages ? messages.search(q) : Promise.resolve([])), onChange: (r) => (found = r) })
  $effect(() => searcher.set(messages ? messageQuery(raw) : null))
  onDestroy(() => searcher.dispose())
  // everywhere else (#331): its own searcher on the same pause, listed once the first section has settled (so that
  // one's rows never push these down under the pointer), less any hit the first section already shows
  let foundAll = $state.raw<MessageResults>(NO_MESSAGES)
  const searcherAll = messageSearcher({ search: (q) => (everywhere ? everywhere.search(q) : Promise.resolve([])), onChange: (r) => (foundAll = r) })
  $effect(() => searcherAll.set(everywhere ? messageQuery(raw) : null))
  onDestroy(() => searcherAll.dispose())
  // ---- builds (#619): the same debounce, the query as one key (its text and game) ----
  let foundBuilds = $state.raw<MessageResults<Message>>(NO_MESSAGES)
  const buildSearcher = messageSearcher<Message>({
    search: (key) => {
      const { q, game, tag } = JSON.parse(key) as { q: string; game: string | null; tag?: string }
      if (!builds) return Promise.resolve([])
      return (tag ? builds.search(q, game, tag) : builds.search(q, game)).then(sortBuildHits)
    },
    onChange: (r) => (foundBuilds = r),
    limit: BUILDS_SHOWN,
  })
  const games = $derived(Object.values(app.state.games).flat())
  const buildsAsk = $derived(builds ? buildsQuery(parseBuildsQuery(raw, games)) : null)
  $effect(() => buildSearcher.set(buildsAsk ? JSON.stringify(buildsAsk) : null))
  /** `builds:` with nothing to search yet: a hint, not "Nothing matches". */
  const bareBuilds = $derived(isBuildsOnly(raw) && !buildsAsk)
  onDestroy(() => buildSearcher.dispose())
  const buildRows = $derived<ResultSection[]>(
    foundBuilds.status === 'done' && foundBuilds.hits.length
      ? [{ id: 'builds', label: 'Builds', rows: foundBuilds.hits.map((m) => ({ type: 'build' as const, message: m, archived: !!m.build?.archived_at })) }]
      : [],
  )
  // the messages wait for the builds above them, so those never push them down under the pointer
  const buildsSettled = $derived(foundBuilds.status !== 'loading')

  const hereSettled = $derived(!messages || found.status === 'done' || found.status === 'error')
  const everywhereHits = $derived.by(() => {
    if (!everywhere || foundAll.status !== 'done' || !hereSettled) return []
    const shown = new Set(found.hits.map((h) => h.message.id))
    return foundAll.hits.filter((h) => !shown.has(h.message.id))
  })
  const messageRows = $derived<ResultSection[]>(!buildsSettled ? [] : [
    ...(messages && found.status === 'done' && found.hits.length ? [{ id: 'messages', label: messages.label, rows: found.hits.map((hit) => ({ type: 'message' as const, hit, everywhere: false })) }] : []),
    ...(everywhereHits.length ? [{ id: 'messages-everywhere', label: 'Messages everywhere', rows: everywhereHits.map((hit) => ({ type: 'message' as const, hit, everywhere: true })) }] : []),
  ])
  // ---- recent (#835): your inbox's newest page, fetched once the first time `recent:` is typed, then the newest
  // messages this client holds. Both wait for the inbox, so its section never pushes the others down under the pointer.
  const recentMode = $derived(isRecentOnly(raw))
  let inboxPage = $state.raw<{ status: 'idle' | 'loading' | 'done' | 'error'; items: InboxItem[] }>({ status: 'idle', items: [] })
  $effect(() => {
    if (!recentMode || inboxPage.status !== 'idle') return
    if (!recent) {
      inboxPage = { status: 'done', items: [] }
      return
    }
    inboxPage = { status: 'loading', items: [] }
    recent.inbox().then(
      (items) => (inboxPage = { status: 'done', items }),
      () => (inboxPage = { status: 'error', items: [] }),
    )
  })
  const recentSettled = $derived(inboxPage.status === 'done' || inboxPage.status === 'error')
  const recentRows = $derived.by<ResultSection[]>(() => {
    if (!recentMode || !recentSettled) return []
    const words = recentWords(raw)
    const items = recentInbox(app.state, inboxPage.items, words)
    const rest = recentMessages(app.state, words, new Set(items.map((i) => i.message.id)))
    return [
      { id: 'recent-inbox', label: 'Mentions & replies', rows: items.map((item) => ({ type: 'message' as const, hit: recentHit(item.message, words), everywhere: true, inbox: item })) },
      { id: 'recent-messages', label: 'Recent messages', rows: rest.map((m) => ({ type: 'message' as const, hit: recentHit(m, words), everywhere: true })) },
    ].filter((s) => s.rows.length > 0)
  })

  // shown under the instant results while messages are on their way (or failed), in the room their section will take
  // (everywhere's answer held for the first section counts as on its way: the first is then still loading)
  const messageNote = $derived(
    recentMode ? (inboxPage.status === 'loading' ? 'Loading recent messages…' : inboxPage.status === 'error' ? "Couldn't load your mentions and replies" : '')
    : found.status === 'loading' || foundAll.status === 'loading' ? 'Searching messages…'
      : foundBuilds.status === 'loading' ? 'Searching builds…'
        : found.status === 'error' || foundAll.status === 'error' ? "Couldn't search messages"
          : foundBuilds.status === 'error' ? "Couldn't search builds" : '')

  const sections = $derived([...instant, ...buildRows, ...messageRows, ...recentRows])
  // one list for the keys: each section's rows follow on from the one before
  const flat = $derived(sections.flatMap((s) => s.rows))
  const starts = $derived(sections.reduce<number[]>((acc, _s, i) => [...acc, i === 0 ? 0 : acc[i - 1] + sections[i - 1].rows.length], []))
  const typed = $derived(raw.trim().length > 0)
  const optId = (i: number) => `qs-opt-${i}`
  const count = $derived(flat.length === 0 ? (typed && !messageNote ? 'No results' : '') : `${flat.length} result${flat.length === 1 ? '' : 's'}`)

  // a new query starts at the top, typed (a space is then a character, not a peek)
  $effect(() => {
    void raw
    active = 0
    navigated = false
  })
  // ---- the peek (#619): Space on a build picked with the arrows; moving on closes it ----
  let navigated = $state(false)
  let peekId = $state<string | null>(null)
  const peeked = $derived.by(() => {
    const r = flat[active]
    return peekId && r?.type === 'build' && r.message.id === peekId ? r.message : null
  })
  $effect(() => {
    void active
    peekId = null
  })
  $effect(() => {
    if (active >= flat.length) active = Math.max(0, flat.length - 1)
  })

  async function move(by: number) {
    const n = flat.length
    if (!n) return
    navigated = true
    active = (active + by + n) % n
    await tick()
    document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' })
  }

  async function choose(i: number, join = false) {
    const row = flat[i]
    if (!row) return
    // held now: closing tears this component down, props and all
    const go = onGo
    const c = ctx
    const open = row.type === 'message' && row.everywhere ? everywhere?.open : messages?.open
    const openBuild = builds?.open
    const rec = recent
    const wasRecent = recentMode
    onClose()
    // after the switcher has gone and handed the focus back: what opens next (Settings, a channel) takes it from there
    await tick()
    if (row.type === 'place') go(row.place, join && row.place.kind === 'voice')
    else if (row.type === 'message' && row.inbox) rec?.openItem(row.inbox)
    else if (row.type === 'message' && wasRecent) rec?.open(row.hit)
    else if (row.type === 'message') open?.(row.hit)
    else if (row.type === 'build') openBuild?.(row.message)
    else row.action.run(c)
  }

  // ---- a person's menu (#335): a message row's author, a DM row's other person. Drawn inside the switcher (so it
  // isn't inert); the focus stays in the field (it's handed back there). Anything picked closes the switcher, as what it
  // opens (a dialog, a DM, a profile) can't sit under it; View profile opens their full profile once it's gone.
  let field = $state<HTMLInputElement>()
  let menu = $state<PersonMenuAt | null>(null)
  function personOf(r: Row | undefined): { userId: string; serverId: string | null } | null {
    if (r?.type === 'message' && r.hit.message.author_id) {
      const sid = r.everywhere ? (app.state.channels[r.hit.message.channel_id]?.server_id ?? null) : (messages?.serverId ?? null)
      return { userId: r.hit.message.author_id, serverId: sid }
    }
    if (r?.type === 'place' && r.place.kind === 'dm') {
      const other = otherIn(r.place.id)
      return other ? { userId: other, serverId: null } : null
    }
    return null
  }
  function openPersonMenu(e: MouseEvent | KeyboardEvent, i: number, row: HTMLElement | null): boolean {
    const who = personOf(flat[i])
    if (!who || !row || !field) return false
    e.preventDefault()
    e.stopPropagation()
    active = i
    menu = { ...who, ...menuPoint(e, row), opener: field }
    return true
  }
  async function viewProfile(userId: string) {
    const sid = menu?.serverId ?? null
    onClose()
    await tick()
    openFull(userId, sid)
  }

  function keys(e: KeyboardEvent) {
    if (isMenuKey(e)) {
      openPersonMenu(e, active, document.getElementById(optId(active)))
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') {
      e.preventDefault()
      // the list moves, not the focus: the dialog's own Tab wrap mustn't take it out of the field
      if (e.key === 'Tab') e.stopPropagation()
      void move(e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1)
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      void choose(active, e.shiftKey)
    } else if (e.key === ' ' && navigated && flat[active]?.type === 'build') {
      e.preventDefault()
      if (e.repeat) return
      const r = flat[active]
      peekId = peekId ? null : r.type === 'build' ? r.message.id : null
    } else if (e.key === 'Escape' && peekId) {
      // the peek closes, not the switcher (the dialog's Escape skips a handled one)
      e.preventDefault()
      peekId = null
    }
  }
  /** The peek's Open: the switcher closes first, as for Enter. */
  async function openPeeked(m: Message) {
    const openBuild = builds?.open
    onClose()
    await tick()
    openBuild?.(m)
  }
  const serverOf = (m: Message) => app.state.channels[m.channel_id]?.server_id ?? ''

  const KIND_ICON: Partial<Record<Place['kind'], IconName>> = { text: 'hash', voice: 'speaker', quotes: 'quote', clips: 'film' }
  const otherIn = (id: string) => (app.state.dmMembers[id] ?? []).find((u) => u !== app.state.me?.id) ?? null
  const anyVoice = $derived(flat.some((r) => r.type === 'place' && r.place.kind === 'voice'))
  const rowKey = (r: Row) => (r.type === 'place' ? r.place.key : r.type === 'message' ? `m:${r.hit.message.id}` : r.type === 'build' ? `b:${r.message.id}` : r.action.id)
  /** The name a hit's author goes by where it was said: that server's nickname (the first section's server; an
   *  everywhere hit's own), else their name. */
  function author(h: SearchHit, everywhere = false): string {
    if (!h.message.author_id) return 'Pulse'
    const server = everywhere ? (app.state.channels[h.message.channel_id]?.server_id ?? null) : (messages?.serverId ?? null)
    return displayName(app.state, server, h.message.author_id)
  }
  const authorOf = (r: Row) => (r.type === 'message' ? author(r.hit, r.everywhere) : '')
  /** Faint after the name: a place's server, an action's page, a message's author (and channel, in a server). An
   *  everywhere hit (#331) also says where it is: its server and channel, or its DM or group (named once, when that
   *  name is who wrote it, as in a DM's other person's own message). */
  function contextOf(r: Row): string | null {
    if (r.type === 'place') return r.place.context
    if (r.type === 'action') return r.action.context ?? null
    // a build: its game and server
    if (r.type === 'build') {
      const sid = serverOf(r.message)
      return [buildGameName(app.state, sid, r.message), app.state.servers.find((x) => x.id === sid)?.name].filter(Boolean).join(' · ') || null
    }
    const who = author(r.hit, r.everywhere)
    const ch = app.state.channels[r.hit.message.channel_id]
    if (!ch) return who
    if (!r.everywhere) return ch.server_id ? `${who} · ${channelLabel(ch)}` : who
    if (ch.server_id) {
      const server = app.state.servers.find((x) => x.id === ch.server_id)?.name
      return [who, server, channelLabel(ch)].filter(Boolean).join(' · ')
    }
    const where = conversationName(app.state, ch.id)
    return where === who ? who : `${who} · ${where}`
  }
</script>

{#snippet lead(r: Row)}
  {#if r.type === 'message'}
    <span class="lead">{#if r.hit.message.author_id}<Avatar id={r.hit.message.author_id} name={authorOf(r)} size={20} />{:else}<Icon name="hash" size={18} />{/if}</span>
  {:else if r.type === 'action'}
    <span class="lead"><Icon name={r.action.icon} size={18} /></span>
  {:else if r.type === 'build'}
    <span class="lead"><Icon name="hammer" size={18} /></span>
  {:else if r.place.kind === 'server'}
    <span class="lead chip" style:background={avatarColor(r.place.id)} aria-hidden="true">{initial(r.place.name)}</span>
  {:else if r.place.kind === 'dm'}
    {@const other = otherIn(r.place.id)}
    <!-- no one else in it: your notes (#308) -->
    <span class="lead">{#if other}<Avatar id={other} name={r.place.name} size={20} />{:else}<Icon name="pencil" size={18} />{/if}</span>
  {:else if r.place.kind === 'group'}
    {@const ch = app.state.channels[r.place.id]}
    <span class="lead">{#if ch?.icon_hash}<GroupIcon hash={ch.icon_hash} still={ch.icon_still} size={20} />{:else}<Icon name="users" size={18} />{/if}</span>
  {:else}
    <span class="lead"><Icon name={KIND_ICON[r.place.kind] ?? 'hash'} size={18} /></span>
  {/if}
{/snippet}

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={onClose}></div>
  <div class="launcher pop-in" role="dialog" aria-modal="true" aria-label="Quick switcher" tabindex="-1" use:modal={onClose}>
    <div class="bar">
      <Icon name="search" size={18} />
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:this={field} bind:value={raw} class="field" type="text" role="combobox" autofocus autocomplete="off" spellcheck="false"
        aria-label="Jump to" aria-autocomplete="list" aria-expanded={flat.length > 0} aria-controls={peeked ? 'qs-list qs-peek' : 'qs-list'}
        aria-activedescendant={flat.length ? optId(active) : undefined}
        placeholder="Jump to a server, channel or person" onkeydown={keys} />
    </div>
    <div class="results" id="qs-list" role="listbox" aria-label="Results" hidden={flat.length === 0 && !messageNote}>
      {#each sections as sec, si (sec.id)}
        <div class="sec" role="group" aria-labelledby="qs-sec-{sec.id}">
          <div class="head caption-label" id="qs-sec-{sec.id}">{sec.label}</div>
          {#each sec.rows as r, ri (rowKey(r))}
            {@const i = starts[si] + ri}
            <!-- an option of the listbox the field drives (aria-activedescendant): the keys stay in the field -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div class="menu-item row" class:hi={i === active} id={optId(i)} role="option" tabindex="-1" aria-selected={i === active}
              onmousedown={(e) => e.preventDefault()} onpointermove={() => { if (active !== i) active = i }} onclick={() => void choose(i)} oncontextmenu={(e) => openPersonMenu(e, i, e.currentTarget)}>
              {@render lead(r)}
              {#if r.type === 'message'}
                <!-- the line with the match, its matched words marked (text nodes only: never HTML) -->
                {@const whole = hitShown(app.state, r.hit)}
                {@const line = lineWithHit(whole.text, whole.highlights)}
                <span class="name">{#each segments(line.text, line.highlights) as seg, k (k)}{#if seg.hit}<mark>{seg.text}</mark>{:else}{seg.text}{/if}{/each}</span>
              {:else if r.type === 'build'}
                <span class="name" class:archived={r.archived}>{r.message.build?.title}</span>
                {#if r.archived}<span class="badge">ARCHIVED</span>{/if}
              {:else}
                <span class="name">{r.type === 'place' ? r.place.name : r.action.label}</span>
              {/if}
              {#if r.type === 'place' && r.place.kind === 'voice'}<span class="sr-only">, voice channel, Shift+Enter to join</span>{/if}
              <span class="end" class:cols={r.type === 'place'}>
                {#if contextOf(r)}<small class="ctx">{contextOf(r)}</small>{/if}
                <!-- shown on the highlighted row; its room is kept on every place row while any voice row is listed, so the
                     server names line up in one column and nothing shifts as the highlight moves -->
                {#if r.type === 'place' && r.place.kind === 'voice'}
                  <button type="button" class="btn btn-quiet join" tabindex="-1" aria-hidden="true"
                    onclick={(e) => { e.stopPropagation(); void choose(i, true) }}>Join</button>
                {:else if r.type === 'place' && anyVoice}
                  <span class="join-slot" aria-hidden="true"></span>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      {/each}
      {#if messageNote}<p class="note" aria-hidden="true">{messageNote}</p>{/if}
    </div>
    {#if peeked}
      <BuildPeek message={peeked} serverId={serverOf(peeked)} id="qs-peek" docked closeOnEscape={false} onClose={() => (peekId = null)} onOpen={(m) => void openPeeked(m)} />
    {/if}
    {#if flat.length === 0 && !messageNote}
      <p class="empty">{bareBuilds ? 'Type a game or words to find builds' : recentMode ? (recentWords(raw).length ? 'No recent messages match' : 'No recent messages yet') : typed ? `Nothing matches “${raw.trim()}”` : 'Start with > for actions, builds: for builds, recent: for recent messages.'}</p>
    {/if}
    <p class="sr-only" role="status" aria-live="polite">{count}</p>
    <PersonMenu {menu} onMessage={messagePerson} onViewProfile={(id) => void viewProfile(id)} onPicked={onClose} onClose={() => (menu = null)} />
  </div>
</div>

<style>
  /* above the shell's dialogs' layer (PeoplePicker's 30): it's opened over the app, never under a dialog */
  .overlay { position: fixed; inset: 0; z-index: 31; place-items: start center; padding: 14vh 16px 16px; }
  /* one floating surface: the bar, the results under it */
  .launcher { position: relative; width: min(600px, 100%); max-height: calc(86vh - 32px); display: flex; flex-direction: column; background: var(--surface-menu); border: 1px solid var(--line-menu); border-radius: var(--radius-xl); box-shadow: var(--shadow-3); overflow: hidden; outline: none; --pop-origin: top center; }
  .bar { flex-shrink: 0; display: flex; align-items: center; gap: 12px; height: 56px; padding: 0 18px; color: var(--text-3); }
  .field { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 18px; outline: none; }
  .field::placeholder { color: var(--text-3); }
  .results { max-height: 440px; overflow-y: auto; padding: 6px; border-top: 1px solid var(--line-menu); display: flex; flex-direction: column; gap: 6px; }
  .results[hidden] { display: none; }
  .sec { display: flex; flex-direction: column; }
  .head { padding: 6px 10px 4px; }
  .row { min-height: 40px; gap: 10px; font-size: 14px; cursor: pointer; }
  .lead { width: 20px; height: 20px; flex-shrink: 0; display: grid; place-items: center; color: var(--text-2); }
  .chip { border-radius: var(--radius-xs); color: #fff; font-size: 11px; font-weight: 700; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .end { padding-left: 12px; flex-shrink: 0; min-width: 0; max-width: 45%; display: flex; align-items: center; gap: 8px; }
  .end:empty { display: none; }
  .ctx { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-3); font-size: 12px; }
  /* a place's server in a fixed, left-aligned column, so the names line up down the list */
  .end.cols .ctx { width: 9.5rem; }
  .join, .join-slot { width: 56px; height: 26px; padding: 0; flex-shrink: 0; justify-content: center; }
  .join { visibility: hidden; }
  .row.hi .join { visibility: visible; }
  /* as tall as a row, so the hits take its place without a jump */
  .note { margin: 0; min-height: 40px; padding: 0 10px; display: flex; align-items: center; color: var(--text-3); font-size: 13px; }
  .name.archived { color: var(--text-3); }
  .badge { flex-shrink: 0; padding: 1px 6px; border-radius: var(--radius-xs); border: 1px solid var(--bg-4); color: var(--text-2); font-size: 10px; font-weight: 700; letter-spacing: .04em; }
  mark { background: var(--accent-soft); color: var(--text); border-radius: 3px; }
  .empty { margin: 0; padding: 14px 18px 16px; border-top: 1px solid var(--line-menu); color: var(--text-3); font-size: 13px; }
</style>

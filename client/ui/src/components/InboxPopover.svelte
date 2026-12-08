<script lang="ts">
  // The inbox (#306): a popover under the top bar's inbox button, styled as the pins popover is. Tabs All (mentions and
  // replies) and Mentions, remembered per device; newest first, the next page loading as you scroll near the end.
  // Custom filters (#307, InboxFilters.svelte) narrow All and Mentions to some people and/or chats, or unread only.
  // Each row: who, where, when, a one-line preview with your mention picked out, and for a reply the line it answered.
  // Unread rows stand out. A click shows the message and reads it; Mark all read reads everything shown.
  // Threads (#326): quote and clip threads you started or replied in with replies you haven't seen; a click opens the
  // thread at its newest reply and counts it seen. Reminders (#300): those come due sit at the top of All (unread until opened) and the Reminders tab lists them with
  // those still to come (Done or Cancel). Scheduled (#299) lists every chat's scheduled messages. Saved (#315) lists your
  // saved messages, with a search.
  import { clickOutside } from '../lib/actions'
  import InfoTip from './InfoTip.svelte'
  import { relativeTime } from '../lib/conversations'
  import { badgeText, highlightParts, isItemTab, oneLine, placeLabel, whereLabel, type InboxView } from '../lib/inbox'
  import Icon from './Icon.svelte'
  import { activeFilter, closeInbox, inbox, inboxBadge, loadMore, markAllRead, openItem, setTab } from '../lib/inbox.svelte'
  import { openThread, refreshThreads, threads } from '../lib/inboxThreads.svelte'
  import type { InboxThread } from '../lib/protocol/InboxThread'
  import { openReminder, reminderAuthor, reminders, removeReminder } from '../lib/reminders.svelte'
  import { scheduled } from '../lib/scheduled.svelte'
  import { whenLabel } from '../lib/schedule'
  import { errorText } from '../lib/tauri'
  import type { MessageReminder } from '../lib/protocol/MessageReminder'
  import ScheduledList from './ScheduledList.svelte'
  import SavedList from './SavedList.svelte'
  import { mentionLookup, showMentions } from '../lib/mentionStyles'
  import { shownText } from '../lib/poll'
  import { displayName } from '../lib/selectors'
  import { app, clock } from '../lib/store.svelte'
  import type { InboxItem } from '../lib/protocol/InboxItem'
  import Avatar from './Avatar.svelte'
  import Loading from './Loading.svelte'
  import Segmented from './Segmented.svelte'
  import PersonMenu from './PersonMenu.svelte'
  import InboxFilters from './InboxFilters.svelte'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import { messagePerson } from '../lib/messagePerson'
  import { markMotion, popOut, removals, rise } from '../lib/motion'

  let { from = null, onClose }: {
    /** The Inbox button: it grows out of it and back (#845). */
    from?: HTMLElement | null
    onClose: (e?: Event) => void
  } = $props()

  const TABS: { value: InboxView; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'mentions', label: 'Mentions' },
    { value: 'threads', label: 'Threads' },
    { value: 'reminders', label: 'Reminders' },
    { value: 'scheduled', label: 'Scheduled' },
    { value: 'saved', label: 'Saved' },
  ]
  const itemTab = $derived(isItemTab(inbox.tab) ? inbox.tab : null)
  const list = $derived(itemTab ? inbox.lists[itemTab] : null)
  // the All tab's reminders: those come due (unread first); the Reminders tab's: every one
  const dueReminders = $derived(reminders.list.filter((r) => r.due))
  const shownReminders = $derived(inbox.tab === 'reminders' ? reminders.list : inbox.tab === 'all' ? dueReminders : [])
  let reminderError = $state('')
  /** Where a reminder's message is, as an inbox item's place reads. */
  const reminderWhere = (r: MessageReminder) => placeLabel(app.state, r.channel_id, r.thread_root_id)
  function reminderMenu(r: MessageReminder, e: MouseEvent | KeyboardEvent, row: HTMLElement) {
    menu = personMenuAt(e, r.message.author_id, app.state.channels[r.channel_id]?.server_id ?? null, row) ?? menu
  }
  function open(r: MessageReminder) {
    closeInbox()
    openReminder(r)
  }
  // #845: one you remove shrinks away and the rest close its gap; a reload or someone else's change just happens
  const { see, out: removed, gap } = removals()
  $effect.pre(() => see(shownReminders.map((r) => r.id)))

  async function done(r: MessageReminder) {
    markMotion([`gone:${r.id}`])
    reminderError = ''
    try {
      await removeReminder(r.id)
    } catch (e) {
      reminderError = errorText(e)
    }
  }
  const lookup = $derived(mentionLookup(app.state))
  const meId = $derived(app.state.me?.id ?? null)
  const nowMs = $derived(Date.parse(clock.nowIso))
  /** The name that applies where the message is (a server nickname in its server). */
  const nameIn = (item: InboxItem, userId: string | null) =>
    userId ? displayName(app.state, app.state.channels[item.message.channel_id]?.server_id ?? null, userId) : 'Someone'
  const parts = (item: InboxItem) => highlightParts(oneLine(shownText(item.message)), lookup, (id) => nameIn(item, id), meId)
  const snippet = (item: InboxItem) => {
    const r = item.replied_to
    if (!r) return null
    const text = r.deleted ? 'a deleted message' : oneLine(showMentions(r.content, lookup, (id) => nameIn(item, id)))
    return { who: r.author_id === meId ? 'you' : nameIn(item, r.author_id), text, deleted: r.deleted }
  }

  // A row's person menu (#135): its author's, in the server it was said in. Right-click the row, or ContextMenu /
  // Shift+F10 on it. Its Esc stays in the menu (the popover closes on any Esc that reaches the window).
  let menu = $state<PersonMenuAt | null>(null)
  function openMenu(item: InboxItem, e: MouseEvent | KeyboardEvent, row: HTMLElement) {
    menu = personMenuAt(e, item.message.author_id, app.state.channels[item.message.channel_id]?.server_id ?? null, row) ?? menu
  }

  // Threads (#326): a thread's row names its newest reply's author, how many replies are new and what it's on
  const badge = $derived(inboxBadge())
  const threadName = (t: InboxThread, userId: string | null) =>
    userId ? displayName(app.state, app.state.channels[t.channel_id]?.server_id ?? null, userId) : 'Someone'
  const newLabel = (t: InboxThread) => `${t.new_replies} new repl${t.new_replies === 1 ? 'y' : 'ies'}`
  const threadRoot = (t: InboxThread) => {
    const k = app.state.channels[t.channel_id]?.kind
    const kind = k === 'clips' ? 'clip' : k === 'builds' ? 'build' : 'quote'
    if (t.root.deleted || !t.root.content.trim()) return kind
    return `${kind}: ${oneLine(t.root.content)}`
  }
  function threadMenu(t: InboxThread, e: MouseEvent | KeyboardEvent, row: HTMLElement) {
    menu = personMenuAt(e, t.latest.author_id, app.state.channels[t.channel_id]?.server_id ?? null, row) ?? menu
  }

  /** Near the end of the list: fetch the next page. */
  function scrolled(e: Event) {
    const el = e.currentTarget as HTMLElement
    if (itemTab && el.scrollHeight - el.scrollTop - el.clientHeight < 120) void loadMore(itemTab)
  }
</script>

<div class="inbox-pop menu-surface" in:popOut={{ from: from }} out:popOut={{ from: from }} role="dialog" aria-label="Inbox" use:clickOutside={onClose}>
  <div class="head">
    <h2 class="popover-title">Inbox{#if badge > 0}<span class="count count-pill" aria-label="{badge} unread">{badgeText(badge)}</span>{/if}</h2>
    <button type="button" class="btn btn-quiet sm" disabled={badge === 0} onclick={() => void markAllRead()}>Mark all read</button>
  </div>
  <div class="tabs"><Segmented label="Show" size="sm" options={TABS} value={inbox.tab} onchange={setTab} track /></div>
  <!-- custom filters (#307): the All and Mentions tabs only -->
  {#if itemTab}<InboxFilters />{/if}
  <div class="list" onscroll={scrolled}>
    {#each shownReminders as r (r.id)}
      {@const unread = r.due && !r.seen}
      {@const who = reminderAuthor(r)}
      <div class="item reminder" class:unread out:removed={{ key: r.id }} animate:gap>
        <button type="button" class="open" onclick={() => open(r)}
          oncontextmenu={(e) => reminderMenu(r, e, e.currentTarget)} onkeydown={(e) => reminderMenu(r, e, e.currentTarget)}
          aria-label="{unread ? 'Unread: ' : ''}reminder{r.due ? '' : ` for ${whenLabel(r.remind_at, nowMs)}`} about a message from {who} in {reminderWhere(r)}">
          <span class="av" aria-hidden="true"><Avatar id={r.message.author_id ?? ''} name={who} size={32} /></span>
          <span class="text" aria-hidden="true">
            <span class="top"><span class="author">{who}</span><span class="where">{reminderWhere(r)}</span></span>
            <span class="snippet"><Icon name="clock" size={12} /> {r.due ? `Reminder · ${whenLabel(r.remind_at, nowMs)}` : `Reminds you ${whenLabel(r.remind_at, nowMs)}`}</span>
            <span class="said">{oneLine(showMentions(r.message.content, lookup, (id) => displayName(app.state, app.state.channels[r.channel_id]?.server_id ?? null, id)))}</span>
          </span>
        </button>
        <button type="button" class="btn btn-quiet sm done" onclick={() => void done(r)}>{r.due ? 'Done' : 'Cancel'}</button>
      </div>
    {/each}
    {#if reminderError}<p class="error-text" in:rise out:rise role="alert">{reminderError}</p>{/if}
    {#if inbox.tab === 'reminders'}
      {#if !reminders.list.length}<p class="none">No reminders. <InfoTip inline label="How to set a reminder" tip="Right-click a message (or its More) and pick Remind me." /></p>{/if}
    {:else if inbox.tab === 'scheduled'}
      <ScheduledList items={scheduled.list} showWhere empty="Nothing scheduled." emptyTip="Use the clock beside the message box to send a message later." />
    {:else if inbox.tab === 'saved'}
      <SavedList />
    {:else if inbox.tab === 'threads'}
      {#each threads.list as t (t.root.message_id)}
        {@const m = t.latest}
        <button type="button" class="item unread" onclick={() => openThread(t, closeInbox)}
          oncontextmenu={(e) => threadMenu(t, e, e.currentTarget)} onkeydown={(e) => threadMenu(t, e, e.currentTarget)}
          aria-label="Unread: {newLabel(t)} in a thread you {t.started ? 'started' : 'replied in'}, newest from {threadName(t, m.author_id)} in {placeLabel(app.state, t.channel_id, t.root.message_id)}">
          <span class="av" aria-hidden="true"><Avatar id={m.author_id ?? ''} name={threadName(t, m.author_id)} size={32} /></span>
          <span class="text" aria-hidden="true">
            <span class="top"><span class="author">{threadName(t, m.author_id)}</span><span class="where">{placeLabel(app.state, t.channel_id, t.root.message_id)}</span><time datetime={m.created_at} data-tip={new Date(m.created_at).toLocaleString()}>{relativeTime(m.created_at, nowMs)}</time></span>
            <span class="snippet" class:gone={t.root.deleted}><Icon name="reply" size={12} /> {newLabel(t)} · {t.started ? 'your' : 'on'} {threadRoot(t)}</span>
            <span class="said">{oneLine(showMentions(shownText(m), lookup, (id) => threadName(t, id)))}</span>
          </span>
        </button>
      {:else}
        {#if threads.error}
          <p class="error-text" role="alert">{threads.error} <button type="button" class="link" onclick={() => void refreshThreads()}>Try again</button></p>
        {:else if !threads.loaded}
          <Loading />
        {:else}
          <p class="none">No new thread replies. <InfoTip inline label="About threads" tip="New replies in threads you started or replied in show here." /></p>
        {/if}
      {/each}
    {:else if list?.items.length}
      {#each list.items as item (item.message.id)}
        {@const m = item.message}
        {@const reply = snippet(item)}
        <button type="button" class="item" class:unread={!item.read} onclick={() => openItem(item)}
          oncontextmenu={(e) => openMenu(item, e, e.currentTarget)} onkeydown={(e) => openMenu(item, e, e.currentTarget)}
          aria-label="{item.read ? '' : 'Unread: '}{item.kind === 'reply' ? 'reply' : 'mention'} from {nameIn(item, m.author_id)} in {whereLabel(app.state, item)}">
          <span class="av" aria-hidden="true"><Avatar id={m.author_id ?? ''} name={nameIn(item, m.author_id)} size={32} /></span>
          <span class="text" aria-hidden="true">
            <span class="top"><span class="author">{nameIn(item, m.author_id)}</span><span class="where">{whereLabel(app.state, item)}</span><time datetime={m.created_at} data-tip={new Date(m.created_at).toLocaleString()}>{relativeTime(m.created_at, nowMs)}</time></span>
            {#if reply}<span class="snippet" class:gone={reply.deleted}>Replying to {reply.who}: {reply.text}</span>{/if}
            <span class="said">{#each parts(item) as p}{#if p.me}<mark class="me">{p.text}</mark>{:else}{p.text}{/if}{/each}</span>
          </span>
        </button>
      {/each}
    {:else if list && !list.loading && !list.error && !shownReminders.length}
      <p class="none">{inbox.filter !== null && activeFilter() ? 'Nothing matches this filter.' : inbox.tab === 'mentions' ? 'No mentions lately.' : 'Nothing for you lately.'}
        <InfoTip inline label="About the inbox" tip="Mentions and replies to you from the last 30 days land here." /></p>
    {/if}
    {#if itemTab && list?.error}
      <p class="error-text" role="alert">{list.error} <button type="button" class="link" onclick={() => void loadMore(itemTab)}>Try again</button></p>
    {:else if itemTab && (!list || list.loading)}
      <Loading />
    {/if}
  </div>
  <!-- inside the popover (a press on it isn't outside); its Esc goes no further than the menu -->
  <PersonMenu {menu} onMessage={messagePerson} onClose={() => (menu = null)} />
</div>

<style>
  /* the pins popover's surface, dropped from the top bar's button on the right */
  .inbox-pop { position: absolute; top: calc(100% + 6px); right: 0; z-index: 60; width: min(420px, calc(100vw - 24px)); max-height: min(70vh, 640px); padding: 14px 6px 6px; gap: 8px; color: var(--text); }
  .head { display: flex; align-items: center; gap: 8px; padding: 0 8px; }
  h2 { flex: 1; display: flex; align-items: center; gap: 6px; }
  /* the six tabs outgrow 420px: the row scrolls inside the popover, never past its edge (#454) */
  .tabs { min-width: 0; display: flex; padding: 0 8px; }
  .list { min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
  .item { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 8px; border: 0; border-radius: var(--radius-sm); background: transparent; color: inherit; font: inherit; text-align: left; }
  .item:hover, .item:focus-visible { background: var(--bg-4); }
  /* unread: as a message that mentions you is marked in chat */
  .item.unread { background: var(--accent-faint); box-shadow: inset 2px 0 0 var(--focus-ring); }
  .item.unread:hover, .item.unread:focus-visible { background: var(--bg-4); }
  /* a reminder (#300): the row opens its message; Done (or Cancel) sits at its end */
  .item.reminder { align-items: center; gap: 4px; padding: 0 8px 0 0; }
  .item.reminder:focus-within { background: var(--bg-4); }
  .open { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 10px; padding: 8px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; border-radius: var(--radius-sm); }
  .done { flex-shrink: 0; }
  .snippet :global(svg) { vertical-align: -1px; }
  .av { flex-shrink: 0; }
  .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; font-size: 13px; }
  .top { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .author { font-weight: 600; color: var(--text); white-space: nowrap; }
  .where { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-3); font-size: 12px; }
  time { flex-shrink: 0; color: var(--text-3); font-size: 12px; }
  .unread .author::after { content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--accent); vertical-align: middle; }
  .snippet { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-3); font-size: 12px; }
  .snippet.gone { font-style: italic; }
  .said { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
  mark.me { color: var(--accent-text); background: var(--accent-soft); border-radius: 4px; padding: 0 3px; font-weight: 600; }
  .sm { height: 26px; padding: 0 8px; font-size: 12px; }
  .none { margin: 6px 8px; color: var(--text-3); font-size: 13px; }
  .error-text { margin: 6px 8px; }
  .link { border: 0; padding: 0; background: none; color: var(--accent-text); font: inherit; text-decoration: underline; cursor: pointer; }
</style>

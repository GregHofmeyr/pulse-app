<script lang="ts">
  import { hasMotion, markMotion, pillIn, rise, shouldRise, slideEdge } from '../lib/motion'
  import { exitFade } from '../lib/exit'
  import { flushSync, onMount, tick, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { provideTrimHold } from '../lib/trimHold'
  import Icon from './Icon.svelte'
  import TypingIndicator from './TypingIndicator.svelte'
  import { typingLine } from '../lib/typingLine'
  import { blockedCountText, isBlocked, listRows, type ListRow } from '../lib/blocks'
  import PersonMenu from './PersonMenu.svelte'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import MessageItem from './MessageItem.svelte'
  import QuoteComposer from './QuoteComposer.svelte'
  import QuoteItem from './QuoteItem.svelte'
  import QotyCard from './QotyCard.svelte'
  import RepliesPanel from './RepliesPanel.svelte'
  import Leaderboard from './Leaderboard.svelte'
  import PinsPopover from './PinsPopover.svelte'
  import Composer from './Composer.svelte'
  import ScheduledPopover from './ScheduledPopover.svelte'
  import { scheduleMessage, scheduledIn } from '../lib/scheduled.svelte'
  import Avatar from './Avatar.svelte'
  import Name from './Name.svelte'
  import ConversationMenu from './ConversationMenu.svelte'
  import GroupIcon from './GroupIcon.svelte'
  import CallBand from './CallBand.svelte'
  import { startCall } from '../lib/calls.svelte'
  import { voice } from '../lib/voice.svelte'
  import SearchBox from './SearchBox.svelte'
  import { narrowerThan } from '../lib/actions'
  import { pinToBottom } from '../lib/pinBottom'
  import { lastInput } from '../lib/inputModality'
  import { app, clock, discardFiles, queueMessage, retryFiles, ui } from '../lib/store.svelte'
  import { presenceOf } from '../lib/presence'
  import { listeningOf } from '../lib/activity'
  import PlayingLine from './PlayingLine.svelte'
  import { playingOf } from '../lib/game'
  import ListeningLine from './ListeningLine.svelte'
  import { motion } from '../lib/animate.svelte'
  import { windowFocus } from '../lib/windowFocus.svelte'
  import { conversationName, firstUnreadIndex, isMuted, isNotes, reanchor, shouldMarkRead } from '../lib/conversations'
  import { addOlder, appendNewer, mergeLatest, openAtUnread, reachLatest, landed, resumeAfter, resumePoint, unreadWindowPoint, CHAT_START, pendingMessage, removePending, canTrimShown, setShownAtLatest } from '../lib/state'
  import { jumpTo, jumpToPresent } from '../lib/jump'
  import { pinSync, refreshPins } from '../lib/pinSync.svelte'
  import { pinsTitle, takesPins } from '../lib/pins'
  import { historySync, refreshHistory } from '../lib/historySync.svelte'
  import { liveQoty } from '../lib/quotes'
  import { displayName, groupedPending, groupedWith, keepStable, mentionablesFor, nameOfIn, pillNamesFor, nextTypingExpiry, typingPeople } from '../lib/selectors'
  import { api, errorText, type StagedFile } from '../lib/tauri'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import type { Message } from '../lib/protocol/Message'
  import type { Gif } from '../lib/protocol/Gif'
  import { takeChatFocus, voiceChat } from '../lib/voiceChat.svelte'
  import { COMMANDS, parseCommand, type CommandContext } from '../lib/commands'
  import { planPrefs } from '../lib/plans.svelte'
  import QuietSpinCard from './QuietSpinCard.svelte'
  import { pendingFresh } from '../lib/clipDrop.svelte'
  import { onOwnSpin, provideChatShown, quietSpins, spinQuick } from '../lib/wheels.svelte'

  let { channelId, serverId, panel = null, onAddPeople = () => {}, onLeft = () => {}, onStartQoty = () => {}, onVoiceSettings = () => {} }: {
    /** A voice channel's chat (#226), as the panel beside its stage: a Chat header with a close button, no search.
     *  `shown`: false while the column is hidden (full view, a narrow window's search), when nothing is marked read. */
    panel?: { onClose: () => void; shown: boolean } | null
    /** DMs/groups: the call band's person menu has Voice settings (#50). */
    onVoiceSettings?: () => void
    channelId: string
    serverId: string | null
    /** DMs/groups: open the people picker. */
    onAddPeople?: () => void
    /** After leaving/closing this conversation. */
    onLeft?: () => void
    /** Quotes channels: start Quote of the Year (the button hides while a vote is live). */
    onStartQoty?: () => void
  } = $props()

  const channel = $derived(app.state.channels[channelId])
  const messages = $derived(app.state.messages[channelId] ?? [])
  const pending = $derived((app.state.pending[channelId] ?? []).filter((p) => !p.thread_root_id)) // a reply's pending shows in its thread
  const pendingMessages = $derived(pending.map((p) => pendingMessage(p, channelId, app.state.me?.id ?? '')))
  const byId = $derived(new Map(messages.map((m) => [m.id, m])))
  let now = $state(Date.now())
  // one typer's own words (#652) or the plain line, worked out from who is typing now
  const typing = $derived(typingLine(typingPeople(app.state, serverId, channelId, now)))
  let replyTo = $state<Message | null>(null)
  let error = $state('')
  let list: HTMLDivElement
  let composer: Composer | undefined = $state()
  let loadingOlder = false
  let fetching: string | null = null
  /** Room left above a message brought to the top of the view, for the NEW line over it. */
  const NEW_LINE_ROOM = 40
  const history = $derived(app.state.history[channelId])
  const reachedStart = $derived(!!history?.start)
  /** The list is a window into the past (a jump), not the latest. */
  const detached = $derived(history?.end === false)
  /** Quiet spins on show here (#270): cards at the bottom, while the list is the latest (not a jump's window). */
  const quiet = $derived(quietSpins[channelId] ?? [])

  // Fade typing indicators on time, not just on events: one timer for the next expiry, and only
  // while someone is typing (an always-on 1 s interval woke the app all day).
  $effect(() => {
    const next = nextTypingExpiry(app.state, channelId, now)
    if (next === null) return
    const t = setTimeout(() => (now = Date.now()), Math.max(0, next - Date.now()) + 50)
    return () => clearTimeout(t)
  })

  $effect(() => {
    void channelId
    replyTo = null
  })

  // Fetch the latest page whenever this channel isn't marked loaded (first view, or after a
  // reconnect cleared the markers). Marked only on success, so an offline failure retries later.
  // After a reconnect with unread messages you go on from the newest held from before it instead (#329): any number
  // may have come, and the latest page wouldn't meet the list. With more than a page unread and nothing to go on from
  // (a first visit, or a read point moved on by another device), it opens at the first unread message instead (#332):
  // the window around your read point, the NEW line at the top (a jump to this chat, under way, wins). Never read
  // (no read point), that's the chat's start (#419).
  $effect(() => {
    const c = channelId
    if (history?.loaded || fetching === c) return
    fetching = c
    const resume = untrack(() => resumePoint(app.state, c))
    const unreadAt = untrack(() => (resume === null && ui.jump?.channelId !== c ? unreadWindowPoint(app.state, c) : null))
    void loadFirst(c, resume, unreadAt).then(
      () => (fetching = null),
      (e) => {
        fetching = null
        error = errorText(e)
      },
    )
  })
  async function loadFirst(c: string, resume: string | null, unreadAt: string | null) {
    if (unreadAt) {
      // never read (#419): the chat's first page, from its start
      const around = unreadAt === CHAT_START ? await api.listMessagesAfter(c, CHAT_START) : await api.listMessagesAround(c, unreadAt)
      // A jump's window (or a reload) got there first: leave it be.
      if (app.state.history[c]?.loaded) return
      if (around?.length) {
        app.state = openAtUnread(app.state, c, around, unreadAt)
        // the NEW line follows the read point the window opened at (`land`, below, brings it into view)
        if (c === channelId) {
          anchor = unreadAt
          anchored = true
        }
        return
      }
      // the read point's message is gone (deleted): the latest page, as before
    }
    const page = resume !== null ? await api.listMessagesAfter(c, resume) : await api.listMessages(c)
    // A jump's window got there first: merging the latest page into it would leave a gap.
    if (app.state.history[c]?.loaded) return
    if (resume === null) {
      app.state = mergeLatest(app.state, c, page)
      await tick()
      return void list?.scrollTo({ top: list.scrollHeight })
    }
    app.state = resumeAfter(app.state, c, page)
    // More to come below: where the view lands is in the state (`land`, below), so a view drawn later lands too.
    if (app.state.history[c]?.end === false) return
    await tick()
    list?.scrollTo({ top: list.scrollHeight })
  }

  // A reconnect fetches only the latest page again: the older pages (or a jump's window) still loaded keep the pins
  // they had, so the chat's pins are fetched to set them right (#258).
  $effect(() => {
    if (pinSync.stale[channelId]) void refreshPins(channelId)
  })
  // ...and the reactions, edits and deletes they had, so the loaded range is fetched again and set right in place
  // (#263), the message on screen kept where it is.
  $effect(() => {
    if (historySync.stale[channelId]) void refreshHistory(channelId, keepStill)
  })
  /** Makes `change` to the list with the top message in view held where it is on screen (WebKitGTK doesn't anchor
   *  scrolling; #173). At the bottom, pinToBottom keeps the view there. */
  function keepStill(change: () => void) {
    if (!list || atBottom) return change()
    const top = list.getBoundingClientRect().top
    const anchor = [...list.querySelectorAll<HTMLElement>('[data-message-id]')].find((el) => el.getBoundingClientRect().bottom > top)
    const id = anchor?.dataset.messageId
    const y0 = anchor?.getBoundingClientRect().top ?? 0
    change()
    flushSync()
    const now = id && list?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (list && now) list.scrollTop += now.getBoundingClientRect().top - y0
  }

  // Coming back to a channel whose history is still loaded (or held from before a reconnect, while it reloads):
  // a fresh list opens at the top. Open at the newest, like a first visit (a jump that
  // brought you here scrolls to its message itself).
  onMount(() => {
    if (!untrack(() => !!history && messages.length > 0 && !history.openAt) || ui.jump?.channelId === channelId) return
    void tick().then(() => list?.scrollTo({ top: list.scrollHeight }))
  })

  // A reconnect's reload left more to come below (#329, `resumeAfter`), or a chat opened at its first unread (#332,
  // `openAtUnread`): at the bottom (or opening), the first new message goes to the top of the view to read on from, the NEW line above it; scrolled up, the view stays where it
  // is. Your own message sent meanwhile takes you to the latest instead. Once, whichever view draws it first.
  $effect(() => {
    const h = history
    if (!h?.openAt && !h?.toLatest) return
    untrack(() => void land(h.openAt, !!h.toLatest))
  })
  async function land(at: string | undefined, latest: boolean) {
    app.state = landed(app.state, channelId)
    if (ui.jump?.channelId === channelId) return // a jump scrolls to its own message
    if (latest) return void toPresent()
    if (!at || !atBottom) return
    drawnAll = true
    await tick()
    const el = list?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(at)}"]`)
    if (list && el) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - NEW_LINE_ROOM
  }

  // Opened with the pointer (a click on the channel or conversation): you're here to write, so the
  // message box takes the focus, the caret after any draft. Not from the keyboard (arrows or Enter in
  // a list keep you in the list), and not under an open dialog or menu.
  // The voice chat panel doesn't: showing the stage brings it back open, and that's no click on the chat. Its own
  // openers (the row's chat icon, the stage's toggle) ask for the focus instead, below.
  function focusOnClick() {
    if (lastInput() !== 'pointer' || document.querySelector('[aria-modal="true"], [role="dialog"], [role="menu"]')) return
    void tick().then(() => {
      if (!chan?.isConnected) return
      if (composer) return composer.focus(true)
      const q = chan.querySelector<HTMLTextAreaElement>('.new-quote:not([hidden]) textarea.qtext')
      q?.focus()
      q?.setSelectionRange(q.value.length, q.value.length)
    })
  }
  onMount(() => {
    if (!panel) focusOnClick()
  })
  $effect(() => {
    void voiceChat.focusWanted
    if (panel && untrack(takeChatFocus)) focusOnClick()
  })

  // stick to the bottom when new messages arrive and we were already at it. Only on a count changing (the filtered
  // `pending` is a new array on every state change: typing, presence, leaving the bottom itself, #613), and only if the
  // view follows the bottom (`atBottom`, from the last scroll event), not by a fresh measure: scrolled up a little is
  // scrolled up.
  const pendingCount = $derived(pending.length)
  const quietCount = $derived(quiet.length)
  $effect(() => {
    void messages.length
    void pendingCount
    void quietCount
    // A detached window's bottom isn't the latest, and a page added below one stays below the view.
    if (!list || loadingNewer || untrack(() => detached || !atBottom)) return
    tick().then(() => list?.scrollTo({ top: list.scrollHeight })) // gone if we unmounted meanwhile
  })

  // ...and stay there as messages grow after they're drawn (#292): a link's card unfurling later, images loading,
  // reactions, a poll or spin card changing. Not in a detached window (its bottom isn't the latest) or while a newer
  // page goes in below the view.
  let pin: ReturnType<typeof pinToBottom> | undefined
  $effect(() => {
    if (!list) return
    const p = (pin = pinToBottom(list, { on: () => !detached && !loadingNewer, onScroll }))
    return () => p.destroy()
  })

  // Opening cheaply (#238): a channel opens with only its newest messages, enough to fill the list, and draws the rest
  // of its loaded history after that first frame, a frame's worth at a time, older ones going in above the view while
  // it stays still. So a switch shows the chat without first mounting every message in it, and no one task mounts
  // them all later either. The first few are measured: too few to fill the list, as many more as should (once), else
  // all of them at once, so the view starts at the bottom exactly as it ends up. A jump (or a notification's replies)
  // draws everything first, to find its message.
  const FIRST = 24
  let firstCount = $state(FIRST)
  let drawnAll = $state(untrack(() => ui.jump?.channelId === channelId || ui.openReplies?.channelId === channelId))
  const from = $derived(drawnAll ? 0 : Math.max(0, messages.length - firstCount))
  const shown = $derived(from ? messages.slice(from) : messages)
  // Blocked people (#474): a run of 'line' messages is one row until its Show is pressed (this visit only); 'hide'
  // ones aren't drawn at all.
  let shownBlocked = $state<Set<string>>(new Set())
  const showBlocked = (key: string) => (shownBlocked = new Set([...shownBlocked, key]))
  // Each message row carries what it draws from its neighbours (grouping, the replied-to message), and a row whose
  // message, place and neighbours didn't change is the same object as before: the keyed each then skips it, so a
  // reaction or a new message re-runs one or two rows, not every row's grouping and reply lookups.
  type DrawRow = ListRow | (Extract<ListRow, { kind: 'message' }> & { grouped: boolean; replyTo: Message | null })
  let rowMemo = new Map<string, DrawRow>()
  const rows = $derived.by(() => {
    const next = new Map<string, DrawRow>()
    const out = listRows(app.state, shown, shownBlocked).map((r): DrawRow => {
      if (r.kind !== 'message') return r
      const grouped = groupedWith(messages, from + r.index)
      const replyTo = r.message.reply_to_id ? (byId.get(r.message.reply_to_id) ?? null) : null
      const old = rowMemo.get(r.message.id) as (DrawRow & { grouped?: boolean; replyTo?: Message | null }) | undefined
      const row = old && old.kind === 'message' && old.message === r.message && old.index === r.index && old.grouped === grouped && old.replyTo === replyTo ? old : { ...r, grouped, replyTo }
      next.set(r.message.id, row)
      return row
    })
    rowMemo = next
    return out
  })
  let drawTimer: ReturnType<typeof setTimeout> | undefined
  let drawFrame = 0
  const nextFrame = () => (drawFrame = requestAnimationFrame(() => (drawTimer = setTimeout(drawMore))))
  /** Draws the next older ones, the view kept still (WebKitGTK doesn't anchor scrolling; #173): at the bottom the
   *  newest stays where it is on screen, else the top one in view. Then the next after the coming frame, until all
   *  are in. */
  function drawMore() {
    if (drawnAll) return
    const drawnNow = list ? [...list.querySelectorAll<HTMLElement>('[data-message-id]')] : []
    const top = list?.getBoundingClientRect().top ?? 0
    const anchor = atBottom ? drawnNow.at(-1) : drawnNow.find((el) => el.getBoundingClientRect().bottom > top)
    const y0 = anchor?.getBoundingClientRect().top ?? 0
    const fromBottom = list ? list.scrollHeight - list.scrollTop : 0
    firstCount += FIRST
    if (firstCount >= messages.length) drawnAll = true
    flushSync()
    if (list && anchor?.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - y0
    else if (list) list.scrollTop = list.scrollHeight - fromBottom
    if (!drawnAll) nextFrame()
  }
  $effect(() => {
    if (drawnAll || !messages.length) return
    const partial = from > 0
    untrack(() => {
      if (!partial || !list) return void (drawnAll = true) // all there is
      if (drawFrame) return // drawing the rest
      // measured with only the newest in the list (the layout this frame needs anyway)
      const short = list.scrollHeight <= list.clientHeight
      if (short && firstCount === FIRST) return void (firstCount = Math.ceil((firstCount * (list.clientHeight + 200)) / Math.max(1, list.scrollHeight)))
      if (short) return void (drawnAll = true)
      nextFrame()
    })
  })
  $effect(() => () => {
    cancelAnimationFrame(drawFrame)
    clearTimeout(drawTimer)
  })

  async function maybeLoadOlder() {
    if (loadingOlder || reachedStart || !drawnAll || list.scrollTop > 60 || !messages.length) return
    loadingOlder = true
    try {
      const oldest = messages[0].id
      const page = await api.listMessages(channelId, oldest)
      // Keep the view still (unless we left): the oldest message stays where it is on screen once the page is drawn
      // above it, measured after the wait so a scroll meanwhile counts, and whether or not the engine anchors
      // scrolling itself (WebKitGTK doesn't; #173).
      const anchor = list?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(oldest)}"]`)
      const y0 = anchor?.getBoundingClientRect().top ?? 0
      const before = list?.scrollHeight ?? 0
      app.state = addOlder(app.state, channelId, oldest, page)
      await tick()
      if (list && anchor?.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - y0
      else if (list) list.scrollTop += list.scrollHeight - before // no element to hold on to: by the height added
    } catch (e) {
      error = errorText(e)
    } finally {
      loadingOlder = false
    }
  }

  // Who can be @mentioned here: a DM/group's members, or everyone for server channels.
  const mentionables = $derived(mentionablesFor(app.state, channelId))
  // Same names → same array, so an unrelated event (typing, presence) doesn't re-render every message.
  const sameNames = keepStable<string>()
  // mentions are written as usernames; pills then show the name that applies (MessageItem)
  const mentionNames = $derived(sameNames(pillNamesFor(app.state, channelId)))

  // --- DM/group header ---
  const isPrivate = $derived(channel?.server_id === null)
  const isVoice = $derived(channel?.kind === 'voice')
  const title = $derived(isPrivate ? conversationName(app.state, channelId) : (channel?.name ?? ''))
  const others = $derived((app.state.dmMembers[channelId] ?? []).filter((u) => u !== app.state.me?.id))
  // your notes to self (#308): nobody to call, add or be alerted by
  const notes = $derived(isNotes(app.state, channelId))
  // your DM with someone you've blocked (#508): a quiet notice instead of the composer (the server refuses a send).
  // Unblock is in their right-click menu, on the notice as on their name.
  const blockedPeer = $derived(channel?.kind === 'dm' && !notes && others.length === 1 && isBlocked(app.state, others[0]) ? others[0] : null)
  let blockedMenu = $state<PersonMenuAt | null>(null)
  const muted = $derived(channel ? isMuted(app.state, channel, clock.nowIso) : false)
  // the phone button (#50): start this conversation's call (ringing the others), or join the one going on
  const callGoing = $derived(!!app.state.calls[channelId])
  const inThisCall = $derived(voice.channelId === channelId || voice.joining === channelId)
  // "Share to the stage?" on a Spotify link in the box (#288): a server voice channel's chat while you're in its call,
  // as a Spotify card's Share to stage (LinkEmbed).
  const stageNudge = $derived(
    isVoice && !!channel?.server_id && voice.channelId === channelId && voice.connection === 'connected'
      ? { share: (url: string) => api.shareToStage(channelId, url).then(() => {}), up: (app.state.stageShares[channelId] ?? []).map((x) => x.embed.url) }
      : null,
  )
  async function call() {
    error = ''
    try {
      await startCall(channelId)
    } catch (e) {
      error = errorText(e)
    }
  }
  let menu = $state<null | 'mute' | 'manage'>(null)
  // the buttons the menu opens by (#162)
  let muteBtn = $state<HTMLButtonElement>()
  let moreBtn = $state<HTMLButtonElement>()
  let renaming = $state(false)
  let renameValue = $state('')
  function startRename() {
    renameValue = channel?.name ?? ''
    renaming = true
  }
  async function saveRename() {
    if (!renaming) return
    renaming = false
    const v = renameValue.trim()
    if (v === (channel?.name ?? '')) return
    try {
      await api.renameChannel(channelId, v || null)
    } catch (e) {
      error = errorText(e)
    }
  }

  // --- unread: the NEW line starts at the read point you opened with, then moves to the newest
  // message each time you stop watching (unfocus / scroll up), so every away stretch gets one ---
  let anchor = $state(untrack(() => app.state.reads[channelId]?.last_read_message_id ?? null))
  let anchored = $state(untrack(() => channelId in app.state.reads)) // brand-new chats start without a line
  const newIndex = $derived(anchored ? firstUnreadIndex(messages, anchor, app.state.me?.id ?? '') : -1)
  let atBottom = $state(true)
  /** More than a screen above the newest: "Jump to present" shows even with nothing new below. */
  let farUp = $state(false)
  let wasWatching = false
  $effect(() => {
    const now = windowFocus.focused && atBottom
    // A detached window's newest isn't the latest: moving the line there would mark read messages new.
    const newest = untrack(() => (detached ? null : (messages.at(-1)?.id ?? null)))
    const next = reanchor(untrack(() => anchor), { was: wasWatching, now, newest })
    if (next !== untrack(() => anchor)) {
      anchor = next
      anchored = true
    }
    wasWatching = now
  })
  const unreadBelow = $derived(atBottom ? 0 : (app.state.reads[channelId]?.unread ?? 0))
  /** Unread messages in all (a window opened at the first unread, #332, still has them below it). */
  const unreadHere = $derived(app.state.reads[channelId]?.unread ?? 0)
  let markTimer: ReturnType<typeof setTimeout> | null = null
  $effect(() => {
    const newest = messages.at(-1)?.id
    const read = app.state.reads[channelId]?.last_read_message_id ?? null
    const want = shouldMarkRead({ open: panel?.shown ?? true, focused: windowFocus.focused, atBottom })
    // The bottom of a detached window isn't the latest: only reaching the latest marks it read. Nor is a list not loaded
    // yet (reloading after a reconnect, #329): a live message at its bottom may sit past a hole.
    if (!newest || !want || detached || !history?.loaded || (read !== null && newest <= read)) return
    if (markTimer) clearTimeout(markTimer)
    markTimer = setTimeout(() => void api.markRead(channelId, newest).catch(() => {}), 300)
    return () => {
      if (markTimer) clearTimeout(markTimer)
    }
  })
  /** Each scroll event, with whether the view follows the bottom (pinToBottom's answer, #613: one measure, so a
   *  layout change as the view leaves the bottom can't flip it back). */
  function onScroll(pinned: boolean) {
    const below = list.scrollHeight - list.scrollTop - list.clientHeight
    atBottom = pinned
    farUp = below > list.clientHeight
    void maybeLoadOlder()
    if (atBottom) void maybeLoadNewer()
  }
  function jump() {
    list.scrollTo({ top: list.scrollHeight, behavior: motion.reducedMotion ? 'auto' : 'smooth' })
  }

  // --- back to where you were (#317): a jump away (a reply's original, search, pins) remembers the message you were
  // reading, and the jump control offers it first ("Back to where you were"); the next press goes to the present.
  // Arriving in the channel by a jump, where you were is your last-read spot (while there's unread below it). ---
  let back = $state<{ channelId: string; messageId: string } | null>(null)
  const backTo = $derived(back?.channelId === channelId ? back.messageId : null)
  let goingBack = false
  // the channel the list is drawing, and whether that's a window away from the present (both follow the state once the
  // view has redrawn: a jump's window is in the state before it's on screen)
  let listFor: string | null = null
  let drawnDetached = false
  $effect(() => {
    listFor = channelId
    drawnDetached = detached
  })
  /** The message at the top of the view, or null at the present (nothing to come back to). */
  function readingAt(): string | null {
    if (!list || (atBottom && !drawnDetached)) return null
    const top = list.getBoundingClientRect().top
    for (const el of list.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const id = el.dataset.messageId
      // (the drawn list: the state may already hold the jump's window; an unsent message has no place to come back to)
      if (id && !id.startsWith('pending:') && el.getBoundingClientRect().bottom > top) return id
    }
    return null
  }
  // Before the jump's window is drawn: the view still shows where you were.
  $effect.pre(() => {
    const j = ui.jump
    if (!j || j.channelId !== channelId) return
    untrack(() => {
      if (goingBack) {
        goingBack = false
        return
      }
      if (j.missing || j.error) return
      let at: string | null
      if (listFor === channelId) at = readingAt()
      else {
        const r = app.state.reads[channelId]
        at = r && r.unread > 0 ? r.last_read_message_id : null
      }
      back = at && at !== j.messageId ? { channelId, messageId: at } : null
    })
  })
  function goBack() {
    if (!backTo) return
    const id = backTo
    back = null
    goingBack = true
    void jumpTo(channelId, id)
  }

  // --- jump to a message (lib/jump.ts sets `ui.jump`): scroll it to the middle and flash it. A
  // detached window pages forward from its bottom, or "Jump to present" reloads the latest. ---
  let loadingNewer = false
  async function maybeLoadNewer(isRetry = false) {
    if (loadingNewer || !detached || !messages.length) return
    loadingNewer = true
    let more = false
    let retry = false
    let missedNow: string[] = []
    try {
      const newest = messages[messages.length - 1].id
      missedNow = [...(history?.missed ?? [])]
      const page = await api.listMessagesAfter(channelId, newest)
      app.state = appendNewer(app.state, channelId, newest, page)
      // An empty page while the state still waits for a missed message (or a dropped older one): ask
      // once more; empty again, nothing is coming, so it is the latest (never a request loop). Only
      // what was already missed when the retry was sent is given up; a message that arrived during
      // it is paged for next (new progress, so the same one-retry rule starts over for it).
      if (!page.length && detached) {
        if (isRetry) {
          app.state = reachLatest(app.state, channelId, newest, missedNow)
          more = detached
        } else retry = true
      }
      await tick() // with loadingNewer still set, the view stays where it was
      pin?.mark() // and stays there once it's done: the page went in below the view, not under it
      // Still at the bottom (measured now: atBottom is from the last scroll), e.g. a short page that
      // stopped before a missed live message: fetch on, but only while pages bring something.
      more = more || (page.length > 0 && detached && !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 40)
    } catch (e) {
      error = errorText(e)
    } finally {
      loadingNewer = false
    }
    if (more) void maybeLoadNewer()
    else if (retry) void maybeLoadNewer(true)
  }
  let loadingPresent = false
  async function toPresent() {
    if (loadingPresent) return
    back = null
    loadingPresent = true
    try {
      if (!(await jumpToPresent(channelId))) return // a jump took over
      await tick()
      list?.scrollTo({ top: list.scrollHeight })
    } catch (e) {
      error = errorText(e)
    } finally {
      loadingPresent = false
    }
  }
  const FLASH_MS = 3000
  let flashEl: Element | null = null
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let jumpNotice = $state('')
  let flashing = $state(false)
  function clearFlash() {
    clearTimeout(flashTimer)
    flashEl?.classList.remove('jump-flash', 'still')
    flashEl = null
    flashing = false
  }
  function flash(id: string) {
    const el = list?.querySelector(`[data-message-id="${id}"]`)
    if (!el) return
    clearFlash()
    void (el as HTMLElement).offsetWidth // a repeat restarts the animation
    el.classList.add('jump-flash')
    if (motion.reducedMotion) el.classList.add('still')
    el.scrollIntoView({ block: 'center' })
    flashEl = el
    flashing = true
    flashTimer = setTimeout(clearFlash, FLASH_MS)
  }
  $effect(() => {
    const j = ui.jump
    if (!j || j.channelId !== channelId) return
    if (j.missing || j.error) {
      ui.jump = null
      jumpNotice = j.error ?? "Couldn't find that message"
      clearTimeout(noticeTimer)
      noticeTimer = setTimeout(() => (jumpNotice = ''), 4000)
      return
    }
    if (!messages.some((m) => m.id === j.messageId)) return // its window is still loading
    ui.jump = null
    jumpNotice = ''
    drawnAll = true // its message may be among the rest; the flash scrolls to it
    void tick().then(() => flash(j.messageId))
  })
  $effect(() => () => {
    clearFlash()
    clearTimeout(noticeTimer)
    // a request for this channel that never got handled must not fire when it's next opened
    untrack(() => {
      if (ui.jump?.channelId === channelId) ui.jump = null
    })
  })

  // --- quotes channels ---
  const isQuotes = $derived(channel?.kind === 'quotes')
  // The quote whose Edit was pressed; the quote composer opens on it.
  let editingQuote = $state<Message | null>(null)
  $effect(() => {
    void channelId
    editingQuote = null
  })

  // The replies panel (one at a time: opening another replaces it) and the leaderboard popover.
  let repliesOpen = $state<Message | null>(null)
  // Kept current: the loaded copy, else the store's copy of the open quote (it may leave the list).
  const repliesRoot = $derived(
    repliesOpen ? (byId.get(repliesOpen.id) ?? (app.state.openRoot?.id === repliesOpen.id ? app.state.openRoot : repliesOpen)) : null,
  )
  // What opened the panel gets the focus back when you close it (Escape or ✕).
  let repliesOpener: HTMLElement | null = null
  function openReplies(m: Message) {
    const at = document.activeElement
    repliesOpener = at instanceof HTMLElement && list?.contains(at) ? at : null
    repliesOpen = m
  }
  // A clicked notification for a reply asked for its quote's panel: open it once the quote is in
  // the list, fetching the history around it first if it isn't (once per request).
  let fetchedFor: string | null = null
  $effect(() => {
    const r = ui.openReplies
    if (!r || r.channelId !== channelId) return
    const root = byId.get(r.rootId)
    untrack(() => {
      if (root) {
        ui.openReplies = null
        fetchedFor = null
        openReplies(root)
      } else if (fetchedFor !== r.rootId) {
        fetchedFor = r.rootId
        void jumpTo(channelId, r.rootId)
      }
    })
  })
  $effect(() => () => {
    untrack(() => {
      if (ui.openReplies?.channelId === channelId) ui.openReplies = null
    })
  })
  let chan: HTMLDivElement
  async function closeReplies() {
    const id = repliesOpen?.id
    const opener = repliesOpener
    // Asked before the panel goes: closing it lets go of the quote it held (see editedAlive).
    const editAlive = editedAlive()
    repliesOpen = null
    repliesOpener = null
    await tick()
    // The opener; else (a click that didn't focus it, or it's gone since, like the unsent-reply marker
    // while its panel was open) the quote's marker or first line; else (the quote is gone) the new-quote
    // box; else (an edit hides it) that edit box if its quote is still there; else the message list.
    const quote = `[data-message-id="${id}"]`
    const back = (opener?.isConnected ? opener : null)
      ?? list?.querySelector<HTMLElement>(`${quote} .unsent-reply`)
      ?? list?.querySelector<HTMLElement>(`${quote} .line`)
      ?? chan?.querySelector<HTMLElement>('.new-quote:not([hidden]) textarea.qtext')
      ?? (editAlive ? chan?.querySelector<HTMLElement>('.edit-quote textarea.qtext') : null)
      ?? list
    back?.focus()
  }
  function editedAlive() {
    // Like the composer's live copy: the list's, else the panel's held one (it may have left the list).
    const q = editingQuote && (byId.get(editingQuote.id) ?? (app.state.openRoot?.id === editingQuote.id ? app.state.openRoot : editingQuote))
    return !!q && !q.deleted
  }
  // An edit needs a live copy of its quote (award counts, M19): the list's, or the open panel's held one.
  // Once neither holds it (its panel closed, another panel replaced it, or a jump took it out of the
  // list), the edit ends rather than run on a frozen copy, as leaving the channel ends it. The focus,
  // if it was in that edit, goes to the new-quote box.
  $effect(() => {
    const e = editingQuote
    if (!e || byId.has(e.id) || app.state.openRoot?.id === e.id) return
    untrack(() => {
      const inEdit = !!document.activeElement?.closest('.edit-quote') || document.activeElement === document.body
      editingQuote = null
      if (inEdit) void tick().then(() => chan?.querySelector<HTMLElement>('.new-quote:not([hidden]) textarea.qtext')?.focus())
    })
  })
  // A deleted quote's thread is gone: its panel closes (unsent replies to it were dropped with it). The
  // focus moves on only if it was in the panel; elsewhere it is left alone.
  $effect(() => {
    if (repliesRoot?.deleted) untrack(() => {
      const inPanel = !!document.activeElement?.closest('.replies-panel')
      if (inPanel) void closeReplies()
      else {
        repliesOpen = null
        repliesOpener = null
      }
    })
  })
  // Unsent replies wait in their quote's panel; while it's closed, the quote says it has some. One
  // still sending isn't unsent: replies are only sent from the open panel, and one that can't get
  // through turns failed (after the outbox's tries), so a panel closed mid-send doesn't flash it.
  const unsentReplies = $derived(
    (app.state.pending[channelId] ?? []).reduce<Record<string, number>>((acc, p) => {
      if (p.thread_root_id && p.status === 'failed' && p.thread_root_id !== repliesOpen?.id) acc[p.thread_root_id] = (acc[p.thread_root_id] ?? 0) + 1
      return acc
    }, {}),
  )
  let leaderboardOpen = $state(false)

  // --- the open chat stays bounded while it stays open (#561): at the latest, with nothing on screen or held pointing
  // up the list, the state may cut its oldest messages far above the view (`setShownAtLatest`); scrolled up, or while
  // a reply, edit, panel, jump or flash holds it, it's left whole until you're back down. Scrolling up after a trim
  // pages older ones back in as in any trimmed chat (`maybeLoadOlder`). ---
  const holds = new SvelteSet<symbol>()
  provideTrimHold((key, on) => void (on ? holds.add(key) : holds.delete(key)))
  const atLatest = $derived(
    canTrimShown({
      atBottom, detached, replying: !!replyTo, editingQuote: !!editingQuote, repliesOpen: !!repliesOpen,
      jumping: ui.jump?.channelId === channelId, flashing, backTo: !!backTo, holds: holds.size,
    }),
  )
  // (said again once the shell has marked this chat the open one: its effect may run after this one)
  const isShown = $derived(app.state.shown === channelId)
  $effect(() => {
    const c = channelId
    const at = atLatest && isShown
    untrack(() => (app.state = setShownAtLatest(app.state, c, at)))
  })
  const qotyLive = $derived(!!serverId && !!liveQoty(app.state, serverId, Date.parse(clock.nowIso)))
  function openLeaderboardEntry(m: Message) {
    leaderboardOpen = false
    void jumpTo(m.channel_id, m.id)
  }

  // --- pins (#178): the header's pin button, or a pin line's See pins, opens the chat's pins (a quotes channel's too, #257) ---
  const pinsOn = $derived(takesPins(channel?.kind))
  let pinsOpen = $state(false)
  let pinsBtn = $state<HTMLButtonElement>()
  $effect(() => {
    if (ui.openPins !== channelId) return
    untrack(() => {
      ui.openPins = null
      pinsOpen = true
    })
  })
  function openPinned(messageId: string) {
    pinsOpen = false
    void jumpTo(channelId, messageId)
  }

  const nameOf = $derived(nameOfIn(() => app.state, serverId))

  /** To the latest: a page from higher up (a jump's window) goes back to the present, else to the bottom. */
  function toLatest() {
    back = null
    if (detached) void toPresent()
    else void tick().then(() => list?.scrollTo({ top: list.scrollHeight }))
  }
  function post(text: string, replyToId: string | null, gif: Gif | null = null, files: readonly StagedFile[] = [], tempDays: number | null = null) {
    queueMessage(channelId, text, replyToId, gif, files, tempDays)
    // Sending from higher up takes you to the latest (your message lands there).
    toLatest()
  }
  // A spin you start (the popover, /wheel, Spin again; public or quiet) lands at the latest too, so you see it
  // spin (#270). Someone else's only follows if you're at the bottom already (the stick-to-bottom effect above).
  onMount(() => onOwnSpin((c) => c === channelId && toLatest()))
  // a spin's card is only seen, and only chimes, while this chat is on screen (#271; a voice chat panel can hide)
  provideChatShown(() => panel?.shown ?? true)
  // what slash commands can do in this chat (lib/commands.ts CommandContext)
  const commandContext: CommandContext = {
    spinWheel: (options) => {
      error = ''
      spinQuick(channelId, options).catch((e) => (error = errorText(e)))
    },
    openWheel: (prefill) => composer?.openWheel(prefill),
    openPoll: (prefill) => composer?.openPoll(prefill),
    openPlan: (title) => composer?.openPlan(title),
  }
  // `/plan` only while "Plan something" is on (#387)
  const commands = $derived(planPrefs.on ? COMMANDS : COMMANDS.filter((c) => c.name !== 'plan'))
  function send(text: string, files: StagedFile[] = [], tempDays: number | null = null) {
    // a slash command (`/wheel a, b, c`, lib/commands.ts) runs instead of being sent (#158, #262); with files it's text
    const cmd = files.length ? null : parseCommand(text, commands)
    if (cmd) {
      cmd.command.run(cmd.args, commandContext)
      return
    }
    const r = replyTo?.id ?? null
    replyTo = null
    post(text, r, null, files, tempDays)
  }
  // Send later (#299): the box's text as a reply to whatever is being replied to, posted by the server at `at`
  async function schedule(text: string, at: string) {
    await scheduleMessage(channelId, text, replyTo?.id ?? null, at)
    replyTo = null
  }
  const scheduledHere = $derived(scheduledIn(channelId))
  let scheduledOpen = $state(false)
  let scheduledBtn: HTMLButtonElement | undefined = $state()
  // a GIF from the picker (#58) goes at once, as a reply to whatever is being replied to
  function sendGif(gif: Gif, link: string) {
    const r = replyTo?.id ?? null
    replyTo = null
    post(link, r, gif)
  }

  // A retry keeps its own target and leaves the one being picked for the next message alone.
  function retry(nonce: string) {
    const p = pending.find((x) => x.nonce === nonce)
    if (!p) return
    // with files: the same send again, so what was uploaded stays uploaded (#57)
    if (p.files?.length) return retryFiles(channelId, p)
    app.state = removePending(app.state, channelId, nonce)
    post(p.content, p.reply_to_id, p.gif ?? null)
  }

  // An offered recording sent in this DM (#394) asked for its file in the composer: queued, as a drop would be. One that
  // waited too long (this chat never opened when asked) is dropped instead.
  $effect(() => {
    const r = ui.attachFiles
    const c = composer
    if (!r || r.channelId !== channelId || !c) return
    untrack(() => {
      ui.attachFiles = null
      if (pendingFresh(r.at)) void c.addPaths(r.paths)
    })
  })

  // Files dragged over the chat (#57): it lights up, and a drop queues them in the composer. Tauri reports every file
  // drag over the window (in physical pixels), so only one whose point is on this chat counts, and not with a modal open.
  let dragging = $state(false)
  function onChat(pos: { x: number; y: number }): boolean {
    if (isQuotes || !composer) return false
    const scale = window.devicePixelRatio || 1
    const el = document.elementFromPoint(pos.x / scale, pos.y / scale)
    if (!el || !chan?.contains(el)) return false
    return !document.querySelector('[aria-modal="true"]')
  }
  $effect(() => {
    let off: (() => void) | null = null
    let gone = false
    try {
      void getCurrentWebview()
        .onDragDropEvent((e) => {
          const p = e.payload
          if (p.type === 'enter' || p.type === 'over') dragging = onChat(p.position)
          else if (p.type === 'leave') dragging = false
          else if (p.type === 'drop') {
            dragging = false
            if (onChat(p.position)) void composer?.addPaths(p.paths)
          }
        })
        .then((f) => (gone ? f() : (off = f)), () => {})
    } catch {
      // not in the app's webview (tests without it): no dropping
    }
    return () => {
      gone = true
      off?.()
      dragging = false
    }
  })

  // A quote posted from higher up lands at the latest too.
  function quotePosted() {
    if (detached) void toPresent()
  }
  // A narrow header (small window, side panels open): the search box folds to a magnifier (#97).
  const NARROW_HEAD = 640
  let narrowHead = $state(false)
</script>

<div class="chan" class:panel={!!panel} class:with-replies={!!repliesRoot} bind:this={chan}>
  <div class="head" use:narrowerThan={{ px: NARROW_HEAD, set: (v) => (narrowHead = v) }}>
    {#if panel}
      <Icon name="message" size={16} /><span class="title">Chat</span>
    {:else if notes}
      <Icon name="pencil" size={16} /><span class="title">{title}</span>
    {:else if isPrivate && channel?.kind === 'dm' && others[0]}
      <Avatar id={others[0]} name={title} size={26} presence={presenceOf(app.state, others[0], clock.nowIso)} interactive serverId={null} />
      <span class="title name-room"><Name userId={others[0]} serverId={null} text={title} /></span>
      <!-- the game they're playing (#392), else what they're listening to -->
      {@const playing = playingOf(app.state, others[0])}
      {@const listening = playing ? null : listeningOf(app.state, others[0])}
      {#if playing}<PlayingLine {playing} />{:else if listening}<ListeningLine {listening} />{/if}
    {:else if isPrivate}
      {#if channel?.icon_hash}
        <GroupIcon hash={channel.icon_hash} still={channel.icon_still} size={26} />
      {:else}
        <span class="pile">
          {#each others.slice(0, 3) as u (u)}<Avatar id={u} name={app.state.people[u] ? displayName(app.state, null, u) : '?'} size={22} />{/each}
        </span>
      {/if}
      {#if renaming}
        <!-- svelte-ignore a11y_autofocus -->
        <input class="input input-sm rename" maxlength="64" placeholder={conversationName({ ...app.state, channels: { ...app.state.channels, [channelId]: { ...channel!, name: null } } }, channelId)}
          bind:value={renameValue} autofocus onblur={saveRename}
          onkeydown={(e) => { if (e.key === 'Enter') void saveRename(); if (e.key === 'Escape') renaming = false }} />
      {:else}
        <button class="title editable" data-tip="Rename group" onclick={startRename}>{title}</button>
      {/if}
    {:else}
      <Icon name={isQuotes ? 'quote' : 'hash'} /> <span class="title">{title}</span>
    {/if}
    <span class="grow"></span>
    {#if isQuotes}
      <button class="icon-btn hbtn" class:on={leaderboardOpen} aria-label="Leaderboard" data-tip="Leaderboard" data-menu-toggle aria-haspopup="dialog" aria-expanded={leaderboardOpen}
        onclick={() => (leaderboardOpen = !leaderboardOpen)}><Icon name="trophy" size={17} /></button>
      {#if !qotyLive}<button class="qoty-btn qoty" onclick={onStartQoty}>Start Quote of the Year</button>{/if}
    {/if}
    {#if isPrivate && !notes}
      {#if !inThisCall}
        <button class="icon-btn" aria-label={callGoing ? 'Join call' : 'Start a call'} data-tip={callGoing ? 'Join call' : 'Start a call'} onclick={call}><Icon name="phone" size={17} /></button>
      {/if}
      <button class="icon-btn" aria-label="Add people" data-tip="Add people" onclick={onAddPeople}><Icon name="userPlus" size={17} /></button>
    {/if}
    {#if pinsOn}
      <button bind:this={pinsBtn} class="icon-btn hbtn" class:on={pinsOpen} aria-label={pinsTitle(channel?.kind)} data-tip={pinsTitle(channel?.kind)} data-menu-toggle aria-haspopup="dialog" aria-expanded={pinsOpen}
        onclick={() => (pinsOpen = !pinsOpen)}><Icon name="pin" size={17} /></button>
    {/if}
    {#if !notes}
    <button bind:this={muteBtn} class="icon-btn hbtn" class:on={muted} aria-label={muted ? 'Muted' : 'Mute'} data-tip={muted ? 'Muted' : 'Mute'} data-menu-toggle
      aria-haspopup="menu" aria-expanded={menu === 'mute'}
      onclick={() => (menu = menu === 'mute' ? null : 'mute')}><Icon name={muted ? 'bellOff' : 'bell'} size={17} /></button>
    {/if}
    {#if isPrivate && !notes}
      <button bind:this={moreBtn} class="icon-btn" aria-label="More" aria-haspopup="menu" aria-expanded={menu === 'manage'} data-tip="More" data-menu-toggle
        onclick={() => (menu = menu === 'manage' ? null : 'manage')}><Icon name="dots" size={17} /></button>
    {/if}
    {#if panel}
      <button class="icon-btn" aria-label="Close chat" data-tip="Close" onclick={panel.onClose}><Icon name="x" size={16} /></button>
    {:else}
      <SearchBox {serverId} {channelId} compact={narrowHead} />
    {/if}
    {#if pinsOpen && pinsOn}
      <PinsPopover {channelId} {serverId} from={pinsBtn} onJump={(m) => openPinned(m.id)} onClose={() => (pinsOpen = false)} />
    {/if}
    {#if menu && channel}
      <ConversationMenu {channel} {muted} show={menu} anchor={menu === 'manage' ? moreBtn : muteBtn} onClose={() => (menu = null)} onRename={startRename} {onLeft} />
    {/if}
  </div>
  <!-- not in the chat strip beside a DM or group stream in full view (#51): the call is all around it there -->
  {#if isPrivate && !panel && !notes}<CallBand {channelId} {onVoiceSettings} />{/if}
  <!-- tabindex -1: a place to put the focus back when nothing better is left (not a tab stop) -->
  <div class="list" tabindex="-1" bind:this={list}>
    {#if reachedStart && !from}<div class="start">
      {#if notes}This is the start of your notes. Only you can see them: jot things down, keep links and files.
      {:else if channel?.kind === 'dm'}This is the start of your conversation with {title}.
      {:else if channel?.kind === 'group'}This is the start of {title}.
      {:else if isVoice}This is the start of {title}'s chat.
      {:else}This is the start of #{title}.{/if}
    </div>{/if}
    {#each rows as row (row.kind === 'blocked' ? `blocked:${row.key}` : row.message.id)}
      {#if row.kind === 'blocked'}
        <!-- a run of messages from someone you've blocked (#474): one line, and Show draws them -->
        <div class="blocked-run" data-blocked-run={row.key}>{blockedCountText(row.messages.length)} · <button type="button" class="link" onclick={() => showBlocked(row.key)}>Show</button></div>
      {:else}
      {@const m = row.message}
      {@const i = from + row.index}
      {#if i === newIndex}<div class="newline" role="separator" aria-label="New messages">NEW</div>{/if}
      {#if m.qoty_card && serverId}
        <QotyCard message={m} {serverId} quote={m.qoty_card.message_id ? (byId.get(m.qoty_card.message_id) ?? null) : null} />
      {:else if isQuotes && m.quote}
        <QuoteItem message={m} serverId={serverId ?? ''} meId={app.state.me?.id ?? ''} {nameOf} unsentReplies={unsentReplies[m.id] ?? 0}
          onReply={() => openReplies(m)} onOpenReplies={() => openReplies(m)}
          onEdit={() => (editingQuote = m)} onDelete={() => api.deleteMessage(m.id)} />
      {:else}
      <!-- #845: a message that arrives while you're here rises into place -->
      <!-- ...and one you delete closes its height (marked as you delete it; |global as it sits in this {#if}, gated so a
           channel switch or a trimmed history takes no time) -->
      <div class="row" in:rise={{ on: shouldRise(m, app.state.me?.id, Date.now()) }} out:rise|global={{ on: hasMotion(`gone:${m.id}`) }}>
      <MessageItem message={m} {serverId} name={nameOf(m.author_id)} {nameOf} grouped={'grouped' in row ? row.grouped : groupedWith(messages, i)}
        replyTo={'replyTo' in row ? row.replyTo : m.reply_to_id ? (byId.get(m.reply_to_id) ?? null) : null}
        mine={m.author_id === app.state.me?.id}
        {mentionNames} meId={app.state.me?.id ?? ''}
        onReply={() => (replyTo = m)}
        onEdit={async (c) => { await api.editMessage(m.id, c) }}
        onDelete={() => (markMotion([`gone:${m.id}`]), api.deleteMessage(m.id))} onEditClosed={() => composer?.focus()} />
      </div>
      {/if}
      {/if}
    {/each}
    {#each pendingMessages as pm, i (pm.id)}
      {@const p = pending[i]}
      <div class="row" in:rise>
      <MessageItem message={pm} {serverId} name={nameOf(app.state.me?.id ?? null)} {nameOf} grouped={groupedPending(messages, pendingMessages, i)}
        replyTo={p.reply_to_id ? (byId.get(p.reply_to_id) ?? null) : null} mine
        {mentionNames} meId={app.state.me?.id ?? ''} pending={p} onReply={() => {}} onEdit={async () => {}} onDelete={async () => {}}
        onRetry={() => retry(p.nonce)} onDiscard={() => { discardFiles(p); app.state = removePending(app.state, channelId, p.nonce) }} />
      </div>
    {/each}
    {#if !detached}
      {#each quiet as q (q.spin.id)}<QuietSpinCard card={q} {serverId} />{/each}
    {/if}
  </div>
  <!-- one pill whose words change (not four that swap): it pops in, and out when there's nothing to jump to -->
  {#if backTo || detached || unreadBelow > 0 || farUp}
    <button class="jump" in:pillIn out:pillIn onclick={backTo ? goBack : detached ? toPresent : jump}>{backTo ? 'Back to where you were' : detached ? (unreadHere > 0 ? `${unreadHere} new · Jump to latest` : 'Jump to present') : unreadBelow > 0 ? `${unreadBelow} new · Jump` : 'Jump to present'}</button>
  {/if}
  {#if jumpNotice}<p class="jump-notice" in:rise out:rise role="status">{jumpNotice}</p>{/if}
  {#if dragging}<div class="drop-zone fade-in" aria-hidden="true" out:exitFade><span>Drop files to send them</span></div>{/if}
  <TypingIndicator line={typing} serverId={serverId || null} />
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
  {#if isQuotes}
    <!-- the new-quote composer stays mounted (hidden) while one is edited, so its draft survives -->
    {#key channelId}
      <div class="new-quote" hidden={!!editingQuote}><QuoteComposer {channelId} serverId={serverId ?? ''} onDone={quotePosted} /></div>
    {/key}
    {#if editingQuote}
      {#key editingQuote.id}
        <div class="edit-quote"><QuoteComposer {channelId} serverId={serverId ?? ''} editing={editingQuote} onDone={() => (editingQuote = null)} /></div>
      {/key}
    {/if}
  {:else if channel?.archived_at}
    <!-- archived (#303): read-only for everyone until its owner unarchives it; the server refuses posts anyway -->
    <p class="archived-note" role="status">This channel is archived, so it's read-only.</p>
  {:else if blockedPeer}
    <!-- focusable for its menu key (Shift+F10): Unblock is in that menu -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <p class="archived-note blocked-note" role="status" tabindex="0" data-tip="Right-click to unblock"
      oncontextmenu={(e) => (blockedMenu = personMenuAt(e, blockedPeer, null, e.currentTarget))}
      onkeydown={(e) => { const m = personMenuAt(e, blockedPeer, null, e.currentTarget); if (m) blockedMenu = m }}>You blocked {title}. Unblock to message.</p>
    <PersonMenu menu={blockedMenu} onClose={() => (blockedMenu = null)} />
  {:else}
  {#if scheduledHere.length}
    <div class="sched-line" in:rise out:rise>
      <button bind:this={scheduledBtn} type="button" class="sched-btn" data-menu-toggle aria-haspopup="dialog" aria-expanded={scheduledOpen}
        onclick={() => (scheduledOpen = !scheduledOpen)}><Icon name="clock" size={14} />
        {scheduledHere.length === 1 ? '1 scheduled message' : `${scheduledHere.length} scheduled messages`}{#if scheduledHere.some((x) => x.failed)}<span class="sched-failed"> · couldn't send</span>{/if}</button>
    </div>
  {/if}
  {#if scheduledOpen && scheduledBtn && scheduledHere.length}
    <ScheduledPopover anchor={scheduledBtn} {channelId} onClose={() => (scheduledOpen = false)} />
  {/if}
  <Composer bind:this={composer} draftKey={channelId} placeholder={isPrivate || isVoice ? `Message ${title}` : `Message #${title}`} replyingTo={replyTo ? nameOf(replyTo.author_id) : null} replyingToId={replyTo?.author_id ?? null}
    onCancelReply={() => (replyTo = null)} onSend={send} onTyping={() => void api.sendTyping(channelId)} {mentionables} {serverId} wheelChannel={channelId} pollChannel={channelId} planChannel={channelId} inviteChannel={isPrivate && !notes ? channelId : null} {commands} onSendGif={sendGif} {stageNudge} files
    onSchedule={schedule} scheduledCount={scheduledHere.length} onShowScheduled={() => (scheduledOpen = true)} />
  {/if}
  {#if repliesRoot}
    <div class="replies-slot" in:slideEdge={{ side: 'right' }} out:slideEdge={{ side: 'right' }}>
      {#key repliesRoot.id}
        <RepliesPanel root={repliesRoot} serverId={serverId ?? ''} onClose={closeReplies} onEditQuote={() => (editingQuote = repliesRoot)} />
      {/key}
    </div>
  {/if}
  <!-- the quotes leaderboard (#410): a panel down the right, over the chat and the replies panel, under the header -->
  {#if leaderboardOpen && serverId}
    <Leaderboard {serverId} onOpen={openLeaderboardEntry} onClose={() => (leaderboardOpen = false)} />
  {/if}
</div>

<style>
  .chan { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .archived-note { margin: 0 16px 16px; padding: 12px 14px; border-radius: var(--radius-md); background: var(--bg-1); color: var(--text-2); font-size: 14px; text-align: center; }
  /* the replies panel sits on the right (RepliesPanel, absolutely placed); the channel keeps the rest */
  .chan { position: relative; --replies-w: min(380px, 45%); }
  .chan.with-replies { padding-right: var(--replies-w); }
  /* the replies panel's box, which slides in from the right on opening only (#845; a thread switch re-keys inside it) */
  .replies-slot { position: absolute; top: 0; right: 0; bottom: 0; width: var(--replies-w); z-index: 3; }
  /* the slot is already the panel's width: `--replies-w` is a % of the chat, so it mustn't apply again inside it (review) */
  .replies-slot > :global(.replies-panel) { width: 100%; }
  .head { height: 52px; flex-shrink: 0; padding: 0 18px; display: flex; align-items: center; gap: 10px; border-bottom: 1px solid var(--bg-3); color: var(--text-3); }
  .head { position: relative; }
  /* as the voice chat panel (#226): the replies panel's header, a close button at its end */
  .chan.panel .head { padding: 0 12px 0 18px; gap: 8px; }
  .title { color: var(--text); font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .editable { border: 0; background: none; padding: 2px 4px; margin-left: -4px; border-radius: var(--radius-xs); font: inherit; font-size: 15px; font-weight: 600; color: var(--text); }
  .editable:hover { background: var(--bg-3); }
  .rename { min-width: 220px; font-weight: 600; }
  .pile { display: flex; }
  .pile :global(.av) { box-shadow: 0 0 0 2px var(--ring); }
  .pile :global(.av + .av) { margin-left: -7px; }
  .grow { flex: 1; }
  .hbtn.on { background: var(--bg-3); color: var(--text); }
  /* the shared .qoty-btn, at this header's 30px */
  .qoty { height: 30px; padding: 0 12px; }
  .newline { display: flex; align-items: center; gap: 8px; margin: 6px 18px; color: var(--danger); font-size: 11px; font-weight: 700; letter-spacing: .04em; }
  .newline::before, .newline::after { content: ''; flex: 1; height: 1px; background: var(--danger); opacity: .6; }
  .jump { align-self: center; margin-top: -40px; position: relative; z-index: 2; padding: 6px 12px; border: 0; border-radius: var(--radius-xl); background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 700; box-shadow: var(--shadow-1); }
  .list { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 0 8px; display: flex; flex-direction: column; }
  .list:focus { outline: none; } /* focused only from code, as a fallback: no ring */
  .start { padding: 16px 18px; color: var(--text-3); font-size: 13px; }
  /* a run of messages from someone you've blocked (#474) */
  .blocked-run { margin: 2px 18px; padding: 6px 10px; border-radius: var(--radius-sm); color: var(--text-3); font-size: 13px; }
  .blocked-run .link { border: 0; padding: 0; background: none; color: var(--accent-text); font: inherit; cursor: pointer; }
  .blocked-run .link:hover { text-decoration: underline; }
  /* Send later (#299): this chat's scheduled messages, a quiet line above the box */
  .sched-line { padding: 0 18px 4px; }
  .sched-btn { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-3); font: inherit; font-size: 12px; }
  .sched-btn:hover, .sched-btn[aria-expanded='true'] { background: var(--bg-3); color: var(--text); }
  .sched-failed { color: var(--danger-text); }
  .error-text { margin: 0 18px 4px; }
  /* a jumped-to message: a fading highlight, or a static outline under reduced motion */
  .list :global(.jump-flash) { animation: jump-flash 3s ease-out; }
  .list :global(.jump-flash.still) { animation: none; outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  /* held for a second (the view is still settling after a switch), then fades */
  @keyframes jump-flash {
    0%, 35% { background: var(--accent-strong); }
    100% { background: transparent; }
  }
  .jump-notice { margin: 0 18px 4px; color: var(--text-3); font-size: 13px; }
  /* files dragged over the chat (#57), as over a clips channel */
  .drop-zone { position: absolute; inset: 8px; z-index: 4; display: grid; place-items: center; border: 2px dashed var(--focus-ring); border-radius: var(--radius); background: var(--veil); pointer-events: none; }
  .drop-zone span { padding: 8px 16px; border-radius: var(--radius-md); background: var(--bg-2); color: var(--text); font-size: 15px; font-weight: 600; }
</style>

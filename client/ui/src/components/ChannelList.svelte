<script lang="ts">
  // A server's channel list (#54): the uncategorised channels on top (no heading), then each category with its
  // heading. An older server without categories shows today's four kind sections, each with its own +.
  // Structure (the drag action, #55, relies on it): `.list` > `.cat.top` (rows) and one `.cat[data-category=<id>]`
  // per category (legacy sections: `.cat` without data-category), each `.label` heading then its rows `[data-channel]`.
  // Members drag rows and category headings to reorder (lib/drag.ts); legacy sections and non-members don't drag.
  // With your own order (#304, the server menus' "Arrange channels just for me") drags and moves change only yours.
  // Archived channels (#303) sit apart at the bottom, in a collapsed `.archived` group that doesn't drag; the channels
  // you've hidden (#426, kept in your own order) sit above it in a `.hidden` group built the same way.
  import { tick, untrack } from 'svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import type { Channel } from '../lib/protocol/Channel'
  import type { Category } from '../lib/protocol/Category'
  import { app, clock, ui } from '../lib/store.svelte'
  import { isBlocked } from '../lib/blocks'
  import { arranges, hasPersonalOrder, hiddenChannels, resetPersonalOrder, savePersonalOrder, setChannelHidden } from '../lib/channelOrder.svelte'
  import { callRoster, isMember, serverVoiceTip, type Occupant } from '../lib/selectors'
  import { stageShareIn } from '../lib/state'
  import { stageCard } from '../lib/stageShare'
  import Avatar from './Avatar.svelte'
  import { userOf } from '../lib/selectors'
  import { ringColorOf, speakCss } from '../lib/speakingRing'
  import { nameBg } from '../lib/theme.svelte'
  import Name from './Name.svelte'
  import { api, errorText } from '../lib/tauri'
  import { chatBadge, isMuted } from '../lib/conversations'
  import { isCollapsed, setCollapsed, toggleSection } from '../lib/sidebarSections.svelte'
  import { applyOrder, orderFromPersonal, categoryMoveText, channelMoveText, moveCategory as placeCategory, moveChannel as placeChannel, orderOf, sidebarLayout, stepCategory, stepChannel, type Order, type Section } from '../lib/layout'
  import { cancelDrag, sortableList, type Drop } from '../lib/drag'
  import { drafts, saveOrder } from '../lib/layoutDraft.svelte'
  import { categoryUi } from '../lib/categoryUi.svelte'
  import LiveBadge from './LiveBadge.svelte'
  import ParticipantMenu from './ParticipantMenu.svelte'
  import ChannelMenu from './ChannelMenu.svelte'
  import CategoryMenu from './CategoryMenu.svelte'
  import DeleteChannelDialog from './DeleteChannelDialog.svelte'
  import ChannelSettingsDialog from './ChannelSettingsDialog.svelte'
  import { menuPoint } from '../lib/participantMenu'
  import { bumpOnRise, hasMotion, markMotion, pillIn, rise } from '../lib/motion'
  import { fadeOn } from '../lib/motionOn.svelte'
  import { selfVoice, voice, voiceApi } from '../lib/voice.svelte'
  import { hoverPrefetch } from '../lib/hoverPrefetch'

  let {
    serverId,
    activeChannelId,
    voiceChannelId,
    speaking,
    onSelect,
    onJoinVoice,
    onOpenChat = () => {},
    onMessage,
    onVoiceSettings,
  }: {
    serverId: string
    activeChannelId: string | null
    voiceChannelId: string | null
    speaking: Set<string>
    onSelect: (id: string) => void
    onJoinVoice: (id: string) => void
    /** A voice channel's chat icon (#226): its stage with the chat open. */
    onOpenChat?: (id: string) => void
    onMessage: (userId: string) => void
    onVoiceSettings: () => void
  } = $props()

  type Kind = 'text' | 'quotes' | 'clips' | 'builds' | 'voice'
  const ICON: Record<string, IconName> = { text: 'hash', quotes: 'quote', clips: 'film', builds: 'hammer', voice: 'speaker' }
  /** The kind picker in a category's new-channel field. */
  const KINDS: { kind: Kind; label: string }[] = [
    { kind: 'text', label: 'Text' }, { kind: 'quotes', label: 'Quotes' }, { kind: 'clips', label: 'Clips' }, { kind: 'builds', label: 'Builds' }, { kind: 'voice', label: 'Voice' },
  ]
  const PLACEHOLDER: Record<Kind, string> = { text: 'new-channel', quotes: 'new-quotes', clips: 'new-clips', builds: 'new-builds', voice: 'Channel name' }
  /** An older server's kind sections: each + makes its own kind. */
  const LEGACY_ADD: Record<Kind, { icon: IconName; label: string }> = {
    text: { icon: 'plus', label: 'text' }, quotes: { icon: 'quote', label: 'quotes' }, clips: { icon: 'film', label: 'clips' }, builds: { icon: 'hammer', label: 'builds' }, voice: { icon: 'plus', label: 'voice' },
  }

  const self = $derived(selfVoice())
  // Your own order (#304), when you have one, is drawn over the server's layout; otherwise a reorder of the server's
  // being saved shows at once, drawn over it.
  const layout = $derived.by(() => {
    const l = sidebarLayout(app.state, serverId)
    const own = app.state.channelOrders[serverId]
    if (arranges(own) && l.live) return applyOrder(l, orderFromPersonal(own))
    const draft = drafts.byServer[serverId]
    return draft && l.live ? applyOrder(l, draft) : l
  })
  /** Your own order is in force (#304): moves change only yours, never the server's layout. */
  const personal = $derived(hasPersonalOrder(serverId) && layout.live)
  /** Save a move to your own order; a refusal says why (the list goes back). */
  const savePersonal = (next: Order) => savePersonalOrder(serverId, next).catch((e: unknown) => (ui.notice = errorText(e)))
  const resetPersonal = () => void resetPersonalOrder(serverId).catch((e: unknown) => (ui.notice = errorText(e)))
  /** The channels you've hidden (#426): drawn in the Hidden group, not in their place (which the order keeps). */
  const hiddenIds = $derived(new Set(hiddenChannels(serverId)))
  const hiddenList = $derived([...layout.top, ...layout.sections.flatMap((x) => x.channels)].filter((c) => hiddenIds.has(c.id)))
  // Who's in voice is only shown to people who've joined the server.
  const member = $derived(isMember(app.state, serverId))
  /** Members of a server with categories may reorder and manage them. */
  const arrange = $derived(member && layout.live)
  const order = (): Order => orderOf(layout)

  // Join tokens are fetched when the pointer rests on a voice channel, not while it sweeps past.
  const prefetch = hoverPrefetch((id) => voiceApi.prefetch(id))
  /** Hover and focus both start a prefetch; the channel you're already in needs no token. */
  const restOn = (id: string) => { if (member && id !== voiceChannelId) prefetch.enter(id) }
  /** The occupant's ring colour (#651): their pick, static here at 22px whatever their style. */
  const speakOf = (userId: string) => {
    const u = userOf(app.state, userId)
    return speakCss(u, ringColorOf(u), nameBg('side'))
  }
  const mutedForMe = (userId: string) => !!voice.localMutes[userId] && userId !== app.state.me?.id
  /** A voice row is a button: its label is all a screen reader reads, so it carries the state too. */
  const occupantLabel = (p: Occupant) =>
    [isBlocked(app.state, p.userId) ? "Blocked person, can't hear" : p.name, mutedForMe(p.userId) && 'muted for you', lowerFirst(serverVoiceTip(app.state, serverId, p)) ?? (p.deafened ? 'deafened' : p.muted && 'muted')].filter(Boolean).join(', ')
  const lowerFirst = (t: string | null) => (t ? t[0].toLowerCase() + t.slice(1) : null)
  $effect(() => () => prefetch.cancel())

  // the voice occupant under the pointer: its avatar animates
  let hoveredOccupant = $state<string | null>(null)
  /** The voice row whose chat icon is under the pointer (#230): its row keeps the hover look (they're siblings). */
  let chatHover = $state<string | null>(null)

  // Who just came into a voice channel (#219): their row opens its height with a brief highlight (a leaver's closes,
  // out:rise, #845). Only a change to a roster already on screen counts, so opening a server doesn't flash everyone
  // already in its calls. Keys are `channel:user`; the class goes once the entrance has played.
  const ARRIVAL_MS = 1500
  let arrived = $state<Record<string, true>>({})
  const seen = new Map<string, Set<string>>()
  const rosters = $derived(
    member
      ? Object.values(app.state.channels).filter((c) => c.server_id === serverId && c.kind === 'voice').map((c) => [c.id, callRoster(app.state, serverId, c.id, self).map((p) => p.userId)] as const)
      : [],
  )
  // before the rows redraw, so an arrival's row knows it's one as it enters (#845)
  $effect.pre(() => {
    const now = rosters
    untrack(() => {
      // another server's channels are off screen: coming back to them is a fresh look, not a run of arrivals
      const shown = new Set(now.map(([c]) => c))
      for (const c of [...seen.keys()]) if (!shown.has(c)) seen.delete(c)
      for (const [channel, ids] of now) {
        const before = seen.get(channel)
        if (before) for (const u of ids) if (!before.has(u)) markArrived(`${channel}:${u}`)
        seen.set(channel, new Set(ids))
      }
    })
  })
  const arrivalTimers = new Set<ReturnType<typeof setTimeout>>()
  function markArrived(key: string) {
    arrived = { ...arrived, [key]: true }
    const t = setTimeout(() => {
      arrivalTimers.delete(t)
      const { [key]: _done, ...rest } = arrived
      arrived = rest
    }, ARRIVAL_MS)
    arrivalTimers.add(t)
  }
  $effect(() => () => arrivalTimers.forEach(clearTimeout))

  // inline "new channel" field, under a section's heading: a category's has a kind picker, a legacy section's makes
  // its own kind
  let adding = $state<{ key: string; category: string | null } | null>(null)
  let addKind = $state<Kind>('text')
  let draft = $state('')
  let addError = $state('')

  function startAdd(key: string, category: Category | null, kind: Kind | null) {
    adding = { key, category: category?.id ?? null }
    addKind = kind ?? 'text'
    draft = ''
    addError = ''
  }
  async function submitAdd(e: KeyboardEvent) {
    if (e.key === 'Escape') adding = null
    if (e.key !== 'Enter' || !adding) return
    const { category } = adding
    const kind = addKind
    const name = tidyName(kind, draft)
    if (!name) return
    markMotion([`new:${serverId}:${name}`])
    try {
      const c = category ? await api.createChannel(serverId, kind, name, category) : await api.createChannel(serverId, kind, name)
      adding = null
      if (kind !== 'voice') onSelect(c.id)
    } catch (err) {
      addError = errorText(err)
    }
  }
  /** Focus leaving the field and its kind picker cancels it. */
  function addFocusOut(e: FocusEvent) {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) adding = null
  }
  /** The kind picker is a radio group: the arrow keys choose and move along it. */
  function kindKey(e: KeyboardEvent, i: number) {
    if (e.key === 'Escape') {
      e.preventDefault()
      adding = null
      return
    }
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const j = (i + step + KINDS.length) % KINDS.length
    addKind = KINDS[j].kind
    ;(e.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role=radio]')[j]?.focus()
  }
  const focus = (el: HTMLInputElement) => el.focus()
  /** Text, quotes and clips names read nicer as lower-case-with-dashes, like Discord; voice keeps its case. */
  const tidyName = (kind: string, name: string) => (kind !== 'voice' ? name.trim().toLowerCase().replace(/\s+/g, '-') : name.trim())

  // a channel row's own menu: right-click, or Shift+F10 / the menu key on the focused row
  let chanMenu = $state<{ channel: Channel; x: number; y: number; opener: HTMLElement } | null>(null)
  let chanError = $state('')
  function openChanMenu(c: Channel, e: MouseEvent | KeyboardEvent, anchor: HTMLElement) {
    chanError = ''
    // outside the server a voice channel has nothing to offer
    chanMenu = c.kind === 'voice' && !member ? null : { channel: c, ...menuPoint(e, anchor), opener: anchor }
  }
  /** Alt+Up / Alt+Down: -1 / 1, else 0. */
  const altStep = (e: KeyboardEvent) => (!e.altKey ? 0 : e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0)
  function rowKey(e: KeyboardEvent, c: Channel) {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      openChanMenu(c, e, e.currentTarget as HTMLElement)
    }
    const dir = altStep(e)
    if (dir && arrange) {
      e.preventDefault()
      moveChannel(c.id, dir)
    }
  }

  // Moving with the keyboard or the menus (dragging's other way, #54): the order is saved for everyone, shown at once
  // as a draft; focus stays on what moved (its element is new once it's in another section).
  async function refocus(selector: string) {
    await tick()
    listEl?.querySelector<HTMLElement>(selector)?.focus()
  }
  const headingSelector = (categoryId: string) => `.cat[data-category="${categoryId}"] > .label button.section`
  /** Save a keyboard / menu move and keep focus on what moved: now, and again if a refusal snaps the list back (its
   *  element may be re-created) while focus hasn't gone anywhere else. */
  function saveMove(next: Order, selector: string) {
    void (personal ? savePersonal(next) : saveOrder(serverId, next)).then(() => {
      if (!document.activeElement || document.activeElement === document.body) void refocus(selector)
    })
    void refocus(selector)
  }
  /** The polite live region's text (#197): where a keyboard or menu move put what moved. Cleared first, so the same
   *  words twice are still read. */
  let moveSaid = $state('')
  async function sayMove(text: string) {
    moveSaid = ''
    await tick()
    moveSaid = text
  }
  function moveChannel(id: string, dir: -1 | 1) {
    const next = stepChannel(order(), id, dir)
    if (!next) return
    const c = app.state.channels[id]
    if (c) {
      const catName = (cid: string) => layout.sections.find((x) => x.category?.id === cid)?.name ?? ''
      void sayMove(channelMoveText(next, c, catName))
    }
    // in or into a collapsed category: it opens, so the move shows and the row doesn't vanish from under you
    const to = next.cats.find((c) => c.channels.includes(id))?.id
    if (to) setCollapsed(`cat:${to}`, false)
    saveMove(next, `.row[data-channel="${id}"]`)
  }
  /** Move to category (#55), the channel menu's: where it can go (no category, then each category in order), the one
   *  it's in ticked. None on an older server, outside it, or for an archived channel (it isn't in the order). */
  function moveTargets(c: Channel): { id: string | null; name: string; current: boolean }[] | undefined {
    if (!arrange || c.archived_at) return undefined
    const cats = layout.sections.filter((x) => x.category)
    if (!cats.length) return undefined
    const o = order()
    if (!o.top.includes(c.id) && !o.cats.some((x) => x.channels.includes(c.id))) return undefined
    return [
      { id: null, name: 'No category', current: o.top.includes(c.id) },
      ...cats.map((x) => ({ id: x.category!.id, name: x.name, current: !!o.cats.find((k) => k.id === x.category!.id)?.channels.includes(c.id) })),
    ]
  }
  /** Put a channel at the end of a category (or of the uncategorised channels at the top), saved like a keyboard move. */
  function moveToCategory(id: string, to: string | null) {
    const o = order()
    const index = to === null ? o.top.length : (o.cats.find((x) => x.id === to)?.channels.length ?? 0)
    const next = placeChannel(o, id, { category: to, index })
    if (JSON.stringify(next) === JSON.stringify(o)) return
    const c = app.state.channels[id]
    if (c) {
      const catName = (cid: string) => layout.sections.find((x) => x.category?.id === cid)?.name ?? ''
      void sayMove(channelMoveText(next, c, catName))
    }
    if (to) setCollapsed(`cat:${to}`, false)
    saveMove(next, `.row[data-channel="${id}"]`)
  }
  function moveCategory(id: string, dir: -1 | 1) {
    const next = stepCategory(order(), id, dir)
    if (!next) return
    const cat = layout.sections.find((x) => x.category?.id === id)?.category
    if (cat) void sayMove(categoryMoveText(next, cat))
    saveMove(next, headingSelector(id))
  }

  // Dragging (#55): the drop is saved like a keyboard move, as a draft shown at once (the drag action clears its
  // transforms in the same frame this renders).
  function dropped(d: Drop): boolean {
    const o = order()
    let next: Order
    if (d.kind === 'category') next = placeCategory(o, d.id, d.index)
    else {
      let { category, index } = d.to
      const key = category ? `cat:${category}` : null
      // a collapsed category shows only some of its rows, and hidden channels (#426) aren't drawn in theirs: the drop
      // is after the drawn row above it
      const rows = (category ? layout.sections.find((x) => x.category?.id === category)?.channels : layout.top) ?? []
      const all = rows.filter((c) => c.id !== d.id)
      const above = all.filter((c) => drawn(c, key))[index - 1]
      index = above ? all.indexOf(above) + 1 : 0
      // and a collapsed one opens, so the row doesn't vanish from under you
      if (key && isCollapsed(key)) setCollapsed(key, false)
      next = placeChannel(o, d.id, { category, index })
    }
    if (JSON.stringify(next) === JSON.stringify(o)) return false
    // your own order (#304): only yours changes; else made from the list as it was when the drag began, a save on
    // that revision (refused if it's gone since)
    if (personal) void savePersonal(next)
    else void saveOrder(serverId, next, dragFrom?.revision)
    return true
  }

  // A drag measured the list as it was when it began. Someone else's change meanwhile (the list on screen is no
  // longer that one) cancels it: everything eases back, nothing is saved against geometry that's gone. A change of
  // revision that leaves the list as it was (our own save landing) doesn't: the drop goes on the new revision.
  let dragging = $state(false)
  let dragFrom: { revision: number; order: string } | null = null
  const heldRevision = () => app.state.layouts[serverId]?.revision ?? 0
  $effect(() => {
    if (!dragging) return
    const revision = heldRevision()
    const shown = JSON.stringify(orderOf(layout))
    untrack(() => {
      if (!dragFrom || revision === dragFrom.revision && shown === dragFrom.order) return
      if (shown === dragFrom.order) dragFrom.revision = revision
      else if (listEl) cancelDrag(listEl)
    })
  })
  const dragOpts = {
    enabled: () => arrange,
    onDrop: dropped,
    onHoverSection: (key: string) => setCollapsed(key, false),
    onStart: () => {
      dragFrom = { revision: heldRevision(), order: JSON.stringify(order()) }
      dragging = true
    },
    onEnd: () => {
      dragFrom = null
      dragging = false
    },
  }

  // a category heading's menu (members, categories only): right-click, or Shift+F10 / the menu key on the heading
  let catMenu = $state<{ category: Category; x: number; y: number; opener: HTMLElement } | null>(null)
  function headingKey(e: KeyboardEvent, sec: Section) {
    if (!arrange || !sec.category) return
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      chanError = ''
      catMenu = { category: sec.category, ...menuPoint(e, e.currentTarget as HTMLElement), opener: e.currentTarget as HTMLElement }
    }
    const dir = altStep(e)
    if (dir) {
      e.preventDefault()
      moveCategory(sec.category.id, dir)
    }
  }
  function headingMenu(e: MouseEvent, sec: Section) {
    if (!arrange || !sec.category) return
    e.preventDefault()
    chanError = ''
    catMenu = { category: sec.category, ...menuPoint(e, e.currentTarget as HTMLElement), opener: e.currentTarget as HTMLElement }
  }

  // renaming a category happens in its heading, as a channel's does in its row
  let renamingCat = $state<string | null>(null)
  let catValue = $state('')
  let catError = $state('')
  let catSaving = false
  function startCatRename(c: Category) {
    renamingCat = c.id
    catValue = c.name
    catError = ''
  }
  async function endCatRename(id: string, refocusHeading: boolean) {
    if (renamingCat !== id) return
    renamingCat = null
    if (refocusHeading) await refocus(headingSelector(id))
  }
  /** Enter saves (and keeps the field if refused); leaving the field saves too, unless it was refused. */
  async function saveCatRename(c: Category, fromKey: boolean) {
    if (renamingCat !== c.id || catSaving) return
    if (!fromKey && catError) return void endCatRename(c.id, false)
    const name = catValue.trim()
    if (!name || name === c.name) return void endCatRename(c.id, fromKey)
    catSaving = true
    try {
      await api.renameCategory(c.id, name)
      await endCatRename(c.id, fromKey)
    } catch (err) {
      catError = errorText(err)
    } finally {
      catSaving = false
    }
  }
  function catRenameKey(e: KeyboardEvent, c: Category) {
    if (e.key === 'Enter') void saveCatRename(c, true)
    if (e.key === 'Escape') {
      e.preventDefault()
      void endCatRename(c.id, true)
    }
  }

  // "Create category" (the server menus): a heading-styled field at the end of the list
  let newCat = $state<{ serverId: string } | null>(null)
  let catDraft = $state('')
  let newCatError = $state('')
  $effect(() => {
    const asked = categoryUi.create
    if (!asked) return
    // another server's (its list isn't showing): dropped, so it can't pop open later, out of context. The menus that
    // ask switch to the server first, so its list is showing by now.
    if (asked.serverId !== serverId) return untrack(() => void (categoryUi.create = null))
    untrack(() => {
      newCat = { serverId }
      catDraft = ''
      newCatError = ''
      categoryUi.create = null
    })
  })
  async function newCatKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      newCat = null
    }
    if (e.key !== 'Enter') return
    const name = catDraft.trim()
    if (!name) return
    try {
      await api.createCategory(serverId, name)
      newCat = null
    } catch (err) {
      newCatError = errorText(err)
    }
  }

  // renaming a channel happens in its row
  let renaming = $state<string | null>(null)
  let renameValue = $state('')
  let renameError = $state('')
  let renameSaving = false
  function startRename(c: Channel) {
    renaming = c.id
    renameValue = c.name ?? ''
    renameError = ''
  }
  /** Back to the row; from the keyboard, focus goes back to it too (the field it had is gone). */
  async function endRename(id: string, refocusRow: boolean) {
    if (renaming !== id) return
    renaming = null
    if (refocusRow) await refocus(`.row[data-channel="${id}"]`)
  }
  /** Enter saves (and keeps the field if refused); leaving the field saves too, unless it was refused. */
  async function saveRename(c: Channel, fromKey: boolean) {
    if (renaming !== c.id || renameSaving) return
    if (!fromKey && renameError) return void endRename(c.id, false)
    const name = tidyName(c.kind, renameValue)
    if (!name || name === c.name) return void endRename(c.id, fromKey)
    renameSaving = true
    try {
      await api.renameChannel(c.id, name)
      await endRename(c.id, fromKey)
    } catch (err) {
      renameError = errorText(err)
    } finally {
      renameSaving = false
    }
  }
  function renameKey(e: KeyboardEvent, c: Channel) {
    if (e.key === 'Enter') void saveRename(c, true)
    if (e.key === 'Escape') {
      e.preventDefault()
      void endRename(c.id, true)
    }
  }
  let deleting = $state<Channel | null>(null)
  // a voice channel's settings (#75), from its menu
  let settingsOf = $state<Channel | null>(null)
  let listEl = $state<HTMLElement>()
  // Deleted meanwhile (by anyone): its menu, rename, field or dialog has nothing left to act on.
  $effect(() => {
    const has = (id: string) => !!app.state.channels[id]
    if (chanMenu && !has(chanMenu.channel.id)) chanMenu = null
    if (deleting && !has(deleting.id)) deleting = null
    if (settingsOf && !has(settingsOf.id)) settingsOf = null
    if (renaming && !has(renaming)) renaming = null
    const cats = new Set((app.state.layouts[serverId]?.categories ?? []).map((c) => c.id))
    if (catMenu && !cats.has(catMenu.category.id)) catMenu = null
    if (renamingCat && !cats.has(renamingCat)) renamingCat = null
    if (adding?.category && !cats.has(adding.category)) adding = null
  })

  // the participant menu for someone in a voice channel (right-click, click, or the menu key on the focused row)
  let menu = $state<{ channelId: string; userId: string; x: number; y: number; opener: HTMLElement } | null>(null)
  function openMenu(channelId: string, userId: string, e: MouseEvent | KeyboardEvent, anchor: HTMLElement) {
    // clicking the opener again closes its menu
    if (e.type === 'click' && menu?.opener === anchor) menu = null
    else menu = { channelId, userId, ...menuPoint(e, anchor), opener: anchor }
  }
  function occupantKey(e: KeyboardEvent, channelId: string, p: { userId: string; pending: boolean }) {
    if (e.target !== e.currentTarget || p.pending) return
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey) || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openMenu(channelId, p.userId, e, e.currentTarget as HTMLElement)
    }
  }
  /** In a collapsed section only these rows stay: the channel you're on, unread unmuted ones, and the voice channel
   *  you're in. The top area has no heading, so it never collapses. */
  // The Archived group (#303): collapsed until opened (here, for this session); the channel you have open shows in it
  // anyway. Its rows don't drag, and their menus move nothing (archived channels aren't in the order).
  let archivedOpen = $state<Record<string, boolean>>({})
  // The Hidden group (#426), the same way; a mention still shows its channel, as do the one you have open and the
  // voice channel you're in.
  let hiddenOpen = $state<Record<string, boolean>>({})
  const hiddenShown = (c: Channel) =>
    !!hiddenOpen[serverId] || c.id === activeChannelId || (c.kind === 'voice' && c.id === voiceChannelId) || (app.state.reads[c.id]?.mentions ?? 0) > 0
  // A category (or Archived) opening or closing (#849): its rows open or close their height. Marked for just that
  // toggle, so a server switch, a filter or someone else's change still swaps at once. The transitions are |global
  // (a row sits inside the snippet's own {#if}s, so a local one would never play) but gated: unmarked, they take no
  // time and hold nothing. Rows stay the category's direct children, as dragging needs.
  function fold(ids: string[], toggle: () => void) {
    markMotion(ids.map((id) => `fold:${id}`), 600)
    toggle()
  }
  const folding = (id: string) => hasMotion(`fold:${id}`)
  // ...and a channel you just made, deleted, archived or unarchived (#850): marked here and in its menus and dialog
  // (`fold:<id>`), or for one you're making, by its name, as it may arrive before the reply that gives its id
  const moving = (c: Channel) => folding(c.id) || hasMotion(`new:${c.server_id}:${c.name}`)
  /** Someone left this call (not the list going for a server switch: their old server's roster still has them). */
  // only while its server is still here: one you left, were removed from or that was deleted takes its list with it at once (review)
  const leftCall = (c: Channel, userId: string) =>
    app.state.servers.some((s) => s.id === c.server_id) && !callRoster(app.state, c.server_id ?? serverId, c.id, self).some((p) => p.userId === userId)
  const shown = (c: Channel, key: string | null) =>
    !key || !isCollapsed(key) || c.id === activeChannelId ||
    (c.kind === 'voice' && c.id === voiceChannelId) || ((app.state.reads[c.id]?.unread ?? 0) > 0 && !isMuted(app.state, c, clock.nowIso))
  /** Drawn in its place: not hidden (#426), and shown if its section is collapsed. */
  const drawn = (c: Channel, key: string | null) => !hiddenIds.has(c.id) && shown(c, key)
  // another server's channels settle in from a little faded, as a pane's new view does (#855): the same list, so a
  // drag or a fold under way isn't lost
  fadeOn(() => listEl, () => serverId)
</script>

{#snippet heading(sec: Section, first: boolean)}
  {@const open = !isCollapsed(sec.key)}
  {#if sec.category && renamingCat === sec.category.id}
    {@const cat = sec.category}
    <div class="label caption-label renaming" class:first>
      <input class="input input-sm grow" use:focus bind:value={catValue} maxlength="64" aria-label="Rename category {cat.name}"
        onkeydown={(e) => catRenameKey(e, cat)} onblur={() => void saveCatRename(cat, false)} />
    </div>
    {#if catError}<small class="error-text" role="alert">{catError}</small>{/if}
  {:else}
    <div class="label caption-label" class:first>
      <button type="button" class="section" aria-expanded={open} aria-haspopup={arrange && sec.category ? 'menu' : undefined}
        onclick={() => fold(sec.channels.map((c) => c.id), () => toggleSection(sec.key))} oncontextmenu={(e) => headingMenu(e, sec)} onkeydown={(e) => headingKey(e, sec)}>
        <span class="caret" class:shut={!open}><Icon name="chevron" size={11} /></span>{sec.name}
      </button>
      {#if member && sec.kind}
        {@const k = sec.kind as Kind}
        <button class="add" aria-label="Create {LEGACY_ADD[k].label} channel" onclick={() => startAdd(sec.key, null, k)}><Icon name={LEGACY_ADD[k].icon} size={14} /></button>
      {:else if arrange && sec.category}
        {@const cat = sec.category}
        <button class="add" aria-label="Create channel in {sec.name}" onclick={() => startAdd(sec.key, cat, null)}><Icon name="plus" size={14} /></button>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet addField(sec: Section)}
  {#if sec.kind}
    <!-- an older server's section: one kind, as before categories -->
    <input class="input input-sm new" use:focus bind:value={draft} onkeydown={submitAdd} onblur={() => (adding = null)} placeholder={PLACEHOLDER[sec.kind as Kind]} maxlength="64" aria-label="New {sec.kind} channel name" />
  {:else}
    <div class="new new-row" onfocusout={addFocusOut}>
      <input class="input input-sm grow" use:focus bind:value={draft} onkeydown={submitAdd} placeholder={PLACEHOLDER[addKind]} maxlength="64" aria-label="New channel name" />
      <div class="kinds" role="radiogroup" aria-label="Channel kind">
        {#each KINDS as k, i (k.kind)}
          <!-- a press keeps focus in the name field (it would leave the field and cancel it) -->
          <button type="button" class="add" role="radio" aria-checked={addKind === k.kind} aria-label={k.label} data-tip={k.label} tabindex={addKind === k.kind ? 0 : -1}
            onmousedown={(e) => e.preventDefault()} onclick={() => (addKind = k.kind)} onkeydown={(e) => kindKey(e, i)}><Icon name={ICON[k.kind]} size={14} /></button>
        {/each}
      </div>
    </div>
  {/if}
  {#if addError}<small class="error-text">{addError}</small>{/if}
{/snippet}

{#snippet renameField(c: Channel, icon: IconName)}
  <div class="row renaming">
    <span class="ico"><Icon name={icon} size={17} /></span>
    <input class="input input-sm grow" use:focus bind:value={renameValue} maxlength="64" aria-label="Rename {c.kind === 'voice' ? c.name : `#${c.name}`}"
      onkeydown={(e) => renameKey(e, c)} onblur={() => void saveRename(c, false)} />
  </div>
  {#if renameError}<small class="error-text" role="alert">{renameError}</small>{/if}
{/snippet}

{#snippet channelRow(c: Channel, icon: IconName)}
  {@const read = app.state.reads[c.id]}
  {@const muted = isMuted(app.state, c, clock.nowIso)}
  {#if renaming === c.id}
    {@render renameField(c, icon)}
  {:else}
  <button class="row" in:rise|global={{ on: moving(c) }} out:rise|global={{ on: moving(c) }} class:active={c.id === activeChannelId} class:unread={(read?.unread ?? 0) > 0 && !muted} class:muted aria-haspopup="menu" data-channel={c.id}
    onclick={() => onSelect(c.id)}
    oncontextmenu={(e) => { e.preventDefault(); openChanMenu(c, e, e.currentTarget) }} onkeydown={(e) => rowKey(e, c)}>
    <span class="ico"><Icon name={icon} size={17} /></span><span class="grow">{c.name}</span>
    {#if muted}<span class="mic"><Icon name="bellOff" size={14} /></span>{/if}
    {#if read?.mentions}<span class="count-pill" in:pillIn out:pillIn use:bumpOnRise={read.mentions}>{read.mentions}</span>{/if}
  </button>
  {/if}
{/snippet}

{#snippet voiceRow(c: Channel)}
  {@const people = member ? callRoster(app.state, serverId, c.id, self) : []}
  {@const badge = chatBadge(app.state, c, clock.nowIso)}
  {@const stage = stageShareIn(app.state, c.id)}
  {@const party = app.state.watchParties[c.id]}
  {#if renaming === c.id}
    {@render renameField(c, 'speaker')}
  {:else}
  <button class="row" in:rise|global={{ on: moving(c) }} out:rise|global={{ on: moving(c) }} class:active={c.id === activeChannelId} class:live={c.id === voiceChannelId} class:with-chat={member} class:hover={chatHover === c.id} aria-current={c.id === voiceChannelId ? 'true' : undefined} aria-haspopup={member ? 'menu' : undefined} data-channel={c.id}
    data-tip={c.id === voiceChannelId ? 'You’re here' : `Join ${c.name}`}
    onmouseenter={() => restOn(c.id)} onfocus={() => restOn(c.id)}
    onmouseleave={() => prefetch.leave(c.id)} onblur={() => prefetch.leave(c.id)}
    onclick={() => { prefetch.cancel(); onJoinVoice(c.id) }} ondblclick={() => onSelect(c.id)}
    oncontextmenu={(e) => { e.preventDefault(); openChanMenu(c, e, e.currentTarget) }} onkeydown={(e) => rowKey(e, c)}>
    <span class="ico"><Icon name="speaker" size={17} /></span><span class="grow">{c.name}</span>
    <!-- something shared to its stage (#277, #234), for people outside the call. Text, not Spotify's icon: theirs has
         to be at least 21px (#196), too big beside the row's 14-17px icons -->
    {#if stage}<span class="on-stage" data-tip="On the stage: {stageCard(stage, '', Date.parse(clock.nowIso)).title}">Spotify</span>{/if}
    <!-- a YouTube watch party on in it (#384) -->
    {#if party}<span class="on-stage watching" data-tip="Watch party: {party.title ?? 'a YouTube video'}">📺 watching</span>{/if}
    {#if isMuted(app.state, c, clock.nowIso)}<span class="mic"><Icon name="bellOff" size={14} /></span>{/if}
    {#if people.length}<span class="count">{people.length}</span>{/if}
  </button>
  {#if member}
    <!-- its chat (#226): beside the row, not in it (a button can't hold one); drawn over the row's end, and it moves
         with the row in a drag (lib/drag.ts, .row-side). Unreads show here, not on the name (that's who's in it). -->
    <button type="button" class="chat-btn row-side" in:rise|global={{ on: moving(c) }} out:rise|global={{ on: moving(c) }} class:lit={badge.mentions > 0 || badge.unread} aria-label="Open chat for {c.name}{badge.label}" data-tip="Open chat"
      onpointerenter={() => (chatHover = c.id)} onpointerleave={() => { if (chatHover === c.id) chatHover = null }}
      onclick={() => onOpenChat(c.id)}>
      <Icon name="message" size={14} />
      {#if badge.mentions}<span class="count-pill chat-pill" in:pillIn use:bumpOnRise={badge.mentions}>{badge.mentions}</span>{:else if badge.unread}<span class="chat-dot"></span>{/if}
    </button>
  {/if}
  {/if}
  {#each people as p (p.userId)}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="occupant" in:rise|global={{ on: !!arrived[`${c.id}:${p.userId}`] || moving(c) }} out:rise|global={{ on: moving(c) || leftCall(c, p.userId) }} class:arrived={arrived[`${c.id}:${p.userId}`]} class:pending={p.pending} role="button" tabindex="0" data-menu-toggle aria-haspopup="menu" aria-label={occupantLabel(p)} data-user={p.userId}
      oncontextmenu={(e) => { e.preventDefault(); if (!p.pending) openMenu(c.id, p.userId, e, e.currentTarget) }}
      onclick={(e) => { if (!p.pending) openMenu(c.id, p.userId, e, e.currentTarget) }}
      onkeydown={(e) => occupantKey(e, c.id, p)}
      onpointerenter={() => (hoveredOccupant = p.userId)} onpointerleave={() => { if (hoveredOccupant === p.userId) hoveredOccupant = null }}>
      <span class="ring" class:speaking={speaking.has(p.userId)} style:--speak={speakOf(p.userId)}><Avatar id={p.userId} name={p.name} size={22} hovered={() => hoveredOccupant === p.userId} /></span>
      <!-- someone you've blocked (#474): not their name, and you can't hear them -->
      <span class="grow name-room">{#if isBlocked(app.state, p.userId)}<span class="blocked-name">Blocked person · can't hear</span>{:else}<Name userId={p.userId} {serverId} interactive={false} surface="side" />{/if}</span>
      {#if p.pending}
        <span class="joining">Joining…</span><span class="spinner" role="progressbar" aria-label="Joining"></span>
      {:else}
        <LiveBadge channelId={c.id} userId={p.userId} />
        <!-- the row's label says these (a button's content isn't read): the icons are decoration -->
        {#if mutedForMe(p.userId)}<span class="flag for-me" data-tip="Muted for you (they don't know)"><Icon name="speakerOff" size={14} /></span>{/if}
        {#if serverVoiceTip(app.state, serverId, p)}<span class="flag server" data-tip={serverVoiceTip(app.state, serverId, p)}><Icon name={p.serverDeafenedBy ? 'headphonesOff' : 'micOff'} size={12} /></span>
        {:else if p.deafened}<span class="flag" data-tip="Deafened"><Icon name="headphonesOff" size={14} /></span>
        {:else if p.muted}<span class="flag" data-tip="Muted"><Icon name="micOff" size={14} /></span>{/if}
      {/if}
    </div>
  {/each}
{/snippet}

{#snippet chan(c: Channel)}
  {#if c.kind === 'voice'}{@render voiceRow(c)}{:else}{@render channelRow(c, ICON[c.kind] ?? 'hash')}{/if}
{/snippet}

<!-- always in the page: a region added along with its text often isn't read -->
<p class="sr-only" aria-live="polite" data-moves>{moveSaid}</p>
{#if personal}
  <!-- your own order (#304): moves change only yours; Reset goes back to the server's -->
  <div class="mine" data-personal-order>
    <span>Your own order</span>
    <button type="button" class="link" onclick={resetPersonal}>Reset to server order</button>
  </div>
{/if}
<div class="list" bind:this={listEl} use:sortableList={dragOpts}>
  <div class="cat top">
    {#each layout.top as c (c.id)}{#if drawn(c, null)}{@render chan(c)}{/if}{/each}
  </div>
  {#each layout.sections as sec, i (sec.key)}
    <div class="cat" data-category={sec.category?.id}>
      {@render heading(sec, i === 0 && layout.top.length === 0)}
      {#if adding?.key === sec.key}{@render addField(sec)}{/if}
      {#each sec.channels as c (c.id)}{#if drawn(c, sec.key)}{@render chan(c)}{/if}{/each}
    </div>
  {/each}
  {#if hiddenList.length}
    {@const open = !!hiddenOpen[serverId]}
    <!-- styled like Archived -->
    <div class="archived" data-hidden-channels>
      <div class="label caption-label">
        <button type="button" class="section" aria-expanded={open} onclick={() => fold(hiddenList.map((c) => c.id), () => (hiddenOpen = { ...hiddenOpen, [serverId]: !open }))}>
          <span class="caret" class:shut={!open}><Icon name="chevron" size={11} /></span>Hidden
        </button>
        <span class="n">{hiddenList.length}</span>
      </div>
      {#each hiddenList as c (c.id)}{#if hiddenShown(c)}{@render chan(c)}{/if}{/each}
    </div>
  {/if}
  {#if layout.archived.length}
    {@const open = !!archivedOpen[serverId]}
    <div class="archived" data-archived>
      <div class="label caption-label">
        <button type="button" class="section" aria-expanded={open} onclick={() => fold(layout.archived.map((c) => c.id), () => (archivedOpen = { ...archivedOpen, [serverId]: !open }))}>
          <span class="caret" class:shut={!open}><Icon name="chevron" size={11} /></span>Archived
        </button>
        <span class="n">{layout.archived.length}</span>
      </div>
      {#each layout.archived as c (c.id)}{#if open || c.id === activeChannelId}{@render channelRow(c, 'hash')}{/if}{/each}
    </div>
  {/if}
  {#if newCat?.serverId === serverId}
    <div class="label caption-label new-cat" class:first={layout.top.length === 0 && layout.sections.length === 0}>
      <input class="input input-sm grow" use:focus bind:value={catDraft} maxlength="64" placeholder="New category" aria-label="New category name"
        onkeydown={newCatKey} onblur={() => (newCat = null)} />
    </div>
    {#if newCatError}<small class="error-text" role="alert">{newCatError}</small>{/if}
  {/if}
  {#if chanError}<small class="error-text" role="alert">{chanError}</small>{/if}
</div>
{#if chanMenu}
  {@const c = chanMenu.channel}
  {#key chanMenu}<ChannelMenu channel={c} {member} x={chanMenu.x} y={chanMenu.y} opener={chanMenu.opener} onClose={() => (chanMenu = null)}
    onRename={() => startRename(c)} onDelete={() => (deleting = c)} onJoin={() => onJoinVoice(c.id)} onError={(m) => (chanError = m)} onSettings={() => (settingsOf = c)}
    categories={moveTargets(c)} onMoveTo={(to) => moveToCategory(c.id, to)}
    hidden={c.archived_at ? undefined : hiddenIds.has(c.id)} onHide={(hide) => setChannelHidden(serverId, c.id, hide)} />{/key}
{/if}
{#if catMenu}
  {@const cat = catMenu.category}
  {#key catMenu}<CategoryMenu category={cat} x={catMenu.x} y={catMenu.y} opener={catMenu.opener} onClose={() => (catMenu = null)}
    canMoveUp={!!stepCategory(order(), cat.id, -1)} canMoveDown={!!stepCategory(order(), cat.id, 1)}
    onCreateChannel={() => startAdd(`cat:${cat.id}`, cat, null)} onRename={() => startCatRename(cat)}
    onMoveUp={() => moveCategory(cat.id, -1)} onMoveDown={() => moveCategory(cat.id, 1)} onError={(m) => (chanError = m)} />{/key}
{/if}
{#if deleting}
  <DeleteChannelDialog channel={deleting} onClose={() => (deleting = null)} />
{/if}
{#if settingsOf}
  <ChannelSettingsDialog channel={settingsOf} onClose={() => (settingsOf = null)} />
{/if}
{#if menu}
  {#key menu}<ParticipantMenu channelId={menu.channelId} {serverId} userId={menu.userId} x={menu.x} y={menu.y} opener={menu.opener} {onMessage} {onVoiceSettings} onClose={() => (menu = null)} />{/key}
{/if}

<style>
  .mine { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 18px 0; font-size: 12px; color: var(--text-3); }
  .link { border: 0; padding: 0; background: none; color: var(--accent-text); font: inherit; cursor: pointer; }
  .link:hover { text-decoration: underline; }
  .list { position: relative; flex: 1; padding: 8px; display: flex; flex-direction: column; gap: 2px; overflow-y: auto; }
  /* dragging (#55, lib/drag.ts): transforms only. What makes room slides; the lifted item follows the pointer (no
     transition) until it's dropped or sent back (returning); the frame a drop renders in has no transitions at all. */
  .list:global(.dragging) { user-select: none; touch-action: none; cursor: grabbing; }
  .list:global(.dragging) :global(*) { cursor: grabbing; }
  .list :global(.shift) { transition: transform var(--dur) var(--ease); }
  .list :global(.lifted) { position: relative; z-index: 2; background: var(--bg-2); box-shadow: var(--shadow-1); transition: none; }
  .list :global(.cat.lifted) { border-radius: var(--radius-sm); }
  .list :global(.lifted.returning) { transition: transform var(--dur) var(--ease); }
  .list:global(.settling) :global(*) { transition: none !important; }
  .list :global(.drop-line) { position: absolute; top: 0; left: 8px; right: 8px; height: 2px; border-radius: var(--radius-xs); background: var(--accent); pointer-events: none; z-index: 1; transition: transform var(--dur-fast) var(--ease); }
  /* a section: its heading, then its rows (the top area has no heading, and nothing to show when empty) */
  .cat { display: flex; flex-direction: column; gap: 2px; }
  .cat.top:empty { display: none; }
  /* archived channels (#303): their own group at the bottom, quieter than the rest */
  .archived { display: flex; flex-direction: column; gap: 2px; }
  .archived .row { color: var(--text-3); }
  .archived .row:hover, .archived .row.active { color: var(--text-2); }
  .archived .n { font-weight: 500; }
  .label { padding: 16px 10px 6px; }
  .label { display: flex; align-items: center; justify-content: space-between; }
  .label.first { padding-top: 12px; }
  .label.renaming, .label.new-cat { padding-left: 4px; padding-right: 4px; }
  /* the heading's name hides and shows the section; shown upper-case, stored as typed */
  .section { display: flex; align-items: center; gap: 4px; padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit; cursor: pointer; }
  .section:hover { color: var(--text-2); }
  .caret { display: flex; transition: transform var(--dur) var(--ease); }
  .caret.shut { transform: rotate(-90deg); }
  .add { width: 20px; height: 20px; border: 0; border-radius: var(--radius-xs); background: transparent; color: var(--text-3); display: grid; place-items: center; padding: 0; flex-shrink: 0; }
  .add:hover { color: var(--text); background: var(--bg-2); }
  .add[aria-checked='true'] { background: var(--bg-3); color: var(--text); }
  .new { margin: 2px 4px; }
  .new-row { display: flex; align-items: center; gap: 4px; }
  .kinds { display: flex; gap: 2px; }
  .row.renaming { padding-right: 4px; }
  .row.renaming:hover { background: transparent; }
  .error-text { padding: 0 10px; }
  .row { min-height: 34px; padding: 0 10px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-row); display: flex; align-items: center; gap: 8px; text-align: left; font-size: 14px; }
  .row:hover, .row.hover { background: var(--bg-2); color: var(--text); }
  /* background and colour only: a bolder weight would widen the name */
  .row.active { background: var(--bg-3); color: var(--text); }
  /* the voice channel you're in (#220): bold, its speaker in the brand accent (the tab and Home carry .call-here) */
  .row.live { color: var(--text); font-weight: 600; }
  .row.live .ico { color: var(--accent-text); }
  .ico { color: var(--text-3); display: flex; }
  .grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .count { font-size: 11px; color: var(--text-3); }
  .on-stage { font-size: 11px; font-weight: 600; color: var(--text-2); white-space: nowrap; }
  .watching { color: var(--accent-text); }
  /* a voice channel's chat icon (#226): over the row's end (its 34px, less 4px each side), shown while the row is
     hovered, focused or open, and always while its chat has something new */
  .row.with-chat { padding-right: 38px; }
  .chat-btn { position: relative; z-index: 1; align-self: flex-end; width: 26px; height: 26px; margin: -32px 6px 4px 0; padding: 0; border: 0; border-radius: var(--radius-xs); background: transparent; color: var(--text-3); display: grid; place-items: center; opacity: 0; --ring: var(--bg-1); }
  .row:hover + .chat-btn, .row.hover + .chat-btn, .row:focus-visible + .chat-btn, .row.active + .chat-btn, .chat-btn:hover, .chat-btn:focus-visible, .chat-btn.lit { opacity: 1; }
  .row:hover + .chat-btn { --ring: var(--bg-2); }
  .row.active + .chat-btn { --ring: var(--bg-3); }
  .chat-btn:hover { color: var(--text); background: var(--bg-3); --ring: var(--bg-3); }
  .chat-btn.lit { color: var(--text-2); }
  .chat-dot { position: absolute; top: 3px; right: 3px; width: 7px; height: 7px; border-radius: 50%; background: var(--text); box-shadow: 0 0 0 2px var(--ring); }
  .chat-pill { position: absolute; top: -4px; right: -6px; box-shadow: 0 0 0 2px var(--ring); }
  .occupant { cursor: default; border-radius: var(--radius-sm); min-height: 30px; padding: 0 8px 0 38px; display: flex; align-items: center; gap: 9px; font-size: 13px; color: var(--text-2); }
  /* the ring snaps with speaking, as the voice tile's border does (no box-shadow transition: a repaint per frame) */
  .ring { display: flex; flex-shrink: 0; border-radius: 50%; }
  .ring.speaking { box-shadow: 0 0 0 2px var(--ring), 0 0 0 4px var(--speak); }
  .occupant:hover { background: var(--bg-2); }
  /* someone just joined (#219): the row slides in and fades up, and a soft accent wash behind it fades away. The
     wash is its own layer whose opacity fades (no background repaint per frame); the row's own paint stays on top. */
  .occupant { position: relative; isolation: isolate; }
  .occupant::before { content: ''; position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: var(--accent-soft); opacity: 0; pointer-events: none; }
  .occupant.arrived::before { background: var(--accent-soft); animation: occupant-glow calc(var(--dur-slow) * 6) var(--ease-exit); }
  @keyframes occupant-glow { from { opacity: 1; } }
  /* a paused window or a stream would hold the row on its invisible first frame: it just appears */
  :global(.streaming) .occupant.arrived, :global(.streaming) .occupant.arrived::before, :global(.unfocused) .occupant.arrived, :global(.unfocused) .occupant.arrived::before { animation: none; }
  @media (prefers-reduced-motion: reduce) { .occupant.arrived, .occupant.arrived::before { animation: none; } }
  .occupant.pending { opacity: .6; }
  .joining { font-size: 11px; color: var(--text-2); }
  .blocked-name { color: var(--text-3); font-style: italic; }
  .flag { color: var(--danger-text); display: flex; }
  .flag.for-me { color: var(--warn-text); }
  /* the server's mute (#140), not theirs: a filled badge */
  .flag.server { background: var(--danger); color: var(--on-danger); border-radius: 5px; padding: 2px; }
  .row.unread { color: var(--text); font-weight: 600; }
  .row.muted { opacity: .5; }
  .mic { color: var(--text-3); display: grid; }
</style>

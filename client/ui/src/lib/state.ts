// The app's single source of truth, as pure functions over plain data so they're easy to test.
// The reactive wrapper lives in store.svelte.ts.
import { TYPING_STOP_GUARD_MS } from './typingLine'
import type { CallInfo } from './protocol/CallInfo'
import type { DmLayout } from './protocol/DmLayout'
import type { PersonDnd } from './protocol/PersonDnd'
import type { ServerStatus } from './protocol/ServerStatus'
import type { Block } from './protocol/Block'
import type { GameInvite } from './protocol/GameInvite'
import type { InboxFilter } from './protocol/InboxFilter'
import type { ChannelOrder } from './protocol/ChannelOrder'
import type { Category } from './protocol/Category'
import type { Channel } from './protocol/Channel'
import type { Gif } from './protocol/Gif'
import type { ServerLayout } from './protocol/ServerLayout'
import type { ClipFacets } from './protocol/ClipFacets'
import type { BuildFacets } from './protocol/BuildFacets'
import { buildsOnEvent, withMyBuildView, type BuildFeed } from './builds'
import { NO_CUSTOM_STATUS } from './customStatus'
import type { ClipView } from './protocol/ClipView'
import type { CustomEmoji } from './protocol/CustomEmoji'
import type { Sound } from './protocol/Sound'
import type { Event } from './protocol/Event'
import type { Game } from './protocol/Game'
import type { Member } from './protocol/Member'
import type { Message } from './protocol/Message'
import type { NotifyLevelPref } from './protocol/NotifyLevelPref'
import type { PinnedMessage } from './protocol/PinnedMessage'
import type { Poll } from './protocol/Poll'
import type { Plan } from './protocol/Plan'
import type { Mute } from './protocol/Mute'
import type { Person } from './protocol/Person'
import type { OwnStatus } from './protocol/OwnStatus'
import type { MyCustomStatus } from './protocol/MyCustomStatus'
import type { PresenceStatus } from './protocol/PresenceStatus'
import type { Profile } from './protocol/Profile'
import type { QotyEvent } from './protocol/QotyEvent'
import type { ReadState } from './protocol/ReadState'
import type { Ready } from './protocol/Ready'
import type { ServerSnapshot } from './protocol/ServerSnapshot'
import type { Server } from './protocol/Server'
import type { SpeakerLink } from './protocol/SpeakerLink'
import type { StreamInfo } from './protocol/StreamInfo'
import type { StageShare } from './protocol/StageShare'
import type { WatchParty } from './protocol/WatchParty'
import type { User } from './protocol/User'
import type { VoiceMember } from './protocol/VoiceMember'
import type { ServerVoiceMod } from './protocol/ServerVoiceMod'
import { feedKey, matchesFilter, type ClipFilter } from './clips'
import type { ClipJob } from './tauri'

/** A winner card's text once its quote is deleted: the server writes exactly this (`quotes::on_delete`). */
export function deletedWinnerContent(year: number): string {
  return `Quote of the Year ${year}: a deleted quote`
}

export type ConnState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'too_many_devices'
  | 'logged_out'
  | 'update_required'
  | { rate_limited: number } // seconds until the next attempt

/** A message we've sent but the server hasn't confirmed yet (optimistic UI / offline outbox). */
/** A file going with a pending message (#57): its staged id (what a retry sends again) and what its chip shows. */
export type PendingFile = { id: string; name: string; size: number; kind: string; preview: string | null; /** #289 */ spoiler?: boolean; /** #311 */ viewOnce?: boolean }
export type Pending = {
  nonce: string; content: string; reply_to_id: string | null; /** The quote this answers (a reply lives in that quote's thread, not the channel list). */ thread_root_id: string | null; status: 'pending' | 'failed'; created_at: string
  /** A GIF from the picker (#58); `content` is its GIPHY link. */
  gif?: Gif
  /** Files going with it (#57): uploaded by the core before the message is sent. */
  files?: PendingFile[]
  /** A temporary send's days (slice 2). */
  temp_days?: number | null
}

export type AppState = {
  me: User | null
  servers: Server[]
  channels: Record<string, Channel>
  members: Record<string, Member[]> // serverId -> members
  dmMembers: Record<string, string[]> // channelId -> userIds
  voice: Record<string, VoiceMember[]> // channelId -> who's in it
  messages: Record<string, Message[]> // channelId -> oldest..newest
  pending: Record<string, Pending[]> // channelId -> unsent
  typing: Record<string, Record<string, number>> // channelId -> userId -> expiresAt (ms)
  /** channelId -> userId -> when their message last landed (ms), held for TYPING_STOP_GUARD_MS (#652): a Typing of theirs
   *  arriving within that is one sent before the message that overtook it, and brings no ghost indicator back. */
  typingStops: Record<string, Record<string, number>>
  /** The channel whose messages view is open (the shell's active channel, `setShownChannel`), if known. Live messages for
   *  any other channel are kept to what leaving it keeps (`trimHistory`), so a channel never opened in a session that
   *  runs for days doesn't hold every message ever posted there. Absent (unknown): nothing is trimmed. */
  shown?: string | null
  /** The open chat (`shown`) while its view says it may be trimmed (`setShownAtLatest`, #561): scrolled to the latest,
   *  with nothing held above (no reply, edit, replies panel, jump or flash). Only then are its oldest messages cut past
   *  `SHOWN_TRIM_AT`, down to `SHOWN_KEEP`; scrolled up it grows until you come back down. Absent: never trimmed. */
  trimmable?: string
  /** Which channels have had their latest page fetched (cleared on every Ready so we backfill,
   * except a detached window's). `end`: the list reaches the latest message (false for a window
   * into the past, from a jump). `missed`: live messages a detached list didn't take in (oldest
   * first, the newest MISSED_CAP); the list isn't at the latest until it holds those still there.
   * `missedMore`: older ones were dropped from `missed`, so one more page is fetched to be sure. */
  history: Record<string, History>
  conn: ConnState
  people: Record<string, Person> // userId -> person (presence, as the server lets you see it; status always set here)
  /** Your own status and DND end (#45): from Ready and StatusChanged, your sessions only. */
  myStatus: OwnStatus
  /** Your own custom status, when it clears and your recent ones (#152): from Ready and MyCustomStatusChanged. */
  myCustomStatus: MyCustomStatus
  /** The people you appear offline to (#45), yours only. */
  appearOfflineTo: string[]
  /** The people whose going live you're notified of (#60), yours only, in the order you added them. */
  liveNotify: string[]
  /** Your server rail order (#185): server ids, first to last (lib/serverOrder.ts). */
  serverOrder: string[]
  /** Your conversation list's pins and categories (#305), yours only, on every device: from Ready and
   *  DmLayoutChanged (lib/dmLayout.ts). */
  dmLayout: DmLayout
  /** Per-person Do Not Disturb (#310): whose messages don't alert you, yours only, on every device. From Ready and
   *  PersonDndChanged; a timed one past its `until` counts as off (lib/personDnd.ts). */
  personDnd: PersonDnd[]
  /** Hide what I'm playing (#436): the people who never get your game activity, yours only, on every device. From
   *  Ready and ActivityHiddenChanged. */
  activityHidden: string[]
  /** Your own status in each server where it differs from your main one (#154), yours only, on every device. From
   *  Ready and MyServerStatusesChanged. */
  myServerStatuses: ServerStatus[]
  /** The people you've blocked (#474), each with how they show, yours only, on every device. From Ready and
   *  BlocksChanged (lib/blocks.ts). */
  blocks: Block[]
  /** Bumped per server when the invites you can see in it change (#80, InvitesChanged, yours only): an open Invites
   *  pane asks again. */
  invitesRev: Record<string, number>
  /** Bumped per server when who's banned from it changes (#80, BansChanged, its owner's only): an open Bans pane asks
   *  again. */
  bansRev: Record<string, number>
  /** Your saved inbox filters (#307), in order, on every device: from Ready and InboxFiltersChanged. */
  inboxFilters: InboxFilter[]
  /** Your own channel list orders (#304), by server id, yours only, on every device: from Ready and
   *  ChannelOrderChanged. A server without one shows the server's order (lib/layout.ts `personalLayout`). */
  channelOrders: Record<string, ChannelOrder>
  /** Plan reminders (#399): whether plans' reminder lines ping you, on every device (the server leaves you out of
   *  them when off). From Ready and PlanRemindersChanged; on when the server doesn't say. */
  planReminders: boolean
  /** channelId -> the call going on in that DM or group (#50), from Ready and CallStarted / CallEnded. */
  calls: Record<string, CallInfo>
  profiles: Record<string, Profile> // userId -> opened profile (cache)
  roleColors: Record<string, Record<string, string>> // serverId -> userId -> role colour (empty until the roles push)
  /** userId -> the name you gave them that only you see (from Ready and your own events; never anyone else's). */
  privateNicks: Record<string, string>
  reads: Record<string, ReadState> // channelId -> your private read point + counts
  mutes: Mute[]
  /** Your notification levels (#195): only the ones you picked (lib/conversations.ts `notifyLevel`). */
  notifyLevels: NotifyLevelPref[]
  hidden: Record<string, true> // closed conversations
  latest: Record<string, Message> // DM/group channelId -> newest message
  streams: Record<string, Record<string, StreamInfo>> // channelId -> userId -> live stream
  customEmoji: Record<string, CustomEmoji> // id -> emoji; deleted ones stay (hash null) so old messages render a chip
  frequentEmoji: string[] // your most-used reaction keys, best first
  sounds: Record<string, Sound> // id -> soundboard sound, every server you can see
  soundFavourites: string[] // sound ids you starred, in the order you starred them
  frequentSounds: string[] // your most-played sound ids, best first
  /** serverId -> userId -> their server mute / deafen in force (#140); absent = neither. */
  serverVoice: Record<string, Record<string, ServerVoiceMod>>
  /** Quote id -> its replies, oldest..newest (replies never join `messages`). A thread is held while its panel is
   * open (fetched, and live replies join it); otherwise only live mentions of you that are counted are kept, so
   * their delete can take them back out of the count. */
  threads: Record<string, Message[]>
  /** Quote id -> whether its fetched replies reach the thread's start. Present only while the thread is fetched
   * (live replies alone don't set this); cleared on every Ready and when its panel closes. */
  threadStart: Record<string, boolean>
  /** Quote id -> the newest reply you've seen, from ThreadSeen events (the root may not be loaded). */
  threadSeen: Record<string, string>
  /** Replies known deleted, so a repeated delete event can't lower a count twice. Kept while their quote is
   * loaded (trimming the quote away drops them). */
  goneReplies: Record<string, { channel: string; root: string }> // reply id -> where it was
  /** The quote whose replies panel is open, kept current by events like a loaded one, so the panel's pinned
   * copy stays live after the quote leaves its channel's list (a jump, "Jump to present"). */
  openRoot: Message | null
  qoty: Record<string, QotyEvent> // serverId -> its latest Quote of the Year vote (open, or ended and reopenable)
  speakerLinks: Record<string, SpeakerLink[]> // serverId -> plain names linked to members
  games: Record<string, Game[]> // serverId -> its games, by name
  clipViews: Record<string, ClipView> // channelId -> your view (absent = the wall)
  /** A clips channel's feeds by `feedKey` (cleared on every Ready: a viewed feed is fetched again). They are not
   * the text channel's `messages`/`history`; a clip's replies still live in `threads`. */
  clipFeeds: Record<string, ClipFeed>
  clipFacets: Record<string, ClipFacets> // channelId -> filter chips
  /** A builds channel's feeds by `buildFeedKey` (#617; cleared on every Ready, like `clipFeeds`). */
  buildFeeds: Record<string, BuildFeed>
  /** A builds channel's per-game counts, with and without archived builds (`buildFacetsOf`). */
  buildFacets: Record<string, BuildFacets>
  clipJobs: Record<string, ClipJob> // job id -> clip being sent (a cancelled one is removed; a posted one stays a moment)
  /** serverId -> its categories in order and the layout revision they're from (#54). A server missing here is an
   *  older one without categories: its list shows the four kind sections. Where channels sit is on the channels. */
  layouts: Record<string, { revision: number; categories: Category[] }>
  /** channelId -> its pins, newest pin first (#178): present once the pins popover fetched them, then kept live by
   *  events. Cleared on every Ready (the popover fetches again). */
  pins: Record<string, PinnedMessage[]>
  /** channelId -> the Spotify shares on its stage, oldest first (#234; one per channel today). */
  stageShares: Record<string, StageShare[]>
  /** channelId -> its YouTube watch party, while one is on (#384). */
  watchParties: Record<string, WatchParty>
}

export type ClipFeed = { channelId: string; filter: ClipFilter; items: Message[] /* newest first */; start: boolean; loading: boolean; /** Clips deleted while a page was being fetched (it may still carry them). */ gone?: string[] }

/** Clips per page of a feed (the server's page size). */
export const CLIP_PAGE = 30

/** `resume` (a list held from before a reconnect, not yet reloaded; #329): the newest of its contiguous messages, those
 *  paged in before. Live messages that joined it since may sit beyond a hole after it. Once it reloaded into a window
 *  paged forward, where the view lands when next drawn: `openAt` the first new message (with the NEW line over it), or
 *  `toLatest` (your own message came meanwhile: you're at the latest, like sending from a jump's window). */
export type History = {
  loaded: boolean
  start: boolean
  end: boolean
  missed?: string[]
  missedMore?: true
  resume?: string
  openAt?: string
  toLatest?: true
}

/** Most missed live messages a detached list keeps track of. Pages are contiguous, so a list that
 * holds a kept one holds every older one too; the oldest are dropped first. */
export const MISSED_CAP = 200

export const TYPING_TTL_MS = 6000
export { TYPING_STOP_GUARD_MS }

/** A layout as the server sent it, with what an older server leaves out filled in (#185: no pinned order). */
export const fullDmLayout = (l: DmLayout | null | undefined): DmLayout =>
  l ? { ...l, pinned_order: l.pinned_order ?? [] } : { categories: [], placements: [], pinned_order: [] }

export function emptyState(): AppState {
  return { me: null, servers: [], channels: {}, members: {}, dmMembers: {}, voice: {}, messages: {}, pending: {}, typing: {}, typingStops: {}, history: {}, conn: 'connecting', people: {}, myStatus: { status: 'online', dnd_until: null }, myCustomStatus: { current: null, until: null, recent: [] }, appearOfflineTo: [], liveNotify: [], serverOrder: [], dmLayout: { categories: [], placements: [], pinned_order: [] }, personDnd: [], activityHidden: [], myServerStatuses: [], blocks: [], invitesRev: {}, bansRev: {}, inboxFilters: [], channelOrders: {}, planReminders: true, calls: {}, profiles: {}, roleColors: {}, privateNicks: {}, reads: {}, mutes: [], notifyLevels: [], hidden: {}, latest: {}, streams: {}, customEmoji: {}, frequentEmoji: [], sounds: {}, soundFavourites: [], frequentSounds: [], serverVoice: {}, threads: {}, threadStart: {}, threadSeen: {}, goneReplies: {}, openRoot: null, qoty: {}, speakerLinks: {}, games: {}, clipViews: {}, clipFeeds: {}, clipFacets: {}, buildFeeds: {}, buildFacets: {}, clipJobs: {}, layouts: {}, pins: {}, stageShares: {}, watchParties: {} }
}

/** `all` with `m` in force, or without that person's entry once neither is (#140). */
function withServerVoice(all: AppState['serverVoice'], m: ServerVoiceMod): AppState['serverVoice'] {
  const { [m.user_id]: _old, ...rest } = all[m.server_id] ?? {}
  const people = m.muted_by || m.deafened_by ? { ...rest, [m.user_id]: m } : rest
  const { [m.server_id]: _srv, ...others } = all
  return Object.keys(people).length ? { ...others, [m.server_id]: people } : others
}

/** A person's status as sent; older servers send none, so it goes by `online`. */
function presenceStatus(status: PresenceStatus | undefined, online: boolean): PresenceStatus {
  return status ?? (online ? 'online' : 'offline')
}

export function applyReady(s: AppState, r: Ready): AppState {
  // Servers are private (#80): only the ones you're in. A server from before the lockdown still lists every server;
  // the others are dropped here, with everything in them, so both look the same.
  const me = r.me.id
  const mine = new Set(r.members.filter((m) => m.members.some((x) => x.user.id === me)).map((m) => m.server_id))
  let next = readyState(s, r)
  for (const srv of r.servers) if (!mine.has(srv.id)) next = serverDeleted(next, srv.id)
  return next
}

/** A channel of a kind this client doesn't know (a kind added after it, #617) is never shown anywhere. */
const knownKind = (c: Channel) => c.kind !== 'unknown'

function readyState(s: AppState, r: Ready): AppState {
  const channels = Object.fromEntries(r.channels.filter(knownKind).map((c) => [c.id, c]))
  // Keep history we've already paged in, for channels that still exist.
  const messages = Object.fromEntries(Object.entries(s.messages).filter(([id]) => id in channels))
  // A detached window (a jump into the past) stays as it is: it pages forward to the latest from its
  // bottom. Clearing its marker would merge the latest page into it, leaving a gap.
  // Any other loaded chat is reloaded when next shown (#329): its marker stays, not loaded, so the view knows it holds
  // messages paged in before (to go on from, or to replace) and whether they reach the channel's start.
  const history = Object.fromEntries(
    Object.entries(s.history).flatMap(([id, h]): [string, History][] => {
      if (!(id in channels)) return []
      if (h.end === false) return [[id, h]]
      const list = messages[id] ?? []
      if (!list.length) return []
      // (a second Ready before it reloaded: live messages since the first may be beyond a hole)
      const resume = (!h.loaded && h.resume) || list[list.length - 1].id
      return [[id, { loaded: false, start: h.start, end: true, resume }]]
    }),
  )
  const pending = Object.fromEntries(Object.entries(s.pending).filter(([id]) => id in channels))
  return {
    ...s,
    me: r.me,
    profiles: {}, // a ProfileUpdated may have been missed while away: open cards refetch
    servers: r.servers,
    channels,
    members: Object.fromEntries(r.members.map((m) => [m.server_id, m.members])),
    dmMembers: Object.fromEntries(r.dm_members.map((d) => [d.channel_id, d.user_ids])),
    voice: Object.fromEntries(r.voice.filter((v) => v.members.length > 0).map((v) => [v.channel_id, v.members])),
    messages,
    pending,
    typing: {},
    typingStops: {},
    // Anything may have happened while we were away: refetch the latest page when a channel is viewed.
    history,
    conn: 'connected',
    people: Object.fromEntries(r.people.map((p) => [p.user.id, { ...p, status: presenceStatus(p.status, p.online) }])),
    // absent from older servers: online, hidden from nobody
    myStatus: r.status ?? { status: 'online', dnd_until: null },
    // absent from older servers: none
    myCustomStatus: r.my_custom_status ?? NO_CUSTOM_STATUS,
    appearOfflineTo: r.appear_offline_to ?? [],
    liveNotify: r.live_notify ?? [],
    // absent from older servers: the usual order
    serverOrder: r.server_order ?? [],
    // absent from older servers: nothing pinned, no categories
    dmLayout: fullDmLayout(r.dm_layout),
    // absent from older servers: nobody
    personDnd: r.person_dnd ?? [],
    // absent from older servers: nobody
    activityHidden: r.activity_hidden ?? [],
    myServerStatuses: r.server_statuses ?? [],
    blocks: r.blocks ?? [],
    // absent from older servers: none
    inboxFilters: r.inbox_filters ?? [],
    // absent from older servers: the server's order everywhere
    channelOrders: Object.fromEntries((r.channel_orders ?? []).map((o) => [o.server_id, o])),
    // absent from older servers: they ping everyone
    planReminders: r.plan_reminders ?? true,
    // absent from older servers: no calls
    calls: Object.fromEntries((r.calls ?? []).map((c) => [c.channel_id, c])),
    // absent from older servers
    privateNicks: Object.fromEntries((r.private_nicknames ?? []).map((p) => [p.user_id, p.nickname])),
    reads: Object.fromEntries(r.read_states.map((x) => [x.channel_id, x])),
    mutes: r.mutes,
    // absent from older servers: every level at its default
    notifyLevels: r.notify_levels ?? [],
    hidden: Object.fromEntries(r.hidden.map((id) => [id, true as const])),
    latest: Object.fromEntries(r.latest.map((m) => [m.channel_id, m])),
    streams: r.streams.reduce<AppState['streams']>((acc, x) => withStream(acc, x), {}),
    customEmoji: Object.fromEntries(r.custom_emoji.map((c) => [c.id, c])),
    frequentEmoji: r.frequent_emoji,
    sounds: Object.fromEntries((r.sounds ?? []).map((x) => [x.id, x])),
    soundFavourites: r.sound_favourites ?? [],
    frequentSounds: r.frequent_sounds ?? [],
    serverVoice: (r.server_voice ?? []).reduce<AppState['serverVoice']>((acc, m) => withServerVoice(acc, m), {}),
    // Replies may have changed while we were away: a panel refetches its thread.
    threads: {},
    threadStart: {},
    // Where you stand in each thread that has a counted mention for you ('' = nothing seen).
    threadSeen: Object.fromEntries(r.thread_seen.map((p) => [p.root_id, p.last_seen_id ?? ''])),
    goneReplies: {},
    qoty: Object.fromEntries(Object.entries(latestQoty(r.qoty)).map(([id, e]) => [id, withMyOptions(e, r.me.id, s.qoty[id])])),
    speakerLinks: groupLinks(r.speaker_links),
    games: r.games.reduce<AppState['games']>((acc, g) => withGame(acc, g), {}),
    clipViews: Object.fromEntries(r.clip_views.map((v) => [v.channel_id, v.view])),
    clipFeeds: {},
    clipFacets: {},
    buildFeeds: {},
    buildFacets: {},
    // absent from older servers: no categories (the list shows the four kind sections)
    layouts: Object.fromEntries((r.layouts ?? []).map((l) => [l.server_id, { revision: l.revision, categories: l.categories }])),
    pins: {},
    // absent from older servers
    stageShares: (r.stage_shares ?? []).reduce<AppState['stageShares']>((acc, x) => withStageShare(acc, x), {}),
    watchParties: Object.fromEntries((r.watch_parties ?? []).map((p) => [p.channel_id, p])),
  }
}

/** `share` up on its channel's stage, after any share it replaces (the server announces those first). */
function withStageShare(all: AppState['stageShares'], share: StageShare): AppState['stageShares'] {
  const list = (all[share.channel_id] ?? []).filter((x) => x.id !== share.id)
  return { ...all, [share.channel_id]: [...list, share] }
}

/** What `channelId`'s stage shows: its newest share, if any (#234). */
export function stageShareIn(s: AppState, channelId: string): StageShare | null {
  const list = s.stageShares[channelId]
  return list?.length ? list[list.length - 1] : null
}

/** A chat's pins as fetched (newest pin first). */
export function setPins(s: AppState, channel: string, list: PinnedMessage[]): AppState {
  return { ...s, pins: { ...s.pins, [channel]: list } }
}

/** Bring every loaded message of `channel` (older pages and a jump's window too) to the pins just fetched for it
 * (#258): a reconnect only fetches the latest page again, so the rest would keep the pins they had. Messages in
 * `skip` had a pin event while the list was loading, which is newer than the list. A clips channel's clips, held in
 * its feeds, are set the same way (#257). */
export function applyPinList(s: AppState, channel: string, list: PinnedMessage[], skip: ReadonlySet<string> = new Set()): AppState {
  const pins = new Map(list.map((p) => [p.message.id, p.pin]))
  /** `held` brought to the list; the same array when nothing in it changed. */
  const bring = (held: Message[]): Message[] => {
    let changed = false
    const next = held.map((m) => {
      if (skip.has(m.id)) return m
      const p = pins.get(m.id)
      const same = p ? m.pin?.pinned_by === p.pinned_by && m.pin.pinned_at === p.pinned_at && m.pin.expires_at === p.expires_at : !m.pin
      if (same) return m
      changed = true
      if (p) return { ...m, pin: p }
      const { pin: _old, ...rest } = m
      return rest
    })
    return changed ? next : held
  }
  let out = s
  const loaded = s.messages[channel]
  const next = loaded && bring(loaded)
  if (next && next !== loaded) out = { ...out, messages: { ...out.messages, [channel]: next } }
  for (const [k, feed] of Object.entries(s.clipFeeds)) {
    if (feed.channelId !== channel) continue
    const items = bring(feed.items)
    if (items !== feed.items) out = { ...out, clipFeeds: { ...out.clipFeeds, [k]: { ...feed, items } } }
  }
  return out
}

/** `channel`'s fetched pins with `f` applied (unchanged when never fetched). */
function mapPins(s: AppState, channel: string, f: (list: PinnedMessage[]) => PinnedMessage[]): AppState {
  const list = s.pins[channel]
  return list ? { ...s, pins: { ...s.pins, [channel]: f(list) } } : s
}

/** `c` placed in `category` (null: uncategorised, the field absent) at `position`; `c` itself when it's already there. */
function placed(c: Channel, category: string | null | undefined, position: number): Channel {
  if ((c.category_id ?? null) === (category ?? null) && c.position === position) return c
  const { category_id: _old, ...rest } = c
  return category ? { ...rest, category_id: category, position } : { ...rest, position }
}

/** A server's whole layout (#54), from a save or `LayoutChanged`: its categories, and where each channel we hold
 *  sits. One older than the layout held (events can cross a save's answer) is ignored. */
export function applyLayout(s: AppState, layout: ServerLayout): AppState {
  const held = s.layouts[layout.server_id]
  if (held && layout.revision < held.revision) return s
  const moved: Record<string, Channel> = {}
  for (const p of layout.channels) {
    const c = s.channels[p.channel_id]
    const next = c && placed(c, p.category_id, p.position)
    if (next && next !== c) moved[c.id] = next
  }
  const channels = Object.keys(moved).length ? { ...s.channels, ...moved } : s.channels
  return { ...s, channels, layouts: { ...s.layouts, [layout.server_id]: { revision: layout.revision, categories: layout.categories } } }
}

/** One vote per server: the live one, else the most recently started. (A reopened vote can be
 * older than one started and ended since.) */
function latestQoty(events: QotyEvent[]): Record<string, QotyEvent> {
  const out: Record<string, QotyEvent> = {}
  const live = (e: QotyEvent) => e.ended_at === null
  for (const e of events) {
    const cur = out[e.server_id]
    if (!cur || live(e) > live(cur) || (live(e) === live(cur) && e.started_at >= cur.started_at)) out[e.server_id] = e
  }
  return out
}

function groupLinks(links: SpeakerLink[]): Record<string, SpeakerLink[]> {
  const out: Record<string, SpeakerLink[]> = {}
  for (const l of links) (out[l.server_id] ??= []).push(l)
  return out
}

/** Whether `channel` should have a read point for you: your DMs/groups, and text quotes and clips channels of servers you're in. */
/** Whether `m` counts as unread for `me`: someone else's normal message, or the line of a call someone else started
 * (#50: a missed call shows up in the conversation list). Never a mention. */
export function countsAsUnread(m: Message, me: string | undefined): boolean {
  if (m.kind === 'normal') return m.author_id !== me
  return !!m.call && m.call.started_by !== me
}

export function tracksUnread(s: AppState, channel: string): boolean {
  const ch = s.channels[channel]
  if (!ch || !s.me) return false
  if (ch.server_id === null) return true
  return (ch.kind === 'text' || ch.kind === 'quotes' || ch.kind === 'clips' || ch.kind === 'builds') && (s.members[ch.server_id] ?? []).some((m) => m.user.id === s.me!.id)
}

/** An edit event's reaction list is unreliable (`me` is always false), so reactions are kept as-is:
 * they change only through Reaction* events. */
function upsertEdited(list: Message[], m: Message): Message[] {
  const old = list.find((x) => x.id === m.id)
  return upsertMessage(list, old ? { ...m, reactions: old.reactions } : m)
}

/** A poll as an event carries it is no one's view (no results, nothing marked yours): a held copy's poll, fetched
 * for us (#157), stays. Only poll fetches and votes (`setPoll`) change it. */
function withHeldPoll(m: Message, held: Message | undefined): Message {
  return held?.poll && m.poll && !m.deleted ? { ...m, poll: held.poll } : m
}

/** Put our own view of a poll on its message, wherever it shows (#157). The state is returned as is when it isn't
 * loaded. */
export function setPoll(s: AppState, channel: string, id: string, poll: Poll): AppState {
  const put = (m: Message): Message => (m.poll && !m.deleted ? { ...m, poll } : m)
  const shown = mapShown(s, channel, id, put)
  const prev = shown.latest[channel]
  return prev?.id === id ? { ...shown, latest: { ...shown.latest, [channel]: put(prev) } } : shown
}

/** Put a plan as it is now on its message, wherever it shows (#387): everyone sees the same card, so its event carries
 * it whole. The state is returned as is when it isn't loaded. */
export function setPlan(s: AppState, channel: string, id: string, plan: Plan): AppState {
  const put = (m: Message): Message => (m.plan && !m.deleted ? { ...m, plan } : m)
  const shown = mapShown(s, channel, id, put)
  const prev = shown.latest[channel]
  return prev?.id === id ? { ...shown, latest: { ...shown.latest, [channel]: put(prev) } } : shown
}

/** Put an invite to play as it is now on its message, wherever it shows (#436). The state is returned as is when the
 * message isn't loaded. */
export function setGameInvite(s: AppState, channel: string, id: string, invite: GameInvite): AppState {
  const put = (m: Message): Message => (m.game_invite && !m.deleted ? { ...m, game_invite: invite } : m)
  const shown = mapShown(s, channel, id, put)
  const prev = shown.latest[channel]
  return prev?.id === id ? { ...shown, latest: { ...shown.latest, [channel]: put(prev) } } : shown
}

/** The copy of `id` held in `list`, if any. A live message is almost always newer than everything held: then there's
 *  none, without a scan. */
function heldCopy(list: Message[] | undefined, id: string): Message | undefined {
  if (!list?.length || list[list.length - 1].id < id) return undefined
  return list.findLast((x) => x.id === id)
}

/** `r` without `key`. */
function withoutKey<T>(r: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = r
  return rest
}

function upsertMessage(list: Message[] | undefined, m: Message): Message[] {
  const cur = list ?? []
  // ULIDs sort by time, so a live message is almost always newer than everything held: append it.
  if (!cur.length || cur[cur.length - 1].id < m.id) return [...cur, m]
  const i = cur.findIndex((x) => x.id === m.id)
  if (i >= 0) return cur.map((x, j) => (j === i ? m : x))
  // Out of order: insert it where it belongs (the list is sorted, so the first newer one marks the spot).
  const at = cur.findIndex((x) => x.id > m.id)
  return [...cur.slice(0, at), m, ...cur.slice(at)]
}

// --- Quotes and clips: replies live in `threads`, never in the channel list. ---

type Thread = { reply_count: number; last_reply_id: string | null; replies_seen: string | null }

/** The reply counters of a message that has a thread (a quote, a clip or a build). */
export function threadOf(m: Message): Thread | null {
  return m.quote ?? m.clip ?? m.build ?? null
}

/** `m` with its thread counters changed by `f` (as is when it has none). */
export function withThread(m: Message, f: (t: Thread) => Thread): Message {
  if (m.quote) return { ...m, quote: { ...m.quote, ...f(m.quote) } }
  if (m.clip) return { ...m, clip: { ...m.clip, ...f(m.clip) } }
  if (m.build) return { ...m, build: { ...m.build, ...f(m.build) } }
  return m
}

function withGame(games: Record<string, Game[]>, g: Game): Record<string, Game[]> {
  const list = (games[g.server_id] ?? []).filter((x) => x.id !== g.id)
  return { ...games, [g.server_id]: [...list, g].sort((a, b) => a.name.localeCompare(b.name)) }
}

const newestFirst = (a: Message, b: Message) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** `feeds` with the message changed in every feed that holds it (the same object when none does). */
function mapHeld<F extends { channelId: string; items: Message[] }>(feeds: Record<string, F>, channel: string, id: string, f: (m: Message) => Message): Record<string, F> {
  let next = feeds
  for (const [k, feed] of Object.entries(feeds)) {
    if (feed.channelId !== channel || !feed.items.some((m) => m.id === id)) continue
    next = { ...next, [k]: { ...feed, items: feed.items.map((m) => (m.id === id ? f(m) : m)) } }
  }
  return next
}

/** Change a clip or a build in every feed that holds it (feeds without it are untouched). */
function mapFeedItems(s: AppState, channel: string, id: string, f: (m: Message) => Message): AppState {
  const clipFeeds = mapHeld(s.clipFeeds, channel, id, f)
  const buildFeeds = mapHeld(s.buildFeeds, channel, id, f)
  return clipFeeds === s.clipFeeds && buildFeeds === s.buildFeeds ? s : { ...s, clipFeeds, buildFeeds }
}

/** The loaded copy of a message in its channel list or (for a clip or a build) a feed. */
function loadedRoot(s: AppState, channel: string, id: string): Message | undefined {
  const m = s.messages[channel]?.find((x) => x.id === id)
  if (m) return m
  for (const feed of [...Object.values(s.clipFeeds), ...Object.values(s.buildFeeds)]) {
    const f = feed.channelId === channel ? feed.items.find((x) => x.id === id) : undefined
    if (f) return f
  }
  return undefined
}

/** Start (or keep) the feed of a channel for a filter, ready to be filled by `loadFeedPage`. */
export function openFeed(s: AppState, channelId: string, filter: ClipFilter): AppState {
  const key = feedKey(channelId, filter)
  const feed = s.clipFeeds[key]
  if (feed) return feed.loading ? s : { ...s, clipFeeds: { ...s.clipFeeds, [key]: { ...feed, loading: true } } }
  return { ...s, clipFeeds: { ...s.clipFeeds, [key]: { channelId, filter, items: [], start: false, loading: true } } }
}

/** Add a fetched page of a feed (the newest, or one older than what is held: merged by id). Clips that arrived
 * live meanwhile stay, once each; ones deleted while it was in flight stay out; the start is reached on a short page. */
export function loadFeedPage(s: AppState, key: string, page: Message[]): AppState {
  const feed = s.clipFeeds[key]
  if (!feed) return s
  const seen = new Set(feed.items.map((m) => m.id))
  const gone = new Set(feed.gone)
  const items = [...feed.items, ...page.filter((m) => !seen.has(m.id) && !gone.has(m.id))].sort(newestFirst)
  return { ...s, clipFeeds: { ...s.clipFeeds, [key]: { ...feed, items, start: page.length < CLIP_PAGE, loading: false, gone: undefined } } }
}

/** A feed's fetch failed: it can be tried again. */
export function feedFailed(s: AppState, key: string): AppState {
  const feed = s.clipFeeds[key]
  return feed?.loading ? { ...s, clipFeeds: { ...s.clipFeeds, [key]: { ...feed, loading: false } } } : s
}

/** Keep a job while it is under way. A cancelled one is dropped; a posted one stays (`done`, with its
 * `message_id`) until `dropClipJob`, so its card can wait for the clip to arrive in its place. */
export function setClipJob(s: AppState, job: ClipJob): AppState {
  if (job.stage === 'done' && !job.message_id) return dropClipJob(s, job.id)
  return { ...s, clipJobs: { ...s.clipJobs, [job.id]: job } }
}

/** Let a job go. */
export function dropClipJob(s: AppState, id: string): AppState {
  if (!(id in s.clipJobs)) return s
  const { [id]: _gone, ...rest } = s.clipJobs
  return { ...s, clipJobs: rest }
}

/** A clip created, in every feed of its channel it matches. */
function clipCreated(s: AppState, m: Message): AppState {
  let feeds = s.clipFeeds
  for (const [k, feed] of Object.entries(s.clipFeeds)) {
    if (feed.channelId !== m.channel_id || !matchesFilter(m, feed.filter) || feed.items.some((x) => x.id === m.id)) continue
    feeds = { ...feeds, [k]: { ...feed, items: [...feed.items, m].sort(newestFirst) } }
  }
  return feeds === s.clipFeeds ? s : { ...s, clipFeeds: feeds }
}

/** A clip edited: replaced where it still matches, dropped where it no longer does, added where its edit now fits. Reactions and
 * the seen point are kept (events carry neither), and so is a held copy's pin (only the pin events set it, #257). */
/** `m` with `held`'s pin (none when it has none). */
function withPinOf(m: Message, held: Message): Message {
  const { pin: _p, ...rest } = m
  return held.pin ? { ...rest, pin: held.pin } : rest
}

function clipUpdated(s: AppState, m: Message): AppState {
  let feeds = s.clipFeeds
  for (const [k, feed] of Object.entries(s.clipFeeds)) {
    if (feed.channelId !== m.channel_id) continue
    const old = feed.items.find((x) => x.id === m.id)
    const fits = matchesFilter(m, feed.filter)
    // Not held yet: it belongs only where the feed reaches that far back (to its oldest clip, or its start).
    if (!old && !(fits && (feed.start || (feed.items.length > 0 && m.id > feed.items[feed.items.length - 1].id)))) continue
    const items = !fits
      ? feed.items.filter((x) => x.id !== m.id)
      : old
        ? feed.items.map((x) => (x.id === m.id ? withPinOf({ ...withMyQuoteState(m, old, undefined), reactions: old.reactions }, old) : x))
        : [...feed.items, m].sort(newestFirst)
    feeds = { ...feeds, [k]: { ...feed, items } }
  }
  return feeds === s.clipFeeds ? s : { ...s, clipFeeds: feeds }
}

/** A quote as the event carries it, with what only we know put back: each line's `awarded` comes
 * from `awarders` (the event's flag is always false) and `replies_seen` is kept (events carry none). */
function withMyQuoteState(m: Message, old: Message | undefined, meId: string | undefined): Message {
  if (m.clip) return { ...m, clip: { ...m.clip, replies_seen: old?.clip?.replies_seen ?? m.clip.replies_seen } }
  if (!m.quote) return m
  return {
    ...m,
    quote: {
      ...m.quote,
      lines: m.quote.lines.map((l) => ({ ...l, awarded: !!meId && l.awarders.includes(meId) })),
      replies_seen: old?.quote?.replies_seen ?? m.quote.replies_seen,
    },
  }
}

/** A vote as an event carries it: each option's quote through `withMyQuoteState` (the server
 * builds options for no one in particular). */
function withMyOptions(e: QotyEvent, meId: string | undefined, old: QotyEvent | undefined): QotyEvent {
  const before = old?.id === e.id ? old : undefined
  return { ...e, options: e.options.map((o) => ({ ...o, message: withMyQuoteState(o.message, before?.options.find((x) => x.message.id === o.message.id)?.message, meId) })) }
}

/** Change a quote wherever it is a QotY option (options are copies; edits, reactions and awards
 * reach them here). The state is returned as is when no vote holds it. */
function mapQotyMessages(s: AppState, id: string, f: (m: Message) => Message): AppState {
  let qoty = s.qoty
  for (const [server, e] of Object.entries(s.qoty)) {
    if (!e.options.some((o) => o.message.id === id)) continue
    qoty = { ...qoty, [server]: { ...e, options: e.options.map((o) => (o.message.id === id ? { ...o, message: f(o.message) } : o)) } }
  }
  return qoty === s.qoty ? s : { ...s, qoty }
}

/** Change the open replies panel's quote if it is `id` (the state is returned as is otherwise). */
function mapOpenRoot(s: AppState, id: string, f: (m: Message) => Message): AppState {
  return s.openRoot?.id === id ? { ...s, openRoot: f(s.openRoot) } : s
}

/** Change one quote or clip wherever it is loaded: in its channel's list or clip feeds, and as the open panel's root. */
function mapQuote(s: AppState, channel: string, id: string, f: (m: Message) => Message): AppState {
  const held = mapFeedItems(mapOpenRoot(s, id, f), channel, id, f)
  const list = s.messages[channel]
  if (!list?.some((m) => m.id === id)) return held
  return { ...held, messages: { ...s.messages, [channel]: list.map((m) => (m.id === id ? f(m) : m)) } }
}

/** Hold `root` as the open replies panel's quote (see `openRoot`). */
export function holdThread(s: AppState, root: Message): AppState {
  return s.openRoot === root ? s : { ...s, openRoot: root }
}

/** Its replies panel (in `channel`) closed: drop what was fetched for the thread (opening it again refetches),
 * keeping only live mentions of you that are still counted, and its gone replies once the quote isn't loaded
 * either. Another panel may hold its quote by now: that one stays held. */
export function closeThread(s: AppState, root: string, channel: string): AppState {
  const rootMsg = s.openRoot?.id === root ? s.openRoot : undefined
  const loaded = loadedRoot(s, channel, root)
  const copy = loaded ?? rootMsg
  const seen = maxIdOf(s.threadSeen[root], copy && threadOf(copy)?.replies_seen)
  const meId = s.me?.id
  const counted = (s.threads[root] ?? []).filter((m) => !!meId && m.kind === 'normal' && !m.deleted && m.author_id !== meId && m.mentions.includes(meId) && m.id > seen)
  const { [root]: _list, ...threads } = s.threads
  const { [root]: _start, ...threadStart } = s.threadStart
  return {
    ...s,
    threads: counted.length ? { ...threads, [root]: counted } : threads,
    threadStart,
    goneReplies: loaded ? s.goneReplies : Object.fromEntries(Object.entries(s.goneReplies).filter(([, g]) => g.root !== root)),
    openRoot: rootMsg ? null : s.openRoot,
  }
}

/** Unsent replies to a quote known deleted (loaded, or the open panel's) can never post: drop them. */
function withoutDeadReplies(s: AppState, channel: string): AppState {
  const list = s.pending[channel]
  if (!list?.some((p) => p.thread_root_id)) return s
  const dead = new Set((s.messages[channel] ?? []).filter((m) => m.deleted).map((m) => m.id))
  if (s.openRoot?.deleted && s.openRoot.channel_id === channel) dead.add(s.openRoot.id)
  const left = list.filter((p) => !p.thread_root_id || !dead.has(p.thread_root_id))
  if (left.length === list.length) return s
  const { [channel]: _gone, ...rest } = s.pending
  return { ...s, pending: left.length ? { ...s.pending, [channel]: left } : rest }
}

/** A loaded message of `channel`: in its list, or a reply in a loaded thread. */
export function findMessage(s: AppState, channel: string, id: string): Message | undefined {
  // Ids are unique in a list; most events are about recent messages, so it's searched from the newest end.
  const m = s.messages[channel]?.findLast((x) => x.id === id)
  if (m) return m
  for (const list of Object.values(s.threads)) {
    const r = list.find((x) => x.id === id && x.channel_id === channel)
    if (r) return r
  }
  return undefined
}

/** Change a loaded message of `channel` (list or thread); the state is returned as is when it isn't loaded. */
export function mapMessage(s: AppState, channel: string, id: string, f: (m: Message) => Message): AppState {
  const list = s.messages[channel]
  const at = list ? list.findLastIndex((x) => x.id === id) : -1
  if (at >= 0) {
    // ids are unique in a list: only that one is copied over
    const next = list!.slice()
    next[at] = f(list![at])
    return mapOpenRoot({ ...s, messages: { ...s.messages, [channel]: next } }, id, f)
  }
  for (const [root, replies] of Object.entries(s.threads)) {
    if (replies.some((x) => x.id === id && x.channel_id === channel)) {
      return { ...s, threads: { ...s.threads, [root]: replies.map((x) => (x.id === id ? f(x) : x)) } }
    }
  }
  return s
}

/** A message wherever it shows: its channel list, a thread, a clip feed or the open replies panel's root. */
export function findShown(s: AppState, channel: string, id: string): Message | undefined {
  return findMessage(s, channel, id) ?? loadedRoot(s, channel, id) ?? (s.openRoot?.id === id && s.openRoot.channel_id === channel ? s.openRoot : undefined)
}

/** `mapMessage`, also reaching a clip in its feeds and the open replies panel's root. */
export function mapShown(s: AppState, channel: string, id: string, f: (m: Message) => Message): AppState {
  const listed = mapMessage(s, channel, id, f)
  return listed !== s ? mapFeedItems(listed, channel, id, f) : mapQuote(s, channel, id, f)
}

/** Add a fetched page of a quote's replies (newest page, or older ones) and note whether the thread's start is reached. */
export function addReplies(s: AppState, root: string, replies: Message[], reachedStart: boolean): AppState {
  let list = s.threads[root] ?? []
  for (const m of replies) list = upsertMessage(list, m)
  return { ...s, threads: { ...s.threads, [root]: list }, threadStart: { ...s.threadStart, [root]: reachedStart || !!s.threadStart[root] } }
}

/** The greatest of some ids (`''` when there are none). */
export function maxIdOf(...ids: (string | null | undefined)[]): string {
  return ids.reduce<string>((a, b) => (b && b > a ? b : a), '')
}

/** A reply was created. Seen before (the outbox and the gateway both deliver it) it only refreshes the copy. */
function replyCreated(s: AppState, m: Message, nonce: string | null, now: number): AppState {
  const root = m.thread_root_id!
  const c = m.channel_id
  // A thread that isn't held can't say whether it has this reply. Replies arrive newest last, except
  // yours confirmed over REST (still pending until its first copy): any other no newer than the
  // quote's newest reply is a second copy, already counted.
  const rootMsg = loadedRoot(s, c, root) ?? (s.openRoot?.id === root ? s.openRoot : undefined)
  const rootQuote = rootMsg ? threadOf(rootMsg) : null
  const awaited = !!nonce && !!s.pending[c]?.some((p) => p.nonce === nonce)
  const held = !!s.threads[root]?.some((x) => x.id === m.id)
  const known = held || (!awaited && !!rootQuote?.last_reply_id && m.id <= rootQuote.last_reply_id)
  const read = s.reads[c] ?? (tracksUnread(s, c) ? { channel_id: c, last_read_message_id: null, unread: 0, mentions: 0 } : undefined)
  // A counted mention is always kept in its thread (below), so only the thread copy says it was
  // counted: a page can bring the quote with this reply as its newest before the reply itself arrives.
  // One at or before my seen point (the thread was opened elsewhere) was never counted.
  const seen = [s.threadSeen[root], rootQuote?.replies_seen].reduce<string>((a, b) => (b && b > a ? b : a), '')
  const mentioned = !held && m.id > seen && !!read && m.author_id !== s.me?.id && !!s.me && m.mentions.includes(s.me.id) && m.kind === 'normal'
  // Only an open panel's thread (fetched, or its first page on the way) takes live replies; a counted
  // mention is kept too, for its delete.
  const keep = root in s.threadStart || s.openRoot?.id === root || mentioned || held
  const next: AppState = {
    ...s,
    threads: keep ? { ...s.threads, [root]: upsertMessage(s.threads[root], m) } : s.threads,
    pending: nonce ? { ...s.pending, [c]: (s.pending[c] ?? []).filter((p) => p.nonce !== nonce) } : s.pending,
    ...withoutTyping(s, c, m.author_id, now),
    // Replies are never unread; only a mention of me counts (until the thread is opened).
    reads: mentioned ? { ...s.reads, [c]: { ...read, mentions: read.mentions + 1 } } : s.reads,
  }
  if (known) return next
  return mapQuote(next, c, root, (q) => withThread(q, (t) => ({ ...t, reply_count: t.reply_count + 1, last_reply_id: maxIdOf(t.last_reply_id, m.id) })))
}

function replyUpdated(s: AppState, m: Message): AppState {
  const root = m.thread_root_id!
  const list = s.threads[root]
  if (!list?.some((x) => x.id === m.id)) return s // thread not loaded: opening it fetches current copies
  return { ...s, threads: { ...s.threads, [root]: upsertEdited(list, m) } }
}

function replyDeleted(s: AppState, e: Extract<Event, { t: 'MessageDeleted' }>['d']): AppState {
  const { channel_id: c, message_id: id, thread_root_id: root, author_id, mentions } = e
  const list = s.threads[root!]
  const already = s.goneReplies[id] || (list?.find((x) => x.id === id)?.deleted ?? false)
  if (already) return s
  const rootMsg = loadedRoot(s, c, root!)
  const rootThread = rootMsg ? threadOf(rootMsg) : null
  const read = s.reads[c]
  // Counted on creation only for a normal reply from someone else (see replyCreated).
  const kind = list?.find((x) => x.id === id)?.kind ?? 'normal'
  const mentioned = !!s.me && mentions.includes(s.me.id) && author_id !== s.me.id && kind === 'normal'
  // Only a mention not yet cleared by opening the thread is still in the count.
  // Where the user's seen point is: from Ready or a ThreadSeen, the loaded quote, or (a reply that
  // arrived live this session) nothing seen yet. Unknown: Ready lists every thread with a counted
  // mention, so this one had none and the deleted mention was not in the count.
  const known = s.threadSeen[root!] !== undefined || !!rootThread || !!list?.some((x) => x.id === id)
  const seen = [s.threadSeen[root!], rootThread?.replies_seen].reduce<string>((a, b) => (b && b > a ? b : a), '')
  const counted = mentioned && !!read && known && id > seen
  const next: AppState = {
    ...s,
    goneReplies: { ...s.goneReplies, [id]: { channel: c, root: root! } },
    threads: list ? { ...s.threads, [root!]: list.map((x) => (x.id === id ? { ...x, deleted: true, content: '' } : x)) } : s.threads,
    reads: counted ? { ...s.reads, [c]: { ...read, mentions: Math.max(0, read.mentions - 1) } } : s.reads,
  }
  return mapQuote(next, c, root!, (q) => withThread(q, (t) => ({ ...t, reply_count: Math.max(0, t.reply_count - 1) })))
}

function awardChanged(s: AppState, d: Extract<Event, { t: 'QuoteAwardChanged' }>['d']): AppState {
  const mine = (a: string[]) => !!s.me && a.includes(s.me.id)
  const f = (m: Message): Message =>
    m.quote ? { ...m, quote: { ...m.quote, lines: m.quote.lines.map((l) => (l.id === d.line_id ? { ...l, awards: d.count, awarders: d.awarders, awarded: mine(d.awarders) } : l)) } } : m
  return mapQotyMessages(mapQuote(s, d.channel_id, d.message_id, f), d.message_id, f)
}

function threadSeen(s: AppState, d: Extract<Event, { t: 'ThreadSeen' }>['d']): AppState {
  if (d.user_id !== s.me?.id) return s
  const read = s.reads[d.channel_id]
  const quoted = mapQuote(s, d.channel_id, d.root_id, (m) =>
    withThread(m, (t) => ({ ...t, replies_seen: maxIdOf(t.replies_seen, d.last_seen_id) })),
  )
  const seenNow = maxIdOf(s.threadSeen[d.root_id], d.last_seen_id)
  // A thread not open here holds only counted mentions: seen ones aren't counted any more.
  const kept = s.threads[d.root_id]
  const open = d.root_id in s.threadStart || s.openRoot?.id === d.root_id
  const left = kept && !open ? kept.filter((m) => m.id > seenNow) : kept
  const { [d.root_id]: _x, ...otherThreads } = s.threads
  const threads = left === kept ? quoted.threads : left!.length ? { ...s.threads, [d.root_id]: left! } : otherThreads
  const next = { ...quoted, threads, threadSeen: { ...s.threadSeen, [d.root_id]: seenNow } }
  if (!read) return next
  // The server's absolute count wins; an older server sends only the delta.
  const mentions = d.mentions ?? Math.max(0, read.mentions - d.mentions_cleared)
  return mentions === read.mentions ? next : { ...next, reads: { ...next.reads, [d.channel_id]: { ...read, mentions } } }
}

function dropFromFeeds(feeds: AppState['clipFeeds'], channel: string, id: string): AppState['clipFeeds'] {
  let next = feeds
  for (const [k, feed] of Object.entries(feeds)) {
    if (feed.channelId !== channel) continue
    const held = feed.items.some((m) => m.id === id)
    if (held || feed.loading) next = { ...next, [k]: { ...feed, items: feed.items.filter((m) => m.id !== id), gone: feed.loading ? [...(feed.gone ?? []), id] : feed.gone } }
  }
  return next
}

/** `user`'s message landed in `channel` at `now`: their indicator goes, and a Typing of theirs that arrives in the next
 *  TYPING_STOP_GUARD_MS is ignored (#652). Stops older than that are dropped as one is added, so the memory stays small.
 *  Not for my own messages: my typing is never shown. */
function withoutTyping(s: AppState, channel: string, user: string | null, now: number): Pick<AppState, 'typing' | 'typingStops'> {
  if (!user || user === s.me?.id) return { typing: s.typing, typingStops: s.typingStops }
  const held = s.typing[channel]
  let typing = s.typing
  if (held?.[user]) {
    const { [user]: _gone, ...rest } = held
    typing = { ...s.typing, [channel]: rest }
  }
  const recent = Object.fromEntries(Object.entries(s.typingStops[channel] ?? {}).filter(([u, at]) => u !== user && now - at < TYPING_STOP_GUARD_MS))
  return { typing, typingStops: { ...s.typingStops, [channel]: { ...recent, [user]: now } } }
}

/** Cache an opened profile. */
export function setProfile(s: AppState, p: Profile): AppState {
  return { ...s, profiles: { ...s.profiles, [p.user.id]: withoutRetiredBadges(p) } }
}

/** Badges taken out of the catalogue (the server's `RETIRED`): Podium Prophet and Squad Win, benched with F1 and the
 *  Deadlock squad win count. A server from before that still sends them: they never show, nor hold a showcase slot. */
export const RETIRED_BADGES: readonly string[] = ['podium_prophet', 'squad_win']

/** `p` without its retired badges (the same object when it holds none). */
export function withoutRetiredBadges(p: Profile): Profile {
  const retired = (k: string) => RETIRED_BADGES.includes(k)
  // (a partial profile, as tests build them, may lack either list)
  if (!p.badges?.some((b) => retired(b.key)) && !p.showcase?.some(retired)) return p
  const showcase = (p.showcase ?? []).filter((k) => !retired(k))
  return {
    ...p,
    badges: (p.badges ?? []).filter((b) => !retired(b.key)),
    showcase,
    // a choice of only retired badges is no choice left (the trophy case's editor starts from the rarest five)
    showcase_chosen: p.showcase_chosen && showcase.length > 0,
  }
}

/** A changed profile replaces the user wherever we hold them; nobody new is added. */
function profileUpdated(s: AppState, d: Extract<Event, { t: 'ProfileUpdated' }>['d']): AppState {
  const { user, card } = d
  const cached = s.profiles[user.id]
  const holds = (list: AppState['members'][string]) => list.some((m) => m.user.id === user.id)
  return {
    ...s,
    me: s.me?.id === user.id ? user : s.me,
    people: s.people[user.id] ? { ...s.people, [user.id]: { ...s.people[user.id], user } } : s.people,
    // Unchanged (the same object) unless some server's list holds the user.
    members: Object.values(s.members).some(holds)
      ? Object.fromEntries(Object.entries(s.members).map(([server, list]) => [server, holds(list) ? list.map((m) => (m.user.id === user.id ? { ...m, user } : m)) : list]))
      : s.members,
    profiles: cached ? { ...s.profiles, [user.id]: { ...cached, user, card } } : s.profiles,
  }
}

/** A channel you no longer have: removed from a conversation, or a server channel deleted. Everything
 *  kept for it goes, its threads included. */
/** A server channel deleted (or gone with its server): with its call and streams too, since their own events about it
 *  can't reach us any more (the channel is gone when they'd be sent). A mute or a notification level of it would never
 *  match again (a restore sends them back). */
function channelDeleted(s: AppState, c: string): AppState {
  const { [c]: _v, ...voice } = s.voice
  const { [c]: _st, ...streams } = s.streams
  const mutes = s.mutes.filter((m) => !(m.target_kind === 'channel' && m.target_id === c))
  const levels = s.notifyLevels.filter((l) => !(l.target_kind === 'channel' && l.target_id === c))
  return {
    ...dropChannel(s, c), voice, streams,
    mutes: mutes.length === s.mutes.length ? s.mutes : mutes,
    notifyLevels: levels.length === s.notifyLevels.length ? s.notifyLevels : levels,
  }
}

/** A server its owner deleted (#184): off the rail with everything of it. Its custom emoji stay, as deleted emoji do,
 *  so a message elsewhere that used one still renders (the pickers only offer servers you're a member of). Our mutes and
 *  levels of it go; a restore sends them back. */
function serverDeleted(s: AppState, id: string): AppState {
  let next = s
  for (const c of Object.values(s.channels)) if (c.server_id === id) next = channelDeleted(next, c.id)
  const drop = <T,>(r: Record<string, T>): Record<string, T> => {
    const { [id]: _x, ...rest } = r
    return rest
  }
  const mutes = next.mutes.filter((m) => !(m.target_kind === 'server' && m.target_id === id))
  const levels = next.notifyLevels.filter((l) => !(l.target_kind === 'server' && l.target_id === id))
  return {
    ...next,
    servers: next.servers.filter((x) => x.id !== id),
    members: drop(next.members),
    roleColors: drop(next.roleColors),
    layouts: drop(next.layouts),
    qoty: drop(next.qoty),
    speakerLinks: drop(next.speakerLinks),
    games: drop(next.games),
    serverVoice: drop(next.serverVoice),
    sounds: Object.fromEntries(Object.entries(next.sounds).filter(([, x]) => x.server_id !== id)),
    mutes: mutes.length === next.mutes.length ? next.mutes : mutes,
    notifyLevels: levels.length === next.notifyLevels.length ? next.notifyLevels : levels,
  }
}

/** A deleted server back, whole (#184): what Ready would have carried for it. Our counts, mutes and clip views in it
 *  follow as their own events. */
function serverRestored(s: AppState, snap: ServerSnapshot): AppState {
  const id = snap.server.id
  const servers = [...s.servers.filter((x) => x.id !== id), snap.server].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const qoty = latestQoty(snap.qoty)[id]
  const { [id]: _q, ...otherQoty } = s.qoty
  const { [id]: _v, ...otherVoice } = s.serverVoice
  return {
    ...s,
    servers,
    channels: { ...s.channels, ...Object.fromEntries(snap.channels.filter(knownKind).map((c) => [c.id, c])) },
    members: { ...s.members, [id]: snap.members },
    layouts: { ...s.layouts, [id]: { revision: snap.layout.revision, categories: snap.layout.categories } },
    customEmoji: { ...s.customEmoji, ...Object.fromEntries(snap.custom_emoji.map((c) => [c.id, c])) },
    sounds: { ...s.sounds, ...Object.fromEntries(snap.sounds.map((x) => [x.id, x])) },
    games: snap.games.reduce<AppState['games']>((acc, g) => withGame(acc, g), { ...s.games, [id]: [] }),
    speakerLinks: { ...s.speakerLinks, [id]: snap.speaker_links },
    qoty: qoty ? { ...otherQoty, [id]: withMyOptions(qoty, s.me?.id, undefined) } : otherQoty,
    serverVoice: snap.server_voice.reduce<AppState['serverVoice']>((acc, m) => withServerVoice(acc, m), otherVoice),
  }
}

function dropChannel(s: AppState, c: string): AppState {
  const drop = <T,>(r: Record<string, T>): Record<string, T> => {
    const { [c]: _x, ...rest } = r
    return rest
  }
  // A thread goes with its channel, whether or not its quote is loaded.
  const roots = new Set((s.messages[c] ?? []).map((m) => m.id))
  for (const [root, list] of Object.entries(s.threads)) if (list.some((m) => m.channel_id === c)) roots.add(root)
  const without = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([root]) => !roots.has(root)))
  return {
    ...s,
    threads: without(s.threads),
    threadStart: without(s.threadStart),
    threadSeen: without(s.threadSeen),
    goneReplies: Object.fromEntries(Object.entries(s.goneReplies).filter(([, g]) => g.channel !== c)),
    openRoot: s.openRoot?.channel_id === c ? null : s.openRoot,
    channels: drop(s.channels),
    messages: drop(s.messages),
    dmMembers: drop(s.dmMembers),
    calls: drop(s.calls),
    reads: drop(s.reads),
    latest: drop(s.latest),
    hidden: drop(s.hidden),
    pending: drop(s.pending),
    typing: drop(s.typing),
    typingStops: drop(s.typingStops),
    history: drop(s.history),
    clipViews: drop(s.clipViews),
    clipFacets: drop(s.clipFacets),
    clipFeeds: Object.fromEntries(Object.entries(s.clipFeeds).filter(([, f]) => f.channelId !== c)),
    buildFeeds: Object.fromEntries(Object.entries(s.buildFeeds).filter(([, f]) => f.channelId !== c)),
    buildFacets: Object.fromEntries(Object.entries(s.buildFacets).filter(([k]) => !k.startsWith(`${c}|`))),
    pins: drop(s.pins),
    stageShares: drop(s.stageShares),
    watchParties: drop(s.watchParties),
  }
}

/** `server`'s members with `soundId` taken off as anyone's join sound (#121); the same object when nobody had it. */
function membersWithoutJoinSound(members: AppState['members'], server: string, soundId: string): AppState['members'] {
  const list = members[server]
  if (!list?.some((m) => m.join_sound === soundId)) return members
  return { ...members, [server]: list.map((m) => (m.join_sound === soundId ? { ...m, join_sound: undefined } : m)) }
}

export function applyEvent(s: AppState, e: Event, now: number): AppState {
  switch (e.t) {
    case 'MessageCreated': {
      if (e.d.message.thread_root_id) return replyCreated(s, e.d.message, e.d.nonce, now)
      const { message: m, nonce } = e.d
      const c = m.channel_id
      const feeds = m.clip ? clipCreated(s, m) : m.build ? buildsOnEvent(s, e) : s
      // Conversations/servers you're in but have no read point for yet (created or joined since
      // Ready) start at zero, so their first messages count right away.
      const read = s.reads[c] ?? (tracksUnread(s, c) ? { channel_id: c, last_read_message_id: null, unread: 0, mentions: 0 } : undefined)
      // Others' normal messages count as unread, and others' call lines (yours and other system lines never do).
      const counts = read && countsAsUnread(m, s.me?.id)
      const hidden = c in s.hidden ? withoutKey(s.hidden, c) : s.hidden
      const next: AppState = {
        ...s,
        // A detached window shows the past: the message waits for the latest to be reloaded (no gap),
        // and is noted so paging forward doesn't stop short of it.
        // A clip joins the channel's feeds, not its text history.
        clipFeeds: feeds.clipFeeds,
        // A build joins its channel's build feeds the same way.
        buildFeeds: feeds.buildFeeds,
        // and its channel's counts are fetched again
        buildFacets: feeds.buildFacets,
        messages: m.clip || m.build || detached(s, c) ? s.messages : { ...s.messages, [c]: upsertMessage(s.messages[c], withHeldPoll(withMyQuoteState(m, undefined, s.me?.id), heldCopy(s.messages[c], m.id))) },
        history: m.clip || m.build ? s.history : detached(s, c) ? { ...s.history, [c]: withMissed(s.history[c], m.id) } : s.history,
        pending: nonce ? { ...s.pending, [c]: (s.pending[c] ?? []).filter((p) => p.nonce !== nonce) } : s.pending,
        ...withoutTyping(s, c, m.author_id, now),
        latest: s.channels[c]?.server_id === null ? { ...s.latest, [c]: m } : s.latest,
        hidden,
        reads: counts
          ? {
              ...s.reads,
              [c]: { ...read, unread: read.unread + 1, mentions: read.mentions + (s.me && m.mentions.includes(s.me.id) ? 1 : 0) },
            }
          : s.reads,
      }
      // A chat that isn't open keeps only what leaving it would: its newest page or two, plus unread.
      if (next.messages === s.messages) return next
      if (s.shown !== undefined && c !== s.shown) return boundUnseen(next, c)
      // The open chat, while you're at its latest: its oldest go once it's far past what a screen shows (#561).
      return c === s.trimmable ? boundShown(next, c) : next
    }
    case 'MessageUpdated': {
      if (e.d.message.thread_root_id) return replyUpdated(s, e.d.message)
      const c = e.d.message.channel_id
      // Only the pin events set a held message's pin (#178): an update read before a pin or unpin landed would
      // otherwise put the old one back.
      const held = findMessage(s, c, e.d.message.id)
      const m = held ? withHeldPoll({ ...e.d.message, pin: held.pin }, held) : e.d.message
      const prev = s.latest[c]
      // Like the loaded copy (upsertEdited): the edit's reactions say me:false for everyone.
      const latest = prev?.id === m.id ? { ...s.latest, [c]: { ...m, reactions: prev.reactions } } : s.latest
      // A QotY option's copy follows the edit too, loaded or not.
      // A build's copy keeps your star and seen point (#617), which the event's never carries.
      const follow = (old: Message) => withMyBuildView(withMyQuoteState({ ...m, reactions: old.reactions }, old, s.me?.id), old)
      // The pins popover's copy too (#178), with the pin it was listed with.
      const listed = (list: PinnedMessage[]) => list.map((x) => (x.message.id === m.id ? { ...x, message: withMyBuildView({ ...m, pin: x.pin }, x.message) } : x))
      const q = mapPins(mapOpenRoot(mapQotyMessages(s, m.id, follow), m.id, follow), c, listed)
      if (m.clip) return clipUpdated(q, m)
      if (m.build) return buildsOnEvent(q, { t: 'MessageUpdated', d: { message: m } })
      // History never loaded, or a detached window that doesn't hold it (adding it would leave a gap).
      if (!s.messages[c] || (detached(s, c) && !s.messages[c].some((x) => x.id === m.id))) return latest === s.latest ? q : { ...q, latest }
      return { ...q, latest, messages: { ...s.messages, [c]: upsertEdited(s.messages[c], withMyQuoteState(m, s.messages[c].find((x) => x.id === m.id), s.me?.id)) } }
    }
    case 'MessageDeleted': {
      if (e.d.thread_root_id) return replyDeleted(s, e.d)
      const { channel_id: c, message_id: id, author_id, mentions } = e.d
      // A deleted quote's winner cards (in its channel) drop its words now, as the server's
      // MessageUpdated for them will: a card showing a fetched copy of the quote needn't wait for it.
      const gone = (m: Message): Message =>
        m.id === id
          ? { ...m, deleted: true, content: '' }
          : m.qoty_card?.message_id === id && !m.deleted
            ? { ...m, content: deletedWinnerContent(m.qoty_card.year) }
            : m
      // An unread message from someone else comes back out of the counts (mirrors MessageCreated).
      const read = s.reads[c]
      const wasUnread = read && author_id !== s.me?.id && id > (read.last_read_message_id ?? '')
      const mentioned = !!s.me && mentions.includes(s.me.id)
      // A missed message that's gone (a hard delete, like a reopened vote's winner card) may never
      // come back in a page: stop waiting for it.
      const h = s.history[c]
      const history = h?.missed?.includes(id) ? { ...s.history, [c]: missing(h, h.missed.filter((x) => x !== id)) } : s.history
      // Unsent replies to it can never post now (the thread is gone with it).
      const left = (s.pending[c] ?? []).filter((p) => p.thread_root_id !== id)
      const { [c]: _p, ...otherPending } = s.pending
      // a deleted build leaves its feeds, and its channel's counts are fetched again
      const builds = buildsOnEvent(s, e)
      return {
        ...s,
        history,
        pending: left.length === (s.pending[c] ?? []).length ? s.pending : left.length ? { ...s.pending, [c]: left } : otherPending,
        openRoot: s.openRoot && s.openRoot.channel_id === c ? gone(s.openRoot) : s.openRoot,
        messages: s.messages[c] ? { ...s.messages, [c]: s.messages[c].map(gone) } : s.messages,
        clipFeeds: dropFromFeeds(s.clipFeeds, c, id),
        buildFeeds: builds.buildFeeds,
        buildFacets: builds.buildFacets,
        // a deleted message's pin goes with it (the server's MessageUnpinned follows)
        pins: s.pins[c] ? { ...s.pins, [c]: s.pins[c].filter((p) => p.message.id !== id) } : s.pins,
        latest: s.latest[c] ? { ...s.latest, [c]: gone(s.latest[c]) } : s.latest,
        reads: wasUnread
          ? {
              ...s.reads,
              [c]: { ...read, unread: Math.max(0, read.unread - 1), mentions: Math.max(0, read.mentions - (mentioned ? 1 : 0)) },
            }
          : s.reads,
      }
    }
    case 'GameAdded':
      return { ...s, games: withGame(s.games, e.d.game) }
    // a game's build notes template changed (#626): its copy replaced
    case 'GameUpdated':
      return { ...s, games: withGame(s.games, e.d.game) }
    case 'ClipViewChanged':
      return { ...s, clipViews: { ...s.clipViews, [e.d.channel_id]: e.d.view } }
    // A bulk archive (#617): each listed build greys in feeds that show archived ones and leaves the rest; an open
    // build page's copy follows.
    case 'BuildsArchived': {
      const { message_ids: ids, archived_at, archived_by } = e.d
      const open = s.openRoot && ids.includes(s.openRoot.id) && s.openRoot.build ? { ...s.openRoot, build: { ...s.openRoot.build, archived_at, archived_by } } : s.openRoot
      return buildsOnEvent(open === s.openRoot ? s : { ...s, openRoot: open }, e)
    }
    // Your star on builds (#617): their copies in the feeds, and an open build page's.
    case 'BuildFavouriteChanged': {
      const { message_ids: ids, favourite } = e.d
      const open = s.openRoot && ids.includes(s.openRoot.id) && s.openRoot.build ? { ...s.openRoot, build: { ...s.openRoot.build, favourite } } : s.openRoot
      return buildsOnEvent(open === s.openRoot ? s : { ...s, openRoot: open }, e)
    }
    // Toasts and the [NEW] count live outside the reducer.
    case 'BadgeEarned':
      return s
    // Your Steam link (#379) is kept in lib/steam.svelte.ts.
    case 'SteamLinkChanged':
      return s
    // The inbox (#306) is kept in lib/inbox.svelte.ts.
    case 'InboxItemAdded':
    case 'InboxUpdated':
      return s
    // Saved picker wheels are loaded on demand and kept in lib/wheels.svelte.ts (#158).
    case 'WheelSaved':
    case 'WheelDeleted':
    // A quiet spin (#270) is shown for a moment and kept nowhere but there.
    case 'WheelSpunQuietly':
      return s
    // Carries no view: lib/polls.svelte.ts fetches ours (#157).
    case 'PollChanged':
      return s
    // A plan's answers, edit or cancel (#387), the card whole.
    case 'PlanChanged':
      return setPlan(s, e.d.channel_id, e.d.message_id, e.d.plan)
    // An invite to play (#436), whole: joinable, or ended.
    case 'GameInviteChanged':
      return setGameInvite(s, e.d.channel_id, e.d.message_id, e.d.invite)
    case 'StageShared':
      return { ...s, stageShares: withStageShare(s.stageShares, e.d.share) }
    case 'StageShareCleared': {
      const c = e.d.channel_id
      const list = s.stageShares[c]
      if (!list?.some((x) => x.id === e.d.share_id)) return s
      const rest = list.filter((x) => x.id !== e.d.share_id)
      const { [c]: _gone, ...others } = s.stageShares
      return { ...s, stageShares: rest.length ? { ...others, [c]: rest } : others }
    }
    // A Jam's "Now playing" (#275): its sharer's Spotify changed song.
    case 'StageNowPlaying': {
      const c = e.d.channel_id
      const list = s.stageShares[c]
      if (!list?.some((x) => x.id === e.d.share_id)) return s
      return { ...s, stageShares: { ...s.stageShares, [c]: list.map((x) => (x.id === e.d.share_id ? { ...x, now_playing: e.d.now_playing ?? undefined } : x)) } }
    }
    // A watch party started or changed (#384), whole; or ended.
    case 'WatchPartyChanged':
      return { ...s, watchParties: { ...s.watchParties, [e.d.party.channel_id]: e.d.party } }
    case 'WatchPartyEnded': {
      if (!s.watchParties[e.d.channel_id]) return s
      const { [e.d.channel_id]: _gone, ...others } = s.watchParties
      return { ...s, watchParties: others }
    }
    case 'LayoutChanged':
      return applyLayout(s, e.d.layout)
    case 'ChannelCreated':
    // Back from Recently deleted: its history loads when it's opened; our counts and mutes in it
    // follow as ReadStateUpdated and MutesChanged.
    case 'ChannelRestored':
      if (!knownKind(e.d.channel)) return s
      return { ...s, channels: { ...s.channels, [e.d.channel.id]: e.d.channel } }
    case 'ServerCreated':
      // yours only (#80): a server from before the lockdown tells everyone
      if (e.d.server.owner_id !== s.me?.id) return s
      return s.servers.some((x) => x.id === e.d.server.id) ? s : { ...s, servers: [...s.servers, e.d.server] }
    // You joined a server (#80): everything Ready would carry for it.
    case 'ServerJoined': {
      if (e.d.user_id !== s.me?.id) return s
      const next = serverRestored(s, e.d.snapshot)
      return {
        ...next,
        voice: { ...next.voice, ...Object.fromEntries(e.d.voice.filter((v) => v.members.length > 0).map((v) => [v.channel_id, v.members])) },
        streams: e.d.streams.reduce<AppState['streams']>((acc, x) => withStream(acc, x), next.streams),
        stageShares: e.d.stage_shares.reduce<AppState['stageShares']>((acc, x) => withStageShare(acc, x), next.stageShares),
        watchParties: { ...next.watchParties, ...Object.fromEntries(e.d.watch_parties.map((p) => [p.channel_id, p])) },
      }
    }
    case 'MemberJoined': {
      const list = s.members[e.d.server_id] ?? []
      if (list.some((m) => m.user.id === e.d.member.user.id)) return s
      return { ...s, members: { ...s.members, [e.d.server_id]: [...list, e.d.member] } }
    }
    // Its owner handed a server to another member (#418).
    case 'ServerOwnerChanged': {
      const at = s.servers.findIndex((x) => x.id === e.d.server_id)
      if (at < 0 || s.servers[at].owner_id === e.d.owner_id) return s
      const servers = s.servers.slice()
      servers[at] = { ...servers[at], owner_id: e.d.owner_id }
      return { ...s, servers }
    }
    // Its owner changed how a server looks (#475: its banner): the server as it is now.
    case 'ServerUpdated': {
      const at = s.servers.findIndex((x) => x.id === e.d.server.id)
      if (at < 0) return s
      const servers = s.servers.slice()
      servers[at] = e.d.server
      return { ...s, servers }
    }
    // Someone left a server or was removed from it (#371). For you, the server goes from your rail with everything in
    // it (#80: servers are private; you're back only through an invite).
    case 'MemberLeft': {
      const sid = e.d.server_id
      if (e.d.user_id === s.me?.id) return serverDeleted(s, sid)
      const list = s.members[sid]
      return list?.some((m) => m.user.id === e.d.user_id)
        ? { ...s, members: { ...s.members, [sid]: list.filter((m) => m.user.id !== e.d.user_id) } }
        : s
    }
    case 'MemberUpdated': {
      const list = s.members[e.d.server_id]
      if (!list?.some((m) => m.user.id === e.d.member.user.id)) return s
      return { ...s, members: { ...s.members, [e.d.server_id]: list.map((m) => (m.user.id === e.d.member.user.id ? e.d.member : m)) } }
    }
    case 'PrivateNicknameChanged': {
      const { [e.d.target_id]: _old, ...rest } = s.privateNicks
      return { ...s, privateNicks: e.d.nickname ? { ...rest, [e.d.target_id]: e.d.nickname } : rest }
    }
    case 'Typing': {
      const { channel_id: c, user_id: u } = e.d
      // sent before their message, delivered after it: no ghost indicator for a message already in (#652)
      const stopped = s.typingStops[c]?.[u]
      if (stopped !== undefined && now - stopped < TYPING_STOP_GUARD_MS) return s
      // Indicators that ran out in this chat go now (nothing else removes one whose author never sent).
      const held = s.typing[c] ?? {}
      let live = held
      for (const k in held) {
        if (held[k] > now) continue
        live = Object.fromEntries(Object.entries(held).filter(([, until]) => until > now))
        break
      }
      return { ...s, typing: { ...s.typing, [c]: { ...live, [u]: now + TYPING_TTL_MS } } }
    }
    case 'VoiceJoined': {
      const { channel_id: c, user_id: u, flags } = e.d
      const list = (s.voice[c] ?? []).filter((m) => m.user_id !== u)
      return { ...s, voice: { ...s.voice, [c]: [...list, { user_id: u, flags }] } }
    }
    case 'VoiceLeft': {
      const { channel_id: c, user_id: u } = e.d
      const list = (s.voice[c] ?? []).filter((m) => m.user_id !== u)
      const { [c]: _gone, ...rest } = s.voice
      return { ...s, voice: list.length ? { ...s.voice, [c]: list } : rest }
    }
    case 'VoiceStateChanged': {
      const { channel_id: c, user_id: u, flags } = e.d
      const list = s.voice[c]
      if (!list) return s
      return { ...s, voice: { ...s.voice, [c]: list.map((m) => (m.user_id === u ? { ...m, flags } : m)) } }
    }
    // A new account, or someone you just came to share a server, a DM or a group with (#486): a copy you have takes
    // their profile as it is now, and keeps its presence (their presence follows).
    case 'UserCreated': {
      const had = s.people[e.d.user.id]
      return { ...s, people: { ...s.people, [e.d.user.id]: had ? { ...had, user: e.d.user } : { user: e.d.user, online: false, last_seen_at: null, status: 'offline' } } }
    }
    case 'PresenceChanged': {
      const p = s.people[e.d.user_id]
      if (!p) return s
      // someone who looks offline shows no activity (#275; the server says so too, right after)
      const listening = e.d.online ? p.listening : undefined
      const playing = e.d.online ? p.playing : undefined
      // their custom status rides on every presence change (#152): absent is none
      const custom_status = e.d.online ? (e.d.custom_status ?? undefined) : undefined
      return { ...s, people: { ...s.people, [e.d.user_id]: { ...p, online: e.d.online, last_seen_at: e.d.last_seen_at ?? p.last_seen_at, status: presenceStatus(e.d.status, e.d.online), idle: e.d.idle ?? false, listening, playing, custom_status, in_servers: e.d.in_servers ?? [] } } }
    }
    // What someone's Spotify plays (#275), as the server lets you see it.
    case 'ListeningChanged': {
      const p = s.people[e.d.user_id]
      if (!p) return s
      return { ...s, people: { ...s.people, [e.d.user_id]: { ...p, listening: e.d.listening ?? undefined } } }
    }
    // The game someone plays (#380), as the server lets you see it.
    case 'PlayingChanged': {
      const p = s.people[e.d.user_id]
      if (!p) return s
      return { ...s, people: { ...s.people, [e.d.user_id]: { ...p, playing: e.d.playing ?? undefined } } }
    }
    // your own status and hidden list reach only your own sessions; anything else isn't ours to keep
    case 'StatusChanged':
      return e.d.user_id === s.me?.id ? { ...s, myStatus: e.d.status } : s
    case 'MyCustomStatusChanged':
      return e.d.user_id === s.me?.id ? { ...s, myCustomStatus: e.d.status } : s
    case 'AppearOfflineChanged': {
      if (e.d.user_id !== s.me?.id) return s
      const rest = s.appearOfflineTo.filter((id) => id !== e.d.target_id)
      return { ...s, appearOfflineTo: e.d.hidden ? [...rest, e.d.target_id] : rest }
    }
    case 'LiveNotifyChanged': {
      if (e.d.user_id !== s.me?.id) return s
      const has = s.liveNotify.includes(e.d.target_id)
      if (e.d.on) return has ? s : { ...s, liveNotify: [...s.liveNotify, e.d.target_id] }
      return has ? { ...s, liveNotify: s.liveNotify.filter((id) => id !== e.d.target_id) } : s
    }
    case 'ProfileUpdated':
      return profileUpdated(s, e.d)
    case 'GroupMembersChanged':
      return { ...s, dmMembers: { ...s.dmMembers, [e.d.channel_id]: e.d.user_ids } }
    case 'ChannelUpdated': {
      if (!knownKind(e.d.channel)) return s.channels[e.d.channel.id] ? dropChannel(s, e.d.channel.id) : s
      // Where a channel sits is the layout's (#54): a rename that crosses a move must not move it back.
      const held = s.channels[e.d.channel.id]
      const c = held ? placed(e.d.channel, held.category_id, held.position) : e.d.channel
      return { ...s, channels: { ...s.channels, [c.id]: c } }
    }
    case 'ChannelRemoved':
      return dropChannel(s, e.d.channel_id)
    case 'ChannelDeleted':
      return channelDeleted(s, e.d.channel_id)
    case 'ServerDeleted':
      return serverDeleted(s, e.d.server_id)
    case 'ServerRestored':
      return serverRestored(s, e.d.snapshot)
    case 'ReadStateUpdated': {
      const c = e.d.channel_id
      const point = e.d.last_read_message_id
      // Messages newer than the point (they can race the event) stay unread.
      const after = (s.messages[c] ?? []).filter(
        (m) => (point === null || m.id > point) && !m.deleted && countsAsUnread(m, s.me?.id),
      )
      const me = s.me?.id ?? ''
      return {
        ...s,
        reads: {
          ...s.reads,
          // The server's absolute counts include mentions in quote replies and messages that aren't
          // loaded (a detached window); an older server sends none, and then only what is loaded can be counted.
          [c]: { channel_id: c, last_read_message_id: point, unread: e.d.unread ?? after.length, mentions: e.d.mentions ?? after.filter((m) => m.mentions.includes(me)).length },
        },
      }
    }
    case 'MutesChanged':
      return { ...s, mutes: e.d.mutes }
    case 'NotifyLevelsChanged':
      return { ...s, notifyLevels: e.d.levels }
    case 'FrequentEmoji':
      return { ...s, frequentEmoji: e.d.frequent_emoji }
    case 'QuoteAwardChanged':
      return awardChanged(s, e.d)
    case 'ThreadSeen':
      return threadSeen(s, e.d)
    case 'SpeakerLinksChanged':
      return { ...s, speakerLinks: { ...s.speakerLinks, [e.d.server_id]: e.d.links } }
    case 'QotyStarted':
    case 'QotyUpdated':
    case 'QotyEnded':
      return { ...s, qoty: { ...s.qoty, [e.d.event.server_id]: withMyOptions(e.d.event, s.me?.id, s.qoty[e.d.event.server_id]) } }
    case 'ConversationVisibility': {
      const { [e.d.channel_id]: _x, ...rest } = s.hidden
      return { ...s, hidden: e.d.hidden ? { ...rest, [e.d.channel_id]: true } : rest }
    }
    // VoiceLeft deliberately leaves streams alone: the server follows it with StreamEnded.
    case 'StreamStarted':
    case 'StreamUpdated':
      return { ...s, streams: withStream(s.streams, e.d.stream) }
    case 'StreamEnded': {
      const { channel_id: c, user_id: u } = e.d
      const { [u]: _gone, ...rest } = s.streams[c] ?? {}
      if (!(u in (s.streams[c] ?? {}))) return s
      const { [c]: _ch, ...others } = s.streams
      return { ...s, streams: Object.keys(rest).length ? { ...others, [c]: rest } : others }
    }
    case 'ViewersChanged': {
      const cur = s.streams[e.d.channel_id]?.[e.d.user_id]
      if (!cur) return s
      return { ...s, streams: withStream(s.streams, { ...cur, viewers: e.d.viewers, ghosts: e.d.ghosts ?? 0 }) }
    }
    case 'SoundCreated':
    case 'SoundUpdated':
      return { ...s, sounds: { ...s.sounds, [e.d.sound.id]: e.d.sound } }
    case 'SoundDeleted': {
      const { [e.d.sound_id]: _gone, ...sounds } = s.sounds
      return {
        ...s,
        sounds,
        soundFavourites: s.soundFavourites.filter((id) => id !== e.d.sound_id),
        frequentSounds: s.frequentSounds.filter((id) => id !== e.d.sound_id),
        // a deleted sound is nobody's join sound any more (#121; the server clears it too)
        members: membersWithoutJoinSound(s.members, e.d.server_id, e.d.sound_id),
      }
    }
    case 'SoundPlayed':
      return s // played by the listener in soundboard.svelte.ts; nothing to keep
    case 'ServerOrderChanged':
      return { ...s, serverOrder: e.d.server_ids }
    case 'DmLayoutChanged':
      return { ...s, dmLayout: fullDmLayout(e.d.layout) }
    case 'PersonDndChanged':
      return e.d.user_id === s.me?.id ? { ...s, personDnd: e.d.list } : s
    case 'ActivityHiddenChanged':
      return e.d.user_id === s.me?.id ? { ...s, activityHidden: e.d.list } : s
    case 'MyServerStatusesChanged':
      return e.d.user_id === s.me?.id ? { ...s, myServerStatuses: e.d.list } : s
    case 'BlocksChanged':
      return e.d.user_id === s.me?.id ? { ...s, blocks: e.d.list } : s
    case 'InboxFiltersChanged':
      return e.d.user_id === s.me?.id ? { ...s, inboxFilters: e.d.filters } : s
    case 'ViewOnceOpened':
      return s // kept by lib/viewOnce.svelte.ts (#311)
    case 'InvitesChanged':
      return e.d.user_id === s.me?.id ? { ...s, invitesRev: { ...s.invitesRev, [e.d.server_id]: (s.invitesRev[e.d.server_id] ?? 0) + 1 } } : s
    case 'BansChanged':
      return e.d.user_id === s.me?.id ? { ...s, bansRev: { ...s.bansRev, [e.d.server_id]: (s.bansRev[e.d.server_id] ?? 0) + 1 } } : s
    case 'ChannelOrderChanged': {
      if (e.d.user_id !== s.me?.id) return s
      const { [e.d.server_id]: _was, ...rest } = s.channelOrders
      return { ...s, channelOrders: e.d.order ? { ...rest, [e.d.server_id]: e.d.order } : rest }
    }
    case 'PlanRemindersChanged':
      return { ...s, planReminders: e.d.on }
    // scheduled messages (#299) and reminders (#300) are kept by their own stores (lib/scheduled.svelte.ts,
    // lib/reminders.svelte.ts)
    case 'ScheduledSaved':
    case 'ScheduledRemoved':
    case 'ReminderSaved':
    case 'ReminderRemoved':
    // saved messages (#315) are kept by lib/bookmarks.svelte.ts
    case 'BookmarkSaved':
    case 'BookmarkRemoved':
      return s
    case 'SoundFavourites':
      return { ...s, soundFavourites: e.d.favourites }
    case 'FrequentSounds':
      return { ...s, frequentSounds: e.d.frequent }
    case 'ServerVoiceChanged':
      return { ...s, serverVoice: withServerVoice(s.serverVoice, e.d.state) }
    case 'VoiceDisconnected':
      return s // the notice is the voice store's (voice.svelte.ts); the VoiceLeft that follows updates the list
    case 'CallStarted':
      return { ...s, calls: { ...s.calls, [e.d.call.channel_id]: e.d.call } }
    case 'CallEnded': {
      if (s.calls[e.d.channel_id]?.id !== e.d.call_id) return s
      const { [e.d.channel_id]: _c, ...calls } = s.calls
      return { ...s, calls }
    }
    // rings are the call store's (calls.svelte.ts)
    case 'CallRinging':
    case 'CallRingEnded':
      return s
    case 'EmojiCreated':
    case 'EmojiUpdated':
      return { ...s, customEmoji: { ...s.customEmoji, [e.d.emoji.id]: e.d.emoji } }
    case 'EmojiDeleted':
      return { ...s, customEmoji: { ...s.customEmoji, [e.d.emoji.id]: { ...e.d.emoji, hash: null, still_hash: null } } }
    case 'MessagePinned': {
      const { channel_id: c, pinned } = e.d
      const id = pinned.message.id
      const mark = (m: Message): Message => ({ ...m, pin: pinned.pin })
      // the loaded copy (a clip's is in the feeds, #257), when there is one, has your own reactions marked
      const held = findMessage(s, c, id) ?? loadedRoot(s, c, id)
      const listed = (list: PinnedMessage[]) => [{ ...pinned, message: held ? mark(held) : pinned.message }, ...list.filter((p) => p.message.id !== id)]
      return mapPins(mapFeedItems(mapMessage(s, c, id, mark), c, id, mark), c, listed)
    }
    case 'MessageUnpinned': {
      const { channel_id: c, message_id: id } = e.d
      const unmark = ({ pin: _p, ...m }: Message): Message => m
      return mapPins(mapFeedItems(mapMessage(s, c, id, unmark), c, id, unmark), c, (list) => list.filter((p) => p.message.id !== id))
    }
    case 'ReactionAdded':
    case 'ReactionRemoved': {
      const { channel_id: c, message_id: id, emoji, user_id, count } = e.d
      // The event carries the absolute count, so a reordered pair still ends on the latest value.
      const mine = user_id === s.me?.id
      const me = mine ? e.t === 'ReactionAdded' : undefined
      // who reacted follows too (#508: Hide completely leaves the people you hide out of the count)
      const who = (users: string[] | undefined) => {
        if (!users) return undefined
        const rest = users.filter((u) => u !== user_id)
        return e.t === 'ReactionAdded' ? [...rest, user_id] : rest
      }
      const apply = (m: Message): Message => {
        const has = m.reactions.some((r) => r.emoji === emoji)
        const reactions = (has ? m.reactions : [...m.reactions, { emoji, count, me: false, users: [] }])
          .map((r) => (r.emoji === emoji ? { ...r, count, me: me ?? r.me, users: who(r.users) } : r))
          .filter((r) => r.count > 0)
        return { ...m, reactions }
      }
      const base = mapFeedItems(s, c, id, apply) // a clip in the channel's feeds
      const loaded = !!findMessage(s, c, id) // not loaded: the fetch brings current reactions
      const inLatest = s.latest[c]?.id === id // the conversation preview keeps its own copy
      // a QotY option's copy and the open panel's quote, loaded or not (mapMessage reaches the latter when loaded)
      const q = loaded ? mapQotyMessages(base, id, apply) : mapOpenRoot(mapQotyMessages(base, id, apply), id, apply)
      if (!loaded && !inLatest) return q
      const next = loaded ? mapMessage(q, c, id, apply) : q
      return { ...next, latest: inLatest ? { ...s.latest, [c]: apply(s.latest[c]) } : s.latest }
    }
  }
}


function withStream(streams: AppState['streams'], x: StreamInfo): AppState['streams'] {
  return { ...streams, [x.channel_id]: { ...streams[x.channel_id], [x.user_id]: x } }
}

export function addPending(s: AppState, channel: string, p: Pending): AppState {
  return { ...s, pending: { ...s.pending, [channel]: [...(s.pending[channel] ?? []), p] } }
}

export function removePending(s: AppState, channel: string, nonce: string): AppState {
  const left = (s.pending[channel] ?? []).filter((p) => p.nonce !== nonce)
  const { [channel]: _gone, ...rest } = s.pending
  return { ...s, pending: left.length ? { ...s.pending, [channel]: left } : rest }
}

/** Unsent messages saved by an earlier run: all come back failed (never resent on their own). A
 * channel that is gone is skipped, and so is a nonce that is already pending. */
export function restoreUnsent(s: AppState, saved: Record<string, Pending[]>): AppState {
  const now = new Date().toISOString()
  const pending = { ...s.pending }
  let changed = false
  for (const [channel, list] of Object.entries(saved)) {
    if (!(channel in s.channels)) continue
    const known = new Set((pending[channel] ?? []).map((p) => p.nonce))
    // Failed, never resent: a message in flight at quit may already be on the server, so Retry can duplicate it.
    const fresh = list.filter((p) => !known.has(p.nonce)).map((p): Pending => ({ ...p, status: 'failed', created_at: p.created_at || now }))
    if (!fresh.length) continue
    pending[channel] = [...(pending[channel] ?? []), ...fresh]
    changed = true
  }
  if (!changed) return s
  // A reply to a quote known deleted can never post: it would sit failed forever.
  return Object.keys(saved).reduce((acc, channel) => withoutDeadReplies(acc, channel), { ...s, pending })
}

/** An unsent message as a normal one (yours), so it renders through the same path as a sent one. */
export function pendingMessage(p: Pending, channelId: string, meId: string): Message {
  return {
    id: `pending:${p.nonce}`, channel_id: channelId, author_id: meId, kind: 'normal', content: p.content,
    reply_to_id: p.reply_to_id, created_at: p.created_at, edited_at: null, deleted: false, mentions: [], reactions: [],
    thread_root_id: p.thread_root_id, quote: null, qoty_card: null, clip: null, embeds: [],
    ...(p.gif ? { gif: p.gif } : {}),
  }
}

export function setPendingStatus(s: AppState, channel: string, nonce: string, status: Pending['status']): AppState {
  return { ...s, pending: { ...s.pending, [channel]: (s.pending[channel] ?? []).map((p) => (p.nonce === nonce ? { ...p, status } : p)) } }
}

/** Set the channel whose messages view is open (null: none): every other chat's live messages are bounded. */
export function setShownChannel(s: AppState, channel: string | null): AppState {
  if (s.shown === channel) return s
  // the chat that was open no longer says where its view is
  return s.trimmable !== undefined && s.trimmable !== channel ? { ...s, shown: channel, trimmable: undefined } : { ...s, shown: channel }
}

/** The open chat trims (#561) once it holds more than this many messages, while its view is at the latest. */
export const SHOWN_TRIM_AT = 600
/** ...down to this many: a gap of 200 between, so a trim comes once per 200 new messages, not on every one. */
export const SHOWN_KEEP = 400

/** Whether the open chat's view lets its oldest messages go (#561): at the latest (scrolled to the bottom of a list
 *  that reaches the present), and nothing it shows or holds points at a message up there: no reply being written, no
 *  quote being edited, no replies panel, no jump under way or message flashed from one, no "back to where you were",
 *  no message being edited or with its menu open (`holds`). Pure: the view passes what it knows. */
export function canTrimShown(v: {
  atBottom: boolean
  detached: boolean
  replying: boolean
  editingQuote: boolean
  repliesOpen: boolean
  jumping: boolean
  flashing: boolean
  backTo: boolean
  holds: number
}): boolean {
  return v.atBottom && !v.detached && !v.replying && !v.editingQuote && !v.repliesOpen && !v.jumping && !v.flashing && !v.backTo && v.holds === 0
}

/** How many of the open chat's oldest messages to cut (#561), given its length and its first unread message's index
 *  (-1: none unread). Nothing until it's past `SHOWN_TRIM_AT`; then down to `SHOWN_KEEP`, but unread messages stay (the
 *  NEW line needs them) unless they alone are past `SHOWN_TRIM_AT`, when it's down to `SHOWN_KEEP` anyway (as a chat
 *  that isn't open drops its oldest unread past `UNSEEN_CAP`). */
export function shownCut(length: number, firstUnread: number): number {
  if (length <= SHOWN_TRIM_AT) return 0
  const cut = length - SHOWN_KEEP
  if (firstUnread < 0 || firstUnread >= cut || length - firstUnread > SHOWN_TRIM_AT) return cut
  return firstUnread
}

/** The open chat's view is at the latest with nothing held above (`at`, from `canTrimShown`), or isn't: it is trimmed
 *  now if it's past `SHOWN_TRIM_AT` (coming back down after paging up through history), and on each new message while
 *  it stays so. Only for the chat that's open (`shown`); unknown open chat: nothing changes. */
export function setShownAtLatest(s: AppState, channel: string, at: boolean): AppState {
  if (!at) return s.trimmable === channel ? { ...s, trimmable: undefined } : s
  if (channel !== s.shown) return s
  return boundShown(s.trimmable === channel ? s : { ...s, trimmable: channel }, channel)
}

/** The open chat cut by `shownCut` (older ones become fetchable again on scroll-up, as after leaving it). */
function boundShown(s: AppState, channel: string): AppState {
  const list = s.messages[channel]
  if (!list || list.length <= SHOWN_TRIM_AT || detached(s, channel)) return s
  const cut = shownCut(list.length, firstUnreadAt(s, channel, list))
  return cut > 0 ? cutHistory(s, channel, cut) : s
}

/** The index of `channel`'s first unread message in `list`: 0 with a read state but no read point (all unread), -1 with
 *  no read state or none unread. */
function firstUnreadAt(s: AppState, channel: string, list: Message[]): number {
  const read = s.reads[channel]
  if (!read) return -1
  const last = read.last_read_message_id
  return last === null ? 0 : list.findIndex((m) => m.id > last)
}

/** Messages kept for a channel when you leave it: its two newest pages. */
export const KEEP_ON_LEAVE = 100

/** Keep only the newest `keep` messages of `channel` (on leaving it), so a long session doesn't
 * hold every message ever scrolled through. Older ones become fetchable again on scroll-up. */
export function trimHistory(s: AppState, channel: string, keep = KEEP_ON_LEAVE): AppState {
  const list = s.messages[channel]
  // A detached window is never trimmed: its newest messages aren't the channel's latest.
  if (!list || list.length <= keep || detached(s, channel)) return s
  // Never drop unread messages: the NEW line needs them (and an older server's ReadStateUpdated
  // carries no counts, so they're recounted from what's loaded). A channel with a read state but no read point is all unread: keep it whole.
  const firstUnread = firstUnreadAt(s, channel, list)
  const cut = firstUnread >= 0 ? Math.min(list.length - keep, firstUnread) : list.length - keep
  return cut <= 0 ? s : cutHistory(s, channel, cut)
}

/** `channel` without its oldest `cut` messages: older ones become fetchable again on scroll-up. */
function cutHistory(s: AppState, channel: string, cut: number): AppState {
  const h = s.history[channel]
  const kept = s.messages[channel].slice(cut)
  return {
    ...s,
    messages: { ...s.messages, [channel]: kept },
    history: h && h.start !== false ? { ...s.history, [channel]: { ...h, start: false } } : s.history,
    // they only guard the reply counts of loaded quotes
    goneReplies: goneOfLoaded(s.goneReplies, channel, kept, s.openRoot),
  }
}

/** `gone` keeping, of `channel`'s, only those whose quote is in `kept` or is the open panel's; the same object when
 *  nothing goes. */
function goneOfLoaded(gone: AppState['goneReplies'], channel: string, kept: Message[], openRoot: Message | null): AppState['goneReplies'] {
  const mine = Object.entries(gone).filter(([, g]) => g.channel === channel)
  if (!mine.length) return gone
  const roots = new Set(kept.map((m) => m.id))
  if (openRoot) roots.add(openRoot.id)
  if (mine.every(([, g]) => roots.has(g.root))) return gone
  return Object.fromEntries(Object.entries(gone).filter(([, g]) => g.channel !== channel || roots.has(g.root)))
}

/** Most messages a chat that isn't open keeps, unread or not. Past this its oldest unread go too: opening it then
 *  starts from a list that doesn't reach its read point, as it does after every Ready. */
export const UNSEEN_CAP = 500

/** `channel` cut to what leaving it keeps (`trimHistory`), and never past `UNSEEN_CAP`: for live messages arriving in
 *  a chat that isn't open. */
export function boundUnseen(s: AppState, channel: string): AppState {
  const t = trimHistory(s, channel)
  const list = t.messages[channel]
  if (!list || list.length <= UNSEEN_CAP || detached(t, channel)) return t
  return cutHistory(t, channel, list.length - UNSEEN_CAP)
}

/** Add an older page fetched with `before` = the channel's oldest message at the time. Dropped if
 * the list was trimmed meanwhile (adding it would leave a hole that scroll-up never fills), with
 * history untouched. A page shorter than a full one marks the channel start as reached. */
export function addOlder(s: AppState, channel: string, before: string, older: Message[]): AppState {
  // Only prepends and trims change messages[0], so a different head means a trim (or newer page) intervened.
  if (s.messages[channel]?.[0]?.id !== before) return s
  // The start marker is set here, with the add, so a dropped page can't mark a trimmed list as "start reached".
  return markHistory(addHistory(s, channel, older), channel, older.length < PAGE)
}

/** Prepend an older page of history (from scroll-up). */
export function addHistory(s: AppState, channel: string, older: Message[]): AppState {
  let list = s.messages[channel] ?? []
  for (const m of older) list = upsertMessage(list, m)
  return withoutDeadReplies({ ...s, messages: { ...s.messages, [channel]: list } }, channel)
}

/** Two copies of one message (same id, so same chat and time) that read the same (#349): every other field, compared
 *  by value, in any key order, an absent field the same as an undefined one. */
function sameMessage(a: Message, b: Message): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (k === 'id' || k === 'channel_id' || k === 'created_at') continue
    if (!sameValue(a[k as keyof Message], b[k as keyof Message])) return false
  }
  return true
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]))
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[k], y[k])) return false
  return true
}

/** Set `channel`'s loaded messages by a page fetched again (#263): within the span the page covers (`inSpan`), a held
 * message takes the page's copy, and one the page doesn't have is gone (removed for good). Nothing is added (the loaded
 * list is contiguous, so the span holds nothing it lacks) and nothing outside the span moves; `skip` (changed live while
 * it loaded) keeps the copy held. The state is returned as is when nothing changed. */
export function applyRefreshed(
  s: AppState,
  channel: string,
  page: Message[],
  inSpan: (id: string) => boolean,
  skip: ReadonlySet<string>,
): AppState {
  const list = s.messages[channel]
  if (!list) return s
  const fresh = new Map(page.map((m) => [m.id, m]))
  let changed = false
  const next: Message[] = []
  for (const m of list) {
    const f = fresh.get(m.id)
    if (skip.has(m.id) || (!f && !inSpan(m.id))) next.push(m)
    else if (!f) changed = true
    else if (sameMessage(f, m)) next.push(m)
    else {
      changed = true
      next.push(f)
    }
  }
  return changed ? withoutDeadReplies({ ...s, messages: { ...s.messages, [channel]: next } }, channel) : s
}

export function markHistory(s: AppState, channel: string, reachedStart: boolean): AppState {
  const prev = s.history[channel]
  return { ...s, history: { ...s.history, [channel]: { loaded: true, start: reachedStart || !!prev?.start, end: prev?.end ?? true } } }
}

// --- Detached windows (jump to a message): `history[c].end === false` means the list is a slice of
// the past, not the latest. Live messages aren't spliced into it (that would leave a gap), it is
// never trimmed, and paging forward (`appendNewer`) or reloading the latest attaches it again. ---

/** A full page of history, as the server sends it. */
export const PAGE = 50
/** An `around` window's share of a full page: older than the target, and newer (the server's split). */
const AROUND_OLDER = PAGE / 2
const AROUND_NEWER = PAGE - 1 - PAGE / 2

const detached = (s: AppState, channel: string) => s.history[channel]?.end === false

/** `h` waiting for `ids` (none: the field goes). */
function missing(h: History, ids: string[]): History {
  const { missed: _old, ...rest } = h
  return ids.length ? { ...rest, missed: ids } : rest
}

function withMissed(h: History, id: string): History {
  const ids = [...new Set([...(h.missed ?? []), id])].sort()
  if (ids.length <= MISSED_CAP) return missing(h, ids)
  return { ...missing(h, ids.slice(-MISSED_CAP)), missedMore: true }
}

/** Where `list` stands: at the latest when `end` and no missed live message newer than its newest
 * remains (a missed id it doesn't hold but is older than its newest is gone: pages are contiguous).
 * With older missed ids dropped, the first time it would be at the latest it fetches one more page. */
function reached(list: Message[], h: History | undefined, end: boolean): History {
  const newest = list[list.length - 1]?.id ?? ''
  const waiting = (h?.missed ?? []).filter((id) => id > newest)
  const more = !!h?.missedMore
  const at = end && !waiting.length && !more
  const base: History = { loaded: true, start: false, end: at }
  if (at) return base
  const next = missing(base, waiting)
  // Nothing else waiting at the end: the extra page is the next one asked for, so the flag goes.
  const extraNow = end && !waiting.length
  return more && !extraNow ? { ...next, missedMore: true } : next
}

function sorted(page: Message[]): Message[] {
  let list: Message[] = []
  for (const m of page) list = upsertMessage(list, m)
  return list
}

/** Replace `channel`'s list with the window `around` a message (a jump). A side shorter than its
 * share reached the channel's start or the latest. */
export function loadWindow(s: AppState, channel: string, page: Message[], around: string): AppState {
  const list = sorted(page)
  const start = list.filter((m) => m.id < around).length < AROUND_OLDER
  const end = list.filter((m) => m.id > around).length < AROUND_NEWER
  const h = { ...reached(list, s.history[channel], end), start }
  return withoutDeadReplies({ ...s, messages: { ...s.messages, [channel]: list }, history: { ...s.history, [channel]: h } }, channel)
}

/** Replace `channel`'s list with its latest page ("Jump to present"): attached again, unless a live
 * message newer than the page arrived meanwhile (then one `after` page fetches it). */
export function loadLatest(s: AppState, channel: string, page: Message[]): AppState {
  const list = sorted(page)
  const h = { ...reached(list, s.history[channel], true), start: list.length < PAGE }
  return withoutDeadReplies({ ...s, messages: { ...s.messages, [channel]: list }, history: { ...s.history, [channel]: h } }, channel)
}

// --- Coming back after a reconnect (#329): the chat's loaded list is from before it, and any number of messages may
// have come since. One page on from its newest can't leave a hole; the latest page can, once more than a page came. ---

/** Where `channel`, holding messages from before a reconnect, goes on from (an `after` page: the newest of those
 *  messages) rather than taking its latest page, or null. It goes on when you have unread messages from within or just
 *  after what it holds, so the NEW line and what follows it are reached by reading on, as in a jump's window. Caught up
 *  (or having read further on another device), your place is the latest. */
export function resumePoint(s: AppState, channel: string): string | null {
  const h = s.history[channel]
  const read = s.reads[channel]
  if (!h?.resume || h.loaded || !read || read.unread <= 0) return null
  return read.last_read_message_id === null || read.last_read_message_id <= h.resume ? h.resume : null
}

/** Add the page fetched after `resumePoint`. A short one reaches the latest (live messages that joined the list since
 *  the reconnect are within it or just after). A full one leaves more to come: the list becomes a window paged forward
 *  from its bottom, and a live message beyond the page waits for that paging, noted (no hole). */
export function resumeAfter(s: AppState, channel: string, page: Message[]): AppState {
  const start = !!s.history[channel]?.start
  if (page.length < PAGE) {
    const next = addHistory(s, channel, page)
    return { ...next, history: { ...s.history, [channel]: { loaded: true, start, end: true } } }
  }
  const last = page.reduce((a, m) => (m.id > a ? m.id : a), '')
  const held = s.messages[channel] ?? []
  const first = page.reduce((a, m) => (m.id < a ? m.id : a), last)
  const beyond = held.filter((m) => m.id > last)
  const mine = !!s.me && beyond.some((m) => m.author_id === s.me!.id)
  let h: History = mine ? { loaded: true, start, end: false, toLatest: true } : { loaded: true, start, end: false, openAt: first }
  for (const m of beyond) h = withMissed(h, m.id)
  const next = addHistory({ ...s, messages: { ...s.messages, [channel]: held.filter((m) => m.id <= last) } }, channel, page)
  return { ...next, history: { ...s.history, [channel]: h } }
}

/** The view has landed where `resumeAfter` asked (or a jump took it elsewhere): the request goes. */
export function landed(s: AppState, channel: string): AppState {
  const h = s.history[channel]
  if (!h || (!h.openAt && !h.toLatest)) return s
  const { openAt: _at, toLatest: _latest, ...rest } = h
  return { ...s, history: { ...s.history, [channel]: rest } }
}

/** Stands for "before the chat's first message": the smallest message id there is (#419). */
export const CHAT_START = '00000000000000000000000000'

/** Where a chat opens when its latest page wouldn't reach the NEW line (#332): around your read point, as a jump's
 *  window, when more than a page is unread and it isn't going on from what it holds (`resumePoint`). That's a first
 *  visit with more than a page unread, or a reconnect after you read part of the way on another device (your read
 *  point past what it holds, more than a page still below it). Never read at all (no read point: the chat was empty
 *  when you joined it, so every message in it is unread), it opens at the chat's start, its oldest unread message:
 *  [CHAT_START] (#419). Null otherwise (the latest page): caught up, or a page or less unread. */
export function unreadWindowPoint(s: AppState, channel: string): string | null {
  const h = s.history[channel]
  const read = s.reads[channel]
  if (h?.loaded || !read || read.unread <= PAGE) return null
  if (resumePoint(s, channel) !== null) return null
  return read.last_read_message_id ?? CHAT_START
}

/** Open `channel` at its first unread message (#332): the window around `readPoint` (`loadWindow`), asking the view
 *  to bring the first message after the read point to the top (`openAt`, as `resumeAfter` does), the NEW line above
 *  it; reading on pages forward to the latest. */
export function openAtUnread(s: AppState, channel: string, page: Message[], readPoint: string): AppState {
  const next = loadWindow(s, channel, page, readPoint)
  const first = next.messages[channel]?.find((m) => m.id > readPoint)?.id
  const h = next.history[channel]
  return first && h ? { ...next, history: { ...next.history, [channel]: { ...h, openAt: first } } } : next
}

/** Add `channel`'s latest page to what it holds (a first visit, or a reconnect's reload when your place is the latest).
 *  A full page that doesn't meet what it holds takes the list's place (as "Jump to present" does), keeping only live
 *  messages newer than it, and scroll-up pages back from it (no hole). Unread messages dropped that way are reached
 *  again by scrolling up, the NEW line with them. */
export function mergeLatest(s: AppState, channel: string, page: Message[]): AppState {
  const held = s.messages[channel] ?? []
  const first = page.reduce((a, m) => (a === '' || m.id < a ? m.id : a), '')
  const last = page.reduce((a, m) => (m.id > a ? m.id : a), '')
  const resume = s.history[channel]?.resume
  // Held from before a reconnect: they meet the page if their newest is in it. Otherwise only live messages are held
  // (never paged in, so not contiguous): any older than the page are cut off from it.
  const meets = page.length < PAGE || (resume ? resume >= first : !held.some((m) => m.id < first))
  if (meets) return markHistory(addHistory(s, channel, page), channel, page.length < PAGE)
  const list = sorted([...page, ...held.filter((m) => m.id > last)])
  const h: History = { loaded: true, start: false, end: true }
  return withoutDeadReplies({ ...s, messages: { ...s.messages, [channel]: list }, history: { ...s.history, [channel]: h } }, channel)
}

/** Add a newer page fetched with `after` = the channel's newest message at the time (paging a
 * detached window forward). Dropped if the list changed meanwhile; a short page reaches the latest
 * (unless a live message it doesn't hold was missed meanwhile). */
export function appendNewer(s: AppState, channel: string, after: string, page: Message[]): AppState {
  const list = s.messages[channel]
  if (!list?.length || list[list.length - 1].id !== after) return s
  const h = s.history[channel]
  const next = addHistory(s, channel, page)
  const at = { ...reached(next.messages[channel], h, page.length < PAGE), start: !!h?.start }
  return { ...next, history: { ...s.history, [channel]: at } }
}

/** Called after a forward page after `after` (the channel's newest) came back empty a second time:
 * the missed messages in `stale` (those pending when that request was sent) and any dropped older
 * ones are not coming, so they are given up. A live message that arrived during the request is not
 * given up (that would leave a gap): the list stays detached waiting for it, and the caller pages on.
 * No-op when the list is no longer at `after` or is already attached. */
export function reachLatest(s: AppState, channel: string, after: string, stale: string[]): AppState {
  const list = s.messages[channel]
  const h = s.history[channel]
  if (!h || h.end || list?.[list.length - 1]?.id !== after) return s
  const { missedMore: _more, ...rest } = h
  const fresh = (h.missed ?? []).filter((id) => id > after && !stale.includes(id))
  const next = { ...missing(rest, fresh), loaded: true, end: !fresh.length }
  return { ...s, history: { ...s.history, [channel]: next } }
}

/** The answer to my vote (`answer`, the event as the server saw it then) applied to the vote we
 * hold now: only my own vote moves, so newer votes from others (a QotyUpdated that overtook the
 * answer) stay. The gateway's QotyUpdated for my vote still follows with the absolute counts.
 * Ignored for another event, or when we already have it. */
export function applyMyVote(s: AppState, answer: QotyEvent | undefined): AppState {
  const meId = s.me?.id
  const cur = answer && s.qoty[answer.server_id]
  if (!answer || !cur || cur.id !== answer.id || !meId) return s
  const mineIn = (e: QotyEvent) => e.options.find((o) => o.voters.includes(meId))?.message.id ?? null
  const was = mineIn(cur)
  const now = mineIn(answer)
  if (was === now || (now !== null && !cur.options.some((o) => o.message.id === now))) return s
  const options = cur.options.map((o) => {
    const others = o.voters.filter((u) => u !== meId)
    const voters = o.message.id === now ? [...others, meId] : others
    return voters.length === o.voters.length && o.message.id !== now && o.message.id !== was ? o : { ...o, voters, votes: voters.length }
  })
  const voters = cur.voters + (was === null ? 1 : 0) - (now === null ? 1 : 0)
  return { ...s, qoty: { ...s.qoty, [cur.server_id]: { ...cur, options, voters } } }
}

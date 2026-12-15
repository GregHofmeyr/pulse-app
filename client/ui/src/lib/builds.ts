// Builds channels (#617): feeds of a channel's builds and pure helpers over them. The feeds live in `AppState.buildFeeds`
// (as clips' do in `clipFeeds`); a build's comments live in `threads` like any thread's replies.
import type { AppState } from './state'
import type { Attachment } from './protocol/Attachment'
import type { BuildFacets } from './protocol/BuildFacets'
import type { BuildSort } from './protocol/BuildSort'
import type { EmbedThumb } from './protocol/EmbedThumb'
import type { Event } from './protocol/Event'
import type { Message } from './protocol/Message'
import { build_limits } from './protocol/limits'
import { nameKey } from './quotes'
import type { TagCount } from './protocol/TagCount'

/** The server's `build_limits` (generated into protocol/limits.ts, #415). The server counts code points; inputs capped
 *  with `maxlength` count UTF-16 units, so the client is only ever stricter. */
export const BUILD_LIMITS = {
  titleChars: build_limits.TITLE_CHARS,
  notesChars: build_limits.NOTES_CHARS,
  maxScreenshots: build_limits.MAX_SCREENSHOTS,
  linkChars: build_limits.LINK_CHARS,
  maxTags: build_limits.MAX_TAGS,
  tagChars: build_limits.TAG_CHARS,
  templateChars: build_limits.TEMPLATE_CHARS,
} as const

/** A tag's key (#624), as the server's `quotes::name_key`: inner whitespace collapsed, lowercase. What filters name. */
export const tagKey = (name: string): string => nameKey(name)

/** What's wrong with a tag as typed (null: nothing): 1 to 24 characters of letters, digits, spaces, `-`, `+`, `'` and
 *  `.` (the server's rule; `,` and `#` never, as the input and the query string use them). */
export function tagProblem(raw: string): string | null {
  const t = raw.trim().split(/\s+/).join(' ')
  if (!t) return "A tag can't be blank."
  if ([...t].length > BUILD_LIMITS.tagChars) return `Tags can be up to ${BUILD_LIMITS.tagChars} characters.`
  if (!/^[\p{L}\p{N} \-+'.]+$/u.test(t)) return "Tags can have letters, digits, spaces and - + ' . only."
  return null
}

/** Which builds of a channel a feed shows: one game (id), ones carrying every one of these tags (#624, keys, sorted),
 *  archived ones too, ones with these words, and/or only the ones you starred (the Favourites section's own feed,
 *  #617); and in which order (#623; unset: newest saved first). */
export type BuildFilter = { game?: string; tags?: string[]; archived?: boolean; q?: string; favourite?: boolean; sort?: BuildSort }

/** The browse view's orders (#623), as the right panel lists them. */
export const BUILD_SORTS: readonly { value: BuildSort; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'comments', label: 'Most comments' },
  { value: 'title', label: 'Title A–Z' },
]

/** A feed the server orders some other way than newest first, or narrows by words: thrown away when the view leaves it
 *  (one per query would pile up), and fetched again on coming back. Events keep it current meanwhile (#786). */
export const refetchedFeed = (f: BuildFilter): boolean => !!f.q || !!f.sort

/** A feed narrowed by words: only the server can match them, so events never add a build to it (they still update or
 *  drop the ones it holds). */
const wordsFeed = (f: BuildFilter): boolean => !!f.q

/** Where a feed's next page starts (#786): its last build as fetched, and that build's sort key then. Kept when the build
 *  is deleted or changed later, so the next page still follows on from that point. */
export type BuildCursor = { id: string; key: string | number | null }

/** A build's sort key in `sort` as the server orders by it (#623, #786): its updated time (saved time if never edited),
 *  comment count, or title. `null` for newest first (the id is the key). */
export function buildSortKey(m: Message, sort: BuildSort | undefined): string | number | null {
  const b = m.build
  if (!b) return null
  switch (sort) {
    case 'updated': return b.updated_at ?? m.created_at
    case 'comments': return b.reply_count
    case 'title': return b.title
    default: return null
  }
}

export const buildCursor = (m: Message, sort: BuildSort | undefined): BuildCursor => ({ id: m.id, key: buildSortKey(m, sort) })

/** The server's `COLLATE NOCASE`: only A–Z fold. */
const nocase = (t: string) => t.replace(/[A-Z]/g, (c) => c.toLowerCase())
const cmp = <T>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0)

/** Below 0 when `a` comes first in `sort`, as the server orders: the key (down for updated and comments, A–Z for the
 *  title), then the newer build first. */
export function compareBuilds(sort: BuildSort | undefined, a: BuildCursor, b: BuildCursor): number {
  let byKey = 0
  if (sort === 'updated' || sort === 'comments') byKey = cmp(b.key ?? '', a.key ?? '')
  else if (sort === 'title') byKey = cmp(nocase(String(a.key ?? '')), nocase(String(b.key ?? '')))
  return byKey || cmp(b.id, a.id)
}

export type BuildFeed = {
  channelId: string
  filter: BuildFilter
  items: Message[] /* newest first by when saved, or in the server's order for a sorted feed (#623) */
  start: boolean
  loading: boolean
  /** Where the next page starts (#786; absent until a page with builds has loaded). */
  cursor?: BuildCursor
  /** Builds deleted while a page was being fetched (it may still carry them). */
  gone?: string[]
  /** Builds an event added with no copy of yours to take your star and seen point from: to be fetched as yours
   *  (`refreshedBuild`). */
  unsure?: string[]
}

/** Builds per page of a feed (the server's page size). */
export const BUILD_PAGE = 30

/** The filter with empty parts unset (the one shape every key and comparison uses). */
export function buildFilter(f: BuildFilter): BuildFilter {
  const q = f.q?.trim()
  const sort = f.sort && f.sort !== 'newest' ? { sort: f.sort } : {}
  const tags = tagKeys(f.tags)
  return { ...(f.game ? { game: f.game } : {}), ...(tags.length ? { tags } : {}), ...(f.archived ? { archived: true } : {}), ...(q ? { q } : {}), ...(f.favourite ? { favourite: true } : {}), ...sort }
}

/** Tag keys as one filter holds them: normalised, once each, sorted. */
export function tagKeys(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map(tagKey).filter(Boolean))].sort()
}

/** The key of a channel's feed for a filter; every feed lookup goes through it. */
export function buildFeedKey(channelId: string, f: BuildFilter): string {
  const n = buildFilter(f)
  return JSON.stringify([channelId, n.game ?? '', n.archived ? 1 : 0, n.q ?? '', ...(n.favourite || n.sort ? [n.favourite ? 1 : 0] : []), ...(n.sort ? [n.sort] : []), ...(n.tags ? [{ tags: n.tags }] : [])])
}

/** Whether a build belongs in a feed with this filter, by its game, its tags, archived state and your star (a feed with
 * words is fetched again rather than matched here). */
export function matchesBuildFilter(m: Message, f: BuildFilter): boolean {
  if (!m.build) return false
  const has = f.tags?.length ? new Set((m.build.tags ?? []).map(tagKey)) : null
  return (!f.game || m.build.game_id === f.game) && (!has || f.tags!.every((k) => has.has(tagKey(k)))) && (!!f.archived || !m.build.archived_at) && (!f.favourite || !!m.build.favourite)
}

export const isQuickDrop = (m: Message): boolean => !!m.build?.quick_drop
export const isArchived = (m: Message): boolean => !!m.build?.archived_at

/** What a build shows as its picture: the screenshot its author picked (#644), else its YouTube video's thumbnail,
 *  else the first screenshot, else another link's preview image, else a plain tile. */
export type BuildThumb = { kind: 'shot'; attachment: Attachment } | { kind: 'video'; thumb: EmbedThumb } | { kind: 'none' }

export function buildThumb(m: Message): BuildThumb {
  const link = m.build?.link
  const cover = m.build?.cover && m.attachments?.find((a) => a.id === m.build!.cover && a.kind === 'image' && !a.expired)
  if (cover) return { kind: 'shot', attachment: cover }
  if (link?.provider === 'youtube' && link.thumb) return { kind: 'video', thumb: link.thumb }
  const shot = m.attachments?.find((a) => a.kind === 'image' && !a.expired)
  if (shot) return { kind: 'shot', attachment: shot }
  return link?.thumb ? { kind: 'video', thumb: link.thumb } : { kind: 'none' }
}

const newestFirst = (a: Message, b: Message) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** Start (or keep) a channel's feed for a filter, ready to be filled by `loadBuildPage`. */
export function openBuildFeed(s: AppState, channelId: string, f: BuildFilter): AppState {
  const key = buildFeedKey(channelId, f)
  const feed = s.buildFeeds[key]
  if (feed) return feed.loading ? s : { ...s, buildFeeds: { ...s.buildFeeds, [key]: { ...feed, loading: true } } }
  return { ...s, buildFeeds: { ...s.buildFeeds, [key]: { channelId, filter: buildFilter(f), items: [], start: false, loading: true } } }
}

/** A fetched page (the newest, or one older than what's held: merged by id). Builds that arrived live meanwhile stay,
 * once each; ones deleted while it was in flight stay out; a short page reaches the start. */
export function loadBuildPage(s: AppState, key: string, page: Message[]): AppState {
  const feed = s.buildFeeds[key]
  if (!feed) return s
  const seen = new Set(feed.items.map((m) => m.id))
  const gone = new Set(feed.gone)
  const added = [...feed.items, ...page.filter((m) => !seen.has(m.id) && !gone.has(m.id))]
  // a sorted feed keeps the server's order: pages follow on from each other
  const items = feed.filter.sort ? added : added.sort(newestFirst)
  // the page's last build as fetched (even one deleted meanwhile) is where the next one starts
  const last = page.at(-1)
  const cursor = last ? buildCursor(last, feed.filter.sort) : feed.cursor
  return { ...s, buildFeeds: { ...s.buildFeeds, [key]: { ...feed, items, start: page.length < BUILD_PAGE, loading: false, gone: undefined, cursor } } }
}

/** A searched feed's first page fetched again in the background after a new build arrived (#801: events can't match
 * words). Builds it finds that aren't held join in their place; everything else (the pages already loaded, where the next
 * one starts, whether it reached the end) stays, so nothing flickers or jumps. */
export function searchRefreshed(s: AppState, key: string, page: Message[]): AppState {
  const feed = s.buildFeeds[key]
  if (!feed) return s
  const have = new Set(feed.items.map((m) => m.id))
  const gone = new Set(feed.gone)
  let items = feed.items
  for (const m of page) if (!have.has(m.id) && !gone.has(m.id) && reaches(feed, m)) items = placed(feed, items, m)
  return items === feed.items ? s : { ...s, buildFeeds: { ...s.buildFeeds, [key]: { ...feed, items } } }
}

/** A feed's fetch failed: it can be tried again. */
export function buildFeedFailed(s: AppState, key: string): AppState {
  const feed = s.buildFeeds[key]
  return feed?.loading ? { ...s, buildFeeds: { ...s.buildFeeds, [key]: { ...feed, loading: false } } } : s
}

/** A channel's feed thrown away, so the next look fetches it fresh (a feed with words, after a build event). */
export function dropBuildFeed(s: AppState, key: string): AppState {
  if (!(key in s.buildFeeds)) return s
  const { [key]: _gone, ...rest } = s.buildFeeds
  return { ...s, buildFeeds: rest }
}

/** The filter in view that the counts follow besides Show archived and the words (#624): the game (the tags are
 *  counted among its builds) and the tags (everything is counted among builds carrying them). */
export type FacetsView = { game?: string; tags?: string[] }

/** The counts' key: the channel, Show archived, a search's words (#664; trimmed, none for no search), and the game and
 *  tags in view (#624). */
const facetsKey = (channelId: string, archived: boolean, q = '', v: FacetsView = {}) => {
  const words = q.trim()
  const tags = tagKeys(v.tags)
  return `${channelId}|${archived ? 1 : 0}${words ? `|${words}` : ''}${v.game ? `|g:${v.game}` : ''}${tags.length ? `|t:${JSON.stringify(tags)}` : ''}`
}

/** A channel's per-game (and per-tag) counts as last fetched, with or without archived builds, under a search's words
 *  and the game and tags in view. */
export function buildFacetsOf(s: AppState, channelId: string, archived: boolean, q = '', v: FacetsView = {}): BuildFacets | undefined {
  return s.buildFacets[facetsKey(channelId, archived, q, v)]
}

export function setBuildFacets(s: AppState, channelId: string, archived: boolean, f: BuildFacets, q = '', v: FacetsView = {}): AppState {
  return { ...s, buildFacets: { ...s.buildFacets, [facetsKey(channelId, archived, q, v)]: f } }
}

/** One narrowed view's counts thrown away (its words, game or tags changed: one set per view would pile up). The
 *  channel's plain counts stay. */
export function dropSearchFacets(s: AppState, channelId: string, archived: boolean, q: string, v: FacetsView = {}): AppState {
  const k = facetsKey(channelId, archived, q, v)
  if (k === facetsKey(channelId, archived) || !(k in s.buildFacets)) return s
  const { [k]: _gone, ...rest } = s.buildFacets
  return { ...s, buildFacets: rest }
}

/** A channel's tags (#624), most used first, from any counts held for it (the plain ones first: they count every
 *  live build); `undefined` when none are held or the server is older than tags (it sends no `tags`), so the app
 *  hides what tags need. */
export function channelTags(s: AppState, channelId: string): TagCount[] | undefined {
  const plain = s.buildFacets[facetsKey(channelId, false)] ?? s.buildFacets[facetsKey(channelId, true)]
  if (plain) return plain.tags
  const prefix = `${channelId}|`
  for (const [k, f] of Object.entries(s.buildFacets)) if (k.startsWith(prefix) && f.tags) return f.tags
  return undefined
}

/** A game's build notes template (#626), trimmed; null with none. */
export function gameTemplate(s: AppState, serverId: string, gameId: string | null | undefined): string | null {
  if (!gameId) return null
  const t = (s.games[serverId] ?? []).find((g) => g.id === gameId)?.build_template?.trim()
  return t || null
}

/** `m` (a build as an event carries it, with no one's seen point or star) with yours from `old`, a copy of yours. */
export function withMyBuildView(m: Message, old: Message | undefined): Message {
  if (!m.build || !old?.build) return m
  return { ...m, build: { ...m.build, replies_seen: old.build.replies_seen ?? m.build.replies_seen, favourite: old.build.favourite ?? m.build.favourite } }
}

/** `m` as an event carries it, with what only the held copy knows: your seen point, your star, your reactions and its
 *  pin. */
function withHeld(m: Message, old: Message): Message {
  const { pin: _p, ...rest } = m
  return withMyBuildView({ ...rest, reactions: old.reactions, ...(old.pin ? { pin: old.pin } : {}) }, old)
}

/** A copy of yours of a channel's build: in any of its feeds, else the open build page's. */
export function heldCopy(s: AppState, channel: string, id: string): Message | undefined {
  for (const feed of Object.values(s.buildFeeds)) {
    if (feed.channelId !== channel) continue
    const m = feed.items.find((x) => x.id === id)
    if (m) return m
  }
  return s.openRoot?.id === id && s.openRoot.build ? s.openRoot : undefined
}

/** Where a feed's next page starts: its cursor, else (a feed loaded before cursors) its last build. */
export function feedCursor(feed: BuildFeed): BuildCursor | undefined {
  if (feed.cursor) return feed.cursor
  const last = feed.items.at(-1)
  return last && buildCursor(last, feed.filter.sort)
}

/** Whether a feed holds builds as far as `m` in its order (so one placed there leaves no gap before its next page). */
function reaches(feed: BuildFeed, m: Message): boolean {
  if (feed.start) return true
  const c = feedCursor(feed)
  return !!c && compareBuilds(feed.filter.sort, buildCursor(m, feed.filter.sort), c) < 0
}

/** `items` with `m` in its place in the feed's order (#786: a sorted feed's build moves where its new key puts it,
 *  the rest staying as the server sent them). */
function placed(feed: BuildFeed, items: Message[], m: Message): Message[] {
  const rest = items.filter((x) => x.id !== m.id)
  if (!feed.filter.sort) return [...rest, m].sort(newestFirst)
  const sort = feed.filter.sort
  const at = rest.findIndex((x) => compareBuilds(sort, buildCursor(m, sort), buildCursor(x, sort)) < 0)
  return at < 0 ? [...rest, m] : [...rest.slice(0, at), m, ...rest.slice(at)]
}

/** Every feed of `channel` through `f` (the same state when nothing changed). */
function mapFeeds(s: AppState, channel: string, f: (feed: BuildFeed) => BuildFeed): AppState {
  let feeds = s.buildFeeds
  for (const [k, feed] of Object.entries(s.buildFeeds)) {
    if (feed.channelId !== channel) continue
    const next = f(feed)
    if (next !== feed) feeds = { ...feeds, [k]: next }
  }
  return feeds === s.buildFeeds ? s : { ...s, buildFeeds: feeds }
}

/** Added to the feeds it fits, in its place (a sorted feed's too, #786; only as far as the feed reaches). */
function created(s: AppState, m: Message): AppState {
  return mapFeeds(s, m.channel_id, (feed) =>
    wordsFeed(feed.filter) || !matchesBuildFilter(m, feed.filter) || feed.items.some((x) => x.id === m.id) || (!!feed.filter.sort && !reaches(feed, m))
      ? feed
      : { ...feed, items: placed(feed, feed.items, m) },
  )
}

/** Replaced where it still fits (moved to its new place in a sorted feed, #786, or out of the loaded part: a later page
 * brings it), dropped where it no longer does, added where its edit now fits (only as far as the feed reaches). A feed
 * with words keeps its copy fresh but is never joined here. */
function updated(s: AppState, m: Message): AppState {
  // Joining a feed it wasn't in (a restore, a game change): with your star and seen point from any copy of yours, else
  // marked to be fetched as yours (the event's copy says not starred, whoever you are).
  const held = heldCopy(s, m.channel_id, m.id)
  const mine = held ? withHeld(m, held) : m
  return mapFeeds(s, m.channel_id, (feed) => {
    const old = feed.items.find((x) => x.id === m.id)
    if (!old) {
      const join = matchesBuildFilter(mine, feed.filter) && reaches(feed, mine) && !wordsFeed(feed.filter)
      if (!join) return feed
      return { ...feed, items: placed(feed, feed.items, mine), ...(held ? {} : { unsure: [...(feed.unsure ?? []), m.id] }) }
    }
    const next = withHeld(m, old)
    if (!matchesBuildFilter(next, feed.filter)) return { ...feed, items: feed.items.filter((x) => x.id !== m.id) }
    const sort = feed.filter.sort
    // unsorted, or its key unchanged: in place
    if (!sort || buildSortKey(next, sort) === buildSortKey(old, sort)) return { ...feed, items: feed.items.map((x) => (x.id === m.id ? next : x)) }
    return { ...feed, items: reaches(feed, next) ? placed(feed, feed.items, next) : feed.items.filter((x) => x.id !== m.id) }
  })
}

/** The builds of a channel's feeds still to be fetched as yours (see `BuildFeed.unsure`), once each. */
export function unsureBuilds(s: AppState, channel: string): string[] {
  const out = new Set<string>()
  for (const feed of Object.values(s.buildFeeds)) if (feed.channelId === channel) for (const id of feed.unsure ?? []) out.add(id)
  return [...out]
}

/** A build fetched as yours (`GET /builds/{id}`) after an event added it unsure: your star and seen point on every
 *  copy, the build in or out of the Favourites feeds by your star, and no longer unsure. */
export function refreshedBuild(s: AppState, m: Message): AppState {
  if (!m.build) return s
  const seen = m.build.replies_seen
  const next = starred(s, m.channel_id, [m.id], !!m.build.favourite, m)
  return mapFeeds(next, m.channel_id, (feed) => {
    const unsure = feed.unsure?.includes(m.id)
    const held = feed.items.some((x) => x.id === m.id && x.build && x.build.replies_seen !== seen)
    if (!unsure && !held) return feed
    const items = held ? feed.items.map((x) => (x.id === m.id && x.build ? { ...x, build: { ...x.build, replies_seen: seen } } : x)) : feed.items
    const rest = feed.unsure?.filter((id) => id !== m.id)
    return { ...feed, items, unsure: rest?.length ? rest : undefined }
  })
}

/** A build no longer unsure in any feed (its fetch failed: it stays as the event had it). */
export function settleBuild(s: AppState, channel: string, id: string): AppState {
  return mapFeeds(s, channel, (feed) => {
    if (!feed.unsure?.includes(id)) return feed
    const rest = feed.unsure.filter((x) => x !== id)
    return { ...feed, unsure: rest.length ? rest : undefined }
  })
}

function deleted(s: AppState, channel: string, id: string): AppState {
  return mapFeeds(s, channel, (feed) => {
    const held = feed.items.some((m) => m.id === id)
    if (!held && !feed.loading) return feed
    return { ...feed, items: feed.items.filter((m) => m.id !== id), gone: feed.loading ? [...(feed.gone ?? []), id] : feed.gone }
  })
}

function archived(s: AppState, channel: string, ids: string[], at: string, by: string): AppState {
  const listed = new Set(ids)
  return mapFeeds(s, channel, (feed) => {
    if (!feed.items.some((m) => listed.has(m.id))) return feed
    const items = feed.filter.archived
      ? feed.items.map((m) => (listed.has(m.id) && m.build ? { ...m, build: { ...m.build, archived_at: at, archived_by: by } } : m))
      : feed.items.filter((m) => !listed.has(m.id))
    return { ...feed, items }
  })
}

/** Your star on these builds (#617), in every feed of the channel: a starred one joins the Favourites feeds it fits
 *  (from a copy held anywhere, or `fetched`; held nowhere, it's marked to be fetched), an unstarred one leaves them. A Favourites feed with words is fetched again
 *  rather than joined here, as any feed with words. */
function starred(s: AppState, channel: string, ids: string[], favourite: boolean, fetched?: Message): AppState {
  const listed = new Set(ids)
  const star = (m: Message): Message => (m.build ? { ...m, build: { ...m.build, favourite } } : m)
  const copies = new Map<string, Message>()
  if (favourite) {
    for (const id of ids) {
      const m = fetched?.id === id ? fetched : heldCopy(s, channel, id)
      if (m) copies.set(id, star(m))
    }
  }
  return mapFeeds(s, channel, (feed) => {
    let items = feed.items.some((m) => listed.has(m.id)) ? feed.items.map((m) => (listed.has(m.id) ? star(m) : m)) : feed.items
    if (feed.filter.favourite) {
      if (!favourite) items = items.filter((m) => !listed.has(m.id))
      else if (!wordsFeed(feed.filter)) {
        const have = new Set(items.map((m) => m.id))
        const join = [...copies.values()].filter((m) => !have.has(m.id) && matchesBuildFilter(m, feed.filter) && reaches(feed, m))
        for (const m of join) items = placed(feed, items, m)
        // starred elsewhere, held nowhere: fetched as yours (`unsureBuilds`), then joined by `refreshedBuild`
        const unheld = ids.filter((id) => !copies.has(id) && !have.has(id) && !feed.unsure?.includes(id))
        if (unheld.length) return { ...feed, items, unsure: [...(feed.unsure ?? []), ...unheld] }
      }
    }
    return items === feed.items ? feed : { ...feed, items }
  })
}

/** Whether you starred a build (absent: from an older server, not starred). */
export const isFavourite = (m: Message): boolean => !!m.build?.favourite

/** A channel's counts thrown away, with and without archived builds and under any search, so the next look fetches
 * them fresh (after any change to its builds, whether its view is open or not). */
export function dropBuildFacets(s: AppState, channelId: string): AppState {
  const prefix = `${channelId}|`
  if (!Object.keys(s.buildFacets).some((k) => k.startsWith(prefix))) return s
  return { ...s, buildFacets: Object.fromEntries(Object.entries(s.buildFacets).filter(([k]) => !k.startsWith(prefix))) }
}

/** The build feeds and counts after a gateway event (`applyEvent` calls it for builds and their deletes). */
export function buildsOnEvent(s: AppState, e: Event): AppState {
  switch (e.t) {
    case 'MessageCreated':
      return e.d.message.build && !e.d.message.thread_root_id ? dropBuildFacets(created(s, e.d.message), e.d.message.channel_id) : s
    case 'MessageUpdated':
      return e.d.message.build && !e.d.message.thread_root_id ? dropBuildFacets(updated(s, e.d.message), e.d.message.channel_id) : s
    case 'MessageDeleted':
      return e.d.thread_root_id ? s : dropBuildFacets(deleted(s, e.d.channel_id, e.d.message_id), e.d.channel_id)
    case 'BuildsArchived':
      return dropBuildFacets(archived(s, e.d.channel_id, e.d.message_ids, e.d.archived_at, e.d.archived_by), e.d.channel_id)
    // a star changes no counts
    case 'BuildFavouriteChanged':
      return starred(s, e.d.channel_id, e.d.message_ids, e.d.favourite)
    default:
      return s
  }
}

/** A build's game, by name in its server's registry (null with no game, or one not arrived yet). */
export function buildGameName(s: AppState, serverId: string, m: Message): string | null {
  const id = m.build?.game_id
  return id ? ((s.games[serverId] ?? []).find((g) => g.id === id)?.name ?? null) : null
}

/** "1 comment", "3 comments"; nothing with none. */
export function commentCount(m: Message): string | null {
  const n = m.build?.reply_count ?? 0
  return n === 0 ? null : n === 1 ? '1 comment' : `${n} comments`
}

/** A screenshot as the build page shows it: its link once signed (null until then) and its size. */
export type BuildScreenshot = { id: string; url: string | null; w: number | null; h: number | null }

/** A build's screenshots: its image files, in order (an expired one is left out). */
export function buildShots(m: Message): Attachment[] {
  return (m.attachments ?? []).filter((a) => a.kind === 'image' && !a.expired)
}

/** Whether you may edit, archive (or restore) and delete a build: its author all three, the server's owner the last two
 *  (spec §5.1; the server checks again). */
export function buildRights(s: AppState, serverId: string, m: Message): { edit: boolean; archive: boolean; delete: boolean } {
  const me = s.me?.id
  const author = !!me && m.author_id === me
  const owner = !!me && s.servers.find((x) => x.id === serverId)?.owner_id === me
  return { edit: author, archive: author || owner, delete: author || owner }
}

/** The build page's quick-access menu entries: Pin to side (#619) and Pop out (#620). */
export type BuildActionItem = 'pin' | 'popout' | 'forward'

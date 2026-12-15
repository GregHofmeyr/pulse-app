import { describe, expect, it } from 'vitest'
import { buildFeedKey, buildCursor, compareBuilds, feedCursor, buildThumb, refreshedBuild, searchRefreshed, unsureBuilds, isArchived, isQuickDrop, loadBuildPage, matchesBuildFilter, openBuildFeed, buildFeedFailed, setBuildFacets, buildFacetsOf, dropSearchFacets, buildFilter, channelTags, gameTemplate, tagProblem } from './builds'
import { applyEvent, applyReady, emptyState, type AppState } from './state'
import type { Message } from './protocol/Message'
import type { Build } from './protocol/Build'
import type { Ready } from './protocol/Ready'

const build = (id: string, b: Partial<Build> = {}, m: Partial<Message> = {}): Message => ({
  id, channel_id: 'B1', author_id: 'U2', kind: 'normal', content: '', reply_to_id: null,
  created_at: '2026-10-01T00:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, embeds: [], clip: null,
  build: {
    title: 'Raven bunny', title_auto: false, game_id: 'G1', game_guessed: false, link: null, notes: null, quick_drop: false,
    updated_at: null, archived_at: null, archived_by: null, reply_count: 0, last_reply_id: null, replies_seen: null, ...b,
  },
  ...m,
})

const created = (m: Message) => ({ t: 'MessageCreated' as const, d: { message: m, nonce: null } })
const updated = (m: Message) => ({ t: 'MessageUpdated' as const, d: { message: m } })

const ids = (s: AppState, key: string) => s.buildFeeds[key]?.items.map((m) => m.id)

/** Feeds of channel B1 for: everything live, game G1, and everything with archived. */
function withFeeds(page: Message[] = []): AppState {
  let s = emptyState()
  for (const f of [{}, { game: 'G1' }, { archived: true }]) {
    s = openBuildFeed(s, 'B1', f)
    s = loadBuildPage(s, buildFeedKey('B1', f), page.filter((m) => matchesBuildFilter(m, f)))
  }
  return s
}

describe('build feeds', () => {
  it('a new build joins only feeds it matches', () => {
    let s = withFeeds([build('M1')])
    s = applyEvent(s, created(build('M2', { game_id: 'G2' })), 0)
    expect(ids(s, buildFeedKey('B1', {}))).toEqual(['M2', 'M1'])
    expect(ids(s, buildFeedKey('B1', { game: 'G1' }))).toEqual(['M1'])
    expect(ids(s, buildFeedKey('B1', { archived: true }))).toEqual(['M2', 'M1'])
    // a build is never a text message of its channel
    expect(s.messages['B1']).toBeUndefined()
  })

  it('a search feed is never joined (only the server matches words)', () => {
    let s = openBuildFeed(emptyState(), 'B1', { q: 'raven' })
    s = loadBuildPage(s, buildFeedKey('B1', { q: 'raven' }), [])
    s = applyEvent(s, created(build('M2')), 0)
    expect(ids(s, buildFeedKey('B1', { q: 'raven' }))).toEqual([])
  })

  it('an update keeps its place and its seen point', () => {
    let s = withFeeds([build('M3'), build('M2', { replies_seen: 'R5', reply_count: 2 }, { reactions: [{ emoji: '👍', count: 1, me: true, users: [] } as never] }), build('M1')])
    s = applyEvent(s, updated(build('M2', { title: 'Raven bunny v2', updated_at: '2026-10-09T00:00:00.000Z', reply_count: 2 })), 0)
    const feed = s.buildFeeds[buildFeedKey('B1', {})]
    expect(feed.items.map((m) => m.id)).toEqual(['M3', 'M2', 'M1'])
    const m2 = feed.items[1]
    expect(m2.build?.title).toBe('Raven bunny v2')
    expect(m2.build?.replies_seen).toBe('R5')
    expect(m2.reactions).toHaveLength(1)
  })

  it('a game change moves it between game feeds', () => {
    let s = withFeeds([build('M2'), build('M1')])
    s = applyEvent(s, updated(build('M2', { game_id: 'G2' })), 0)
    expect(ids(s, buildFeedKey('B1', { game: 'G1' }))).toEqual(['M1'])
  })

  it('archiving drops it from the default feed and greys it in the archived one', () => {
    let s = withFeeds([build('M2'), build('M1')])
    s = applyEvent(s, updated(build('M2', { archived_at: '2026-10-09T00:00:00.000Z', archived_by: 'U2' })), 0)
    expect(ids(s, buildFeedKey('B1', {}))).toEqual(['M1'])
    const shown = s.buildFeeds[buildFeedKey('B1', { archived: true })].items
    expect(shown.map((m) => m.id)).toEqual(['M2', 'M1'])
    expect(isArchived(shown[0])).toBe(true)
  })

  it('BuildsArchived updates every listed build', () => {
    let s = withFeeds([build('M3'), build('M2'), build('M1')])
    s = applyEvent(s, { t: 'BuildsArchived', d: { channel_id: 'B1', message_ids: ['M1', 'M2'], archived_at: '2026-10-09T00:00:00.000Z', archived_by: 'U9' } }, 0)
    expect(ids(s, buildFeedKey('B1', {}))).toEqual(['M3'])
    expect(ids(s, buildFeedKey('B1', { game: 'G1' }))).toEqual(['M3'])
    const all = s.buildFeeds[buildFeedKey('B1', { archived: true })].items
    expect(all.map((m) => [m.id, m.build?.archived_by ?? null])).toEqual([['M3', null], ['M2', 'U9'], ['M1', 'U9']])
  })

  it('BuildFavouriteChanged stars or unstars your copies in every feed of the channel (#617)', () => {
    let s = withFeeds([build('M3'), build('M2'), build('M1')])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M1', 'M3'], favourite: true } }, 0)
    const stars = (k: string) => s.buildFeeds[k].items.map((m) => [m.id, !!m.build?.favourite])
    expect(stars(buildFeedKey('B1', {}))).toEqual([['M3', true], ['M2', false], ['M1', true]])
    expect(stars(buildFeedKey('B1', { archived: true }))).toEqual([['M3', true], ['M2', false], ['M1', true]])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M3'], favourite: false } }, 0)
    expect(stars(buildFeedKey('B1', {}))).toEqual([['M3', false], ['M2', false], ['M1', true]])
  })

  it("an edit's event (which carries no one's star) keeps yours", () => {
    let s = withFeeds([build('M1')])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M1'], favourite: true } }, 0)
    s = applyEvent(s, updated(build('M1', { title: 'Raven v2' })), 0)
    const m = s.buildFeeds[buildFeedKey('B1', {})].items[0]
    expect([m.build?.title, m.build?.favourite]).toEqual(['Raven v2', true])
  })

  it('a favourites feed (#617) has its own key and holds only your starred builds', () => {
    expect(buildFeedKey('B1', { favourite: true })).not.toBe(buildFeedKey('B1', {}))
    expect(buildFeedKey('B1', { favourite: false })).toBe(buildFeedKey('B1', {}))
    expect(matchesBuildFilter(build('M1'), { favourite: true })).toBe(false)
    expect(matchesBuildFilter(build('M1', { favourite: true }), { favourite: true })).toBe(true)
    expect(matchesBuildFilter(build('M1', { favourite: true, archived_at: 'x' }), { favourite: true })).toBe(false)
  })

  it('starring joins a favourites feed from a held copy; unstarring leaves it', () => {
    const fav = buildFeedKey('B1', { favourite: true })
    let s = withFeeds([build('M3'), build('M2'), build('M1')])
    s = loadBuildPage(openBuildFeed(s, 'B1', { favourite: true }), fav, [])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M1', 'M3'], favourite: true } }, 0)
    expect(ids(s, fav)).toEqual(['M3', 'M1'])
    expect(s.buildFeeds[fav].items.every((m) => m.build?.favourite)).toBe(true)
    // a game's favourites feed takes only its game's
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M3'], favourite: false } }, 0)
    expect(ids(s, fav)).toEqual(['M1'])
    expect(ids(s, buildFeedKey('B1', {}))).toEqual(['M3', 'M2', 'M1'])
  })

  it('a starred build archived out of the feeds and restored comes back starred (a held copy)', () => {
    const fav = buildFeedKey('B1', { favourite: true })
    let s = withFeeds([build('M2'), build('M1', { favourite: true })])
    s = loadBuildPage(openBuildFeed(s, 'B1', { favourite: true }), fav, [build('M1', { favourite: true })])
    s = applyEvent(s, { t: 'BuildsArchived', d: { channel_id: 'B1', message_ids: ['M1'], archived_at: '2026-10-09T00:00:00.000Z', archived_by: 'U2' } }, 0)
    expect(ids(s, buildFeedKey('B1', {}))).toEqual(['M2'])
    expect(ids(s, fav)).toEqual([])
    // the archived feed still holds it, starred: the restore's event (no one's star) takes it from there
    s = applyEvent(s, updated(build('M1')), 0)
    const live = s.buildFeeds[buildFeedKey('B1', {})].items
    expect(live.map((m) => [m.id, !!m.build?.favourite])).toEqual([['M2', false], ['M1', true]])
    expect(ids(s, fav)).toEqual(['M1'])
    expect(unsureBuilds(s, 'B1')).toEqual([])
  })

  it('restored with no held copy anywhere: marked to be fetched as yours, then put right', () => {
    const fav = buildFeedKey('B1', { favourite: true })
    let s = emptyState()
    for (const f of [{}, { favourite: true }]) s = loadBuildPage(openBuildFeed(s, 'B1', f), buildFeedKey('B1', f), [build('M2'), build('M1', { favourite: true })].filter((m) => matchesBuildFilter(m, f)))
    s = applyEvent(s, { t: 'BuildsArchived', d: { channel_id: 'B1', message_ids: ['M1'], archived_at: '2026-10-09T00:00:00.000Z', archived_by: 'U2' } }, 0)
    s = applyEvent(s, updated(build('M1', { replies_seen: null })), 0)
    expect(unsureBuilds(s, 'B1')).toEqual(['M1'])
    // GET /builds/M1: your copy
    s = refreshedBuild(s, build('M1', { favourite: true, replies_seen: 'R4' }))
    expect(unsureBuilds(s, 'B1')).toEqual([])
    const m1 = s.buildFeeds[buildFeedKey('B1', {})].items.find((m) => m.id === 'M1')
    expect([m1?.build?.favourite, m1?.build?.replies_seen]).toEqual([true, 'R4'])
    expect(ids(s, fav)).toEqual(['M1'])
  })

  it('a restore takes your star from the open build page when no feed holds it', () => {
    let s = loadBuildPage(openBuildFeed(emptyState(), 'B1', {}), buildFeedKey('B1', {}), [build('M2')])
    s = { ...s, openRoot: build('M1', { favourite: true, replies_seen: 'R2', archived_at: 'x' }) }
    s = applyEvent(s, updated(build('M1')), 0)
    const m1 = s.buildFeeds[buildFeedKey('B1', {})].items.find((m) => m.id === 'M1')
    expect([m1?.build?.favourite, m1?.build?.replies_seen]).toEqual([true, 'R2'])
    // the page's own copy keeps them too (state.ts's MessageUpdated → mapOpenRoot)
    expect([s.openRoot?.build?.favourite, s.openRoot?.build?.replies_seen]).toEqual([true, 'R2'])
    expect(unsureBuilds(s, 'B1')).toEqual([])
  })

  it('a build starred elsewhere that no feed holds is marked to be fetched, then joins the Favourites feed', () => {
    const fav = buildFeedKey('B1', { favourite: true })
    let s = loadBuildPage(openBuildFeed(emptyState(), 'B1', { favourite: true }), fav, [])
    s = loadBuildPage(openBuildFeed(s, 'B1', {}), buildFeedKey('B1', {}), [build('M9')])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M1'], favourite: true } }, 0)
    expect(unsureBuilds(s, 'B1')).toEqual(['M1'])
    s = refreshedBuild(s, build('M1', { favourite: true }))
    expect(ids(s, fav)).toEqual(['M1'])
    expect(unsureBuilds(s, 'B1')).toEqual([])
    // another game's: fetched, but stays out of a game's Favourites feed
    const g = buildFeedKey('B1', { favourite: true, game: 'G1' })
    s = loadBuildPage(openBuildFeed(s, 'B1', { favourite: true, game: 'G1' }), g, [])
    s = applyEvent(s, { t: 'BuildFavouriteChanged', d: { user_id: 'U1', channel_id: 'B1', message_ids: ['M2'], favourite: true } }, 0)
    s = refreshedBuild(s, build('M2', { favourite: true, game_id: 'G2' }))
    expect(ids(s, g)).toEqual([])
    expect(ids(s, fav)).toEqual(['M2', 'M1'])
  })

  it('a deleted build leaves every feed', () => {
    let s = withFeeds([build('M2'), build('M1')])
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'B1', message_id: 'M2', author_id: 'U2', mentions: [], thread_root_id: null } } as never, 0)
    for (const f of [{}, { game: 'G1' }, { archived: true }]) expect(ids(s, buildFeedKey('B1', f))).toEqual(['M1'])
  })

  it('a comment counts on its build', () => {
    let s = withFeeds([build('M1')])
    s = applyEvent(s, created({ ...build('R1'), build: undefined, thread_root_id: 'M1', author_id: 'U3' }), 0)
    expect(s.buildFeeds[buildFeedKey('B1', {})].items[0].build?.reply_count).toBe(1)
  })

  it('a short page reaches the start; a failed fetch can be tried again', () => {
    let s = openBuildFeed(emptyState(), 'B1', {})
    const key = buildFeedKey('B1', {})
    expect(s.buildFeeds[key].loading).toBe(true)
    s = buildFeedFailed(s, key)
    expect(s.buildFeeds[key].loading).toBe(false)
    s = loadBuildPage(openBuildFeed(s, 'B1', {}), key, [build('M1')])
    expect(s.buildFeeds[key].start).toBe(true)
  })

  it('a Ready clears feeds and counts', () => {
    let s = setBuildFacets(withFeeds([build('M1')]), 'B1', false, { total: 1, games: [{ game_id: 'G1', count: 1 }] })
    expect(buildFacetsOf(s, 'B1', false)?.total).toBe(1)
    s = applyReady(s, { me: { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, servers: [], channels: [], members: [], dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [] } as unknown as Ready)
    expect(s.buildFeeds).toEqual({})
    expect(s.buildFacets).toEqual({})
  })

  it('a build created, updated, deleted or bulk-archived drops all of its channel\'s counts, a search\'s too', () => {
    const counts = { total: 1, games: [{ game_id: 'G1', count: 1 }] }
    const counted = () => setBuildFacets(setBuildFacets(setBuildFacets(withFeeds([build('M1')]), 'B1', false, counts), 'B1', true, counts, 'raven'), 'B2', false, counts)
    const events = [
      created(build('M2')),
      updated(build('M1', { title: 'Raven bunny v2' })),
      { t: 'MessageDeleted', d: { channel_id: 'B1', message_id: 'M1', author_id: 'U2', mentions: [], thread_root_id: null } },
      { t: 'BuildsArchived', d: { channel_id: 'B1', message_ids: ['M1'], archived_at: '2026-10-09T00:00:00.000Z', archived_by: 'U2' } },
    ]
    for (const e of events) {
      const s = applyEvent(counted(), e as never, 0)
      expect([e.t, buildFacetsOf(s, 'B1', false), buildFacetsOf(s, 'B1', true, 'raven')]).toEqual([e.t, undefined, undefined])
      // another channel's counts stay
      expect(buildFacetsOf(s, 'B2', false)?.total).toBe(1)
    }
    // a comment on a build doesn't change the counts
    const s = applyEvent(counted(), created({ ...build('R1'), build: undefined, thread_root_id: 'M1', author_id: 'U3' }), 0)
    expect(buildFacetsOf(s, 'B1', false)?.total).toBe(1)
  })

  it('counts are kept per search (#664): trimmed words, none for blank, one search dropped alone', () => {
    const counts = (n: number) => ({ total: n, games: [] })
    let s = setBuildFacets(setBuildFacets(withFeeds([]), 'B1', false, counts(3)), 'B1', false, counts(1), ' raven ')
    expect(buildFacetsOf(s, 'B1', false)?.total).toBe(3)
    expect(buildFacetsOf(s, 'B1', false, '  ')?.total).toBe(3)
    expect(buildFacetsOf(s, 'B1', false, 'raven')?.total).toBe(1)
    expect(buildFacetsOf(s, 'B1', true, 'raven')).toBeUndefined()
    // a blank search drops nothing; a search drops only its own
    expect(dropSearchFacets(s, 'B1', false, ' ')).toBe(s)
    s = dropSearchFacets(s, 'B1', false, 'raven')
    expect(Object.keys(s.buildFacets)).toEqual(['B1|0'])
  })

  it('keys differ per filter, and an empty part is unset', () => {
    expect(buildFeedKey('B1', {})).toBe(buildFeedKey('B1', { game: '', q: '  ', archived: false }))
    expect(buildFeedKey('B1', { archived: true })).not.toBe(buildFeedKey('B1', {}))
    expect(buildFeedKey('B1', { q: 'raven' })).not.toBe(buildFeedKey('B1', {}))
  })
})

describe('sorted feeds (#786)', () => {
  const del = (id: string) => ({ t: 'MessageDeleted' as const, d: { channel_id: 'B1', message_id: id, author_id: 'U2', thread_root_id: null, mentions: [] } })
  /** A sorted feed of B1 with this page loaded; `full`: a whole page (more to come). */
  function sorted(f: Parameters<typeof buildFeedKey>[1], page: Message[], full = false): [AppState, string] {
    const key = buildFeedKey('B1', f)
    let s = openBuildFeed(emptyState(), 'B1', f)
    const filler = full ? Array.from({ length: 30 - page.length }, (_, i) => build(`M0${String(i).padStart(2, '0')}`, { title: 'zz', reply_count: 0, updated_at: '2026-01-01T00:00:00.000Z' })) : []
    s = loadBuildPage(s, key, [...page, ...filler])
    return [s, key]
  }

  it('orders as the server does: key first, then the newer build', () => {
    const c = (id: string, key: string | number | null) => ({ id, key })
    expect(compareBuilds('comments', c('M1', 5), c('M2', 2))).toBeLessThan(0)
    expect(compareBuilds('comments', c('M1', 2), c('M2', 2))).toBeGreaterThan(0)
    expect(compareBuilds('updated', c('M1', '2026-10-09T00:00:00Z'), c('M2', '2026-10-01T00:00:00Z'))).toBeLessThan(0)
    // A–Z ignoring case, as COLLATE NOCASE
    expect(compareBuilds('title', c('M1', 'alpha'), c('M2', 'Beta'))).toBeLessThan(0)
    expect(compareBuilds('title', c('M1', 'Beta'), c('M2', 'alpha'))).toBeGreaterThan(0)
    expect(compareBuilds(undefined, c('M2', null), c('M1', null))).toBeLessThan(0)
  })

  it("the cursor is the page's last build as fetched, and outlives its delete", () => {
    const [s0, key] = sorted({ sort: 'comments' }, [build('M3', { reply_count: 4 }), build('M2', { reply_count: 1 })], true)
    const last = s0.buildFeeds[key].items.at(-1)!
    expect(s0.buildFeeds[key].cursor).toEqual(buildCursor(last, 'comments'))
    const s = applyEvent(s0, del(last.id), 0)
    expect(s.buildFeeds[key].items.map((m) => m.id)).not.toContain(last.id)
    expect(feedCursor(s.buildFeeds[key])).toEqual({ id: last.id, key: 0 })
  })

  it('an edit moves a build to its new place, keeping the rest as they are', () => {
    const [s0, key] = sorted({ sort: 'title' }, [build('M1', { title: 'Alpha' }), build('M2', { title: 'beta' }), build('M3', { title: 'Gamma' })])
    const s = applyEvent(s0, updated(build('M1', { title: 'Delta' })), 0)
    expect(ids(s, key)).toEqual(['M2', 'M1', 'M3'])
    expect(s.buildFeeds[key].items[1].build?.title).toBe('Delta')
  })

  it('Recently updated: an edited build goes to the top', () => {
    const at = (d: number) => `2026-10-0${d}T00:00:00.000Z`
    const [s0, key] = sorted({ sort: 'updated' }, [build('M3', { updated_at: at(5) }), build('M2', { updated_at: at(4) }), build('M1', { updated_at: at(3) })])
    const s = applyEvent(s0, updated(build('M1', { updated_at: at(9) })), 0)
    expect(ids(s, key)).toEqual(['M1', 'M3', 'M2'])
  })

  it('moved past the loaded part, it leaves (a later page brings it); a change that keeps its key stays put', () => {
    const [s0, key] = sorted({ sort: 'title' }, [build('M1', { title: 'Alpha' }), build('M2', { title: 'beta' })], true)
    let s = applyEvent(s0, updated(build('M1', { title: 'zzzz' })), 0)
    expect(ids(s, key)).not.toContain('M1')
    s = applyEvent(s, updated(build('M2', { title: 'beta', notes: 'more crit' })), 0)
    expect(ids(s, key)?.[0]).toBe('M2')
    expect(s.buildFeeds[key].items[0].build?.notes).toBe('more crit')
  })

  it('a new build joins a sorted feed in its place, only as far as the feed reaches', () => {
    const [s0, key] = sorted({ sort: 'title' }, [build('M1', { title: 'Alpha' }), build('M2', { title: 'Gamma' })], true)
    let s = applyEvent(s0, created(build('M8', { title: 'beta' })), 0)
    expect(ids(s, key)?.slice(0, 3)).toEqual(['M1', 'M8', 'M2'])
    // after the cursor ('zz'): it comes with a later page
    s = applyEvent(s, created(build('M9', { title: '~~~' })), 0)
    expect(ids(s, key)).not.toContain('M9')
  })

  it('a background re-search adds only the new matches, in place, keeping the feed\'s pages (#801)', () => {
    // a full first page (not at the end yet), newest first
    const key = buildFeedKey('B1', { q: 'raven' })
    let s = openBuildFeed(emptyState(), 'B1', { q: 'raven' })
    const page = Array.from({ length: 30 }, (_, i) => build(`M${String(50 - i).padStart(3, '0')}`))
    s = loadBuildPage(s, key, page)
    const before = s.buildFeeds[key]
    s = searchRefreshed(s, key, [build('M099'), ...page.slice(0, 29)])
    const feed = s.buildFeeds[key]
    expect(feed.items.map((m) => m.id).slice(0, 3)).toEqual(['M099', 'M050', 'M049'])
    expect(feed.items).toHaveLength(31)
    // where the next page starts and whether the end was reached are kept
    expect(feed.cursor).toEqual(before.cursor)
    expect(feed.start).toBe(false)
    // nothing new: the same state, so nothing redraws
    expect(searchRefreshed(s, key, page.slice(0, 5))).toBe(s)
    // a dropped feed stays dropped
    expect(searchRefreshed(s, buildFeedKey('B1', { q: 'other' }), [build('M100')])).toBe(s)
  })

  it('a background re-search places a new match in a sorted search\'s order, only as far as it reaches (#801)', () => {
    const [s0, key] = sorted({ sort: 'title', q: 'raven' }, [build('M1', { title: 'Alpha' }), build('M2', { title: 'Gamma' })], true)
    let s = searchRefreshed(s0, key, [build('M8', { title: 'beta' }), build('M9', { title: '~~~' })])
    expect(ids(s, key)?.slice(0, 3)).toEqual(['M1', 'M8', 'M2'])
    expect(ids(s, key)).not.toContain('M9')
  })

  it('a searched and sorted feed updates the builds it holds but never adds one', () => {
    const [s0, key] = sorted({ sort: 'title', q: 'raven' }, [build('M1', { title: 'Alpha' }), build('M2', { title: 'Gamma' })])
    let s = applyEvent(s0, created(build('M8', { title: 'beta' })), 0)
    expect(ids(s, key)).toEqual(['M1', 'M2'])
    s = applyEvent(s, updated(build('M1', { title: 'Zeta' })), 0)
    expect(ids(s, key)).toEqual(['M2', 'M1'])
  })
})

describe('build helpers', () => {
  it('quick drop and archived read the build', () => {
    expect(isQuickDrop(build('M1', { quick_drop: true }))).toBe(true)
    expect(isQuickDrop(build('M1'))).toBe(false)
    expect(isArchived(build('M1', { archived_at: '2026-10-09T00:00:00.000Z' }))).toBe(true)
  })

  it('thumb: the YouTube video first, then the first screenshot, then a plain tile', () => {
    const shot = { id: 'A1', name: 'a.png', content_type: 'image/png', kind: 'image', size: 1, width: 10, height: 10, duration_ms: null, expires_at: null, expired: false } as never
    const shot2 = { ...(shot as object), id: 'A2' } as never
    const gone = { ...(shot as object), id: 'A0', expired: true } as never
    const thumb = { hash: 'h', width: 16, height: 9 }
    const yt = { url: 'https://youtu.be/x', title: 'x', thumb, provider: 'youtube', provider_id: 'x' } as never
    const page = { url: 'https://example.com/b', title: 'b', thumb, provider: 'generic', provider_id: null } as never
    // a YouTube video wins over screenshots
    expect(buildThumb(build('M1', { link: yt }, { attachments: [shot, shot2] }))).toEqual({ kind: 'video', thumb })
    expect(buildThumb(build('M1', { link: yt }))).toEqual({ kind: 'video', thumb })
    // a YouTube link without its thumbnail yet: the first (unexpired) screenshot
    expect(buildThumb(build('M1', { link: { ...(yt as object), thumb: null } as never }, { attachments: [gone, shot, shot2] }))).toEqual({ kind: 'shot', attachment: shot })
    // another site's preview image comes after screenshots, before the plain tile
    expect(buildThumb(build('M1', { link: page }, { attachments: [shot] }))).toEqual({ kind: 'shot', attachment: shot })
    expect(buildThumb(build('M1', { link: page }))).toEqual({ kind: 'video', thumb })
    expect(buildThumb(build('M1', { link: { ...(yt as object), thumb: null } as never }))).toEqual({ kind: 'none' })
    expect(buildThumb(build('M1'))).toEqual({ kind: 'none' })
    // the author's pick wins over the video (#644); one that's gone or expired falls back to the default
    expect(buildThumb(build('M1', { link: yt, cover: 'A2' }, { attachments: [shot, shot2] }))).toEqual({ kind: 'shot', attachment: shot2 })
    expect(buildThumb(build('M1', { link: yt, cover: 'A9' }, { attachments: [shot, shot2] }))).toEqual({ kind: 'video', thumb })
    expect(buildThumb(build('M1', { cover: 'A0' }, { attachments: [gone, shot] }))).toEqual({ kind: 'shot', attachment: shot })
  })
})

describe('a channel kind this client does not know', () => {
  const later = { id: 'X1', server_id: 'S1', kind: 'unknown' as const, name: 'later', position: 9 }
  const ready = { me: { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, servers: [{ id: 'S1', name: 'Main', icon_hash: null }], channels: [{ id: 'T1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }, later], members: [{ server_id: 'S1', members: [{ user: { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, nickname: null }] }], dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [] } as unknown as Ready

  it('is left out of a Ready', () => {
    const s = applyReady(emptyState(), ready)
    expect(Object.keys(s.channels)).toEqual(['T1'])
  })

  it('is never added by an event, and one that becomes unknown goes', () => {
    let s = emptyState()
    s = applyEvent(s, { t: 'ChannelCreated', d: { channel: later } } as never, 0)
    expect(s.channels['X1']).toBeUndefined()
    s = applyEvent(s, { t: 'ChannelCreated', d: { channel: { ...later, kind: 'text' } } } as never, 0)
    expect(s.channels['X1']).toBeDefined()
    s = applyEvent(s, { t: 'ChannelUpdated', d: { channel: later } } as never, 0)
    expect(s.channels['X1']).toBeUndefined()
  })
})

describe('tags (#624)', () => {
  it('a feed with tags holds only builds carrying every one, by key', () => {
    const m = build('M1', { tags: ['Boss', 'end game'] })
    expect(matchesBuildFilter(m, { tags: ['boss'] })).toBe(true)
    expect(matchesBuildFilter(m, { tags: ['boss', 'END  game'] })).toBe(true)
    expect(matchesBuildFilter(m, { tags: ['boss', 'pvp'] })).toBe(false)
    expect(matchesBuildFilter(build('M2'), { tags: ['boss'] })).toBe(false)
    expect(matchesBuildFilter(build('M2'), { tags: [] })).toBe(true)
  })

  it('the feed key differs by tags, not by their order or spelling', () => {
    expect(buildFeedKey('B1', { tags: ['boss'] })).not.toBe(buildFeedKey('B1', {}))
    expect(buildFeedKey('B1', { tags: ['Boss', 'pvp'] })).toBe(buildFeedKey('B1', { tags: ['pvp', 'boss'] }))
    expect(buildFeedKey('B1', { tags: [] })).toBe(buildFeedKey('B1', {}))
    expect(buildFilter({ tags: ['PvP', 'boss', 'pvp'] })).toEqual({ tags: ['boss', 'pvp'] })
  })

  it('a new build with the tags joins the tagged feed; an edit dropping one leaves it', () => {
    let s = openBuildFeed(emptyState(), 'B1', { tags: ['boss'] })
    const key = buildFeedKey('B1', { tags: ['boss'] })
    s = loadBuildPage(s, key, [])
    s = applyEvent(s, created(build('M1', { tags: ['boss'] })), 0)
    s = applyEvent(s, created(build('M2', { tags: ['pvp'] })), 0)
    expect(ids(s, key)).toEqual(['M1'])
    s = applyEvent(s, updated(build('M1', { tags: [] })), 0)
    expect(ids(s, key)).toEqual([])
  })

  it('a tag is checked as the server does', () => {
    expect(tagProblem('boss')).toBeNull()
    expect(tagProblem("  o'neil  lv.2 c++ ")).toBeNull()
    expect(tagProblem('é'.repeat(24))).toBeNull()
    expect(tagProblem(' ')).toBe("A tag can't be blank.")
    expect(tagProblem('x'.repeat(25))).toBe('Tags can be up to 24 characters.')
    expect(tagProblem('#boss')).toMatch(/only/)
    expect(tagProblem('a,b')).toMatch(/only/)
  })

  it("counts are kept per game and tags in view, and a narrowed view's are thrown away", () => {
    const f = (n: number) => ({ total: n, games: [], tags: [{ key: 'boss', name: 'Boss', count: n }] })
    let s = setBuildFacets(emptyState(), 'B1', false, f(3))
    s = setBuildFacets(s, 'B1', false, f(1), '', { game: 'G1', tags: ['Boss'] })
    expect(buildFacetsOf(s, 'B1', false)?.total).toBe(3)
    expect(buildFacetsOf(s, 'B1', false, '', { game: 'G1', tags: ['boss'] })?.total).toBe(1)
    expect(buildFacetsOf(s, 'B1', false, '', { game: 'G1' })).toBeUndefined()
    s = dropSearchFacets(s, 'B1', false, '', { game: 'G1', tags: ['boss'] })
    expect(buildFacetsOf(s, 'B1', false, '', { game: 'G1', tags: ['boss'] })).toBeUndefined()
    // the plain counts are never dropped this way
    expect(dropSearchFacets(s, 'B1', false, '')).toBe(s)
    expect(channelTags(s, 'B1')).toEqual([{ key: 'boss', name: 'Boss', count: 3 }])
  })

  it("a server older than tags sends no tag counts: the channel's tags are unknown", () => {
    const s = setBuildFacets(emptyState(), 'B1', false, { total: 3, games: [] })
    expect(channelTags(s, 'B1')).toBeUndefined()
    expect(channelTags(emptyState(), 'B1')).toBeUndefined()
  })
})

describe('game templates (#626)', () => {
  it("a game's template, trimmed; none for no game or a blank one", () => {
    let s = emptyState()
    const g = { id: 'G1', server_id: 'S1', name: 'TFD', created_by: null, created_at: '2026-10-01T00:00:00Z' }
    s = applyEvent(s, { t: 'GameAdded', d: { game: g } }, 0)
    expect(gameTemplate(s, 'S1', 'G1')).toBeNull()
    s = applyEvent(s, { t: 'GameUpdated', d: { game: { ...g, build_template: '\n**Weapon:**\n' } } }, 0)
    expect(gameTemplate(s, 'S1', 'G1')).toBe('**Weapon:**')
    expect(s.games['S1']).toHaveLength(1)
    expect(gameTemplate(s, 'S1', null)).toBeNull()
  })
})

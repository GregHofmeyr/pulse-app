import { describe, expect, it } from 'vitest'
import { emptyState, type AppState } from './state'
import { highlightsOf, isRecentOnly, recentHit, recentInbox, recentMessages, recentWords, RECENT_MESSAGES_SHOWN } from './quickRecent'
import { isBuildsOnly, buildResults } from './quickSwitch'
import { messageQuery } from './quickMessages'
import { parseBuildsQuery } from './quickBuilds'
import type { Message } from './protocol/Message'
import type { InboxItem } from './protocol/InboxItem'

const user = (id: string, username: string) => ({ id, username, display_name: username, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } })
const ch = (id: string, kind: string, name: string | null, server_id: string | null = null) => ({ id, kind, name, server_id, position: 0 })
const msg = (id: string, channel: string, author: string | null, content: string, o: Partial<Message> = {}): Message =>
  ({ id, channel_id: channel, author_id: author, kind: 'normal', content, reply_to_id: null, created_at: '2026-12-07T10:00:00Z', edited_at: null, deleted: false,
    mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], ...o }) as Message
const item = (m: Message, read = true): InboxItem => ({ message: m, kind: 'mention', replied_to: null, read }) as InboxItem

function state(o: Partial<AppState> = {}): AppState {
  return {
    ...emptyState(),
    me: user('U1', 'alex') as never,
    servers: [{ id: 's1', name: 'Game Night', icon_hash: null }] as never,
    channels: { c1: ch('c1', 'text', 'general', 's1'), c2: ch('c2', 'text', 'lfg', 's1'), d1: ch('d1', 'dm', null), d2: ch('d2', 'dm', null) } as never,
    dmMembers: { d1: ['U1', 'U2'], d2: ['U1', 'U3'] },
    people: { U2: { user: user('U2', 'sam'), online: true }, U3: { user: user('U3', 'kim'), online: true } } as never,
    ...o,
  }
}

describe('recent: prefix', () => {
  it('is recognised in any case, after spaces', () => {
    expect(isRecentOnly('recent:')).toBe(true)
    expect(isRecentOnly('  Recent: raid')).toBe(true)
    expect(isRecentOnly('recent')).toBe(false)
    expect(isRecentOnly('builds: recent:')).toBe(false)
  })
  it('splits the words after it', () => {
    expect(recentWords('recent:')).toEqual([])
    expect(recentWords('recent:  Raid  Night ')).toEqual(['raid', 'night'])
  })
  it('turns off places, actions, message search and builds', () => {
    expect(buildResults({ places: [], actions: [], raw: 'recent: general', recents: [], here: null })).toEqual([])
    expect(messageQuery('recent: raid night')).toBeNull()
    expect(parseBuildsQuery('recent: raven', [])).toBeNull()
    expect(isBuildsOnly('recent:')).toBe(false)
  })
})

describe('recentMessages', () => {
  it('lists others\' messages newest first, across chats and DMs', () => {
    const s = state({
      messages: { c1: [msg('01A', 'c1', 'U2', 'old one'), msg('01C', 'c1', 'U2', 'newer')], c2: [msg('01B', 'c2', 'U3', 'middle')] },
      latest: { d1: msg('01D', 'd1', 'U2', 'dm newest') },
    })
    expect(recentMessages(s, []).map((m) => m.id)).toEqual(['01D', '01C', '01B', '01A'])
  })
  it('leaves out yours, deleted, system, blocked people\'s and closed DMs\'', () => {
    const s = state({
      messages: {
        c1: [msg('01A', 'c1', 'U1', 'mine'), msg('01B', 'c1', 'U2', 'gone', { deleted: true }), msg('01C', 'c1', null, 'joined', { kind: 'system' as never }), msg('01D', 'c1', 'U2', 'kept')],
        c2: [msg('01E', 'c2', 'U3', 'blocked person')],
      },
      latest: { d2: msg('01F', 'd2', 'U2', 'closed dm') },
      hidden: { d2: true },
      blocks: [{ user_id: 'U3', mode: 'hide' }],
    })
    expect(recentMessages(s, []).map((m) => m.id)).toEqual(['01D'])
  })
  it('leaves out messages in chats it no longer knows', () => {
    const s = state({ messages: { gone: [msg('01A', 'gone', 'U2', 'hi')] } })
    expect(recentMessages(s, [])).toEqual([])
  })
  it('counts a message held twice (a chat and a DM\'s newest) once', () => {
    const m = msg('01A', 'd1', 'U2', 'hi')
    expect(recentMessages(state({ messages: { d1: [m] }, latest: { d1: m } }), []).length).toBe(1)
  })
  it('matches every word in the text, the author or where it is', () => {
    const s = state({ messages: { c1: [msg('01A', 'c1', 'U2', 'raid at eight')], c2: [msg('01B', 'c2', 'U3', 'bring snacks')] } })
    expect(recentMessages(s, ['raid']).map((m) => m.id)).toEqual(['01A'])
    expect(recentMessages(s, ['kim']).map((m) => m.id)).toEqual(['01B']) // the author
    expect(recentMessages(s, ['lfg', 'snacks']).map((m) => m.id)).toEqual(['01B']) // channel + text
    expect(recentMessages(s, ['game', 'night']).map((m) => m.id)).toEqual(['01B', '01A']) // the server
    expect(recentMessages(s, ['raid', 'snacks'])).toEqual([])
  })
  it('skips ones already listed, and stops at the limit', () => {
    const list = Array.from({ length: RECENT_MESSAGES_SHOWN + 5 }, (_, i) => msg(`01${String(i).padStart(3, '0')}`, 'c1', 'U2', `m${i}`))
    const got = recentMessages(state({ messages: { c1: list } }), [], new Set([list[list.length - 1].id]))
    expect(got.length).toBe(RECENT_MESSAGES_SHOWN)
    expect(got[0].id).toBe(list[list.length - 2].id)
  })
})

describe('recentInbox', () => {
  it('keeps read items and filters by the words', () => {
    const s = state()
    const items = [item(msg('01B', 'c1', 'U2', '@alex raid?')), item(msg('01A', 'c2', 'U3', '@alex snacks'), false)]
    expect(recentInbox(s, items, []).length).toBe(2)
    expect(recentInbox(s, items, ['raid']).map((i) => i.message.id)).toEqual(['01B'])
  })
  it('drops deleted messages and unknown chats', () => {
    const items = [item(msg('01A', 'c1', 'U2', 'x', { deleted: true })), item(msg('01B', 'nope', 'U2', 'y'))]
    expect(recentInbox(state(), items, [])).toEqual([])
  })
})

describe('highlights', () => {
  it('marks each word\'s first place, merged in order', () => {
    expect(highlightsOf('Raid at eight, raid', ['eight', 'raid'])).toEqual([{ start: 0, end: 4 }, { start: 8, end: 13 }])
    expect(highlightsOf('abcdef', ['abc', 'bcd'])).toEqual([{ start: 0, end: 4 }])
    expect(highlightsOf('abc', [])).toEqual([])
  })
  it('a hit carries the shown text', () => {
    const h = recentHit(msg('01A', 'c1', 'U2', 'raid tonight'), ['tonight'])
    expect(h).toMatchObject({ text: 'raid tonight', highlights: [{ start: 5, end: 12 }], root: null })
  })
})

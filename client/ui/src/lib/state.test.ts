import { describe, expect, it } from 'vitest'
import { applyEvent, applyPinList, stageShareIn, applyReady, applyMyVote, emptyState, setPins, addPending, pendingMessage, removePending, restoreUnsent, markHistory, resumePoint, resumeAfter, mergeLatest, landed, applyLayout, addHistory, addReplies, holdThread, openFeed, loadFeedPage, setClipJob, dropClipJob, setProfile, type AppState, type Pending } from './state'
import { feedKey, clipView, type ClipFilter } from './clips'
import type { Ready } from './protocol/Ready'
import type { Message } from './protocol/Message'
import type { Event } from './protocol/Event'
import type { QotyEvent } from './protocol/QotyEvent'
import type { Channel } from './protocol/Channel'
import type { Category } from './protocol/Category'
import type { ServerLayout } from './protocol/ServerLayout'
import type { Quote } from './protocol/Quote'
import type { StreamInfo } from './protocol/StreamInfo'
import type { StageShare } from './protocol/StageShare'
import type { WatchParty } from './protocol/WatchParty'

const ch = (id: string, kind: Channel['kind'] = 'text', server_id: string | null = 'S1', position = 0): Channel => ({
  id, server_id, kind, name: id, position,
})
const msg = (id: string, channel_id = 'C1', content = 'hi', author_id: string | null = 'U2'): Message => ({
  id, channel_id, author_id, kind: 'normal', content, reply_to_id: null,
  created_at: '2026-10-01T00:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [],
})
const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const ready = (over: Partial<Ready> = {}): Ready => ({
  me,
  servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
  channels: [ch('C1'), ch('V1', 'voice')],
  members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
  dm_members: [],
  voice: [{ channel_id: 'V1', members: [{ user_id: 'U2', flags: { muted: false, deafened: false } }] }],
  people: [],
  read_states: [],
  mutes: [],
  hidden: [],
  latest: [],
  streams: [],
  custom_emoji: [],
  frequent_emoji: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [],
  ...over,
})

describe('applyReady', () => {
  it('populates everything', () => {
    const s = applyReady(emptyState(), ready())
    expect(s.me?.id).toBe('U1')
    expect(s.servers).toHaveLength(1)
    expect(Object.keys(s.channels)).toEqual(['C1', 'V1'])
    expect(s.members['S1']).toHaveLength(1)
    expect(s.voice['V1'][0].user_id).toBe('U2')
  })

  it('keeps loaded history for channels that still exist on reconnect', () => {
    let s = applyReady(emptyState(), ready())
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } }, 0)
    s = applyReady(s, ready({ channels: [ch('C1')] }))
    expect(s.messages['C1'].map((m) => m.id)).toEqual(['M1'])
    expect(s.voice['V1']).toBeDefined()
  })

  it('drops history for channels that disappeared', () => {
    let s = applyReady(emptyState(), ready())
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } }, 0)
    s = applyReady(s, ready({ channels: [ch('V1', 'voice')] }))
    expect(s.messages['C1']).toBeUndefined()
  })
})

describe('applyEvent', () => {
  const base = () => applyReady(emptyState(), ready())

  it('appends messages and dedupes by id', () => {
    let s = base()
    const e = { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } } as const
    s = applyEvent(applyEvent(s, e, 0), e, 0)
    expect(s.messages['C1']).toHaveLength(1)
  })

  it('replaces a pending optimistic message with the same nonce', () => {
    let s = addPending(base(), 'C1', { nonce: 'n1', content: 'hi', reply_to_id: null, thread_root_id: null, status: 'pending', created_at: '2026-10-01T00:00:00.000Z' })
    expect(s.pending['C1']).toHaveLength(1)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1', 'C1', 'hi', 'U1'), nonce: 'n1' } }, 0)
    expect(s.pending['C1']).toHaveLength(0)
    expect(s.messages['C1']).toHaveLength(1)
  })

  it('updates and deletes in place', () => {
    let s = applyEvent(base(), { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } }, 0)
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...msg('M1'), content: 'edited', edited_at: 'x' } } }, 0)
    expect(s.messages['C1'][0].content).toBe('edited')
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M1', author_id: 'U2', mentions: [], thread_root_id: null } }, 0)
    expect(s.messages['C1'][0].deleted).toBe(true)
    expect(s.messages['C1'][0].content).toBe('')
  })

  it('tracks voice joins, leaves and flags', () => {
    let s = base()
    const off = { muted: false, deafened: false }
    s = applyEvent(s, { t: 'VoiceJoined', d: { channel_id: 'V1', user_id: 'U1', flags: off } }, 0)
    s = applyEvent(s, { t: 'VoiceJoined', d: { channel_id: 'V1', user_id: 'U1', flags: off } }, 0)
    expect(s.voice['V1']).toHaveLength(2)
    s = applyEvent(s, { t: 'VoiceStateChanged', d: { channel_id: 'V1', user_id: 'U1', flags: { muted: true, deafened: false } } }, 0)
    expect(s.voice['V1'].find((m) => m.user_id === 'U1')?.flags.muted).toBe(true)
    s = applyEvent(s, { t: 'VoiceLeft', d: { channel_id: 'V1', user_id: 'U2' } }, 0)
    expect(s.voice['V1'].map((m) => m.user_id)).toEqual(['U1'])
    s = applyEvent(s, { t: 'VoiceLeft', d: { channel_id: 'V1', user_id: 'U1' } }, 0)
    expect(s.voice['V1']).toBeUndefined()
  })

  it('server mutes and deafens come with Ready and follow ServerVoiceChanged (#140)', () => {
    const sam = { server_id: 'S1', user_id: 'U2', muted_by: 'U1', deafened_by: null }
    let s = applyReady(emptyState(), ready({ server_voice: [sam] }))
    expect(s.serverVoice).toEqual({ S1: { U2: sam } })
    const kim = { server_id: 'S1', user_id: 'U3', muted_by: null, deafened_by: 'U2' }
    s = applyEvent(s, { t: 'ServerVoiceChanged', d: { state: kim } }, 0)
    expect(s.serverVoice.S1.U3).toEqual(kim)
    s = applyEvent(s, { t: 'ServerVoiceChanged', d: { state: { ...sam, muted_by: null } } }, 0)
    expect(s.serverVoice.S1.U2).toBeUndefined()
    s = applyEvent(s, { t: 'ServerVoiceChanged', d: { state: { ...kim, deafened_by: null } } }, 0)
    expect(s.serverVoice.S1).toBeUndefined()
    // an older server's Ready has none
    const old = ready()
    delete (old as Partial<Ready>).server_voice
    expect(applyReady(emptyState(), old).serverVoice).toEqual({})
  })

  it('joining voice muted shows as muted (flags travel with the join)', () => {
    const s = applyEvent(base(), { t: 'VoiceJoined', d: { channel_id: 'V9', user_id: 'U1', flags: { muted: true, deafened: false } } }, 0)
    expect(s.voice['V9'][0].flags.muted).toBe(true)
  })

  it('typing expires after 6 s and clears when that user posts', () => {
    let s = applyEvent(base(), { t: 'Typing', d: { channel_id: 'C1', user_id: 'U2' } }, 1000)
    expect(s.typing['C1']['U2']).toBe(7000)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1', 'C1', 'hi', 'U2'), nonce: null } }, 2000)
    expect(s.typing['C1']['U2']).toBeUndefined()
  })

  it('member joins and channel creation are idempotent', () => {
    let s = base()
    const joined = { t: 'MemberJoined', d: { server_id: 'S1', member: { user: { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] as string[] } }, nickname: null } } } as const
    s = applyEvent(applyEvent(s, joined, 0), joined, 0)
    expect(s.members['S1']).toHaveLength(2)
    const created = { t: 'ChannelCreated', d: { channel: ch('C2') } } as const
    s = applyEvent(applyEvent(s, created, 0), created, 0)
    expect(Object.keys(s.channels)).toContain('C2')
  })

  it('MemberLeft drops them from the list; for you, the server goes with everything in it (#371, #80)', () => {
    const sam = { user: { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] as string[] } }, nickname: null }
    let s = applyEvent(base(), { t: 'MemberJoined', d: { server_id: 'S1', member: sam } }, 0)
    s = { ...s, reads: { C1: { channel_id: 'C1', last_read_message_id: null, unread: 3, mentions: 1 } } }
    s = applyEvent(s, { t: 'MemberLeft', d: { server_id: 'S1', user_id: 'U2' } }, 0)
    expect(s.members['S1'].map((m) => m.user.id)).toEqual(['U1'])
    expect(s.reads['C1']?.unread).toBe(3)
    s = applyEvent(s, { t: 'MemberLeft', d: { server_id: 'S1', user_id: 'U1', removed_by: 'U3' } }, 0)
    expect(s.members['S1']).toBeUndefined()
    expect(s.reads['C1']).toBeUndefined()
    expect(s.servers).toEqual([])
  })

  it('ServerUpdated replaces the server as it is now (#475)', () => {
    const before = base()
    const sv = before.servers[0]
    const s = applyEvent(before, { t: 'ServerUpdated', d: { server: { ...sv, banner_hash: 'bn', banner_still: 'st' } } }, 0)
    expect(s.servers[0]).toMatchObject({ id: sv.id, banner_hash: 'bn', banner_still: 'st' })
    // removed again
    const t = applyEvent(s, { t: 'ServerUpdated', d: { server: { ...sv } } }, 0)
    expect(t.servers[0].banner_hash).toBeUndefined()
    // a server this client doesn't know: nothing changes
    expect(applyEvent(t, { t: 'ServerUpdated', d: { server: { ...sv, id: 'S9' } } }, 0)).toBe(t)
  })

  it('Ready and BlocksChanged keep your blocks (#474); someone else\'s change is ignored', () => {
    expect(applyReady(emptyState(), ready()).blocks).toEqual([])
    const s = applyReady(emptyState(), ready({ blocks: [{ user_id: 'U2', mode: 'hide' }] }))
    expect(s.blocks).toEqual([{ user_id: 'U2', mode: 'hide' }])
    const t = applyEvent(s, { t: 'BlocksChanged', d: { user_id: 'U1', list: [] } }, 0)
    expect(t.blocks).toEqual([])
    expect(applyEvent(s, { t: 'BlocksChanged', d: { user_id: 'U9', list: [] } }, 0)).toBe(s)
  })

  it('ServerOwnerChanged hands the server to its new owner (#418)', () => {
    const s = applyEvent(base(), { t: 'ServerOwnerChanged', d: { server_id: 'S1', owner_id: 'U2', previous_owner_id: 'U1' } }, 0)
    expect(s.servers.find((x) => x.id === 'S1')?.owner_id).toBe('U2')
    // an unknown server changes nothing
    const same = applyEvent(s, { t: 'ServerOwnerChanged', d: { server_id: 'S9', owner_id: 'U3', previous_owner_id: 'U2' } }, 0)
    expect(same).toBe(s)
  })

  it('a restored channel comes back to the list after its delete', () => {
    let s = applyEvent(base(), { t: 'ChannelCreated', d: { channel: ch('C2') } }, 0)
    s = applyEvent(s, { t: 'ChannelDeleted', d: { channel_id: 'C2', server_id: 'S1' } }, 0)
    expect(s.channels['C2']).toBeUndefined()
    s = applyEvent(s, { t: 'ChannelRestored', d: { channel: ch('C2') } }, 0)
    expect(s.channels['C2']).toEqual(ch('C2'))
  })

  it('server created adds a tab once', () => {
    const e = { t: 'ServerCreated', d: { server: { id: 'S2', name: 'Other', icon_hash: null, owner_id: 'U1' } } } as const
    const s = applyEvent(applyEvent(base(), e, 0), e, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S1', 'S2'])
  })
})

describe('history markers (I2)', () => {
  it('start empty, are set on load, and a new Ready clears them so the open channel refetches', async () => {
    const { markHistory } = await import('./state')
    let s = applyReady(emptyState(), ready())
    expect(s.history['C1']).toBeUndefined()
    s = markHistory(s, 'C1', true)
    expect(s.history['C1']).toEqual({ loaded: true, start: true, end: true })
    s = applyReady(s, ready())
    expect(s.history['C1']).toBeUndefined()
    expect(emptyState().history).toEqual({})
  })
})

describe('deleting an unread message', () => {
  const dmReady = () =>
    applyReady(emptyState(), ready({
      channels: [ch('C1'), ch('D1', 'dm', null)],
      dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2'] }],
      read_states: [{ channel_id: 'D1', last_read_message_id: 'M1', unread: 2, mentions: 1 }],
    }))
  const del = (id: string, author: string | null, mentions: string[] = []) =>
    ({ t: 'MessageDeleted', d: { channel_id: 'D1', message_id: id, author_id: author, mentions, thread_root_id: null } }) as const

  it('takes it back out of the unread and mention counts', () => {
    let s = applyEvent(dmReady(), del('M3', 'U2', ['U1']), 0)
    expect(s.reads['D1']).toMatchObject({ unread: 1, mentions: 0 })
    s = applyEvent(s, del('M2', 'U2'), 0)
    expect(s.reads['D1']).toMatchObject({ unread: 0, mentions: 0 })
    s = applyEvent(s, del('M4', 'U2', ['U1']), 0) // counts never go negative
    expect(s.reads['D1']).toMatchObject({ unread: 0, mentions: 0 })
  })

  it('leaves the counts alone for read messages and your own', () => {
    expect(applyEvent(dmReady(), del('M0', 'U2', ['U1']), 0).reads['D1']).toMatchObject({ unread: 2, mentions: 1 })
    expect(applyEvent(dmReady(), del('M5', 'U1'), 0).reads['D1']).toMatchObject({ unread: 2, mentions: 1 })
  })

  it('updates the conversation list preview', () => {
    let s = applyEvent(dmReady(), { t: 'MessageCreated', d: { message: msg('M9', 'D1', 'secret'), nonce: null } }, 0)
    s = applyEvent(s, del('M9', 'U2'), 0)
    expect(s.latest['D1']).toMatchObject({ id: 'M9', deleted: true, content: '' })
  })
})

it('an edit to the latest message updates the preview', () => {
  let s = applyReady(emptyState(), ready({ channels: [ch('D1', 'dm', null)], dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2'] }] }))
  s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1', 'D1', 'typo'), nonce: null } }, 0)
  s = { ...s, messages: {} } // history not loaded (e.g. never opened)
  s = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...msg('M1', 'D1', 'fixed'), edited_at: 'x' } } }, 0)
  expect(s.latest['D1'].content).toBe('fixed')
})

it('an edit to the latest message keeps the preview\'s reactions (counts and me)', () => {
  let s = applyReady(emptyState(), ready({ channels: [ch('D1', 'dm', null)], dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2'] }] }))
  const m = { ...msg('M1', 'D1', 'typo'), reactions: [{ emoji: '👍', count: 2, me: true }] }
  s = applyEvent(s, { t: 'MessageCreated', d: { message: m, nonce: null } }, 0)
  // The server sends me:false for everyone on edits.
  const edited = { ...msg('M1', 'D1', 'fixed'), edited_at: 'x', reactions: [{ emoji: '👍', count: 2, me: false }] }
  for (const loaded of [true, false]) {
    const s1 = applyEvent(loaded ? s : { ...s, messages: {} }, { t: 'MessageUpdated', d: { message: edited } }, 0)
    expect(s1.latest['D1'].content).toBe('fixed')
    expect(s1.latest['D1'].reactions).toEqual([{ emoji: '👍', count: 2, me: true }])
  }
})

it('removal from a conversation forgets everything about it, unsent messages included', () => {
  let s = applyReady(emptyState(), ready({ channels: [ch('G1', 'group', null)], dm_members: [{ channel_id: 'G1', user_ids: ['U1', 'U2', 'U3'] }] }))
  s = addPending(s, 'G1', { nonce: 'n1', content: 'are you there?', reply_to_id: null, thread_root_id: null, status: 'failed', created_at: '2026-10-01T00:00:00.000Z' })
  s = applyEvent(s, { t: 'Typing', d: { channel_id: 'G1', user_id: 'U2' } }, 0)
  s = applyEvent(s, { t: 'ChannelRemoved', d: { channel_id: 'G1', user_id: 'U1' } }, 0)
  expect(s.pending['G1']).toBeUndefined()
  expect(s.typing['G1']).toBeUndefined()
  expect(s.history['G1']).toBeUndefined()
})

describe('trimming history on leave', () => {
  const page = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => msg(`M${String(from + i).padStart(4, '0')}`))

  it('keeps the newest KEEP_ON_LEAVE messages and makes older ones fetchable again', async () => {
    const { addHistory, markHistory, trimHistory, KEEP_ON_LEAVE } = await import('./state')
    let s = applyReady(emptyState(), ready())
    s = markHistory(addHistory(s, 'C1', page(0, 300)), 'C1', true)
    const t = trimHistory(s, 'C1')
    expect(t.messages['C1']).toHaveLength(KEEP_ON_LEAVE)
    expect(t.messages['C1'][0].id).toBe('M0200')
    expect(t.messages['C1'].at(-1)!.id).toBe('M0299')
    expect(t.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('leaves short channels (and the state object) alone', async () => {
    const { addHistory, trimHistory } = await import('./state')
    const s = addHistory(applyReady(emptyState(), ready()), 'C1', page(0, 40))
    expect(trimHistory(s, 'C1')).toBe(s)
    expect(trimHistory(s, 'nope')).toBe(s)
  })

  it('an older page that lands after a trim is dropped instead of leaving a hole', async () => {
    const { addHistory, addOlder, trimHistory } = await import('./state')
    let s = addHistory(applyReady(emptyState(), ready()), 'C1', page(100, 200)) // M0100..M0299
    const before = s.messages['C1'][0].id // scroll-up asks for messages before M0100
    s = trimHistory(s, 'C1') // you switched away meanwhile: M0200..M0299 remain
    const late = addOlder(s, 'C1', before, page(50, 50)) // M0050..M0099 arrives
    expect(late).toBe(s)
    const fresh = addOlder(s, 'C1', 'M0200', page(150, 50)) // a page for the current head is added
    expect(fresh.messages['C1'][0].id).toBe('M0150')
    expect(fresh.messages['C1']).toHaveLength(150)
  })

  it('a SHORT late page after a trim does not mark the trimmed list as reaching the start', async () => {
    const { addHistory, addOlder, markHistory, trimHistory } = await import('./state')
    let s = markHistory(addHistory(applyReady(emptyState(), ready()), 'C1', page(100, 200)), 'C1', false)
    const before = s.messages['C1'][0].id
    s = trimHistory(s, 'C1')
    const late = addOlder(s, 'C1', before, page(90, 10)) // short page: would mean "start reached"
    expect(late).toBe(s)
    expect(late.history['C1'].start).toBe(false)
    const fresh = addOlder(s, 'C1', 'M0200', page(190, 10)) // a genuine short page does mark the start
    expect(fresh.history['C1'].start).toBe(true)
  })
})

describe('trimming keeps unread messages', () => {
  const page = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => msg(`M${String(from + i).padStart(4, '0')}`))
  const readAt = (point: string | null) =>
    ({ t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'C1', last_read_message_id: point, mentions: null, unread: null } }) as const

  it('never trims past your read point, so unread counts survive a trim', async () => {
    const { addHistory, trimHistory } = await import('./state')
    let s = addHistory(applyReady(emptyState(), ready()), 'C1', page(0, 300)) // M0000..M0299
    s = applyEvent(s, readAt('M0049'), 0) // 250 unread
    expect(s.reads['C1'].unread).toBe(250)
    const t = trimHistory(s, 'C1')
    expect(t.messages['C1'][0].id).toBe('M0050') // the oldest unread is kept
    expect(applyEvent(t, readAt('M0049'), 0).reads['C1'].unread).toBe(250)
  })

  it('a channel you have never read is not trimmed at all', async () => {
    const { addHistory, trimHistory } = await import('./state')
    let s = addHistory(applyReady(emptyState(), ready()), 'C1', page(0, 300))
    s = applyEvent(s, readAt(null), 0)
    expect(trimHistory(s, 'C1')).toBe(s)
  })

  it('a read channel still trims to KEEP_ON_LEAVE', async () => {
    const { addHistory, trimHistory, KEEP_ON_LEAVE } = await import('./state')
    let s = addHistory(applyReady(emptyState(), ready()), 'C1', page(0, 300))
    s = applyEvent(s, readAt('M0299'), 0)
    expect(trimHistory(s, 'C1').messages['C1']).toHaveLength(KEEP_ON_LEAVE)
  })
})

it('typing indicators that ran out are dropped when someone else starts typing there', () => {
  let s = applyReady(emptyState(), ready())
  s = applyEvent(s, { t: 'Typing', d: { channel_id: 'C1', user_id: 'U2' } }, 0)
  s = applyEvent(s, { t: 'Typing', d: { channel_id: 'C1', user_id: 'U3' } }, 1000)
  expect(Object.keys(s.typing['C1']).sort()).toEqual(['U2', 'U3'])
  s = applyEvent(s, { t: 'Typing', d: { channel_id: 'C1', user_id: 'U4' } }, 6500) // U2's (until 6000) ran out
  expect(Object.keys(s.typing['C1']).sort()).toEqual(['U3', 'U4'])
})

describe('live messages in chats that are not open', () => {
  const id = (n: number) => `M${String(n).padStart(4, '0')}`
  const created = (n: number, channel = 'C1') => ({ t: 'MessageCreated', d: { message: msg(id(n), channel), nonce: null } }) as const
  const readAt = (point: string | null) =>
    ({ t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'C1', last_read_message_id: point, mentions: null, unread: null } }) as const
  const twoChats = () => applyReady(emptyState(), ready({ channels: [ch('C1'), ch('C2')] }))

  it('a chat never opened stays bounded however long the session runs', async () => {
    const { setShownChannel, KEEP_ON_LEAVE } = await import('./state')
    // 2000 messages come in a chat you don't open, each read on another device before the next
    let s = setShownChannel(twoChats(), 'C2')
    for (let n = 1; n <= 2000; n++) s = applyEvent(applyEvent(s, readAt(id(n - 1)), 0), created(n), 0)
    expect(s.messages['C1']).toHaveLength(KEEP_ON_LEAVE)
    expect(s.reads['C1'].unread).toBe(1)
    expect(s.messages['C1'].at(-1)!.id).toBe(id(2000))
  })

  it('unread ones are kept like a trim keeps them, up to UNSEEN_CAP, and the counts are untouched', async () => {
    const { setShownChannel, UNSEEN_CAP } = await import('./state')
    let s = applyEvent(setShownChannel(twoChats(), 'C2'), readAt(id(0)), 0)
    for (let n = 1; n <= 300; n++) s = applyEvent(s, created(n), 0)
    expect(s.messages['C1']).toHaveLength(300) // all unread: the NEW line needs them
    expect(s.reads['C1'].unread).toBe(300)
    for (let n = 301; n <= 2000; n++) s = applyEvent(s, created(n), 0)
    expect(s.messages['C1']).toHaveLength(UNSEEN_CAP)
    expect(s.messages['C1'][0].id).toBe(id(2000 - UNSEEN_CAP + 1))
    expect(s.reads['C1'].unread).toBe(2000)
  })

  it('the open chat (and every chat while none is known to be open) keeps everything', async () => {
    const { setShownChannel } = await import('./state')
    let open = applyEvent(setShownChannel(twoChats(), 'C1'), readAt(id(0)), 0)
    let unknown = applyEvent(twoChats(), readAt(id(0)), 0)
    for (let n = 1; n <= 700; n++) {
      open = applyEvent(open, readAt(id(n - 1)), 0)
      open = applyEvent(open, created(n), 0)
      unknown = applyEvent(applyEvent(unknown, readAt(id(n - 1)), 0), created(n), 0)
    }
    expect(open.messages['C1']).toHaveLength(700)
    expect(unknown.messages['C1']).toHaveLength(700)
  })

  it('opening it afterwards loads its latest page as before', async () => {
    const { setShownChannel } = await import('./state')
    let s = setShownChannel(twoChats(), 'C2')
    for (let n = 1; n <= 400; n++) s = applyEvent(applyEvent(s, readAt(id(n - 1)), 0), created(n), 0)
    s = setShownChannel(s, 'C1')
    const page = Array.from({ length: 50 }, (_, i) => msg(id(351 + i)))
    s = mergeLatest(s, 'C1', page)
    const ids = s.messages['C1'].map((m) => m.id)
    expect(ids).toEqual([...ids].sort())
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.at(-1)).toBe(id(400))
    // live messages only (never paged in): the latest page takes their place, as it would have unbounded
    expect(ids).toEqual(page.map((m) => m.id))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('a message arriving out of order still lands in its place', () => {
    let s = twoChats()
    for (const n of [1, 3, 2]) s = applyEvent(s, created(n), 0)
    expect(s.messages['C1'].map((m) => m.id)).toEqual([id(1), id(2), id(3)])
  })
})

describe('streams', () => {
  const info = (user_id: string, over: Partial<StreamInfo> = {}, channel_id = 'V1'): StreamInfo => ({
    channel_id, user_id,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
    status: 'live', viewers: [], ghosts: 0, started_at: '2026-10-23T10:00:00.000Z',
    ...over,
  })
  const base = () => applyReady(emptyState(), ready())

  it('ready_fills_streams', () => {
    const s = applyReady(emptyState(), ready({ streams: [info('U2'), info('U3'), info('U4', {}, 'V2')] }))
    expect(Object.keys(s.streams['V1']).sort()).toEqual(['U2', 'U3'])
    expect(s.streams['V2']['U4'].user_id).toBe('U4')
    // A reconnect replaces, not merges: a stream missing from the new Ready is gone.
    expect(applyReady(s, ready()).streams).toEqual({})
  })

  it('stream_started_adds_and_updated_replaces', () => {
    let s = applyEvent(base(), { t: 'StreamStarted', d: { stream: info('U2') } }, 0)
    expect(s.streams['V1']['U2'].status).toBe('live')
    s = applyEvent(s, { t: 'StreamUpdated', d: { stream: info('U2', { status: 'reconnecting', viewers: ['U1'] }) } }, 0)
    expect(s.streams['V1']['U2'].status).toBe('reconnecting')
    expect(s.streams['V1']['U2'].viewers).toEqual(['U1'])
    expect(Object.keys(s.streams['V1'])).toEqual(['U2'])
  })

  it('stream_ended_removes', () => {
    let s = applyEvent(base(), { t: 'StreamStarted', d: { stream: info('U2') } }, 0)
    s = applyEvent(s, { t: 'StreamStarted', d: { stream: info('U3') } }, 0)
    s = applyEvent(s, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U2', reason: 'stopped' } }, 0)
    expect(Object.keys(s.streams['V1'])).toEqual(['U3'])
    s = applyEvent(s, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U3', reason: 'timed_out' } }, 0)
    expect(s.streams['V1']).toBeUndefined()
    // Ending something we never saw changes nothing.
    expect(applyEvent(s, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U9', reason: 'stopped' } }, 0)).toEqual(s)
  })

  it('viewers_changed_updates_viewers_and_the_ghost_count_only', () => {
    let s = applyEvent(base(), { t: 'StreamStarted', d: { stream: info('U2', { status: 'reconnecting' }) } }, 0)
    s = applyEvent(s, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U2', viewers: ['U1', 'U3'], ghosts: 2 } }, 0)
    expect(s.streams['V1']['U2']).toEqual(info('U2', { status: 'reconnecting', viewers: ['U1', 'U3'], ghosts: 2 }))
    // Viewers of an unknown stream are ignored rather than inventing one.
    const same = applyEvent(s, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U9', viewers: ['U1'], ghosts: 0 } }, 0)
    expect(same.streams).toEqual(s.streams)
  })

  it('voice_left_does_not_touch_streams', () => {
    let s = applyEvent(base(), { t: 'StreamStarted', d: { stream: info('U2') } }, 0)
    s = applyEvent(s, { t: 'VoiceLeft', d: { channel_id: 'V1', user_id: 'U2' } }, 0)
    expect(s.streams['V1']['U2']).toBeDefined() // the server follows up with StreamEnded
  })
})

describe('watch parties (#384)', () => {
  const party = (over: Partial<WatchParty> = {}): WatchParty => ({
    channel_id: 'V1', host_id: 'U1', source: 'youtube', video_id: 'dQw4w9WgXcQ', position_ms: 0, playing: true, set_at_ms: 1, everyone_controls: false,
    viewers: ['U1'], queue: [], ...over,
  })

  it('ready_lists_them_and_an_older_server_sends_none', () => {
    const s = applyReady(emptyState(), ready({ watch_parties: [party()] }))
    expect(s.watchParties['V1']?.host_id).toBe('U1')
    expect(applyReady(s, ready()).watchParties).toEqual({})
  })

  it('a_change_replaces_it_whole_and_an_end_removes_it', () => {
    let s = applyEvent(applyReady(emptyState(), ready()), { t: 'WatchPartyChanged', d: { party: party(), server_now_ms: 2 } }, 0)
    s = applyEvent(s, { t: 'WatchPartyChanged', d: { party: party({ playing: false, host_id: 'U2' }), server_now_ms: 3 } }, 0)
    expect(s.watchParties['V1']).toMatchObject({ playing: false, host_id: 'U2' })
    s = applyEvent(s, { t: 'WatchPartyEnded', d: { channel_id: 'V1' } }, 0)
    expect(s.watchParties).toEqual({})
    expect(applyEvent(s, { t: 'WatchPartyEnded', d: { channel_id: 'V1' } }, 0)).toBe(s)
  })

  it('goes_with_a_deleted_channel', () => {
    const s = applyReady(emptyState(), ready({ watch_parties: [party()] }))
    const gone = applyEvent(s, { t: 'ChannelDeleted', d: { channel_id: 'V1', server_id: 'S1' } }, 0)
    expect(gone.watchParties).toEqual({})
  })
})

describe('stage shares (#234)', () => {
  const share = (id: string, channel_id = 'V1', shared_by = 'U2'): StageShare => ({
    id, channel_id, shared_by, shared_at: '2026-11-10T10:00:00.000Z', expires_at: '2026-11-10T13:00:00.000Z',
    embed: { url: 'https://open.spotify.com/track/x', provider: 'spotify', kind: 'player', provider_id: 'track:x', title: 'A song', description: null, site_name: 'Spotify', author: 'kim', thumb: null, start: null, vertical: false },
  })
  const base = () => applyReady(emptyState(), ready())

  it('ready_lists_them_and_a_reconnect_replaces', () => {
    const s = applyReady(emptyState(), ready({ stage_shares: [share('a')] }))
    expect(stageShareIn(s, 'V1')?.id).toBe('a')
    expect(stageShareIn(applyReady(s, ready()), 'V1')).toBeNull()
    // an older server sends none
    expect(applyReady(emptyState(), ready()).stageShares).toEqual({})
  })

  it('a_share_replaces_and_a_clear_removes_only_its_own', () => {
    let s = applyEvent(base(), { t: 'StageShared', d: { share: share('a') } }, 0)
    s = applyEvent(s, { t: 'StageShareCleared', d: { channel_id: 'V1', share_id: 'a' } }, 0)
    s = applyEvent(s, { t: 'StageShared', d: { share: share('b', 'V1', 'U3') } }, 0)
    expect(stageShareIn(s, 'V1')?.id).toBe('b')
    // a late clear for the old one changes nothing
    const same = applyEvent(s, { t: 'StageShareCleared', d: { channel_id: 'V1', share_id: 'a' } }, 0)
    expect(same).toBe(s)
    s = applyEvent(s, { t: 'StageShareCleared', d: { channel_id: 'V1', share_id: 'b' } }, 0)
    expect(stageShareIn(s, 'V1')).toBeNull()
    expect(s.stageShares).toEqual({})
  })

  it('goes_with_a_deleted_channel', () => {
    const s = applyEvent(base(), { t: 'StageShared', d: { share: share('a') } }, 0)
    const gone = applyEvent(s, { t: 'ChannelDeleted', d: { channel_id: 'V1', server_id: 'S1' } }, 0)
    expect(stageShareIn(gone, 'V1')).toBeNull()
  })
})

describe('reactions and custom emoji', () => {
  const withMsg = (reactions: Message['reactions'] = []) => {
    let s = applyReady(emptyState(), ready())
    return applyEvent(s, { t: 'MessageCreated', d: { message: { ...msg('M1'), reactions }, nonce: null } }, 0)
  }
  const react = (t: 'ReactionAdded' | 'ReactionRemoved', user_id: string, count: number, emoji = '👍') =>
    ({ t, d: { channel_id: 'C1', message_id: 'M1', emoji, user_id, count } }) as const

  it('reaction events keep a conversation\'s latest preview current, loaded or not', () => {
    let s = applyReady(emptyState(), ready({ channels: [ch('D1', 'dm', null)], dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2'] }] }))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1', 'D1'), nonce: null } }, 0)
    const ev = (t: 'ReactionAdded' | 'ReactionRemoved', user_id: string, count: number) =>
      ({ t, d: { channel_id: 'D1', message_id: 'M1', emoji: '👍', user_id, count } }) as const
    for (const loaded of [true, false]) {
      let s1 = loaded ? s : { ...s, messages: {} }
      s1 = applyEvent(s1, ev('ReactionAdded', 'U1', 1), 0)
      s1 = applyEvent(s1, ev('ReactionAdded', 'U2', 2), 0)
      expect(s1.latest['D1'].reactions, String(loaded)).toMatchObject([{ emoji: '👍', count: 2, me: true }])
      if (loaded) expect(s1.messages['D1'][0].reactions).toMatchObject([{ emoji: '👍', count: 2, me: true }])
      s1 = applyEvent(s1, ev('ReactionRemoved', 'U1', 1), 0)
      expect(s1.latest['D1'].reactions).toMatchObject([{ emoji: '👍', count: 1, me: false }])
    }
  })

  it('counts another user\'s reaction without touching me', () => {
    const s = applyEvent(withMsg(), react('ReactionAdded', 'U2', 1), 0)
    expect(s.messages['C1'][0].reactions).toMatchObject([{ emoji: '👍', count: 1, me: false }])
  })

  it('sets me when the reaction is mine, and clears it on removal', () => {
    let s = applyEvent(withMsg(), react('ReactionAdded', 'U1', 2), 0)
    expect(s.messages['C1'][0].reactions).toMatchObject([{ emoji: '👍', count: 2, me: true }])
    s = applyEvent(s, react('ReactionRemoved', 'U2', 1), 0)
    expect(s.messages['C1'][0].reactions[0]).toMatchObject({ emoji: '👍', count: 1, me: true })
    s = applyEvent(s, react('ReactionRemoved', 'U1', 0), 0)
    expect(s.messages['C1'][0].reactions).toEqual([])
  })

  it('appends new emoji after existing ones', () => {
    let s = applyEvent(withMsg(), react('ReactionAdded', 'U2', 1), 0)
    s = applyEvent(s, react('ReactionAdded', 'U2', 1, '🎉'), 0)
    expect(s.messages['C1'][0].reactions.map((r) => r.emoji)).toEqual(['👍', '🎉'])
  })

  it('lets the absolute count win over event order', () => {
    let s = applyEvent(withMsg(), react('ReactionAdded', 'U2', 2), 0)
    s = applyEvent(s, react('ReactionRemoved', 'U3', 1), 0)
    expect(s.messages['C1'][0].reactions[0].count).toBe(1)
  })

  it('ignores reactions on messages that are not loaded', () => {
    const s = applyReady(emptyState(), ready())
    expect(applyEvent(s, react('ReactionAdded', 'U2', 1), 0)).toBe(s)
  })

  it('keeps reactions (counts and me) when a message is edited', () => {
    const s0 = withMsg([{ emoji: '👍', count: 3, me: true }])
    // The server sends me:false for everyone on edits.
    const edited = { ...msg('M1', 'C1', 'edited'), edited_at: '2026-10-01T00:01:00.000Z', reactions: [{ emoji: '👍', count: 1, me: false }] }
    const s = applyEvent(s0, { t: 'MessageUpdated', d: { message: edited } }, 0)
    expect(s.messages['C1'][0].content).toBe('edited')
    expect(s.messages['C1'][0].reactions).toEqual([{ emoji: '👍', count: 3, me: true }])
  })

  it('loads custom and frequent emoji from Ready and upserts Emoji events', () => {
    const pog = { id: 'E1', server_id: 'S1', name: 'pog', hash: 'h', still_hash: null, animated: false, added_by: 'U1', created_at: '2026-10-01T00:00:00.000Z' }
    let s = applyReady(emptyState(), ready({ custom_emoji: [pog], frequent_emoji: ['👍'] }))
    expect(s.customEmoji['E1'].name).toBe('pog')
    expect(s.frequentEmoji).toEqual(['👍'])
    s = applyEvent(s, { t: 'EmojiUpdated', d: { emoji: { ...pog, name: 'pogger' } } }, 0)
    expect(s.customEmoji['E1'].name).toBe('pogger')
    s = applyEvent(s, { t: 'EmojiDeleted', d: { emoji: { ...pog, name: 'pogger', hash: null } } }, 0)
    expect(s.customEmoji['E1']).toMatchObject({ name: 'pogger', hash: null })
    s = applyEvent(s, { t: 'EmojiCreated', d: { emoji: { ...pog, id: 'E2', name: 'new' } } }, 0)
    expect(Object.keys(s.customEmoji)).toEqual(['E1', 'E2'])
  })

  it('replaces the frequent list on FrequentEmoji', () => {
    const s0 = applyReady(emptyState(), ready({ frequent_emoji: ['👍', '😂'] }))
    const s = applyEvent(s0, { t: 'FrequentEmoji', d: { user_id: 'U1', frequent_emoji: ['🎉', '👍'] } }, 0)
    expect(s.frequentEmoji).toEqual(['🎉', '👍'])
  })
})

describe('unsent messages', () => {
  const unsent = (nonce: string, status: Pending['status'] = 'pending'): Pending => ({ nonce, content: `text ${nonce}`, reply_to_id: null, thread_root_id: null, status, created_at: '2026-10-01T00:00:00.000Z' })

  it('restore_marks_everything_failed', () => {
    const s = restoreUnsent(applyReady(emptyState(), ready()), { C1: [unsent('a'), unsent('b', 'pending')] })
    expect(s.pending['C1'].map((p) => p.status)).toEqual(['failed', 'failed'])
  })

  it('restore_drops_gone_channels_and_known_nonces', () => {
    let s = applyReady(emptyState(), ready())
    s = addPending(s, 'C1', unsent('a'))
    s = restoreUnsent(s, { C1: [unsent('a'), unsent('b')], GONE: [unsent('c')] })
    expect(s.pending['C1'].map((p) => p.nonce)).toEqual(['a', 'b'])
    expect(s.pending['GONE']).toBeUndefined()
  })

  it('remove_pending_drops_one', () => {
    let s = applyReady(emptyState(), ready())
    s = addPending(addPending(s, 'C1', unsent('a')), 'C1', unsent('b'))
    expect(removePending(s, 'C1', 'a').pending['C1'].map((p) => p.nonce)).toEqual(['b'])
    expect(removePending(removePending(s, 'C1', 'a'), 'C1', 'b').pending['C1']).toBeUndefined()
  })

  it('pending_message_renders_as_you', () => {
    const m = pendingMessage(unsent('a'), 'C1', 'U1')
    expect(m).toMatchObject({ author_id: 'U1', channel_id: 'C1', kind: 'normal', content: 'text a', deleted: false, created_at: '2026-10-01T00:00:00.000Z' })
  })
})


describe('quotes', () => {
  const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const line = (id: string, over: Partial<Quote['lines'][number]> = {}): Quote['lines'][number] => ({
    id, speaker_id: null, speaker_name: 'Sam', text: 'hi', media: null, caption: null, awards: 0, awarders: [], awarded: false, ...over,
  })
  const quote = (over: Partial<Quote> = {}): Quote => ({ lines: [line('L1')], year: 2026, said_on: null, reply_count: 0, last_reply_id: null, replies_seen: null, wins: [], ...over })
  const qmsg = (id: string, q: Partial<Quote> = {}): Message => ({ ...msg(id, 'Q1', ''), quote: quote(q) })
  const reply = (id: string, root: string, over: Partial<Message> = {}): Message => ({ ...msg(id, 'Q1', 'ok'), thread_root_id: root, ...over })
  const qready = () => applyReady(emptyState(), ready({
    channels: [ch('Q1', 'quotes')],
    members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }],
    read_states: [{ channel_id: 'Q1', last_read_message_id: null, unread: 0, mentions: 0 }],
  }))
  const created = (s: AppState, m: Message, nonce: string | null = null) => applyEvent(s, { t: 'MessageCreated', d: { message: m, nonce } }, 0)
  const withQuote = (q: Partial<Quote> = {}) => created(qready(), qmsg('M1', q))
  const quoteOf = (s: AppState, id = 'M1') => s.messages['Q1'].find((m) => m.id === id)!.quote!
  /** M1's thread as an open panel holds it: fetched (live replies join only a fetched thread). */
  const fetched = (s: AppState) => addReplies(s, 'M1', [], true)

  it('a reply goes to its thread, not the list', () => {
    const s = created(fetched(withQuote()), reply('R1', 'M1'))
    expect(s.messages['Q1'].map((m) => m.id)).toEqual(['M1'])
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1'])
    expect(quoteOf(s)).toMatchObject({ reply_count: 1, last_reply_id: 'R1' })
  })

  it('a reply seen twice (outbox and gateway) counts once and replaces its pending', () => {
    let s = addPending(fetched(withQuote()), 'Q1', { nonce: 'n', content: 'ok', reply_to_id: null, thread_root_id: 'M1', status: 'pending', created_at: '2026-10-01T00:00:00.000Z' })
    s = created(s, reply('R1', 'M1'), 'n')
    s = created(s, reply('R1', 'M1'))
    expect(s.pending['Q1']).toEqual([])
    expect(s.threads['M1']).toHaveLength(1)
    expect(quoteOf(s).reply_count).toBe(1)
  })

  it('replies keep thread order and the newest reply id', () => {
    let s = created(fetched(withQuote()), reply('R2', 'M1'))
    s = created(s, reply('R1', 'M1'))
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1', 'R2'])
    expect(quoteOf(s).last_reply_id).toBe('R2')
  })

  it('a reply is never unread but its mention counts', () => {
    let s = created(withQuote(), reply('R1', 'M1', { author_id: 'U2' }))
    expect(s.reads['Q1']).toMatchObject({ unread: 1, mentions: 0 }) // the quote itself, not its reply
    s = created(s, reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1']).toMatchObject({ unread: 1, mentions: 1 })
    s = created(s, reply('R3', 'M1', { author_id: 'U1', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(1) // your own reply never counts
    s = created(s, reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(1) // the same reply again
  })

  it('a mention reply counts even when a page already brought its quote with that reply as the newest (fix-wave re-review)', () => {
    // sam's R1 mentions me; a history page brings M1 (last_reply_id R1) before R1's frame arrives.
    let s = addHistory(qready(), 'Q1', [qmsg('M1', { reply_count: 1, last_reply_id: 'R1' })])
    s = created(s, reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(1)
    expect(quoteOf(s)).toMatchObject({ reply_count: 1, last_reply_id: 'R1' }) // already counted by the page
    s = created(s, reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(1) // a repeat still counts once
    // A page whose quote I've already seen past the reply (opened elsewhere): not counted.
    s = addHistory(qready(), 'Q1', [qmsg('M1', { reply_count: 1, last_reply_id: 'R1', replies_seen: 'R1' })])
    s = created(s, reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(0)
  })

  it('a quote in a quotes channel is unread; a winner card is not', () => {
    let s = created(qready(), qmsg('M1'))
    expect(s.reads['Q1'].unread).toBe(1)
    s = created(s, { ...msg('M2', 'Q1', ''), kind: 'system', author_id: null })
    expect(s.reads['Q1'].unread).toBe(1)
  })

  it('a quotes channel gets a read point of its own when none was sent', () => {
    const s = created(applyReady(emptyState(), ready({ channels: [ch('Q1', 'quotes')] })), qmsg('M1'))
    expect(s.reads['Q1'].unread).toBe(1)
  })

  it('ThreadSeen clears the reply mentions', () => {
    let s = created(withQuote(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = created(s, reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 2, mentions: null } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
    expect(quoteOf(s).replies_seen).toBe('R2')
    // floors at zero, and the seen point never moves back
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R1', mentions_cleared: 3, mentions: null } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
    expect(quoteOf(s).replies_seen).toBe('R2')
  })

  it('ThreadSeen without a cleared mention only moves the seen point', () => {
    let s = created(withQuote(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R1', mentions_cleared: 0, mentions: null } }, 0)
    expect(s.reads['Q1'].mentions).toBe(1)
    expect(quoteOf(s).replies_seen).toBe('R1')
  })

  it('a read-state update takes the server\'s absolute mention count, replies included', () => {
    // A quotes channel read elsewhere, never loaded here: two reply mentions stay counted.
    let s = applyReady(emptyState(), ready({ channels: [ch('Q1', 'quotes')], read_states: [{ channel_id: 'Q1', last_read_message_id: null, unread: 3, mentions: 5 }] }))
    s = applyEvent(s, { t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'Q1', last_read_message_id: 'M9', mentions: 2, unread: null } }, 0)
    expect(s.reads['Q1']).toMatchObject({ last_read_message_id: 'M9', unread: 0, mentions: 2 })
    // A text channel read elsewhere and never opened here: everything is read.
    s = applyReady(emptyState(), ready({ read_states: [{ channel_id: 'C1', last_read_message_id: null, unread: 4, mentions: 4 }] }))
    s = applyEvent(s, { t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'C1', last_read_message_id: 'M9', mentions: 0, unread: null } }, 0)
    expect(s.reads['C1']).toMatchObject({ unread: 0, mentions: 0 })
  })

  it('an older server\'s read-state update (no count) recounts what is loaded', () => {
    let s = applyReady(emptyState(), ready({ read_states: [{ channel_id: 'C1', last_read_message_id: null, unread: 0, mentions: 0 }] }))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: { ...msg('M1'), mentions: ['U1'] }, nonce: null } }, 0)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: { ...msg('M2'), mentions: ['U1'] }, nonce: null } }, 0)
    s = applyEvent(s, { t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'C1', last_read_message_id: 'M1', mentions: null, unread: null } }, 0)
    expect(s.reads['C1']).toMatchObject({ unread: 1, mentions: 1 })
  })

  it('ThreadSeen takes the absolute count when it has one', () => {
    let s = created(withQuote(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R1', mentions_cleared: 1, mentions: 4 } }, 0)
    expect(s.reads['Q1'].mentions).toBe(4)
  })

  it('the seen point is kept even when the quote is not loaded, and a later delete uses it', () => {
    let s = qready()
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 0, mentions: null } }, 0)
    expect(s.threadSeen['M1']).toBe('R2')
    s = { ...s, reads: { ...s.reads, Q1: { ...s.reads['Q1'], mentions: 1 } } }
    const del = (id: string): Event => ({ t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: id, author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } })
    expect(applyEvent(s, del('R1'), 0).reads['Q1'].mentions).toBe(1) // already seen: not in the count
    expect(applyEvent(s, del('R3'), 0).reads['Q1'].mentions).toBe(0) // unseen: leaves it
  })

  it('Ready seeds the thread seen points, and a delete of an unknown one does not lower the count', () => {
    let s = applyReady(emptyState(), ready({
      channels: [ch('Q1', 'quotes')],
      read_states: [{ channel_id: 'Q1', last_read_message_id: null, unread: 0, mentions: 2 }],
      thread_seen: [{ root_id: 'M1', last_seen_id: 'R1' }, { root_id: 'M2', last_seen_id: null }],
    }))
    expect(s.threadSeen).toEqual({ M1: 'R1', M2: '' })
    const del = (root: string, id: string): Event => ({ t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: id, author_id: 'U2', mentions: ['U1'], thread_root_id: root } })
    // M3 is not listed: no counted mention there, so a deleted mention was not in the count.
    expect(applyEvent(s, del('M3', 'R5'), 0).reads['Q1'].mentions).toBe(2)
    // M2 was never seen: any reply is counted.
    expect(applyEvent(s, del('M2', 'R5'), 0).reads['Q1'].mentions).toBe(1)
    // M1 seen up to R1: R1 is not counted, R2 is.
    expect(applyEvent(s, del('M1', 'R1'), 0).reads['Q1'].mentions).toBe(2)
    expect(applyEvent(s, del('M1', 'R2'), 0).reads['Q1'].mentions).toBe(1)
    // Another Ready resets them.
    s = applyReady(s, ready({ channels: [ch('Q1', 'quotes')] }))
    expect(s.threadSeen).toEqual({})
    expect(s.goneReplies).toEqual({})
  })

  it('a live mention in a thread whose seen point is unknown is counted, and so is its delete', () => {
    let s = created(qready(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(1)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
  })

  it('a system reply\'s mention was never counted, so deleting it lowers nothing', () => {
    let s = created(qready(), reply('R1', 'M1', { author_id: 'U2', kind: 'system', mentions: ['U1'] }))
    expect(s.reads['Q1'].mentions).toBe(0)
    s = { ...s, reads: { ...s.reads, Q1: { ...s.reads['Q1'], mentions: 1 } } } // another counted mention
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } }, 0)
    expect(s.reads['Q1'].mentions).toBe(1)
  })

  it('removing a channel prunes its gone replies too', () => {
    let s = created(withQuote(), reply('R1', 'M1'))
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: [], thread_root_id: 'M1' } }, 0)
    expect(s.goneReplies['R1']).toBeDefined()
    s = applyEvent(s, { t: 'ChannelRemoved', d: { channel_id: 'Q1', user_id: 'U1' } }, 0)
    expect(s.goneReplies).toEqual({})
  })

  it('a delete seen twice for a reply that is not loaded lowers the count once', () => {
    let s = withQuote({ reply_count: 2, last_reply_id: 'R2' })
    const del: Event = { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R2', author_id: 'U2', mentions: [], thread_root_id: 'M1' } }
    s = applyEvent(s, del, 0)
    s = applyEvent(s, del, 0)
    expect(quoteOf(s).reply_count).toBe(1)
  })

  it('an edited reply updates its thread, not the list', () => {
    let s = created(fetched(withQuote()), reply('R1', 'M1'))
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: reply('R1', 'M1', { content: 'fixed', edited_at: '2026-10-01T01:00:00.000Z' }) } }, 0)
    expect(s.threads['M1'][0].content).toBe('fixed')
    expect(s.messages['Q1'].map((m) => m.id)).toEqual(['M1'])
  })

  it('deleting a reply lowers reply_count', () => {
    let s = created(fetched(withQuote()), reply('R1', 'M1'))
    s = created(s, reply('R2', 'M1'))
    const del = (id: string, mentions: string[] = []): Event => ({ t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: id, author_id: 'U2', mentions, thread_root_id: 'M1' } })
    s = applyEvent(s, del('R2'), 0)
    expect(quoteOf(s).reply_count).toBe(1)
    expect(s.threads['M1'].find((m) => m.id === 'R2')).toMatchObject({ deleted: true, content: '' })
    expect(s.messages['Q1'].map((m) => m.id)).toEqual(['M1'])
    s = applyEvent(s, del('R2'), 0) // again: no second decrement
    expect(quoteOf(s).reply_count).toBe(1)
    s = applyEvent(s, del('R1'), 0)
    s = applyEvent(s, del('R1'), 0)
    expect(quoteOf(s).reply_count).toBe(0)
  })

  it('deleting a reply that mentioned me takes it out of the mention count unless seen', () => {
    let s = created(withQuote(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
    s = created(s, reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 1, mentions: null } }, 0)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R2', author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
  })

  it('an edited quote keeps my award flags and replies seen from the event derived awarders', () => {
    let s = withQuote({ lines: [line('L1', { awards: 1, awarders: ['U1'], awarded: true }), line('L2')], replies_seen: 'R1', last_reply_id: 'R1', reply_count: 1 })
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: qmsg('M1', { lines: [line('L1', { awards: 1, awarders: ['U1'] }), line('L2', { text: 'edited' })], replies_seen: null, last_reply_id: 'R1', reply_count: 1 }) } }, 0)
    const q = quoteOf(s)
    expect(q.lines.map((l) => [l.awarded, l.text])).toEqual([[true, 'hi'], [false, 'edited']])
    expect(q.replies_seen).toBe('R1')
  })

  it('a link change republishes counts: awarded follows the awarders, not the old flag', () => {
    let s = withQuote({ lines: [line('L1', { awards: 1, awarders: ['U1'], awarded: true })] })
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: qmsg('M1', { lines: [line('L1', { awards: 0, awarders: [] })] }) } }, 0)
    expect(quoteOf(s).lines[0]).toMatchObject({ awards: 0, awarded: false })
  })

  it('an edited quote keeps its reactions', () => {
    let s = withQuote()
    s = applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'Q1', message_id: 'M1', emoji: '👍', user_id: 'U1', count: 1 } }, 0)
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: qmsg('M1') } }, 0)
    expect(s.messages['Q1'][0].reactions).toMatchObject([{ emoji: '👍', count: 1, me: true }])
  })

  it('awards update from events and mark mine', () => {
    let s = withQuote({ lines: [line('L1'), line('L2')] })
    const award = (user_id: string, given: boolean, awarders: string[]): Event => ({
      t: 'QuoteAwardChanged', d: { channel_id: 'Q1', message_id: 'M1', line_id: 'L1', user_id, given, count: awarders.length, awarders },
    })
    s = applyEvent(s, award('U2', true, ['U2']), 0)
    expect(quoteOf(s).lines[0]).toMatchObject({ awards: 1, awarders: ['U2'], awarded: false })
    s = applyEvent(s, award('U1', true, ['U2', 'U1']), 0)
    expect(quoteOf(s).lines[0]).toMatchObject({ awards: 2, awarders: ['U2', 'U1'], awarded: true })
    s = applyEvent(s, award('U2', false, ['U1']), 0) // the list is replaced, not appended to
    expect(quoteOf(s).lines[0]).toMatchObject({ awards: 1, awarders: ['U1'], awarded: true })
    expect(quoteOf(s).lines[1]).toMatchObject({ awards: 0, awarded: false })
  })

  it('an award on a quote that is not loaded changes nothing', () => {
    const s = qready()
    const e: Event = { t: 'QuoteAwardChanged', d: { channel_id: 'Q1', message_id: 'M9', line_id: 'L1', user_id: 'U2', given: true, count: 1, awarders: ['U2'] } }
    expect(applyEvent(s, e, 0)).toBe(s)
  })

  it('qoty events replace the server\'s event', () => {
    const ev = (over: Partial<QotyEvent> = {}): QotyEvent => ({
      id: 'E1', server_id: 'S1', year: 2026, started_by: 'U1', started_at: '2026-10-01T00:00:00.000Z', ends_at: null,
      ended_at: null, ended_by: null, end_reason: null, reopen_until: null, options: [], voters: 0, members: 2, ...over,
    })
    let s = applyReady(emptyState(), ready({ qoty: [ev({ year: 2025, id: 'E0' })] }))
    expect(s.qoty['S1'].id).toBe('E0')
    s = applyEvent(s, { t: 'QotyStarted', d: { event: ev() } }, 0)
    expect(s.qoty['S1'].id).toBe('E1')
    s = applyEvent(s, { t: 'QotyUpdated', d: { event: ev({ voters: 1 }) } }, 0)
    expect(s.qoty['S1'].voters).toBe(1)
    s = applyEvent(s, { t: 'QotyEnded', d: { event: ev({ ended_at: '2026-10-02T00:00:00.000Z', end_reason: 'early' }) } }, 0)
    expect(s.qoty['S1'].end_reason).toBe('early')
    expect(Object.keys(s.qoty)).toEqual(['S1'])
  })

  it('after a reconnect, a live vote wins over a newer ended one', () => {
    const ev = (over: Partial<QotyEvent> = {}): QotyEvent => ({
      id: 'E1', server_id: 'S1', year: 2026, started_by: 'U1', started_at: '2026-10-01T00:00:00.000Z', ends_at: null,
      ended_at: null, ended_by: null, end_reason: null, reopen_until: null, options: [], voters: 0, members: 2, ...over,
    })
    // 2026 ended early, 2025 started and ended, then 2026 reopened
    const live = ev()
    const older = ev({ id: 'E0', year: 2025, started_at: '2026-10-02T00:00:00.000Z', ended_at: '2026-10-02T01:00:00.000Z', end_reason: 'early' })
    expect(applyReady(emptyState(), ready({ qoty: [live, older] })).qoty['S1'].id).toBe('E1')
    expect(applyReady(emptyState(), ready({ qoty: [older, live] })).qoty['S1'].id).toBe('E1')
    // with nothing live, the newest still wins
    const ended = { ...live, ended_at: '2026-10-01T05:00:00.000Z' }
    expect(applyReady(emptyState(), ready({ qoty: [ended, older] })).qoty['S1'].id).toBe('E0')
  })

  describe('QotY options are live copies of their quotes', () => {
    const ev = (options: QotyEvent['options']): QotyEvent => ({
      id: 'E1', server_id: 'S1', year: 2026, started_by: 'U1', started_at: '2026-10-01T00:00:00.000Z', ends_at: null,
      ended_at: null, ended_by: null, end_reason: null, reopen_until: null, options, voters: 0, members: 2,
    })
    const line = { id: 'L1', speaker_id: 'U2', speaker_name: null, text: 'hi', media: null, caption: null, awards: 1, awarders: ['U1'], awarded: false }
    const q = (text = 'hi', reactions: Message['reactions'] = []): Message => ({
      ...msg('M1', 'Q1', `“${text}”`), reactions,
      quote: { lines: [{ ...line, text }], year: 2026, said_on: null, reply_count: 0, last_reply_id: null, replies_seen: null, wins: [] },
    })
    const optOf = (s: AppState) => s.qoty['S1'].options[0].message
    const base = () => applyReady(emptyState(), ready({ channels: [ch('Q1', 'quotes')], qoty: [ev([{ message: q(), added_by: null, votes: 0, voters: [] }])] }))

    it('my awards show as mine on Ready and every Qoty event', () => {
      expect(optOf(base()).quote!.lines[0].awarded).toBe(true)
      for (const t of ['QotyStarted', 'QotyUpdated', 'QotyEnded'] as const) {
        const s = applyEvent(applyReady(emptyState(), ready()), { t, d: { event: ev([{ message: q(), added_by: null, votes: 0, voters: [] }]) } } as Event, 0)
        expect(optOf(s).quote!.lines[0].awarded, t).toBe(true)
      }
    })

    it('reactions, edits and awards reach the option even when the channel is not loaded', () => {
      let s = base()
      expect(s.messages['Q1']).toBeUndefined()
      s = applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'Q1', message_id: 'M1', emoji: '😂', user_id: 'U2', count: 2 } }, 0)
      expect(optOf(s).reactions).toMatchObject([{ emoji: '😂', count: 2, me: false }])
      s = applyEvent(s, { t: 'MessageUpdated', d: { message: q('fixed') } }, 0)
      expect(optOf(s).quote!.lines[0].text).toBe('fixed')
      expect(optOf(s).quote!.lines[0].awarded).toBe(true)
      expect(optOf(s).reactions).toHaveLength(1) // an edit's reactions are not trusted
      s = applyEvent(s, { t: 'QuoteAwardChanged', d: { channel_id: 'Q1', message_id: 'M1', line_id: 'L1', user_id: 'U1', given: false, count: 0, awarders: [] } }, 0)
      expect(optOf(s).quote!.lines[0]).toMatchObject({ awards: 0, awarders: [], awarded: false })
      s = applyEvent(s, { t: 'ReactionRemoved', d: { channel_id: 'Q1', message_id: 'M1', emoji: '😂', user_id: 'U2', count: 0 } }, 0)
      expect(optOf(s).reactions).toEqual([])
    })

    it('a change to another message leaves the vote as it is', () => {
      const s = base()
      expect(applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'Q1', message_id: 'M9', emoji: '😂', user_id: 'U2', count: 1 } }, 0).qoty).toBe(s.qoty)
    })
  })

  it('applyMyVote moves only my vote, keeping newer votes from others', () => {
    const o = (id: string, voters: string[]) => ({ message: msg(id, 'Q1'), added_by: null, votes: voters.length, voters })
    const ev = (options: QotyEvent['options'], voters: number, id = 'E1'): QotyEvent => ({
      id, server_id: 'S1', year: 2026, started_by: 'U1', started_at: '2026-10-01T00:00:00.000Z', ends_at: null,
      ended_at: null, ended_by: null, end_reason: null, reopen_until: null, options, voters, members: 3,
    })
    // newer state already has sam's vote on M2; the answer to my vote predates it
    let s = applyEvent(applyReady(emptyState(), ready()), { t: 'QotyUpdated', d: { event: ev([o('M1', []), o('M2', ['U2'])], 1) } }, 0)
    s = applyMyVote(s, ev([o('M1', ['U1']), o('M2', [])], 1))
    expect(s.qoty['S1'].options.map((x) => [x.votes, x.voters])).toEqual([[1, ['U1']], [1, ['U2']]])
    expect(s.qoty['S1'].voters).toBe(2)
    // the same answer again changes nothing
    expect(applyMyVote(s, ev([o('M1', ['U1']), o('M2', [])], 1))).toBe(s)
    // moved, then taken back
    s = applyMyVote(s, ev([o('M1', []), o('M2', ['U2', 'U1'])], 2))
    expect(s.qoty['S1'].options.map((x) => x.voters)).toEqual([[], ['U2', 'U1']])
    s = applyMyVote(s, ev([o('M1', []), o('M2', ['U2'])], 1))
    expect(s.qoty['S1'].options.map((x) => x.voters)).toEqual([[], ['U2']])
    expect(s.qoty['S1'].voters).toBe(1)
    // an answer for another event (or none) is ignored
    expect(applyMyVote(s, ev([o('M1', ['U1'])], 1, 'E9'))).toBe(s)
    expect(applyMyVote(s, undefined)).toBe(s)
  })

  it('speaker links replace the server\'s list', () => {
    const link = { server_id: 'S1', name_key: 'sam', name: 'Sam', user_id: 'U2', linked_by: 'U1', linked_at: '2026-10-01T00:00:00.000Z' }
    let s = applyReady(emptyState(), ready({ speaker_links: [link, { ...link, server_id: 'S2', name_key: 'x' }] }))
    expect(s.speakerLinks['S1']).toEqual([link])
    expect(s.speakerLinks['S2']).toHaveLength(1)
    s = applyEvent(s, { t: 'SpeakerLinksChanged', d: { server_id: 'S1', links: [] } }, 0)
    expect(s.speakerLinks['S1']).toEqual([])
    expect(s.speakerLinks['S2']).toHaveLength(1)
  })

  it('history lists reach the latest by default', () => {
    expect(markHistory(emptyState(), 'C1', false).history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('removing a channel drops its threads even when their quotes are not loaded', () => {
    let s = created(qready(), reply('R1', 'M1', { mentions: ['U1'] })) // M1 itself is not loaded; a counted mention is kept
    // (seen up to before it: a seen point past it would drop it already, see "r1 m3")
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R0', mentions_cleared: 0, mentions: null } }, 0)
    s = applyEvent(s, { t: 'ChannelRemoved', d: { channel_id: 'Q1', user_id: 'U1' } }, 0)
    expect(s.threads['M1']).toBeUndefined()
    expect(s.threadSeen['M1']).toBeUndefined()
  })

  it('a new Ready clears the threads so a panel refetches', () => {
    let s = addReplies(created(withQuote(), reply('R1', 'M1')), 'M1', [reply('R1', 'M1')], true)
    expect(s.threadStart['M1']).toBe(true)
    s = applyReady(s, ready({ channels: [ch('Q1', 'quotes')] }))
    expect(s.threads).toEqual({})
    expect(s.threadStart).toEqual({})
  })

  it('addReplies merges a fetched page and remembers whether the start is reached', () => {
    let s = addReplies(withQuote(), 'M1', [reply('R2', 'M1'), reply('R3', 'M1')], false)
    expect(s.threadStart['M1']).toBe(false)
    s = created(s, reply('R4', 'M1'))
    s = addReplies(s, 'M1', [reply('R1', 'M1')], true)
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1', 'R2', 'R3', 'R4'])
    expect(s.threadStart['M1']).toBe(true)
  })

  it('a live reply alone does not mark its thread as fetched', () => {
    expect(created(withQuote(), reply('R1', 'M1')).threadStart['M1']).toBeUndefined()
  })

  it('reactions on a reply update the reply in its thread', () => {
    let s = created(fetched(withQuote()), reply('R1', 'M1'))
    s = applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'Q1', message_id: 'R1', emoji: '👍', user_id: 'U1', count: 1 } }, 0)
    expect(s.threads['M1'][0].reactions).toMatchObject([{ emoji: '👍', count: 1, me: true }])
    s = applyEvent(s, { t: 'ReactionRemoved', d: { channel_id: 'Q1', message_id: 'R1', emoji: '👍', user_id: 'U1', count: 0 } }, 0)
    expect(s.threads['M1'][0].reactions).toEqual([])
    expect(s.messages['Q1'].map((m) => m.id)).toEqual(['M1'])
  })

  it('removing a channel drops the threads of its quotes', () => {
    let s = created(fetched(withQuote()), reply('R1', 'M1'))
    s = applyEvent(s, { t: 'ChannelRemoved', d: { channel_id: 'Q1', user_id: 'U1' } }, 0)
    expect(s.threads['M1']).toBeUndefined()
  })

  // --- fix wave U4 ---
  const unsentReply = (nonce: string, root: string | null = 'M1', status: Pending['status'] = 'failed'): Pending =>
    ({ nonce, content: `reply ${nonce}`, reply_to_id: null, thread_root_id: root, status, created_at: '2026-10-01T00:00:00.000Z' })
  const delRoot = (id = 'M1'): Event => ({ t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: id, author_id: 'U2', mentions: [], thread_root_id: null } })

  it('I5: deleting a quote drops the unsent replies to it (they can never post), and only those', () => {
    let s = created(withQuote(), qmsg('M2'))
    s = addPending(s, 'Q1', unsentReply('a'))
    s = addPending(s, 'Q1', unsentReply('b', 'M2'))
    s = addPending(s, 'Q1', unsentReply('c', null))
    s = applyEvent(s, delRoot(), 0)
    expect(s.pending['Q1'].map((p) => p.nonce)).toEqual(['b', 'c'])
  })

  it('I5: restoring unsent replies drops those whose quote is known deleted', () => {
    const s = applyEvent(created(withQuote(), qmsg('M2')), delRoot(), 0)
    const r = restoreUnsent(s, { Q1: [unsentReply('a'), unsentReply('b', 'M2'), unsentReply('c', 'M9')] })
    expect(r.pending['Q1'].map((p) => p.nonce)).toEqual(['b', 'c']) // M9 isn't loaded: not known deleted
  })

  it('I5: a page that shows a quote deleted drops the unsent replies to it', async () => {
    const { addHistory, loadWindow } = await import('./state')
    const dead = { ...qmsg('M1'), deleted: true }
    const base = addPending(addPending(qready(), 'Q1', unsentReply('a')), 'Q1', unsentReply('b', 'M2'))
    expect(addHistory(base, 'Q1', [dead]).pending['Q1'].map((p) => p.nonce)).toEqual(['b'])
    expect(loadWindow(base, 'Q1', [dead, qmsg('M2')], 'M1').pending['Q1'].map((p) => p.nonce)).toEqual(['b'])
  })

  it('M13: a live reply to a thread that was never fetched is not kept, but still counts once', () => {
    let s = addPending(withQuote(), 'Q1', { nonce: 'n', content: 'ok', reply_to_id: null, thread_root_id: 'M1', status: 'pending', created_at: '2026-10-01T00:00:00.000Z' })
    s = created(s, reply('R1', 'M1', { author_id: 'U1' }), 'n') // the outbox
    s = created(s, reply('R1', 'M1', { author_id: 'U1' })) // and the gateway
    expect(s.threads['M1']).toBeUndefined()
    expect(quoteOf(s)).toMatchObject({ reply_count: 1, last_reply_id: 'R1' })
    expect(s.pending['Q1']).toEqual([])
  })

  it('M13: your reply confirmed after a newer one from someone else still counts', () => {
    let s = addPending(withQuote(), 'Q1', { nonce: 'n', content: 'ok', reply_to_id: null, thread_root_id: 'M1', status: 'pending', created_at: '2026-10-01T00:00:00.000Z' })
    s = created(s, reply('R2', 'M1')) // sam's, over the gateway
    s = created(s, reply('R1', 'M1', { author_id: 'U1' }), 'n') // yours, confirmed late over REST
    expect(quoteOf(s)).toMatchObject({ reply_count: 2, last_reply_id: 'R2' })
    s = created(s, reply('R1', 'M1', { author_id: 'U1' }), 'n') // and its gateway copy
    expect(quoteOf(s).reply_count).toBe(2)
  })

  it('M13: a counted mention in a thread never fetched is kept, so its delete still takes it back out', () => {
    let s = created(qready(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] })) // M1 isn't loaded
    s = created(s, reply('R2', 'M1', { author_id: 'U2' })) // no mention: not kept
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1'])
    expect(s.reads['Q1'].mentions).toBe(1)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: ['U1'], thread_root_id: 'M1' } }, 0)
    expect(s.reads['Q1'].mentions).toBe(0)
  })

  it('M13: closing a thread drops what was fetched for it (opening it again refetches)', async () => {
    const { closeThread } = await import('./state')
    let s = addReplies(withQuote(), 'M1', [reply('R1', 'M1'), reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] })], true)
    // the open panel marks what it shows seen; a later mention arrives unseen
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 1, mentions: null } }, 0)
    s = created(s, reply('R3', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = closeThread(s, 'M1', 'Q1')
    expect(s.threadStart['M1']).toBeUndefined()
    // only an unseen counted mention stays (its delete must still lower the count)
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R3'])
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R3', mentions_cleared: 1, mentions: null } }, 0)
    s = closeThread(s, 'M1', 'Q1')
    expect(s.threads['M1']).toBeUndefined()
  })

  it("M13: trimming a channel drops its gone replies whose quotes aren't loaded any more", async () => {
    const { addHistory, trimHistory } = await import('./state')
    const old = Array.from({ length: 150 }, (_, i) => qmsg(`M${String(i).padStart(4, '0')}`))
    let s = markHistory(addHistory(qready(), 'Q1', old), 'Q1', true)
    s = { ...s, reads: { ...s.reads, Q1: { ...s.reads['Q1'], last_read_message_id: 'M0149' } } }
    const del = (root: string, id: string): Event => ({ t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: id, author_id: 'U2', mentions: [], thread_root_id: root } })
    s = applyEvent(applyEvent(s, del('M0000', 'R1'), 0), del('M0149', 'R2'), 0)
    expect(Object.keys(s.goneReplies).sort()).toEqual(['R1', 'R2'])
    s = trimHistory(s, 'Q1')
    expect(Object.keys(s.goneReplies)).toEqual(['R2']) // M0000 was trimmed off
  })

  it('M16: the open thread keeps its quote current after the quote leaves the list, and sees it deleted', async () => {
    const { holdThread, closeThread, loadLatest } = await import('./state')
    let s = holdThread(withQuote({ reply_count: 1, last_reply_id: 'R1' }), qmsg('M1', { reply_count: 1, last_reply_id: 'R1' }))
    s = loadLatest(s, 'Q1', [qmsg('M5')]) // "Jump to present": M1 is no longer loaded
    expect(s.messages['Q1'].some((m) => m.id === 'M1')).toBe(false)
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...qmsg('M1'), quote: quote({ lines: [line('L1', { text: 'edited' })], reply_count: 1, last_reply_id: 'R1' }) } } }, 0)
    expect(s.openRoot?.quote?.lines[0].text).toBe('edited')
    s = applyEvent(s, { t: 'QuoteAwardChanged', d: { channel_id: 'Q1', message_id: 'M1', line_id: 'L1', user_id: 'U1', given: true, count: 1, awarders: ['U1'] } }, 0)
    expect(s.openRoot?.quote?.lines[0]).toMatchObject({ awards: 1, awarded: true })
    s = applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'Q1', message_id: 'M1', emoji: '👍', user_id: 'U2', count: 1 } }, 0)
    expect(s.openRoot?.reactions).toMatchObject([{ emoji: '👍', count: 1, me: false }])
    s = created(fetched(s), reply('R2', 'M1'))
    expect(s.openRoot?.quote).toMatchObject({ reply_count: 2, last_reply_id: 'R2' })
    s = applyEvent(s, delRoot(), 0)
    expect(s.openRoot?.deleted).toBe(true)
    expect(closeThread(s, 'M1', 'Q1').openRoot).toBeNull()
  })

  // --- U4 round 1 ---
  it('r1 I1: a live reply to the open quote is kept while its first page is still loading', async () => {
    const { holdThread } = await import('./state')
    let s = holdThread(withQuote(), qmsg('M1'))
    s = created(s, reply('R2', 'M1')) // lands between the request and the response
    s = addReplies(s, 'M1', [reply('R1', 'M1')], true) // the page, read before R2 existed
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1', 'R2'])
  })

  it("r1 m2: closing a thread another panel replaced keeps its gone replies while it's loaded", async () => {
    const { holdThread, closeThread } = await import('./state')
    let s = addReplies(created(withQuote({ reply_count: 1, last_reply_id: 'R1' }), qmsg('M2')), 'M1', [], true)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'Q1', message_id: 'R1', author_id: 'U2', mentions: [], thread_root_id: 'M1' } }, 0)
    s = holdThread(s, qmsg('M2')) // the panel moved on to M2 before M1's close ran
    s = closeThread(s, 'M1', 'Q1')
    expect(s.goneReplies['R1']).toBeDefined()
    expect(s.openRoot?.id).toBe('M2')
  })

  it('r1 m3: a ThreadSeen past the kept mentions of a thread not open here drops them', () => {
    let s = created(qready(), reply('R1', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = created(s, reply('R2', 'M1', { author_id: 'U2', mentions: ['U1'] }))
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R1', mentions_cleared: 1, mentions: null } }, 0)
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R2'])
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 1, mentions: null } }, 0)
    expect(s.threads['M1']).toBeUndefined()
    // a fetched (open) thread keeps everything
    s = addReplies(withQuote(), 'M1', [reply('R1', 'M1')], true)
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'Q1', root_id: 'M1', last_seen_id: 'R1', mentions_cleared: 0, mentions: null } }, 0)
    expect(s.threads['M1'].map((m) => m.id)).toEqual(['R1'])
  })
})

describe('detached windows (jump to a message)', () => {
  const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => `M${String(from + i).padStart(4, '0')}`)
  // The server's pages are newest first.
  const newestFirst = (list: string[]) => list.map((id) => msg(id)).reverse()
  const withLatest = async () => {
    const { addHistory } = await import('./state')
    return markHistory(addHistory(applyReady(emptyState(), ready()), 'C1', newestFirst(ids(900, 50))), 'C1', false)
  }

  it('a loaded window is detached from the present', async () => {
    const { loadWindow } = await import('./state')
    const s = await withLatest()
    // a full window: 25 older, the target, 24 newer
    const w = loadWindow(s, 'C1', newestFirst(ids(100, 50)), 'M0125')
    expect(w.messages['C1'].map((m) => m.id)).toEqual(ids(100, 50)) // replaced, oldest..newest
    expect(w.history['C1']).toEqual({ loaded: true, start: false, end: false })
    // near the channel start (only 3 older) and near the latest (only 2 newer)
    expect(loadWindow(s, 'C1', newestFirst(ids(0, 28)), 'M0003').history['C1']).toEqual({ loaded: true, start: true, end: false })
    expect(loadWindow(s, 'C1', newestFirst(ids(975, 28)), 'M1000').history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('loading the latest page attaches the list again', async () => {
    const { loadWindow, loadLatest } = await import('./state')
    const w = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    const s = loadLatest(w, 'C1', newestFirst(ids(900, 50)))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(900, 50))
    expect(loadLatest(w, 'C1', newestFirst(ids(0, 7))).history['C1']).toEqual({ loaded: true, start: true, end: true })
  })

  it('a live message missed while paging forward is fetched before the present is reached', async () => {
    const { loadWindow, appendNewer, loadLatest } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    // M2000 arrives live after the server answered the last `after` request, before it's applied
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M2000'), nonce: null } }, 0)
    s = appendNewer(s, 'C1', 'M0149', newestFirst(ids(150, 10))) // short, but without M2000
    expect(s.history['C1'].end).toBe(false) // one more page to fetch
    s = appendNewer(s, 'C1', 'M0159', [msg('M2000')])
    expect(s.messages['C1'].at(-1)!.id).toBe('M2000')
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
    // the same for a latest page fetched before the live message
    let p = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    p = applyEvent(p, { t: 'MessageCreated', d: { message: msg('M2000'), nonce: null } }, 0)
    p = loadLatest(p, 'C1', newestFirst(ids(900, 50)))
    expect(p.history['C1'].end).toBe(false)
  })

  it('a missed live message that is deleted again no longer holds the list back', async () => {
    const { loadWindow, loadLatest, appendNewer } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    // e.g. a winner card hard-deleted when the vote is reopened: no page will ever bring it
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M2000'), nonce: null } }, 0)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M2000', author_id: 'U2', mentions: [], thread_root_id: null } }, 0)
    expect(s.history['C1'].missed).toBeUndefined()
    expect(appendNewer(s, 'C1', 'M0149', newestFirst(ids(150, 10))).history['C1'].end).toBe(true)
    expect(loadLatest(s, 'C1', newestFirst(ids(900, 50))).history['C1'].end).toBe(true)
  })

  it('with two missed messages, deleting the newer still waits for the older', async () => {
    const { loadWindow, appendNewer } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M2000'), nonce: null } }, 0)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M2001'), nonce: null } }, 0)
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M2001', author_id: 'U2', mentions: [], thread_root_id: null } }, 0)
    s = appendNewer(s, 'C1', 'M0149', newestFirst(ids(150, 10))) // short, without M2000
    expect(s.history['C1'].end).toBe(false)
    s = appendNewer(s, 'C1', 'M0159', [msg('M2000')])
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('more missed messages than are kept cost one more page', async () => {
    const { loadWindow, appendNewer, MISSED_CAP } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    const live = ids(2000, MISSED_CAP + 1)
    for (const id of live) s = applyEvent(s, { t: 'MessageCreated', d: { message: msg(id), nonce: null } }, 0)
    expect(s.history['C1'].missed).toHaveLength(MISSED_CAP)
    // every kept one deleted: the dropped oldest may still be out there
    for (const id of live.slice(1)) s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: id, author_id: 'U2', mentions: [], thread_root_id: null } }, 0)
    s = appendNewer(s, 'C1', 'M0149', [])
    expect(s.history['C1'].end).toBe(false) // one more page, to be sure
    s = appendNewer(s, 'C1', 'M0149', [msg('M2000')])
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it("a detached window takes the server's unread count", async () => {
    const { loadWindow } = await import('./state')
    const w = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    const s = applyEvent(w, { t: 'ReadStateUpdated', d: { user_id: 'U1', channel_id: 'C1', last_read_message_id: 'M0950', mentions: 0, unread: 7 } }, 0)
    expect(s.reads['C1']).toMatchObject({ last_read_message_id: 'M0950', unread: 7 })
  })

  it('appending newer pages reaches the present without duplicates', async () => {
    const { loadWindow, appendNewer } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    // a stale page (the list moved on) is dropped
    expect(appendNewer(s, 'C1', 'M0100', newestFirst(ids(101, 50)))).toBe(s)
    s = appendNewer(s, 'C1', 'M0149', newestFirst(ids(149, 50))) // overlaps by one
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(100, 99))
    expect(s.history['C1'].end).toBe(false)
    s = appendNewer(s, 'C1', 'M0198', newestFirst(ids(199, 10))) // short: the latest is reached
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(100, 109))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('a live message in a detached window waits for the present', async () => {
    const { loadWindow } = await import('./state')
    const w = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    const live = { ...msg('M2000'), mentions: ['U1'] }
    const s = applyEvent(w, { t: 'MessageCreated', d: { message: live, nonce: null } }, 0)
    expect(s.messages['C1']).toBe(w.messages['C1']) // no gap in the list
    expect(s.reads['C1']).toMatchObject({ unread: 1, mentions: 1 })
    // an edit of a message outside the window doesn't splice it in either
    const edited = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...live, content: 'edited' } } }, 0)
    expect(edited.messages['C1']).toBe(w.messages['C1'])
    // an edit inside the window still applies
    const inside = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...msg('M0110'), content: 'edited' } } }, 0)
    expect(inside.messages['C1'].find((m) => m.id === 'M0110')?.content).toBe('edited')
  })

  it('a detached list is never trimmed', async () => {
    const { loadWindow, appendNewer, trimHistory } = await import('./state')
    let s = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    for (let p = 0; p < 3; p++) {
      const last = s.messages['C1'].at(-1)!.id
      s = appendNewer(s, 'C1', last, newestFirst(ids(Number(last.slice(1)) + 1, 50)))
    }
    expect(s.messages['C1']).toHaveLength(200)
    expect(trimHistory(s, 'C1')).toBe(s)
  })

  it('a detached window survives a reconnect', async () => {
    const { loadWindow } = await import('./state')
    const w = loadWindow(await withLatest(), 'C1', newestFirst(ids(100, 50)), 'M0125')
    const s = applyReady(w, ready())
    expect(s.messages['C1']).toBe(w.messages['C1'])
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: false })
  })
})

describe('clips', () => {
  const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const cm = (id: string, game: string | null = null, over: Partial<Message> = {}): Message => ({
    ...msg(id, 'K1', ''),
    clip: { thumb_hash: '', duration_ms: 1000, width: 1, height: 1, size: 1, game_id: game, reply_count: 0, last_reply_id: null, replies_seen: null },
    ...over,
  })
  const base = () => applyReady(emptyState(), ready({
    channels: [ch('K1', 'clips')],
    members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }],
    read_states: [{ channel_id: 'K1', last_read_message_id: null, unread: 0, mentions: 0 }],
  }))
  const open = (s: AppState, filter: ClipFilter, items: Message[] = []) => loadFeedPage(openFeed(s, 'K1', filter), feedKey('K1', filter), items)
  const created = (s: AppState, m: Message) => applyEvent(s, { t: 'MessageCreated', d: { message: m, nonce: null } }, 0)
  const ids = (s: AppState, filter: ClipFilter) => s.clipFeeds[feedKey('K1', filter)].items.map((m) => m.id)

  it('a new clip lands in matching feeds only', () => {
    let s = open(open(open(base(), {}), { game: 'G1' }), { game: 'G2' })
    s = created(s, cm('M1', 'G1'))
    s = created(s, cm('M2', 'G1'))
    expect(ids(s, {})).toEqual(['M2', 'M1'])
    expect(ids(s, { game: 'G1' })).toEqual(['M2', 'M1'])
    expect(ids(s, { game: 'G2' })).toEqual([])
    s = created(s, cm('M2', 'G1'))
    expect(ids(s, {})).toEqual(['M2', 'M1'])
  })

  it('a clip counts as unread and stays out of the text history', () => {
    const s = created(base(), cm('M1'))
    expect(s.reads['K1'].unread).toBe(1)
    expect(s.messages['K1']).toBeUndefined()
  })

  it("editing a clip's game moves it between filtered feeds", () => {
    let s = open(open(base(), { game: 'G1' }), { game: 'G2' })
    s = created(s, cm('M1', 'G1'))
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: cm('M1', 'G2', { content: 'new' }) } }, 0)
    expect(ids(s, { game: 'G1' })).toEqual([])
    expect(ids(s, { game: 'G2' })).toEqual(['M1'])
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: cm('M1', 'G2', { content: 'newer' }) } }, 0)
    expect(s.clipFeeds[feedKey('K1', { game: 'G2' })].items[0].content).toBe('newer')
  })

  it('a deleted clip leaves every feed', () => {
    let s = open(open(base(), {}), { game: 'G1' })
    s = created(s, cm('M1', 'G1'))
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'K1', message_id: 'M1', thread_root_id: null, author_id: 'U2', mentions: [] } }, 0)
    expect(ids(s, {})).toEqual([])
    expect(ids(s, { game: 'G1' })).toEqual([])
    expect(s.reads['K1'].unread).toBe(0)
  })

  it('a feed page appends older clips and notes the start', () => {
    let s = open(base(), {}, [cm('M9'), cm('M8')])
    expect(s.clipFeeds[feedKey('K1', {})].start).toBe(true)
    const page = Array.from({ length: 30 }, (_, i) => cm(`M${String(50 - i)}`))
    s = loadFeedPage(s, feedKey('K1', {}), page)
    expect(s.clipFeeds[feedKey('K1', {})].start).toBe(false)
    expect(ids(s, {}).slice(0, 3)).toEqual(['M9', 'M8', 'M50'])
    expect(ids(s, {})).toHaveLength(32)
  })

  it('clip views default to wall and follow events', () => {
    let s = applyReady(emptyState(), ready({ clip_views: [{ channel_id: 'K1', view: 'list' }] }))
    expect(clipView(s, 'K1')).toBe('list')
    expect(clipView(s, 'K2')).toBe('wall')
    s = applyEvent(s, { t: 'ClipViewChanged', d: { user_id: 'U1', channel_id: 'K1', view: 'wall' } }, 0)
    expect(clipView(s, 'K1')).toBe('wall')
  })

  it('games arrive by event', () => {
    let s = applyReady(emptyState(), ready({ games: [{ id: 'G2', server_id: 'S1', name: 'Zed', created_by: null, created_at: '' }] }))
    const g = { id: 'G1', server_id: 'S1', name: 'Apex', created_by: null, created_at: '' }
    s = applyEvent(s, { t: 'GameAdded', d: { game: g } }, 0)
    s = applyEvent(s, { t: 'GameAdded', d: { game: g } }, 0)
    expect(s.games['S1'].map((x) => x.name)).toEqual(['Apex', 'Zed'])
  })

  it('a reply to a clip counts on the clip', () => {
    let s = open(base(), {}, [cm('M1')])
    s = created(s, { ...msg('R1', 'K1', 'ok'), thread_root_id: 'M1' })
    expect(s.clipFeeds[feedKey('K1', {})].items[0].clip).toMatchObject({ reply_count: 1, last_reply_id: 'R1' })
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'K1', message_id: 'R1', thread_root_id: 'M1', author_id: 'U2', mentions: [] } }, 0)
    expect(s.clipFeeds[feedKey('K1', {})].items[0].clip!.reply_count).toBe(0)
  })

  it('a job is stored until done', () => {
    const job = { id: 'J1', channel_id: 'K1', stage: 'uploading' as const, progress: 0.5, error: null, caption: '', game_id: null, kept_ms: 1, thumb_path: null, message_id: null }
    let s = setClipJob(emptyState(), job)
    expect(s.clipJobs['J1'].progress).toBe(0.5)
    s = setClipJob(s, { ...job, stage: 'done' })
    expect(s.clipJobs['J1']).toBeUndefined() // cancelled: gone
  })

  it('a posted job is kept until its card is let go (the clip shows in its place)', () => {
    const job = { id: 'J1', channel_id: 'K1', stage: 'posting' as const, progress: 1, error: null, caption: '', game_id: null, kept_ms: 1, thumb_path: null, message_id: null }
    let s = setClipJob(emptyState(), job)
    s = setClipJob(s, { ...job, stage: 'done', message_id: 'M9' })
    expect(s.clipJobs['J1']).toMatchObject({ stage: 'done', message_id: 'M9' })
    s = dropClipJob(s, 'J1')
    expect(s.clipJobs['J1']).toBeUndefined()
    expect(dropClipJob(s, 'J1')).toBe(s)
  })

  it('a clip delete takes it out of unread', () => {
    let s = created(base(), cm('M1'))
    s = created(s, cm('M2'))
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'K1', message_id: 'M1', thread_root_id: null, author_id: 'U2', mentions: [] } }, 0)
    expect(s.reads['K1'].unread).toBe(1)
  })

  it('an edit adds a clip to a feed it newly fits, once the feed reaches that far', () => {
    let s = open(base(), {}, [cm('M1', 'G1')])
    s = open(s, { game: 'G2' }, [])
    s = open(s, { game: 'G3' }, Array.from({ length: 30 }, (_, i) => cm(`M${String(90 - i)}`, 'G3')))
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: cm('M1', 'G2') } }, 0)
    expect(ids(s, { game: 'G2' })).toEqual(['M1'])
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: cm('M1', 'G3') } }, 0)
    expect(ids(s, { game: 'G3' })).not.toContain('M1') // older than the page reached
  })

  it('reactions reach a clip in the feeds and the open clip', () => {
    let s = open(base(), {}, [cm('M1')])
    s = holdThread(s, s.clipFeeds[feedKey('K1', {})].items[0])
    s = applyEvent(s, { t: 'ReactionAdded', d: { channel_id: 'K1', message_id: 'M1', emoji: '👍', user_id: 'U1', count: 1 } }, 0)
    expect(s.clipFeeds[feedKey('K1', {})].items[0].reactions).toMatchObject([{ emoji: '👍', count: 1, me: true }])
    expect(s.openRoot!.reactions).toMatchObject([{ emoji: '👍', count: 1, me: true }])
    s = applyEvent(s, { t: 'ReactionRemoved', d: { channel_id: 'K1', message_id: 'M1', emoji: '👍', user_id: 'U1', count: 0 } }, 0)
    expect(s.clipFeeds[feedKey('K1', {})].items[0].reactions).toEqual([])
  })

  it('an edit of the open clip keeps its seen point', () => {
    let s = open(base(), {}, [])
    const withSeen = { ...cm('M1'), clip: { ...cm('M1').clip!, replies_seen: 'R5' } }
    s = holdThread(s, withSeen)
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: cm('M1', null, { content: 'new' }) } }, 0)
    expect(s.openRoot!.content).toBe('new')
    expect(s.openRoot!.clip!.replies_seen).toBe('R5')
  })

  it('a clip deleted while its page was on the way does not come back', () => {
    let s = openFeed(base(), 'K1', {})
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'K1', message_id: 'M1', thread_root_id: null, author_id: 'U2', mentions: [] } }, 0)
    s = loadFeedPage(s, feedKey('K1', {}), [cm('M2'), cm('M1')])
    expect(ids(s, {})).toEqual(['M2'])
    expect(s.clipFeeds[feedKey('K1', {})].gone).toBeUndefined()
  })

  it('ThreadSeen on a clip moves its seen point', () => {
    let s = open(base(), {}, [cm('M1')])
    s = applyEvent(s, { t: 'ThreadSeen', d: { user_id: 'U1', channel_id: 'K1', root_id: 'M1', last_seen_id: 'R2', mentions_cleared: 0, mentions: null } }, 0)
    expect(s.clipFeeds[feedKey('K1', {})].items[0].clip!.replies_seen).toBe('R2')
  })
})

describe('profiles', () => {
  const card = { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null }
  const stats = { voice_seconds: 90, member_since: '2026-01-01T00:00:00Z', top_reaction: null, times_renamed: 2 }
  const profileOf = (user: typeof me) => ({ user, card, stats, badges: [], name_archive: [], showcase: [], showcase_chosen: false })
  const sam = { ...me, id: 'U2', username: 'sam', display_name: 'sam' }

  it('ProfileUpdated updates people, members, me and a cached profile (its stats unchanged)', () => {
    let s = applyReady(emptyState(), ready({
      people: [{ user: sam, online: true, last_seen_at: null, status: 'online' }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: 'S' }] }, { server_id: 'S2', members: [{ user: sam, nickname: null }] }],
    }))
    s = setProfile(s, profileOf(sam))
    s = setProfile(s, profileOf(me))
    const newSam = { ...sam, avatar_hash: 'h1' }
    const newCard = { ...card, pronouns: 'they/them' }
    s = applyEvent(s, { t: 'ProfileUpdated', d: { user: newSam, card: newCard } }, 0)
    expect(s.people.U2.user).toEqual(newSam)
    expect(s.people.U2.online).toBe(true)
    expect(s.members.S1[1]).toEqual({ user: newSam, nickname: 'S' })
    expect(s.members.S2[0].user).toEqual(newSam)
    expect(s.profiles.U2.user).toEqual(newSam)
    expect(s.profiles.U2.card).toEqual(newCard)
    expect(s.profiles.U2.stats).toEqual(stats)
    const newMe = { ...me, avatar_hash: 'h2' }
    s = applyEvent(s, { t: 'ProfileUpdated', d: { user: newMe, card } }, 0)
    expect(s.me).toEqual(newMe)
    expect(s.members.S1[0].user).toEqual(newMe)
    expect(s.profiles.U1.user).toEqual(newMe)
  })

  it('ProfileUpdated for an unknown person adds nobody', () => {
    const s0 = applyReady(emptyState(), ready())
    const s = applyEvent(s0, { t: 'ProfileUpdated', d: { user: { ...sam, id: 'U9' }, card } }, 0)
    expect(s.people).toBe(s0.people)
    expect(s.members).toBe(s0.members)
    expect(s.profiles).toEqual({})
  })

  it('ProfileUpdated keeps member lists that do not hold the user', () => {
    const s0 = applyReady(emptyState(), ready({
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }, { server_id: 'S2', members: [{ user: me, nickname: null }] }],
    }))
    const s = applyEvent(s0, { t: 'ProfileUpdated', d: { user: { ...sam, avatar_hash: 'h' }, card } }, 0)
    expect(s.members).not.toBe(s0.members)
    expect(s.members.S2).toBe(s0.members.S2)
    expect(s.members.S1[0]).toBe(s0.members.S1[0])
  })

  it('setProfile caches', () => {
    const p = profileOf(sam)
    expect(setProfile(emptyState(), p).profiles.U2).toBe(p)
  })

  it("setProfile drops retired badges an older server still sends, and their showcase slots", () => {
    const badge = (key: string) => ({ key, earned_at: '2026-11-01T00:00:00.000Z', tier: 1, rarity: 'rare' as const, first_earner: false, first_tiers: [], count: 0, hidden: false, seen: true })
    const held = { ...profileOf(sam), badges: [badge('night_owl'), badge('squad_win'), badge('podium_prophet')], showcase: ['squad_win', 'night_owl'], showcase_chosen: true }
    const p = setProfile(emptyState(), held).profiles.U2
    expect(p.badges.map((b) => b.key)).toEqual(['night_owl'])
    expect(p.showcase).toEqual(['night_owl'])
    expect(p.showcase_chosen).toBe(true)
    // only retired badges chosen: no choice left
    const only = setProfile(emptyState(), { ...held, showcase: ['podium_prophet'] }).profiles.U2
    expect(only.showcase).toEqual([])
    expect(only.showcase_chosen).toBe(false)
  })

  it('a (re)connect clears cached profiles', () => {
    let s = setProfile(applyReady(emptyState(), ready()), profileOf(sam))
    s = applyReady(s, ready())
    expect(s.profiles).toEqual({})
  })

  it('loads sounds from Ready and follows the sound events', () => {
    const snd = (id: string, name: string) => ({ id, server_id: 'S1', name, emoji: null, emoji_id: null, media_hash: 'h' + id, volume: 100, duration_ms: 1000, added_by: 'U1', created_at: '2026-10-01T00:00:00.000Z', plays: 0 })
    let s = applyReady(emptyState(), ready({ sounds: [snd('A', 'airhorn'), snd('B', 'bruh')], sound_favourites: ['A', 'B'], frequent_sounds: ['B', 'A'] }))
    expect(Object.keys(s.sounds)).toEqual(['A', 'B'])
    expect(s.soundFavourites).toEqual(['A', 'B'])
    expect(s.frequentSounds).toEqual(['B', 'A'])
    s = applyEvent(s, { t: 'SoundCreated', d: { sound: snd('C', 'clap') } }, 0)
    expect(s.sounds['C'].name).toBe('clap')
    s = applyEvent(s, { t: 'SoundUpdated', d: { sound: { ...snd('C', 'clap'), name: 'clapper' } } }, 0)
    expect(s.sounds['C'].name).toBe('clapper')
    s = applyEvent(s, { t: 'SoundDeleted', d: { server_id: 'S1', sound_id: 'A' } }, 0)
    expect(s.sounds['A']).toBeUndefined()
    expect(s.soundFavourites).toEqual(['B'])
    expect(s.frequentSounds).toEqual(['B'])
    s = applyEvent(s, { t: 'SoundFavourites', d: { user_id: 'U1', favourites: ['C'] } }, 0)
    expect(s.soundFavourites).toEqual(['C'])
    s = applyEvent(s, { t: 'FrequentSounds', d: { user_id: 'U1', frequent: ['C', 'B'] } }, 0)
    expect(s.frequentSounds).toEqual(['C', 'B'])
  })
})

// Categories (#54): the server's layout lives in `layouts`; LayoutChanged moves channels, never a rename.
describe('layouts', () => {
  const cat = (id: string, position: number, name = id): Category => ({ id, server_id: 'S1', name, position })
  const placed = (c: Channel, category_id: string | undefined, position: number): Channel => {
    const { category_id: _x, ...rest } = c
    return category_id ? { ...rest, category_id, position } : { ...rest, position }
  }
  const layout = (revision: number, categories: Category[], channels: ServerLayout['channels']): ServerLayout => ({ server_id: 'S1', revision, categories, channels })
  const withLayout = () =>
    applyReady(emptyState(), ready({
      channels: [placed(ch('C1'), 'K1', 0), placed(ch('V1', 'voice'), 'K2', 0)],
      layouts: [layout(3, [cat('K1', 0), cat('K2', 1)], [])],
    }))

  it('a Ready without layouts is a legacy layout', () => {
    const s = applyReady(emptyState(), ready())
    expect(s.layouts).toEqual({})
    expect(withLayout().layouts).toEqual({ S1: { revision: 3, categories: [cat('K1', 0), cat('K2', 1)] } })
  })

  it('LayoutChanged moves channels and categories', () => {
    const s0 = withLayout()
    const s = applyEvent(s0, { t: 'LayoutChanged', d: { layout: layout(4, [cat('K2', 0), cat('K1', 1)], [
      { channel_id: 'C1', category_id: 'K1', position: 0 },
      { channel_id: 'V1', category_id: null, position: 0 },
    ]) } }, 0)
    expect(s.layouts['S1']).toEqual({ revision: 4, categories: [cat('K2', 0), cat('K1', 1)] })
    expect('category_id' in s.channels['V1']).toBe(false)
    expect(s.channels['V1'].position).toBe(0)
    // An unchanged channel stays the same object.
    expect(s.channels['C1']).toBe(s0.channels['C1'])
  })

  it('an older LayoutChanged is ignored', () => {
    const s0 = withLayout()
    const s = applyEvent(s0, { t: 'LayoutChanged', d: { layout: layout(2, [], [{ channel_id: 'C1', category_id: null, position: 5 }]) } }, 0)
    expect(s).toBe(s0)
  })

  it('a layout for a server held without one starts it; unknown channels are skipped', () => {
    const s0 = applyReady(emptyState(), ready())
    const s = applyLayout(s0, layout(1, [cat('K1', 0)], [{ channel_id: 'C1', category_id: 'K1', position: 2 }, { channel_id: 'GONE', category_id: null, position: 0 }]))
    expect(s.layouts['S1'].revision).toBe(1)
    expect(s.channels['C1']).toMatchObject({ category_id: 'K1', position: 2 })
    expect(s.channels['GONE']).toBeUndefined()
  })

  it('ChannelUpdated keeps the placement the layout gave', () => {
    let s = withLayout()
    s = applyEvent(s, { t: 'LayoutChanged', d: { layout: layout(4, [cat('K1', 0), cat('K2', 1)], [
      { channel_id: 'C1', category_id: 'K2', position: 1 },
      { channel_id: 'V1', category_id: 'K2', position: 0 },
    ]) } }, 0)
    // A rename sent before the move lands after it: the name changes, the place doesn't.
    s = applyEvent(s, { t: 'ChannelUpdated', d: { channel: { ...placed(ch('C1'), 'K1', 0), name: 'renamed' } } }, 0)
    expect(s.channels['C1']).toMatchObject({ name: 'renamed', category_id: 'K2', position: 1 })
    s = applyEvent(s, { t: 'LayoutChanged', d: { layout: layout(5, [cat('K1', 0), cat('K2', 1)], [
      { channel_id: 'C1', category_id: null, position: 0 },
      { channel_id: 'V1', category_id: 'K2', position: 0 },
    ]) } }, 0)
    s = applyEvent(s, { t: 'ChannelUpdated', d: { channel: { ...placed(ch('C1'), 'K1', 3), name: 'again' } } }, 0)
    expect(s.channels['C1'].name).toBe('again')
    expect('category_id' in s.channels['C1']).toBe(false)
    expect(s.channels['C1'].position).toBe(0)
  })
})

describe('pins (#178)', () => {
  const pin = (by = 'U2', expires_at: string | null = null) => ({ pinned_by: by, pinned_at: '2026-11-09T10:00:00.000Z', expires_at })
  const loaded = () => {
    let s = applyReady(emptyState(), ready())
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } }, 0)
    return applyEvent(s, { t: 'MessageCreated', d: { message: msg('M2'), nonce: null } }, 0)
  }
  const pinned = (id: string, p = pin()): Event => ({ t: 'MessagePinned', d: { channel_id: 'C1', pinned: { message: { ...msg(id), pin: p }, pin: p } } })

  it('a pin marks the loaded message and joins a fetched list, newest first', () => {
    let s = setPins(loaded(), 'C1', [{ message: { ...msg('M1'), pin: pin() }, pin: pin() }])
    s = applyEvent(s, pinned('M2', pin('U1')), 0)
    expect(s.messages['C1'].find((m) => m.id === 'M2')?.pin).toEqual(pin('U1'))
    expect(s.pins['C1'].map((p) => p.message.id)).toEqual(['M2', 'M1'])
    // a repeat doesn't list it twice
    s = applyEvent(s, pinned('M2', pin('U1')), 0)
    expect(s.pins['C1'].map((p) => p.message.id)).toEqual(['M2', 'M1'])
  })

  it('a chat whose list was never fetched keeps none (the popover fetches it)', () => {
    const s = applyEvent(loaded(), pinned('M1'), 0)
    expect(s.pins['C1']).toBeUndefined()
    expect(s.messages['C1'][0].pin).toEqual(pin())
  })

  it('an unpin clears the marker and the list entry', () => {
    let s = setPins(applyEvent(loaded(), pinned('M1'), 0), 'C1', [{ message: msg('M1'), pin: pin() }])
    s = applyEvent(s, { t: 'MessageUnpinned', d: { channel_id: 'C1', message_id: 'M1' } }, 0)
    expect(s.messages['C1'][0].pin ?? null).toBeNull()
    expect(s.pins['C1']).toEqual([])
  })

  it('an edit updates the listed copy and keeps its pin; a delete drops it', () => {
    let s = setPins(loaded(), 'C1', [{ message: { ...msg('M1'), pin: pin() }, pin: pin() }])
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...msg('M1', 'C1', 'new plan'), pin: pin() } } }, 0)
    expect(s.pins['C1'][0].message.content).toBe('new plan')
    expect(s.pins['C1'][0].pin).toEqual(pin())
    s = applyEvent(s, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M1', author_id: 'U2', mentions: [], thread_root_id: null } }, 0)
    expect(s.pins['C1']).toEqual([])
  })

  it('only pin events set a loaded message\'s pin: an edit carrying an older pin doesn\'t undo one', () => {
    let s = applyEvent(loaded(), pinned('M1'), 0)
    // the edit was read before the pin landed
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: msg('M1', 'C1', 'edited') } }, 0)
    expect(s.messages['C1'][0].content).toBe('edited')
    expect(s.messages['C1'][0].pin).toEqual(pin())
    s = applyEvent(s, { t: 'MessageUnpinned', d: { channel_id: 'C1', message_id: 'M1' } }, 0)
    s = applyEvent(s, { t: 'MessageUpdated', d: { message: { ...msg('M1', 'C1', 'again'), pin: pin() } } }, 0)
    expect(s.messages['C1'][0].pin ?? null).toBeNull()
  })

  it('a reconnect forgets fetched lists (anything may have changed meanwhile)', () => {
    const s = setPins(loaded(), 'C1', [{ message: msg('M1'), pin: pin() }])
    expect(applyReady(s, ready()).pins).toEqual({})
  })

  it("a chat's fetched pins set every loaded message's pin, older pages included (#258)", () => {
    // M1 was pinned while we were away; M2's pin was taken off
    let s = applyEvent(loaded(), pinned('M2'), 0)
    s = applyPinList(s, 'C1', [{ message: msg('M1'), pin: pin('U1', '2026-11-10T10:00:00.000Z') }])
    expect(s.messages['C1'].find((m) => m.id === 'M1')?.pin).toEqual(pin('U1', '2026-11-10T10:00:00.000Z'))
    expect(s.messages['C1'].find((m) => m.id === 'M2')?.pin ?? null).toBeNull()
  })

  it('leaves a message alone whose pin changed live while the list was loading', () => {
    let s = applyEvent(loaded(), pinned('M2'), 0)
    s = applyPinList(s, 'C1', [], new Set(['M2']))
    expect(s.messages['C1'].find((m) => m.id === 'M2')?.pin).toEqual(pin())
  })

  it('changes nothing for a chat with nothing loaded', () => {
    const s = loaded()
    expect(applyPinList(s, 'C9', [{ message: msg('M1'), pin: pin() }])).toBe(s)
  })

  // #257: a clips channel's clips live in its feeds, not its text history
  describe('in a clips channel', () => {
    const clip = (id: string, over: Partial<Message> = {}): Message => ({
      ...msg(id, 'K1', ''),
      clip: { thumb_hash: 'th', duration_ms: 1000, width: 1, height: 1, size: 1, game_id: null, reply_count: 0, last_reply_id: null, replies_seen: null },
      ...over,
    })
    const feeds = () => {
      let s = applyReady(emptyState(), ready({ channels: [ch('K1', 'clips')] }))
      for (const f of [{}, { author: 'U2' }] as ClipFilter[]) s = loadFeedPage(openFeed(s, 'K1', f), feedKey('K1', f), [clip('M2'), clip('M1')])
      return s
    }
    const pinOf = (s: AppState, id: string, f: ClipFilter = {}) => s.clipFeeds[feedKey('K1', f)].items.find((m) => m.id === id)?.pin ?? null
    const pinnedClip = (id: string, p = pin()): Event => ({ t: 'MessagePinned', d: { channel_id: 'K1', pinned: { message: { ...clip(id), pin: p }, pin: p } } })

    it('a pin and an unpin reach the clip in every feed that holds it, and its fetched list', () => {
      let s = setPins(feeds(), 'K1', [])
      s = applyEvent(s, pinnedClip('M1'), 0)
      expect(pinOf(s, 'M1')).toEqual(pin())
      expect(pinOf(s, 'M1', { author: 'U2' })).toEqual(pin())
      expect(pinOf(s, 'M2')).toBeNull()
      expect(s.pins['K1'].map((p) => p.message.id)).toEqual(['M1'])
      s = applyEvent(s, { t: 'MessageUnpinned', d: { channel_id: 'K1', message_id: 'M1' } }, 0)
      expect(pinOf(s, 'M1')).toBeNull()
      expect(pinOf(s, 'M1', { author: 'U2' })).toBeNull()
      expect(s.pins['K1']).toEqual([])
    })

    it("a clip's edit keeps the pin it holds (only pin events set it)", () => {
      let s = applyEvent(feeds(), pinnedClip('M1'), 0)
      s = applyEvent(s, { t: 'MessageUpdated', d: { message: clip('M1', { content: 'new caption' }) } }, 0)
      const held = s.clipFeeds[feedKey('K1', {})].items.find((m) => m.id === 'M1')!
      expect(held.content).toBe('new caption')
      expect(held.pin).toEqual(pin())
      s = applyEvent(s, { t: 'MessageUnpinned', d: { channel_id: 'K1', message_id: 'M1' } }, 0)
      s = applyEvent(s, { t: 'MessageUpdated', d: { message: clip('M1', { content: 'again', pin: pin() }) } }, 0)
      expect(pinOf(s, 'M1')).toBeNull()
    })

    it("a clips channel's fetched pins set its feeds' clips", () => {
      let s = applyEvent(feeds(), pinnedClip('M2'), 0)
      s = applyPinList(s, 'K1', [{ message: clip('M1'), pin: pin('U1') }])
      expect(pinOf(s, 'M1')).toEqual(pin('U1'))
      expect(pinOf(s, 'M2')).toBeNull()
      expect(pinOf(s, 'M1', { author: 'U2' })).toEqual(pin('U1'))
      // one whose pin changed live while the list loaded is left alone
      s = applyPinList(applyEvent(s, pinnedClip('M2'), 0), 'K1', [], new Set(['M2']))
      expect(pinOf(s, 'M2')).toEqual(pin())
    })
  })
})

describe('server delete (#184)', () => {
  const sound = { id: 'SND1', server_id: 'S1', name: 'boop', emoji: null, emoji_id: null, media_hash: 'h', volume: 100, duration_ms: 500, added_by: null, created_at: '2026-10-01T00:00:00.000Z', plays: 0 }
  const emoji = { id: 'E1', server_id: 'S1', name: 'wave', hash: 'h', still_hash: null, animated: false, added_by: null, created_at: '2026-10-01T00:00:00.000Z' }
  const deleted = () => {
    let s = applyReady(emptyState(), ready({
      servers: [{ id: 'S1', name: 'Main', icon_hash: null }, { id: 'S2', name: 'Other', icon_hash: null }],
      channels: [ch('C1'), ch('V1', 'voice'), ch('C9', 'text', 'S2')],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }, { server_id: 'S2', members: [{ user: me, nickname: null }] }],
      sounds: [sound] as Ready['sounds'],
      custom_emoji: [emoji] as Ready['custom_emoji'],
      mutes: [{ target_kind: 'server', target_id: 'S1', until: null }, { target_kind: 'channel', target_id: 'C1', until: null }, { target_kind: 'channel', target_id: 'C9', until: null }],
      layouts: [{ server_id: 'S1', revision: 3, categories: [], channels: [] }],
    }))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M1'), nonce: null } }, 0)
    return s
  }

  it('drops the server and everything of it, but keeps its emoji for old messages', () => {
    const s = applyEvent(deleted(), { t: 'ServerDeleted', d: { server_id: 'S1' } }, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S2'])
    expect(Object.keys(s.channels)).toEqual(['C9'])
    expect(s.messages['C1']).toBeUndefined()
    expect(s.voice['V1']).toBeUndefined()
    expect(s.members['S1']).toBeUndefined()
    expect(s.layouts['S1']).toBeUndefined()
    expect(s.sounds['SND1']).toBeUndefined()
    expect(s.customEmoji['E1']).toBeDefined()
    expect(s.mutes).toEqual([{ target_kind: 'channel', target_id: 'C9', until: null }])
  })

  it('an unknown server changes nothing that matters', () => {
    const before = deleted()
    const s = applyEvent(before, { t: 'ServerDeleted', d: { server_id: 'S7' } }, 0)
    expect(s.servers).toEqual(before.servers)
    expect(s.channels).toBe(before.channels)
  })

  it('a restore brings it back from its snapshot', () => {
    let s = applyEvent(deleted(), { t: 'ServerDeleted', d: { server_id: 'S1' } }, 0)
    s = applyEvent(s, {
      t: 'ServerRestored',
      d: {
        snapshot: {
          server: { id: 'S1', name: 'Main', icon_hash: null, owner_id: 'U1' },
          channels: [ch('C1'), ch('V1', 'voice')],
          members: [{ user: me, nickname: null }],
          layout: { server_id: 'S1', revision: 4, categories: [], channels: [] },
          custom_emoji: [emoji],
          sounds: [sound],
          games: [],
          speaker_links: [],
          qoty: [],
          server_voice: [],
        },
      },
    } as Event, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S1', 'S2'])
    expect(Object.keys(s.channels).sort()).toEqual(['C1', 'C9', 'V1'])
    expect(s.members['S1']).toHaveLength(1)
    expect(s.layouts['S1'].revision).toBe(4)
    expect(s.sounds['SND1']).toBeDefined()
  })
})

describe('coming back after a reconnect (#329)', () => {
  const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => `M${String(from + i).padStart(4, '0')}`)
  const newestFirst = (list: string[]) => list.map((id) => msg(id)).reverse()
  const readAt = (last: string | null, unread: number) => ({ read_states: [{ channel_id: 'C1', last_read_message_id: last, unread, mentions: 0 }] })
  /** M0101..M0200 loaded, then a reconnect with `read`. */
  const back = (read: Partial<Ready>, start = false) => {
    const s = markHistory(addHistory(applyReady(emptyState(), ready()), 'C1', newestFirst(ids(101, 100))), 'C1', start)
    return applyReady(s, ready(read))
  }

  it("a Ready keeps a loaded chat's marker, not loaded, with its start and the newest it holds", () => {
    expect(back({}, true).history['C1']).toEqual({ loaded: false, start: true, end: true, resume: 'M0200' })
    // a second Ready before it reloaded: a live message since the first may be beyond a hole, so it isn't the point
    let s = applyEvent(back({}), { t: 'MessageCreated', d: { message: msg('M0400'), nonce: null } }, 0)
    s = applyReady(s, ready())
    expect(s.history['C1'].resume).toBe('M0200')
  })

  it('goes on from the newest held only with unread from within or just after it', () => {
    expect(resumePoint(back(readAt('M0200', 120)), 'C1')).toBe('M0200')
    expect(resumePoint(back(readAt('M0150', 170)), 'C1')).toBe('M0200')
    expect(resumePoint(back(readAt(null, 300)), 'C1')).toBe('M0200')
    expect(resumePoint(back(readAt('M0320', 0)), 'C1')).toBeNull() // caught up
    expect(resumePoint(back(readAt('M0300', 20)), 'C1')).toBeNull() // read further elsewhere
    expect(resumePoint(back({}), 'C1')).toBeNull() // no read state
    // a live message after the reconnect isn't where it goes on from (the hole would be behind it)
    expect(resumePoint(applyEvent(back(readAt('M0200', 120)), { t: 'MessageCreated', d: { message: msg('M0321'), nonce: null } }, 0), 'C1')).toBe('M0200')
    // a chat holding only live messages, never loaded: its latest page
    let s = applyReady(emptyState(), ready(readAt('M0001', 1)))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0002'), nonce: null } }, 0)
    expect(resumePoint(s, 'C1')).toBeNull()
  })

  it('a live message since the reconnect inside the latest page leaves no hole behind it', () => {
    // caught up elsewhere; M0320 came live before the chat was shown, and is the latest page's newest
    const s = applyEvent(back(readAt('M0319', 0)), { t: 'MessageCreated', d: { message: msg('M0320'), nonce: null } }, 0)
    const after = mergeLatest(s, 'C1', newestFirst(ids(271, 50)))
    expect(after.messages['C1'].map((m) => m.id)).toEqual(ids(271, 50))
  })

  it('a stray live message older than a full latest page is cut off from it, not kept before a hole', () => {
    let s = applyReady(emptyState(), ready())
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0100'), nonce: null } }, 0) // never opened
    s = mergeLatest(s, 'C1', newestFirst(ids(271, 50)))
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(271, 50))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: true })
  })

  it('a full page on becomes a window paged forward; a live message beyond it waits, noted', () => {
    let s = back(readAt('M0200', 120))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0321'), nonce: null } }, 0) // during the request
    s = resumeAfter(s, 'C1', newestFirst(ids(201, 50)))
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(101, 150))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: false, openAt: 'M0201', missed: ['M0321'] })
  })

  it('your own message beyond a full page asks for the latest; landing clears the ask', () => {
    let s = back(readAt('M0200', 120))
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0321', 'C1', 'hi', 'U1'), nonce: null } }, 0)
    s = resumeAfter(s, 'C1', newestFirst(ids(201, 50)))
    expect(s.history['C1']).toEqual({ loaded: true, start: false, end: false, toLatest: true, missed: ['M0321'] })
    const once = landed(s, 'C1')
    expect(once.history['C1']).toEqual({ loaded: true, start: false, end: false, missed: ['M0321'] })
    expect(landed(once, 'C1')).toBe(once) // nothing left to clear
  })

  it('a short page on reaches the latest, live messages kept, the start kept', () => {
    let s = back(readAt('M0200', 10), true)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0211'), nonce: null } }, 0)
    s = resumeAfter(s, 'C1', newestFirst(ids(201, 10)))
    expect(s.messages['C1'].map((m) => m.id)).toEqual(ids(101, 111))
    expect(s.history['C1']).toEqual({ loaded: true, start: true, end: true })
  })

  it("a full latest page that doesn't meet the list takes its place; one that meets it joins it", () => {
    let s = back(readAt('M0320', 0), true)
    s = applyEvent(s, { t: 'MessageCreated', d: { message: msg('M0321'), nonce: null } }, 0)
    const far = mergeLatest(s, 'C1', newestFirst(ids(271, 50)))
    expect(far.messages['C1'].map((m) => m.id)).toEqual(ids(271, 51)) // the live one newer than the page stays
    expect(far.history['C1']).toEqual({ loaded: true, start: false, end: true })
    const near = mergeLatest(back(readAt('M0230', 0), true), 'C1', newestFirst(ids(181, 50)))
    expect(near.messages['C1'].map((m) => m.id)).toEqual(ids(101, 130))
    expect(near.history['C1']).toEqual({ loaded: true, start: true, end: true })
  })
})

describe('private servers (#80)', () => {
  const sam = { ...me, id: 'U2', username: 'sam', display_name: 'sam' }
  const other = { id: 'S2', name: 'Theirs', icon_hash: null, owner_id: 'U2' }

  it('Ready keeps only the servers you\'re in, with what\'s in them (an older server still lists them all)', () => {
    const s = applyReady(emptyState(), ready({
      servers: [{ id: 'S1', name: 'Main', icon_hash: null }, other],
      channels: [ch('C1'), ch('V1', 'voice'), { ...ch('C9'), server_id: 'S2' }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }, { server_id: 'S2', members: [{ user: sam, nickname: null }] }],
    }))
    expect(s.servers.map((x) => x.id)).toEqual(['S1'])
    expect(Object.keys(s.channels)).toEqual(['C1', 'V1'])
    expect(s.members['S2']).toBeUndefined()
  })

  it('ServerJoined adds the server with its channels, members and who is in its calls', () => {
    let s = applyReady(emptyState(), ready())
    const snapshot = {
      server: other,
      channels: [{ ...ch('C9'), server_id: 'S2' }, { ...ch('V9', 'voice'), server_id: 'S2' }],
      members: [{ user: sam, nickname: null }, { user: me, nickname: null }],
      layout: { server_id: 'S2', revision: 3, categories: [], channels: [] },
      custom_emoji: [], sounds: [], games: [], speaker_links: [], qoty: [], server_voice: [],
    }
    const voice = [{ channel_id: 'V9', members: [{ user_id: 'U2', flags: { muted: false, deafened: false } }] }]
    // someone else's join isn't for this device
    expect(applyEvent(s, { t: 'ServerJoined', d: { user_id: 'U2', snapshot, voice, streams: [], stage_shares: [], watch_parties: [] } } as never, 0)).toBe(s)
    s = applyEvent(s, { t: 'ServerJoined', d: { user_id: me.id, snapshot, voice, streams: [], stage_shares: [], watch_parties: [] } } as never, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S1', 'S2'])
    expect(s.channels['C9'].server_id).toBe('S2')
    expect(s.members['S2'].map((m) => m.user.id)).toEqual(['U2', 'U1'])
    expect(s.layouts['S2'].revision).toBe(3)
    expect(s.voice['V9'][0].user_id).toBe('U2')
  })

  it('leaving or being removed drops the server; someone else leaving only drops them', () => {
    let s = applyReady(emptyState(), ready({ members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }] }))
    s = applyEvent(s, { t: 'MemberLeft', d: { server_id: 'S1', user_id: 'U2' } }, 0)
    expect(s.servers).toHaveLength(1)
    expect(s.members['S1'].map((m) => m.user.id)).toEqual(['U1'])
    s = applyEvent(s, { t: 'MemberLeft', d: { server_id: 'S1', user_id: me.id, removed_by: 'U2' } }, 0)
    expect(s.servers).toEqual([])
    expect(s.channels['C1']).toBeUndefined()
    expect(s.members['S1']).toBeUndefined()
  })

  it('a server someone else made isn\'t yours to see (an older server tells everyone)', () => {
    let s = applyReady(emptyState(), ready())
    s = applyEvent(s, { t: 'ServerCreated', d: { server: other } }, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S1'])
    s = applyEvent(s, { t: 'ServerCreated', d: { server: { ...other, id: 'S3', owner_id: me.id } } }, 0)
    expect(s.servers.map((x) => x.id)).toEqual(['S1', 'S3'])
  })
})

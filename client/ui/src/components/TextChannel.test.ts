// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'

// The core: list_messages for the scroll-up page waits until the test releases it.
let releaseOlder: (page: Message[]) => void = () => {}
const invoke = vi.fn(async (cmd: string, args?: { before?: string | null }): Promise<unknown> => {
  if (cmd === 'list_messages' && args?.before) return new Promise((done) => (releaseOlder = done))
  return undefined
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args) }))

import TextChannel from './TextChannel.svelte'
import { app, handleReady, resetState, ui } from '../lib/store.svelte'
import { testQoty, testReady } from '../lib/testReady'
import { addHistory, applyEvent, applyReady, emptyState, markHistory, trimHistory } from '../lib/state'
import { jumpTo } from '../lib/jump'

const msg = (n: number): Message => ({
  id: `M${String(n).padStart(4, '0')}`, channel_id: 'C1', author_id: 'U2', kind: 'normal', content: `m${n}`,
  reply_to_id: null, created_at: '2026-10-01T00:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [],
})
const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => msg(from + i))

// Back to the implementation above (the held scroll-up page) before every test: some swap in their own, and the
// next test, whichever it is, must not run on it.
beforeEach(() => invoke.mockReset())
// jsdom has no scrolling, and the list scrolls itself on mount: not only the tests that stub it need one
Element.prototype.scrollTo ??= () => {}

describe('TextChannel: leaving while an older page is loading', () => {
  it('drops the late page (no hole) and does not throw', async () => {
    const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
    const s = applyReady(emptyState(), {
      me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
      channels: [{ id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
      dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
    })
    app.state = markHistory(addHistory(s, 'C1', page(100, 200)), 'C1', false) // M0100..M0299
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    document.querySelector('.list')!.dispatchEvent(new Event('scroll')) // scrollTop 0: load older
    expect(invoke).toHaveBeenCalledWith('list_messages', { channelId: 'C1', before: 'M0100' })

    unmount(c) // switched channel: Shell trims on leave
    app.state = trimHistory(app.state, 'C1')
    const trimmed = app.state.messages['C1']
    releaseOlder(page(90, 10)) // a SHORT late page (M0090..M0099) lands after the trim
    await tick()
    await new Promise((r) => setTimeout(r, 0))

    expect(app.state.messages['C1']).toBe(trimmed)
    expect(app.state.messages['C1'][0].id).toBe('M0200')
    expect(app.state.history['C1'].start).toBe(false) // the trimmed list has not reached the channel start
  })
})

describe('TextChannel: an older page keeps the view still (#173)', () => {
  it('the message on screen stays where it was, whatever the scroll did meanwhile', async () => {
    const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
    const s = applyReady(emptyState(), {
      me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
      channels: [{ id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
      dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
    })
    Element.prototype.scrollTo = () => {}
    app.state = markHistory(addHistory(s, 'C1', page(100, 50)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    // jsdom has no layout: the first message sits 40px down, and 640px down once 10 older ones are drawn above it
    const first = () => document.querySelector<HTMLElement>('[data-message-id="M0100"]')!
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.dataset.messageId === 'M0100') {
        const y = document.querySelector('[data-message-id="M0090"]') ? 640 : 40
        return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON() {} } as DOMRect
      }
      return rect.call(this)
    }
    try {
      list.scrollTop = 0
      list.dispatchEvent(new Event('scroll'))
      expect(first()).not.toBeNull()
      releaseOlder(page(90, 10))
      await tick()
      await new Promise((r) => setTimeout(r, 0))
      flushSync()
      expect(list.scrollTop).toBe(600)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
      unmount(c)
      document.body.innerHTML = ''
    }
  })
})

describe('TextChannel: unsent messages', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = () => {} // jsdom has none
    localStorage.clear()
    resetState()
  })
  afterEach(() => (document.body.innerHTML = ''))
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const ready = {
    me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
    channels: [{ id: 'C1', server_id: 'S1', kind: 'text' as const, name: 'general', position: 0 }],
    members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
    dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
  }
  const unsent = (nonce: string, status: 'pending' | 'failed', content = 'hello **world**') =>
    ({ nonce, content, reply_to_id: null, thread_root_id: null, status, created_at: '2026-10-01T00:00:00.000Z' })
  const show = (pendingList: ReturnType<typeof unsent>[]) => {
    app.state = { ...applyReady(emptyState(), ready), pending: { C1: pendingList } }
    app.state = markHistory(addHistory(app.state, 'C1', []), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    return c
  }
  const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)

  it('unsent_message_looks_like_a_message_faded', () => {
    const c = show([unsent('t1', 'pending')])
    const u = document.querySelector('.unsent') as HTMLElement
    expect(u.querySelector('.meta strong')?.textContent).toBe('alex')
    expect(u.querySelector('.content strong')?.textContent).toBe('world')
    expect(u.style.opacity).toBe('0.6')
    expect(u.querySelector('.actions')).toBeNull()
    expect(document.querySelector('.status')?.textContent).toContain('Sending…')
    unmount(c)
  })

  it('failed_shows_retry_and_discard', () => {
    const c = show([unsent('t2', 'failed')])
    expect(document.querySelector('.status')?.textContent).toContain('Failed to send')
    expect(button('Retry')).toBeTruthy()
    expect(button('Discard')).toBeTruthy()
    unmount(c)
  })

  it('discard_removes_it_and_retry_resends_with_a_new_nonce', () => {
    const c = show([unsent('t3', 'failed', 'one'), unsent('t4', 'failed', 'two')])
    invoke.mockClear()
    const [, discard2] = [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Discard')
    discard2.click()
    flushSync()

    expect(app.state.pending['C1'].map((p) => p.nonce)).toEqual(['t3'])
    button('Retry')!.click()
    flushSync()
    const sent = invoke.mock.calls.find(([cmd]) => cmd === 'send_message')!
    expect(sent[1]).toMatchObject({ channelId: 'C1', content: 'one' })
    expect((sent[1] as { nonce: string }).nonce).not.toBe('t3')
    expect(app.state.pending['C1']).toHaveLength(1)
    expect(app.state.pending['C1'][0].status).toBe('pending')
    unmount(c)
  })

  it('retrying a failed message keeps the reply target you just picked (as replies do, M24)', () => {
    const c = show([unsent('t5', 'failed', 'again')])
    app.state = markHistory(addHistory(app.state, 'C1', [msg(7)]), 'C1', true)
    flushSync()
    invoke.mockClear()
    document.querySelector<HTMLButtonElement>('.msg:not(.unsent) button[aria-label="Reply"]')!.click()
    flushSync()
    button('Retry')!.click()
    flushSync()
    expect(invoke.mock.calls.find(([cmd]) => cmd === 'send_message')![1]).toMatchObject({ content: 'again', replyToId: null })
    expect(document.querySelector('.replying')).toBeTruthy() // still replying to M0007
    unmount(c)
  })

  it('survives_reload', () => {
    localStorage.setItem('pulse.unsent.U1', JSON.stringify({ C1: [unsent('r1', 'pending', 'left behind')], GONE: [unsent('r2', 'pending')] }))
    app.state = emptyState()
    invoke.mockClear()
    handleReady(ready)
    app.state = markHistory(addHistory(app.state, 'C1', []), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    expect(document.querySelector('.unsent')?.textContent).toContain('left behind')
    expect(document.querySelector('.status')?.textContent).toContain('Failed to send')
    expect(app.state.pending['GONE']).toBeUndefined()
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'send_message')).toBe(false)
    unmount(c)
  })
})

describe('TextChannel: a failed delete', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = () => {} // jsdom has none
    localStorage.clear()
    resetState()
  })
  afterEach(() => {
    invoke.mockReset()
    document.body.innerHTML = ''
  })
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }

  it('shows_on_the_message_not_as_the_channel_banner', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'delete_message') throw 'cannot delete'
      return undefined
    })
    app.state = applyReady(emptyState(), {
      me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
      channels: [{ id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
      dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
    })
    app.state = markHistory(addHistory(app.state, 'C1', [{ ...msg(1), author_id: 'U1' }]), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    // Shift+click: delete without the question
    document.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
    for (let i = 0; i < 5; i++) await tick()
    flushSync()
    expect(invoke).toHaveBeenCalledWith('delete_message', { messageId: 'M0001' })
    expect(document.querySelector('.chan > .error-text[role=alert]')).toBeNull()
    expect(document.querySelector('.msg [role=alert]')?.textContent).toBe('cannot delete')
    unmount(c)
  })
})

describe('TextChannel: the edit box', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = () => {} // jsdom has none
    resetState()
  })
  afterEach(() => (document.body.innerHTML = ''))

  it('closing it puts focus back in the message box', async () => {
    const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
    const s = applyReady(emptyState(), {
      me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
      channels: [{ id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }],
      members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
      dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
    })
    app.state = markHistory(addHistory(s, 'C1', [{ ...msg(1), author_id: 'U1' }]), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click()
    flushSync()
    await tick()
    const edit = document.querySelector<HTMLElement>('[aria-label="Edit message"]')!
    expect(document.activeElement).toBe(edit)
    edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(document.querySelector('[aria-label="Edit message"]')).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[aria-label="Message #general"]'))
    unmount(c)
  })
})

describe('TextChannel: quotes channel', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = () => {}
    localStorage.clear()
    resetState()
    invoke.mockReset()
    invoke.mockImplementation(async (cmd: string) => (cmd === 'list_replies' ? [] : undefined))
  })
  const mounted: ReturnType<typeof mount>[] = []
  afterEach(() => {
    while (mounted.length) unmount(mounted.pop()!)
    document.body.innerHTML = ''
  })
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const ready = (kind: 'quotes' | 'text') => ({
    me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
    channels: [{ id: 'C1', server_id: 'S1', kind, name: 'quotes', position: 0 }],
    members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
    dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
  })
  const quoteMsg: Message = {
    ...msg(1), author_id: 'U1', content: '“hi” — alex',
    quote: { lines: [{ id: 'L1', speaker_id: 'U1', speaker_name: null, text: 'hi', media: null, caption: null, awards: 0, awarders: [], awarded: false }], year: 2026, said_on: null, reply_count: 0, last_reply_id: null, replies_seen: null, wins: [] },
  }
  const system: Message = { ...msg(2), author_id: null, kind: 'system', content: 'Nobody voted this year.' }
  const show = (kind: 'quotes' | 'text', list: Message[]) => {
    app.state = markHistory(addHistory(applyReady(emptyState(), ready(kind)), 'C1', list), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    mounted.push(c)
    flushSync()
    return c
  }

  it('renders quotes as quote items, system lines as before, and has the quotes header', () => {
    show('quotes', [quoteMsg, system])
    expect(document.querySelectorAll('.quote').length).toBe(1)
    expect(document.querySelector('.line .text')?.textContent).toBe('“hi”')
    expect(document.body.textContent).toContain('Nobody voted this year.')
    expect(document.querySelector('button[aria-label="Leaderboard"]')).toBeTruthy()
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Start Quote of the Year')).toBe(true)
  })

  // #257: a quotes channel keeps pins too, and Jump on a pinned quote shows it in the list
  it('has the pins button; Jump on a pinned quote scrolls to it and flashes it', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    const pin = { pinned_by: 'U1', pinned_at: '2026-10-01T00:00:00.000Z', expires_at: null }
    invoke.mockImplementation(async (cmd: string) => (cmd === 'list_pins' ? [{ message: { ...quoteMsg, pin }, pin }] : cmd === 'list_replies' ? [] : undefined))
    show('quotes', [{ ...quoteMsg, pin }, system])
    const pinBtn = document.querySelector<HTMLButtonElement>('.head button[aria-label="Pinned quotes"]')!
    expect(pinBtn).not.toBeNull()
    pinBtn.click()
    flushSync()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    flushSync()
    const row = document.querySelector<HTMLElement>('.pins-pop .pin')!
    expect(row.querySelector('.said')?.textContent).toBe('“hi”')
    ;[...row.querySelectorAll('button')].find((b) => b.textContent === 'Jump')!.click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    flushSync()
    expect(document.querySelector('.pins-pop')).toBeNull()
    const target = document.querySelector(`[data-message-id="${quoteMsg.id}"]`)!
    expect(target.classList.contains('jump-flash')).toBe(true)
    expect(scrolled).toContain(target)
  })

  it('renders a Quote of the Year result as its card, and drops it when the card is removed', () => {
    const card: Message = {
      ...msg(2), author_id: null, kind: 'system', content: 'Quote of the Year 2026: “hi” — alex',
      qoty_card: { event_id: 'E1', year: 2026, message_id: quoteMsg.id, votes: 1, voters: ['U1'], reason: 'time', speakers: [] },
    }
    show('quotes', [quoteMsg, card])
    const c = document.querySelector('.qoty-card')!
    expect(c.textContent).toContain('hi')
    expect(c.textContent).toContain('Quote of the Year 2026')
    expect(c.textContent).toContain('ended by time')
    // a reopen hard-deletes the card
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: card.id, thread_root_id: null, author_id: null, mentions: [] } }, Date.now())
    flushSync()
    expect(document.querySelector('.qoty-card')).toBeNull()
    expect(document.body.textContent).not.toContain('Quote of the Year 2026')
  })

  it('a fetched winner gives way to the live quote once the channel loads it', async () => {
    const card: Message = {
      ...msg(2), author_id: null, kind: 'system', content: 'Quote of the Year 2026: “hi” — alex',
      qoty_card: { event_id: 'E1', year: 2026, message_id: quoteMsg.id, votes: 1, voters: ['U1'], reason: 'time', speakers: [] },
    }
    invoke.mockImplementation(async (cmd: string) => (cmd === 'list_messages_around' ? [quoteMsg] : undefined))
    show('quotes', [card])
    for (let i = 0; i < 3; i++) await tick()
    await new Promise((r) => setTimeout(r, 0))
    flushSync()
    expect(document.querySelector('.qoty-card .q p')?.textContent).toBe('“hi”')
    // the channel loads the quote, since edited: the card follows the live one, not its snapshot
    const live: Message = { ...quoteMsg, quote: { ...quoteMsg.quote!, lines: [{ ...quoteMsg.quote!.lines[0], text: 'hi there' }] } }
    app.state = { ...app.state, messages: { ...app.state.messages, C1: [live, card] } }
    flushSync()
    expect(document.querySelector('.qoty-card .q p')?.textContent).toBe('“hi there”')
  })

  it('a fetched winner switches to the deleted placeholder as soon as its quote is deleted', async () => {
    const card: Message = {
      ...msg(2), author_id: null, kind: 'system', content: 'Quote of the Year 2026: “hi” — alex',
      qoty_card: { event_id: 'E1', year: 2026, message_id: quoteMsg.id, votes: 1, voters: ['U1'], reason: 'time', speakers: [{ user_id: 'U1', name: null }] },
    }
    const settled = async () => {
      for (let i = 0; i < 3; i++) await tick()
      await new Promise((r) => setTimeout(r, 0))
      flushSync()
    }
    for (const event of ['deleted', 'updated'] as const) {
      let fetches = 0
      // The first fetch finds the quote; any re-fetch never answers (the placeholder can't wait on it).
      invoke.mockImplementation((cmd: string) => (cmd === 'list_messages_around' ? (fetches++ ? new Promise(() => {}) : Promise.resolve([quoteMsg])) : Promise.resolve(undefined)))
      show('quotes', [card])
      await settled()
      expect(document.querySelector('.qoty-card .q p')?.textContent, event).toBe('“hi”')
      app.state = event === 'deleted'
        ? applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: quoteMsg.id, thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
        : applyEvent(app.state, { t: 'MessageUpdated', d: { message: { ...card, content: 'Quote of the Year 2026: a deleted quote' } } }, Date.now())
      flushSync()
      expect(document.querySelector('.qoty-card .q')?.textContent, event).toBe('This quote was deleted.')
      expect(document.querySelector('.qoty-card .who')?.textContent, event).toContain('Quote of the Year 2026')
      for (const c of mounted.splice(0)) unmount(c)
      document.body.innerHTML = ''
    }
  })

  it('offers Start only while no vote is live', () => {
    show('quotes', [])
    const start = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Start Quote of the Year')
    expect(start()).toBeTruthy()
    app.state = applyEvent(app.state, { t: 'QotyStarted', d: { event: testQoty() } }, Date.now())
    flushSync()
    expect(start()).toBeUndefined()
  })

  it('header buttons: the leaderboard opens its panel, Start calls back', () => {
    app.state = markHistory(addHistory(applyReady(emptyState(), ready('quotes')), 'C1', []), 'C1', true)
    const onStartQoty = vi.fn()
    mounted.push(mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1', onStartQoty } }))
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="Leaderboard"]')!.click()
    flushSync()
    expect(document.querySelector('.leaderboard')).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('leaderboard', expect.objectContaining({ serverId: 'S1' }))
    // a panel down the channel (#410), not inside the header
    expect(document.querySelector('.head .leaderboard')).toBeNull()
    ;[...document.querySelectorAll('button')].find((b) => b.textContent === 'Start Quote of the Year')!.click()
    expect(onStartQoty).toHaveBeenCalled()
  })

  it('a leaderboard entry closes the panel and jumps to the quote in its channel', async () => {
    const other: Message = { ...quoteMsg, id: 'Q9', channel_id: 'C2' }
    const board = { winners: [], top_year: [], top_all_time: [], top: [{ message: other, score: 1 }], most_quoted: [], most_awarded: [] }
    invoke.mockImplementation(async (cmd: string) => (cmd === 'leaderboard' ? board : undefined))
    const r = ready('quotes')
    app.state = markHistory(addHistory(applyReady(emptyState(), { ...r, channels: [...r.channels, { id: 'C2', server_id: 'S1', kind: 'quotes', name: 'more', position: 1 }] }), 'C1', []), 'C1', true)
    mounted.push(mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } }))
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="Leaderboard"]')!.click()
    flushSync()
    await new Promise((r) => setTimeout(r, 0))
    flushSync()
    document.querySelector<HTMLButtonElement>('.leaderboard button.jump')!.click()
    flushSync()
    expect(document.querySelector('.leaderboard')).toBeNull()
    expect(ui.goTo).toBe('C2')
    expect(invoke).toHaveBeenCalledWith('list_messages_around', { channelId: 'C2', messageId: 'Q9' })
  })

  it('Reply and View N replies open the replies panel, one at a time; Escape closes it', async () => {
    const q2: Message = { ...quoteMsg, id: 'M0002', quote: { ...quoteMsg.quote!, reply_count: 1, last_reply_id: 'R1' } }
    show('quotes', [quoteMsg, q2])
    expect(document.querySelector('.replies-panel')).toBeNull()
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    expect(document.querySelectorAll('.replies-panel')).toHaveLength(1)
    expect(document.querySelector('.replies-panel .quote')?.getAttribute('data-message-id')).toBe('M0001')
    expect(invoke).toHaveBeenCalledWith('list_replies', { messageId: 'M0001', before: null })
    ;[...document.querySelectorAll<HTMLButtonElement>('.list button.replies')].find((b) => b.textContent?.includes('View 1 reply'))!.click()
    flushSync()
    expect(document.querySelectorAll('.replies-panel')).toHaveLength(1)
    expect(document.querySelector('.replies-panel .quote')?.getAttribute('data-message-id')).toBe('M0002')
    await new Promise((r) => setTimeout(r, 0))
    document.querySelector('.replies-panel [role="textbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(document.querySelector('.replies-panel')).toBeNull()
  })

  const unsentReply = (nonce: string, root: string, status: 'pending' | 'failed' = 'failed') =>
    ({ nonce, content: `reply ${nonce}`, reply_to_id: null, thread_root_id: root, status, created_at: '2026-10-01T00:00:00.000Z' })
  const settled = async () => {
    for (let i = 0; i < 3; i++) await tick()
    await new Promise((r) => setTimeout(r, 0))
    flushSync()
  }

  it('I5: a quote with an unsent reply says so while its panel is closed, and the marker opens it', async () => {
    show('quotes', [quoteMsg])
    app.state = { ...app.state, pending: { C1: [unsentReply('a', 'M0001')] } }
    flushSync()
    const marker = () => document.querySelector<HTMLButtonElement>('.list .quote button.unsent-reply')
    expect(marker()?.textContent?.trim()).toBe('Unsent reply')
    expect(document.querySelector('.list .unsent')).toBeNull() // not in the channel list itself
    marker()!.click()
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel .quote')?.getAttribute('data-message-id')).toBe('M0001')
    expect(document.querySelector('.replies-panel .unsent')).toBeTruthy() // Retry / Discard live here
    expect(marker()).toBeNull() // the panel shows it now
    app.state = { ...app.state, pending: { C1: [unsentReply('a', 'M0001'), unsentReply('b', 'M0001')] } }
    document.querySelector<HTMLButtonElement>('.replies-panel button[aria-label="Close replies"]')!.click()
    flushSync()
    expect(marker()?.textContent?.trim()).toBe('2 unsent replies')
  })

  it('fix-wave re-review: a reply still in flight when its panel closes shows no marker until it fails', async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    app.state = { ...app.state, pending: { C1: [unsentReply('a', 'M0001', 'pending')] } }
    document.querySelector<HTMLButtonElement>('.replies-panel button[aria-label="Close replies"]')!.click()
    flushSync()
    const marker = () => document.querySelector<HTMLButtonElement>('.list .quote button.unsent-reply')
    expect(marker()).toBeNull() // sending, not unsent
    app.state = { ...app.state, pending: { C1: [unsentReply('a', 'M0001', 'failed'), unsentReply('b', 'M0001', 'pending')] } }
    flushSync()
    expect(marker()?.textContent?.trim()).toBe('Unsent reply') // only the failed one
  })

  it('M16: the replies panel closes when its quote is deleted', async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeTruthy()
    expect(document.activeElement?.closest('.replies-panel')).toBeTruthy() // its reply box has the focus
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M0001', thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeNull()
    // r1 m5: the focus doesn't fall to the page (the quote is gone: the quote box takes it)
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.matches('textarea.qtext')).toBe(true)
    expect(document.activeElement?.closest('.qc')?.parentElement?.hasAttribute('hidden')).toBe(false)
  })

  // While an edit is open the new-quote box is hidden: the focus goes to that edit box if its quote is
  // still there, else to the message list.
  const deleteUnderPanel = async (editing: string) => {
    show('quotes', [quoteMsg, { ...quoteMsg, id: 'M0002' }])
    document.querySelector<HTMLButtonElement>(`.list .quote[data-message-id="${editing}"] button[aria-label="Edit"]`)!.click()
    flushSync()
    document.querySelector<HTMLButtonElement>('.list .quote[data-message-id="M0001"] button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    document.querySelector<HTMLElement>('.replies-panel [role="textbox"]')!.focus()
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M0001', thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeNull()
  }
  const editBox = () => [...document.querySelectorAll('.qc')].find((c) => !c.closest('[hidden]'))!

  it("r3: a deleted quote's panel hands the focus to the open edit box of a quote that's still there", async () => {
    await deleteUnderPanel('M0002')
    expect(document.activeElement).toBe(editBox().querySelector('textarea.qtext'))
  })

  it("r3: editing the deleted quote itself, the focus goes to the message list", async () => {
    await deleteUnderPanel('M0001')
    const list = document.querySelector<HTMLElement>('.list')!
    expect(document.activeElement).toBe(list)
    expect(list.getAttribute('tabindex')).toBe('-1') // focusable from code, not a tab stop
  })

  it("fix-wave re-review: a quote edited from its panel after it left the list, then deleted, ends the edit and sends the focus to the new-quote box", async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    // "Jump to present" replaced the list: only the panel holds the quote now
    app.state = { ...app.state, messages: { ...app.state.messages, C1: [msg(500)] } }
    flushSync()
    document.querySelector<HTMLButtonElement>('.replies-panel .quote button[aria-label="Edit"]')!.click()
    flushSync()
    expect(editBox().closest('.edit-quote')).toBeTruthy()
    document.querySelector<HTMLElement>('.replies-panel [role="textbox"]')!.focus()
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M0001', thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeNull()
    // never the dead quote's edit box; with nothing holding the quote the edit ends (fix-final re-review)
    expect(document.querySelector('.edit-quote')).toBeNull()
    expect(document.activeElement).toBe(editBox().querySelector('textarea.qtext'))
    expect(editBox().parentElement?.classList.contains('new-quote')).toBe(true)
  })

  it("fix-final re-review: an edit of a quote only its panel held ends when the panel closes", async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    app.state = { ...app.state, messages: { ...app.state.messages, C1: [msg(500)] } }
    flushSync()
    document.querySelector<HTMLButtonElement>('.replies-panel .quote button[aria-label="Edit"]')!.click()
    flushSync()
    await settled()
    expect(document.querySelector('.edit-quote')).toBeTruthy()
    editBox().querySelector<HTMLElement>('textarea.qtext')!.focus()
    document.querySelector<HTMLButtonElement>('.replies-panel button[aria-label="Close replies"]')!.click()
    flushSync()
    await settled()
    // nothing keeps that quote current any more: the edit can't run on a frozen copy
    expect(document.querySelector('.replies-panel')).toBeNull()
    expect(document.querySelector('.edit-quote')).toBeNull()
    expect(document.activeElement).toBe(editBox().querySelector('textarea.qtext')) // the new-quote box
    expect(editBox().parentElement?.classList.contains('new-quote')).toBe(true)
  })

  it("fix-final re-review: an edit ends when its quote leaves the list and no panel holds it", async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Edit"]')!.click()
    flushSync()
    expect(document.querySelector('.edit-quote')).toBeTruthy()
    app.state = { ...app.state, messages: { ...app.state.messages, C1: [msg(500)] } } // a jump
    flushSync()
    await settled()
    expect(document.querySelector('.edit-quote')).toBeNull()
  })

  it("r1 m5: a quote deleted while the focus is outside its panel leaves the focus alone", async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    const leaderboard = document.querySelector<HTMLButtonElement>('button[aria-label="Leaderboard"]')!
    leaderboard.focus()
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M0001', thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeNull()
    expect(document.activeElement).toBe(leaderboard)
  })

  it('r1 m4: a panel opened from the unsent-reply marker gives the focus back to the marker, else to the quote', async () => {
    show('quotes', [quoteMsg])
    app.state = { ...app.state, pending: { C1: [unsentReply('a', 'M0001')] } }
    flushSync()
    const marker = () => document.querySelector<HTMLButtonElement>('.list .quote button.unsent-reply')
    const escape = async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      flushSync()
      await settled()
    }
    marker()!.focus()
    marker()!.click()
    flushSync()
    await settled()
    expect(marker()).toBeNull() // the panel shows it now
    await escape()
    expect(document.activeElement).toBe(marker()) // back, since the reply is still unsent
    marker()!.click()
    flushSync()
    await settled()
    ;[...document.querySelectorAll<HTMLButtonElement>('.replies-panel .pend button')].find((b) => b.textContent === 'Discard')!.click()
    flushSync()
    document.querySelector<HTMLElement>('.replies-panel [role="textbox"]')!.focus()
    await escape()
    expect(marker()).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('.list [data-message-id="M0001"] .line'))
  })

  it("M16: the pinned quote stays current after it leaves the channel's list", async () => {
    show('quotes', [quoteMsg])
    document.querySelector<HTMLButtonElement>('.list .quote button[aria-label="Reply"]')!.click()
    flushSync()
    await settled()
    // "Jump to present" replaced the list: the quote isn't loaded there any more
    app.state = { ...app.state, messages: { ...app.state.messages, C1: [msg(500)] } }
    flushSync()
    const edited: Message = { ...quoteMsg, edited_at: '2026-10-02T00:00:00.000Z', quote: { ...quoteMsg.quote!, lines: [{ ...quoteMsg.quote!.lines[0], text: 'hi there' }] } }
    app.state = applyEvent(app.state, { t: 'MessageUpdated', d: { message: edited } }, Date.now())
    flushSync()
    expect(document.querySelector('.replies-panel .quote .line .text')?.textContent).toBe('“hi there”')
    app.state = applyEvent(app.state, { t: 'MessageDeleted', d: { channel_id: 'C1', message_id: 'M0001', thread_root_id: null, author_id: 'U1', mentions: [] } }, Date.now())
    flushSync()
    await settled()
    expect(document.querySelector('.replies-panel')).toBeNull()
  })

  it('M20: closing replies with Escape or ✕ puts focus back on what opened them', async () => {
    const q: Message = { ...quoteMsg, quote: { ...quoteMsg.quote!, reply_count: 1, last_reply_id: 'R1' } }
    show('quotes', [q])
    for (const how of ['escape', 'close'] as const) {
      const opener = [...document.querySelectorAll<HTMLButtonElement>('.list button.replies')].find((b) => b.textContent?.includes('View 1 reply'))!
      opener.focus()
      opener.click()
      flushSync()
      await settled()
      expect(document.activeElement?.closest('.replies-panel'), how).toBeTruthy() // the reply box took it
      if (how === 'escape') document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      else document.querySelector<HTMLButtonElement>('.replies-panel button[aria-label="Close replies"]')!.click()
      flushSync()
      await settled()
      expect(document.querySelector('.replies-panel'), how).toBeNull()
      expect(document.activeElement, how).toBe(opener)
    }
  })

  it('has no message composer, and a text channel has no quote header', () => {
    show('quotes', [])
    expect(document.querySelector('.composer, [contenteditable]')).toBeNull()
    while (mounted.length) unmount(mounted.pop()!)
    document.body.innerHTML = ''
    show('text', [msg(3)])
    expect(document.querySelector('button[aria-label="Leaderboard"]')).toBeNull()
    expect(document.querySelector('[contenteditable]')).toBeTruthy()
  })

  it('opening an edit keeps the new-quote draft', () => {
    show('quotes', [quoteMsg])
    const box = () => document.querySelector<HTMLTextAreaElement>('.qc:not([hidden] .qc) textarea.qtext')
    const draft = document.querySelector<HTMLTextAreaElement>('textarea.qtext')!
    draft.value = 'half written'; draft.dispatchEvent(new Event('input', { bubbles: true })); flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click(); flushSync()
    expect(box()!.value).toBe('hi')
    expect(document.querySelectorAll('textarea.qtext')).toHaveLength(2)
    ;[...document.querySelectorAll<HTMLButtonElement>('.foot button')].find((b) => b.textContent === 'Cancel')!.click(); flushSync()
    expect(document.querySelectorAll('textarea.qtext')).toHaveLength(1)
    expect(document.querySelector<HTMLTextAreaElement>('textarea.qtext')!.value).toBe('half written')
  })
})

describe('TextChannel: coming back to a channel', () => {
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const ready = {
    me, servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
    channels: [{ id: 'C1', server_id: 'S1', kind: 'text' as const, name: 'general', position: 0 }],
    members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
    dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online' as const, dnd_until: null }, appear_offline_to: [], live_notify: [],
  }
  // jsdom has no layout (every height 0 reads as "at the bottom"): give the list a real one, a long
  // history in a short window, opened at the top as a fresh element is.
  const sizes = { scrollHeight: 5000, clientHeight: 500 }
  const saved: Record<string, PropertyDescriptor | undefined> = {}
  beforeEach(() => {
    for (const k of Object.keys(sizes) as (keyof typeof sizes)[]) {
      saved[k] = Object.getOwnPropertyDescriptor(Element.prototype, k)
      Object.defineProperty(Element.prototype, k, { configurable: true, get(this: Element) { return this.classList.contains('list') ? sizes[k] : 0 } })
    }
  })
  afterEach(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(Element.prototype, k, d)
      else delete (Element.prototype as unknown as Record<string, unknown>)[k]
    }
    document.body.innerHTML = ''
  })

  it('opens at the newest messages when its history is already loaded (no fetch to scroll after)', async () => {
    resetState()
    app.state = markHistory(addHistory(applyReady(emptyState(), ready), 'C1', page(100, 50)), 'C1', false)
    const scrolled: Array<{ el: Element; top?: number }> = []
    Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
      scrolled.push({ el: this, top: typeof o === 'object' ? o.top : undefined })
    } as Element['scrollTo']
    invoke.mockClear()
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    for (let i = 0; i < 3; i++) await tick()
    expect(invoke).not.toHaveBeenCalledWith('list_messages', expect.anything()) // loaded: nothing fetched
    const list = document.querySelector('.list')!
    expect(scrolled.some((s) => s.el === list && s.top === 5000)).toBe(true)
    unmount(c)
  })

  it('scrolled more than a screen up with nothing new, offers "Jump to present"; near the bottom it goes', async () => {
    resetState()
    app.state = markHistory(addHistory(applyReady(emptyState(), ready), 'C1', page(100, 50)), 'C1', false)
    const tops: number[] = []
    Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
      if (typeof o === 'object' && o.top !== undefined) tops.push(o.top)
    } as Element['scrollTo']
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    const jumpBtn = () => [...document.querySelectorAll<HTMLButtonElement>('button.jump')].find((b) => b.textContent === 'Jump to present')
    list.scrollTop = 4400 // 100 px from the bottom
    list.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(jumpBtn()).toBeUndefined()
    list.scrollTop = 3000 // 1500 px up: three screens
    list.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(jumpBtn()).toBeDefined()
    tops.length = 0
    jumpBtn()!.click()
    expect(tops).toContain(5000)
    unmount(c)
  })
})

describe('TextChannel: the phone button (#50)', () => {
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const sam = { ...me, id: 'U2', username: 'sam', display_name: 'sam' }
  const DM = { id: 'DM1', server_id: null, kind: 'dm' as const, name: null, position: 0 }
  const phone = () => document.querySelector<HTMLButtonElement>('.head button[aria-label="Start a call"], .head button[aria-label="Join call"]')
  beforeEach(() => {
    resetState()
    app.state = markHistory(addHistory(applyReady(emptyState(), testReady([DM], {
      me, dm_members: [{ channel_id: 'DM1', user_ids: ['U1', 'U2'] }],
      people: [{ user: me, online: true, last_seen_at: null, status: 'online' }, { user: sam, online: true, last_seen_at: null, status: 'online' }],
    })), 'DM1', []), 'DM1', true)
    invoke.mockClear()
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('starts the call in a DM and connects to it; a call going on reads "Join call"', async () => {
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'DM1', serverId: null } })
    flushSync()
    expect(phone()!.getAttribute('aria-label')).toBe('Start a call')
    phone()!.click()
    await vi.waitFor(() => expect(invoke.mock.calls.some(([cmd]) => cmd === 'join_voice')).toBe(true))
    expect(invoke.mock.calls.find(([cmd]) => cmd === 'start_call')?.[1]).toEqual({ channelId: 'DM1' })
    unmount(c)
    app.state = { ...app.state, calls: { DM1: { id: 'C1', channel_id: 'DM1', started_by: 'U2', started_at: '2026-11-05T10:00:00.000Z', line_id: null } } }
    const again = mount(TextChannel, { target: document.body, props: { channelId: 'DM1', serverId: null } })
    flushSync()
    expect(document.querySelector('.band')).not.toBeNull()
    unmount(again)
  })
  it('server channels have no phone button and no band', () => {
    const withText = { ...app.state, channels: { ...app.state.channels, T1: { id: 'T1', server_id: 'S1', kind: 'text' as const, name: 'general', position: 0 } } }
    app.state = markHistory(addHistory(withText, 'T1', []), 'T1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'T1', serverId: 'S1' } })
    flushSync()
    expect(phone()).toBeNull()
    expect(document.querySelector('.band')).toBeNull()
    unmount(c)
  })
  it('your notes (#308): titled Notes, with pins and search but no call, add people or mute', () => {
    const notes = { id: 'N1', server_id: null, kind: 'dm' as const, name: null, position: 0 }
    const s = { ...app.state, channels: { ...app.state.channels, N1: notes }, dmMembers: { ...app.state.dmMembers, N1: ['U1'] } }
    app.state = markHistory(addHistory(s, 'N1', []), 'N1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'N1', serverId: null } })
    flushSync()
    expect(document.querySelector('.head .title')?.textContent).toBe('Notes')
    expect(phone()).toBeNull()
    expect(document.querySelector('.head button[aria-label="Add people"]')).toBeNull()
    expect(document.querySelector('.head button[aria-label="Mute"]')).toBeNull()
    expect(document.querySelector('.head button[aria-label="Pinned messages"]')).not.toBeNull()
    expect(document.querySelector('.band')).toBeNull()
    expect(document.querySelector('.start')?.textContent).toContain('Only you can see them')
    unmount(c)
  })
})

describe('TextChannel: older loaded pages after a reconnect (#263)', () => {
  const C1 = { id: 'C1', server_id: 'S1', kind: 'text' as const, name: 'general', position: 0 }
  beforeEach(() => {
    resetState()
    handleReady(testReady([C1]))
  })
  afterEach(() => resetState())

  it('an older page shows the reactions, edits and deletes made while away, the list kept as it was', async () => {
    // scrolled back through 3 pages: M0101..M0250
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 150)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    // while away: M0110 got a reaction, M0120 was edited, M0130 deleted
    const now = (n: number): Message =>
      n === 110 ? { ...msg(n), reactions: [{ emoji: '👍', count: 1, me: false }] }
      : n === 120 ? { ...msg(n), content: 'edited while away', edited_at: '2026-10-01T01:00:00.000Z' }
      : n === 130 ? { ...msg(n), deleted: true, content: '' }
      : msg(n)
    const all = Array.from({ length: 250 }, (_, i) => now(i + 1))
    invoke.mockImplementation(async (cmd: string, a?: { before?: string | null; messageId?: string }) => {
      if (cmd === 'list_messages') return (a?.before ? all.filter((m) => m.id < a.before!) : all).slice(-50)
      if (cmd === 'list_messages_after') return all.filter((m) => m.id > a!.messageId!).slice(0, 50)
      if (cmd === 'list_messages_around') {
        const i = all.findIndex((m) => m.id === a!.messageId)
        return i < 0 ? null : all.slice(Math.max(0, i - 25), i + 25)
      }
      return undefined
    })
    handleReady(testReady([C1]))
    flushSync()
    await vi.waitFor(() => expect(app.state.messages['C1'].find((m) => m.id === 'M0120')?.content).toBe('edited while away'))
    flushSync()
    const shown = (id: string) => document.querySelector(`[data-message-id="${id}"]`)
    expect(shown('M0110')?.querySelector('.reactions .chip:not(.add):not(.suggest) .n')?.textContent).toBe('1')
    expect(shown('M0120')?.textContent).toContain('edited while away')
    expect(app.state.messages['C1'].find((m) => m.id === 'M0130')?.deleted).toBe(true)
    expect(app.state.messages['C1'][0].id).toBe('M0101') // nothing older was pulled in
    unmount(c)
  })

  it('scrolled up, the message on screen stays where it is as an edit above it changes height', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false) // M0101..M0200
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    // scrolled up: M0150 is the top one in view, 100px down; M0120 above it grows by 40px once edited
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 5000 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 500 })
    list.scrollTop = 1000
    list.dispatchEvent(new Event('scroll'))
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const id = this.dataset.messageId
      if (!id) return rect.call(this)
      const grown = app.state.messages['C1'].find((m) => m.id === 'M0120')?.content === 'longer now' ? 40 : 0
      const y = id < 'M0150' ? -200 : id === 'M0150' ? 100 + grown : 1000
      return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON() {} } as DOMRect
    }
    const all = Array.from({ length: 200 }, (_, i) => (i + 1 === 120 ? { ...msg(120), content: 'longer now' } : msg(i + 1)))
    invoke.mockImplementation(async (cmd: string, a?: { before?: string | null; messageId?: string }) => {
      if (cmd === 'list_messages') return all.slice(-50)
      if (cmd === 'list_messages_after') return all.filter((m) => m.id > a!.messageId!).slice(0, 50)
      if (cmd === 'list_messages_around') {
        const i = all.findIndex((m) => m.id === a!.messageId)
        return i < 0 ? null : all.slice(Math.max(0, i - 25), i + 25)
      }
      return undefined
    })
    try {
      handleReady(testReady([C1]))
      flushSync()
      await vi.waitFor(() => expect(app.state.messages['C1'].find((m) => m.id === 'M0120')?.content).toBe('longer now'))
      expect(list.scrollTop).toBe(1040)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
      unmount(c)
    }
  })
})

describe('TextChannel: more than a page arriving while away (#329)', () => {
  const C1 = { id: 'C1', server_id: 'S1', kind: 'text' as const, name: 'general', position: 0 }
  const read = (last: string, unread: number) => ({ read_states: [{ channel_id: 'C1', last_read_message_id: last, unread, mentions: 0 }] })
  const ids = () => app.state.messages['C1'].map((m) => m.id)
  /** No message missing between the oldest and the newest held. */
  const contiguous = () => ids().every((id, i, all) => i === 0 || Number(id.slice(1)) === Number(all[i - 1].slice(1)) + 1)
  /** The server: M0001..M`last`, pages as it sends them (an after page newest first). */
  const serve = (last: number) => {
    const all = Array.from({ length: last }, (_, i) => msg(i + 1))
    invoke.mockImplementation(async (cmd: string, a?: { before?: string | null; messageId?: string }) => {
      if (cmd === 'list_messages') return (a?.before ? all.filter((m) => m.id < a.before!) : all).slice(-50)
      if (cmd === 'list_messages_after') return all.filter((m) => m.id > a!.messageId!).slice(0, 50).reverse()
      if (cmd === 'list_messages_around') {
        const i = all.findIndex((m) => m.id === a!.messageId)
        return i < 0 ? null : all.slice(Math.max(0, i - 25), i + 25)
      }
      return undefined
    })
    return all
  }
  const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd).length
  beforeEach(() => {
    resetState()
    handleReady(testReady([C1], read('M0200', 0)))
  })
  afterEach(() => {
    vi.useRealTimers()
    resetState()
  })

  it('a reader with unread messages picks up where they were: the list goes on from its newest, no hole', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false) // M0101..M0200, all read
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    serve(320) // 120 came while away
    handleReady(testReady([C1], read('M0200', 120)))
    flushSync()
    await vi.waitFor(() => expect(ids()).toContain('M0201'))
    expect(contiguous()).toBe(true)
    expect(ids()[0]).toBe('M0101') // what was read stays
    expect(ids().at(-1)).toBe('M0250')
    expect(app.state.history['C1'].end).toBe(false) // more below: paging forward reaches the latest
    expect(document.querySelector('.jump')?.textContent).toBe('120 new · Jump to latest') // #332
    unmount(c)
  })

  it('at the bottom, the first new message comes to the top of the view; reading on pages forward to the latest', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    const rect = HTMLElement.prototype.getBoundingClientRect
    // jsdom has no layout: the first message after the old newest sits 900px down the list
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const y = this.dataset.messageId === 'M0201' ? 900 : 0
      return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON() {} } as DOMRect
    }
    try {
      list.scrollTop = 0
      serve(320)
      handleReady(testReady([C1], read('M0200', 120)))
      flushSync()
      await vi.waitFor(() => expect(list.scrollTop).toBe(860)) // with room for the NEW line above it
      expect(document.querySelector('.newline')).not.toBeNull()
      // read down to the bottom: the next pages come until the latest, attached again
      for (let i = 0; i < 3 && app.state.history['C1'].end === false; i++) {
        Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 })
        Object.defineProperty(list, 'clientHeight', { configurable: true, value: 1000 })
        list.dispatchEvent(new Event('scroll'))
        await vi.waitFor(() => expect(ids().length).toBeGreaterThan(150 + 50 * i))
      }
      await vi.waitFor(() => expect(app.state.history['C1'].end).toBe(true))
      expect(ids().at(-1)).toBe('M0320')
      expect(contiguous()).toBe(true)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
      unmount(c)
    }
  })

  it('scrolled up, the view stays where it is', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 5000 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 500 })
    list.scrollTop = 1000
    list.dispatchEvent(new Event('scroll'))
    serve(320)
    handleReady(testReady([C1], read('M0200', 120)))
    flushSync()
    await vi.waitFor(() => expect(ids()).toContain('M0250'))
    await tick()
    expect(list.scrollTop).toBe(1000)
    unmount(c)
  })

  /** Holds every `list_messages_after` answer until the test releases it (the rest as `serve(last)`). */
  const holdAfter = (last: number) => {
    const all = serve(last)
    const served = invoke.getMockImplementation()!
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, a?: { before?: string | null; messageId?: string }) => {
      if (cmd === 'list_messages_after') await gate
      return served(cmd, a)
    })
    return { all, release: () => release() }
  }

  it('left while it reloads, coming back still opens at the first new message (#329)', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    let c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const after = holdAfter(320)
    handleReady(testReady([C1], read('M0200', 120)))
    flushSync()
    unmount(c) // switched away with the page on its way
    after.release()
    await vi.waitFor(() => expect(ids()).toContain('M0250'))
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const y = this.dataset.messageId === 'M0201' ? 900 : 0
      return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON() {} } as DOMRect
    }
    try {
      c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
      flushSync()
      const list = document.querySelector<HTMLElement>('.list')!
      await vi.waitFor(() => expect(list.scrollTop).toBe(860))
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
      unmount(c)
    }
  })

  it('your own message sent while it reloads takes you to the latest, where it is (#329)', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const after = holdAfter(321)
    after.all[320] = { ...after.all[320], author_id: 'U1' } // M0321: mine
    handleReady(testReady([C1], read('M0200', 120)))
    flushSync()
    app.state = applyEvent(app.state, { t: 'MessageCreated', d: { message: after.all[320], nonce: null } }, 0)
    after.release()
    await vi.waitFor(() => expect(app.state.history['C1']).toMatchObject({ loaded: true, end: true }))
    expect(ids().at(-1)).toBe('M0321')
    expect(contiguous()).toBe(true)
    unmount(c)
  })

  it("doesn't mark the chat read while it reloads: the hole isn't read (#329)", async () => {
    vi.useFakeTimers() // the mark-read wait runs on fake time, not a real 400 ms sleep
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const after = holdAfter(320)
    handleReady(testReady([C1], read('M0200', 120)))
    flushSync()
    app.state = applyEvent(app.state, { t: 'MessageCreated', d: { message: msg(321), nonce: null } }, 0)
    flushSync()
    await vi.advanceTimersByTimeAsync(400)
    expect(calls('mark_read')).toBe(0)
    after.release()
    unmount(c)
  })

  it('a reader caught up elsewhere gets the latest page in place of the old list, which scroll-up fills back', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    serve(320)
    handleReady(testReady([C1], read('M0320', 0))) // read on another device
    flushSync()
    await vi.waitFor(() => expect(ids()).toContain('M0320'))
    expect(ids()[0]).toBe('M0271')
    expect(contiguous()).toBe(true)
    expect(app.state.history['C1']).toMatchObject({ loaded: true, start: false, end: true })
    // the range reload of the old list stops once that list is gone (no request per old page)
    await new Promise((r) => setTimeout(r, 0))
    await tick()
    expect(calls('list_messages_around')).toBeLessThanOrEqual(1)
    expect(calls('list_messages_after')).toBe(0)
    unmount(c)
  })

  it('read part of the way on another device, more than a page still below: opens at the first unread (#332)', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    const list = document.querySelector<HTMLElement>('.list')!
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const y = this.dataset.messageId === 'M0261' ? 900 : 0
      return { top: y, bottom: y + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y, toJSON() {} } as DOMRect
    }
    try {
      list.scrollTop = 0
      serve(400)
      handleReady(testReady([C1], read('M0260', 140))) // read to M0260 elsewhere; 140 below it
      flushSync()
      await vi.waitFor(() => expect(ids()).toContain('M0261'))
      expect(calls('list_messages_around')).toBeGreaterThanOrEqual(1)
      expect(ids()[0]).toBe('M0235') // the window around the read point, not the latest page
      expect(contiguous()).toBe(true)
      expect(app.state.history['C1'].end).toBe(false)
      await vi.waitFor(() => expect(list.scrollTop).toBe(860)) // the first unread at the top, room for the NEW line
      // the NEW line sits over the first unread: it follows the read point the window opened at
      const newline = document.querySelector('.newline')!
      expect(newline.nextElementSibling?.querySelector('[data-message-id]')?.getAttribute('data-message-id') ?? newline.nextElementSibling?.getAttribute('data-message-id')).toBe('M0261')
      expect(document.querySelector('.jump')?.textContent).toBe('140 new · Jump to latest')
      expect(calls('mark_read')).toBe(0) // the window's bottom isn't the latest
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
      unmount(c)
    }
  })

  it('a first visit with more than a page unread opens at the first unread; a page or less, at the latest (#332)', async () => {
    serve(300)
    handleReady(testReady([C1], read('M0200', 100)))
    let c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    await vi.waitFor(() => expect(app.state.history['C1']?.loaded).toBe(true))
    expect(ids()[0]).toBe('M0175')
    expect(app.state.history['C1'].end).toBe(false)
    unmount(c)
    resetState()
    serve(300)
    handleReady(testReady([C1], read('M0260', 40)))
    invoke.mockClear()
    c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    await vi.waitFor(() => expect(app.state.history['C1']?.loaded).toBe(true))
    expect(calls('list_messages_around')).toBe(0)
    expect(ids().at(-1)).toBe('M0300')
    unmount(c)
  })

  it('never read, with more than a page unread: opens at the chat\'s start, its oldest unread (#419)', async () => {
    serve(300)
    handleReady(testReady([C1], { read_states: [{ channel_id: 'C1', last_read_message_id: null, unread: 300, mentions: 0 }] }))
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    await vi.waitFor(() => expect(app.state.history['C1']?.loaded).toBe(true))
    expect(calls('list_messages_after')).toBe(1)
    expect(calls('list_messages_around')).toBe(0)
    expect(ids()[0]).toBe('M0001')
    expect(ids().at(-1)).toBe('M0050')
    expect(app.state.history['C1'].start).toBe(true)
    expect(app.state.history['C1'].end).toBe(false)
    expect(calls('mark_read')).toBe(0)
    unmount(c)
  })

  it('a jump to the chat wins over opening at the first unread (#332)', async () => {
    serve(300)
    handleReady(testReady([C1], read('M0200', 100)))
    ui.goTo = 'C1'
    const jumping = jumpTo('C1', 'M0050')
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    await jumping
    await vi.waitFor(() => expect(app.state.history['C1']?.loaded).toBe(true))
    await new Promise((r) => setTimeout(r, 0))
    expect(ids()).toContain('M0050')
    expect(ids()).not.toContain('M0201')
    unmount(c)
  })

  it('a few new messages still join the list as before, attached', async () => {
    app.state = markHistory(addHistory(app.state, 'C1', page(101, 100)), 'C1', false)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    serve(210)
    handleReady(testReady([C1], read('M0200', 10)))
    flushSync()
    await vi.waitFor(() => expect(ids()).toContain('M0210'))
    expect(ids()[0]).toBe('M0101')
    expect(contiguous()).toBe(true)
    expect(app.state.history['C1']).toMatchObject({ loaded: true, end: true })
    unmount(c)
  })

  it('a chat that had reached its start keeps that through a reconnect', async () => {
    serve(20)
    app.state = markHistory(addHistory(app.state, 'C1', page(1, 20)), 'C1', true)
    const c = mount(TextChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
    flushSync()
    handleReady(testReady([C1], read('M0020', 0)))
    flushSync()
    await vi.waitFor(() => expect(app.state.history['C1']?.loaded).toBe(true))
    expect(app.state.history['C1'].start).toBe(true)
    unmount(c)
  })
})

// @vitest-environment jsdom
// #335: the cards and lists that name someone open that person's menu on a right-click there: a forward's original
// author, a game invite's sender, a build card's (and row's) meta line, a poll's voters, the hidden-game list in
// settings.
import { flushSync, mount, unmount, type Component } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeIntersectionObserver, fakeMatchMedia } from '../lib/testMotion'
import type { Message } from '../lib/protocol/Message'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined), convertFileSrc: (s: string) => s }))
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import ForwardedCard from './ForwardedCard.svelte'
import GameInviteCard from './GameInviteCard.svelte'
import BuildCard from './BuildCard.svelte'
import BuildRow from './BuildRow.svelte'
import PollCard from './PollCard.svelte'
import HiddenGameList from './HiddenGameList.svelte'
import { app } from '../lib/store.svelte'
import { applyReady, emptyState } from '../lib/state'
import { testMe, testReady } from '../lib/testReady'

const user = (id: string, name: string) => ({ id, username: name, display_name: name, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } })
const sam = user('U2', 'sam')
const kim = user('U3', 'kim')
const nameOf = (id: string | null) => ({ U1: 'alex', U2: 'sam', U3: 'kim' } as Record<string, string>)[id ?? ''] ?? 'Someone'
const msg = (over: Partial<Message> = {}): Message => ({
  id: 'M1', channel_id: 'C1', author_id: 'U2', kind: 'normal', content: '', reply_to_id: null, created_at: '2026-10-01T10:00:00.000Z',
  edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], ...over,
}) as Message

let cmp: ReturnType<typeof mount> | undefined
beforeEach(() => {
  app.state = applyReady(emptyState(), testReady([{ id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 }], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }, { user: sam, nickname: null }, { user: kim, nickname: null }] }],
    games: [{ id: 'G1', server_id: 'S1', name: 'The First Descendant', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' }],
  }))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const menuOf = () => document.querySelector('[role=menu]')?.getAttribute('aria-label') ?? null
function rightClick(el: Element | null) {
  expect(el).not.toBeNull()
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  el!.dispatchEvent(e)
  flushSync()
  expect(e.defaultPrevented).toBe(true)
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const show = (C: Component<any>, props: Record<string, unknown>) => {
  cmp = mount(C, { target: document.body, props })
  flushSync()
}

describe('person menus on cards and lists (#335)', () => {
  it("a forward: the original's author", () => {
    show(ForwardedCard, { message: msg({ author_id: 'U1', forwarded: { message_id: 'M0', channel_id: 'C1', channel_kind: 'text', channel_name: 'general', server_id: 'S1', thread_root_id: null, author_id: 'U3', created_at: '2026-10-01T09:00:00.000Z', content: 'hi' } } as never), nameOf })
    rightClick(document.querySelector('.by .who'))
    expect(menuOf()).toBe('Actions for kim')
  })

  it("a game invite: who sent it", () => {
    show(GameInviteCard, { message: msg({ game_invite: { name: 'Space Game', steam_app_id: 570, art: null, joinable: true, ended: false } } as never), nameOf })
    rightClick(document.querySelector('.head .who'))
    expect(menuOf()).toBe('Actions for sam')
  })

  const build = msg({ build: { title: 'Bunny crit', title_auto: false, game_id: 'G1', game_guessed: false, link: null, notes: '', quick_drop: false, updated_at: null, archived_at: null, archived_by: null, reply_count: 0, last_reply_id: null, replies_seen: null } } as never)
  it("a build card's meta line names who saved it, and opens their menu (not the build's)", () => {
    const onMenu = vi.fn()
    show(BuildCard, { message: build, nameOf, onMenu })
    rightClick(document.querySelector('.meta'))
    expect(menuOf()).toBe('Actions for sam')
    expect(onMenu).not.toHaveBeenCalled()
  })

  it("a build row's meta line too", () => {
    show(BuildRow, { message: build, nameOf, onMenu: vi.fn() })
    rightClick(document.querySelector('.meta'))
    expect(menuOf()).toBe('Actions for sam')
  })

  it("a poll's voters: right-click an avatar in a result's stack", () => {
    const poll = { question: 'Lunch?', options: ['Pizza', 'Sushi'], multi: false, anonymous: false, ends_at: null, closed_at: '2026-10-01T11:00:00.000Z', closed: true, voters: 2, mine: [], results: [{ votes: 2, voters: ['U2', 'U3'] }, { votes: 0, voters: [] }] }
    show(PollCard, { message: msg({ poll } as never), nameOf })
    rightClick(document.querySelectorAll('.stack .av')[1])
    expect(menuOf()).toBe('Actions for kim')
  })

  it('Settings › hidden game: right-click a row', () => {
    app.state = { ...app.state, activityHidden: ['U2'] } as never
    show(HiddenGameList, {})
    rightClick(document.querySelector('.settings-list-item .who'))
    expect(menuOf()).toBe('Actions for sam')
  })
})

// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../lib/testMotion'

vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import QuickSwitcher from './QuickSwitcher.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import type { ActionContext } from '../lib/quickActions'
import { MESSAGE_DELAY_MS } from '../lib/quickMessages'
import type { SearchHit } from '../lib/protocol/SearchHit'
import type { Message } from '../lib/protocol/Message'
import type { InboxItem } from '../lib/protocol/InboxItem'
import { nextTask, settleTimers } from '../lib/testSettle'

type Messages = { label: string; serverId: string | null; search: (q: string) => Promise<SearchHit[]>; open: (hit: SearchHit) => void }
const hit = (id: string, text: string, author = 'U2', channel = 'c1') =>
  ({ message: { id, channel_id: channel, author_id: author }, text, highlights: [{ start: 0, end: 5 }], root: null }) as unknown as SearchHit

const user = (id: string, username: string) => ({ id, username, display_name: username, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } })
const ch = (id: string, kind: string, name: string | null, server_id: string | null = null) => ({ id, kind, name, server_id, position: 0 })

const context = (o: Partial<ActionContext> = {}): ActionContext => ({
  call: null, muted: false, deafened: false,
  voiceChannels: [{ id: 'v1', name: 'Lounge', server: 'Game Night' }],
  sounds: [], goLiveOff: null,
  join: vi.fn(), play: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn(), leave: vi.fn(), goLive: vi.fn(), openSettings: vi.fn(), openProfileEditor: vi.fn(), openInbox: vi.fn(),
  ...o,
})

let cmp: ReturnType<typeof mount> | undefined
let onGo: ReturnType<typeof vi.fn<(p: unknown, join: boolean) => void>>
let onClose: ReturnType<typeof vi.fn<() => void>>
let ctx: ActionContext
beforeEach(() => {
  app.state = {
    ...emptyState(),
    me: user('U1', 'alex') as never,
    servers: [{ id: 's1', name: 'Game Night', icon_hash: null }],
    channels: { c1: ch('c1', 'text', 'general', 's1'), v1: ch('v1', 'voice', 'Lounge', 's1'), c2: ch('c2', 'text', 'setup', 's1'), d1: ch('d1', 'dm', null) } as never,
    dmMembers: { d1: ['U1', 'U2'] },
    people: { U2: { user: user('U2', 'sam'), online: true } } as never,
  }
  onGo = vi.fn<(p: unknown, join: boolean) => void>()
  onClose = vi.fn<() => void>(() => {
    if (cmp) unmount(cmp)
    cmp = undefined
  })
  ctx = context()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

type Everywhere = { search: (q: string) => Promise<SearchHit[]>; open: (hit: SearchHit) => void }
const open = (recents: string[] = [], here: string | null = null, messages: Messages | null = null, everywhere: Everywhere | null = null) => {
  document.body.innerHTML = '<button id="before">before</button>'
  document.getElementById('before')!.focus()
  cmp = mount(QuickSwitcher, { target: document.body, props: { context: () => ctx, recents, here, messages, everywhere, onGo, onClose } })
  flushSync()
}
const field = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!
const type = (text: string) => {
  field().value = text
  field().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const press = (key: string, o: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o })
  field().dispatchEvent(e)
  flushSync()
  return e
}
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
const names = () => options().map((o) => o.querySelector('.name')!.textContent)
const activeOption = () => document.getElementById(field().getAttribute('aria-activedescendant') ?? '')
const status = () => document.querySelector('[role="status"]')!.textContent

describe('QuickSwitcher', () => {
  it('opens as one floating bar with its field focused: a combobox driving a listbox, no dialog title', () => {
    open()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Quick switcher')
    expect(dialog.querySelector('h2')).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(field().getAttribute('aria-controls')).toBe('qs-list')
    expect(document.getElementById('qs-list')!.getAttribute('role')).toBe('listbox')
  })
  it('nothing typed: the recents (not where you are), under a heading; none yet says how to start', () => {
    open(['c:c1', 'c:v1', 's:s1'], 'c:c1')
    expect(names()).toEqual(['Lounge', 'Game Night'])
    expect(document.querySelector('.head')!.textContent).toBe('Recent')
    unmount(cmp!)
    cmp = undefined
    open()
    expect(options()).toHaveLength(0)
    expect(document.querySelector('.empty')!.textContent).toContain('Start with > for actions')
  })
  it('typing matches places (with their server) and announces the count', () => {
    open()
    type('gene')
    expect(names()).toEqual(['general'])
    expect(options()[0].querySelector('.ctx')!.textContent).toBe('Game Night')
    expect(status()).toBe('1 result')
    type('sam')
    expect(names()).toEqual(['sam'])
    type('zzz')
    expect(options()).toHaveLength(0)
    expect(status()).toBe('No results')
  })
  it('arrows and Tab / Shift+Tab move the highlight, wrapping; the focus stays in the field', () => {
    open(['c:c1', 'c:v1', 's:s1'])
    expect(activeOption()).toBe(options()[0])
    expect(options()[0].getAttribute('aria-selected')).toBe('true')
    press('ArrowDown')
    expect(activeOption()).toBe(options()[1])
    const tab = press('Tab')
    expect(tab.defaultPrevented).toBe(true)
    expect(activeOption()).toBe(options()[2])
    press('ArrowDown')
    expect(activeOption()).toBe(options()[0])
    press('Tab', { shiftKey: true })
    expect(activeOption()).toBe(options()[2])
    press('ArrowUp')
    expect(activeOption()).toBe(options()[1])
    expect(document.activeElement).toBe(field())
  })
  it('the pointer highlights the row under it', () => {
    open(['c:c1', 'c:v1'])
    options()[1].dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    flushSync()
    expect(activeOption()).toBe(options()[1])
  })
  it('Enter goes to the highlighted place, closing first; a click does the same', async () => {
    open()
    type('gene')
    press('Enter')
    expect(onClose).toHaveBeenCalled()
    await nextTask()
    expect(onGo).toHaveBeenCalledWith(expect.objectContaining({ key: 'c:c1' }), false)
    open()
    type('game')
    options()[0].click()
    await nextTask()
    expect(onGo).toHaveBeenLastCalledWith(expect.objectContaining({ key: 's:s1' }), false)
  })
  it("while a voice row is listed, every place row keeps the Join button's room, so the server names line up", () => {
    open(['c:c2', 'c:v1'])
    expect(names()).toEqual(['setup', 'Lounge'])
    const [text, voice] = options()
    expect(text.querySelector('.end.cols .join-slot')).toBeTruthy()
    expect(voice.querySelector('.end.cols button.join')).toBeTruthy()
    unmount(cmp!)
    cmp = undefined
    open(['c:c2', 'c:c1'])
    expect(document.querySelector('.join-slot')).toBeNull() // no voice row: no empty room on the right
  })
  it('a voice channel opens its stage; Shift+Enter or its Join button joins too', async () => {
    open()
    type('lounge')
    expect(names()[0]).toBe('Lounge')
    const join = options()[0].querySelector<HTMLButtonElement>('button.join')!
    expect(join.textContent).toBe('Join')
    expect(join.tabIndex).toBe(-1)
    press('Enter', { shiftKey: true })
    await nextTask()
    expect(onGo).toHaveBeenCalledWith(expect.objectContaining({ key: 'c:v1' }), true)
    open()
    type('lounge')
    options()[0].querySelector<HTMLButtonElement>('button.join')!.click()
    await nextTask()
    expect(onGo).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'c:v1' }), true)
    expect(onGo).toHaveBeenCalledTimes(2)
  })
  it('matching actions list under the places; `>` lists actions only, and Enter runs one', async () => {
    open()
    type('set')
    expect(names()).toEqual(['setup', 'Open Settings'])
    expect([...document.querySelectorAll('.head')].map((h) => h.textContent)).toEqual(['Jump to', 'Actions'])
    // a voice channel's row has its own Join: no Join action repeats it
    type('lounge')
    expect(names()).toEqual(['Lounge'])
    type('>keyb')
    expect(names()).toEqual(['Settings: Keybinds'])
    press('Enter')
    await nextTask()
    expect(ctx.openSettings).toHaveBeenCalledWith('keybinds')
    expect(onGo).not.toHaveBeenCalled()
  })
  describe('Messages (#320)', () => {
    // The message search waits for typing to pause: fake timers skip the wait instead of sleeping through it.
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const heads = () => [...document.querySelectorAll('.head')].map((h) => h.textContent)
    const note = () => document.querySelector('.note')?.textContent ?? null
    const messages = (search: Messages['search']): Messages => ({ label: 'Messages in Game Night', serverId: 's1', search: vi.fn(search), open: vi.fn() })

    it('arrive under the instant sections once typing pauses, without moving them; Enter jumps to one', async () => {
      const m = messages(async () => [hit('m1', 'setup is done\nsecond line'), hit('m2', 'setup again')])
      open([], null, m)
      type('set')
      // the instant results are there at once, the messages on their way below them
      expect(names()).toEqual(['setup', 'Open Settings'])
      expect(note()).toBe('Searching messages…')
      expect(m.search).not.toHaveBeenCalled()
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(m.search).toHaveBeenCalledTimes(1)
      expect(m.search).toHaveBeenCalledWith('set')
      expect(heads()).toEqual(['Jump to', 'Actions', 'Messages in Game Night'])
      // the line with the match, the words marked; who and where faintly after it
      expect(names().slice(0, 3)).toEqual(['setup', 'Open Settings', 'setup is done'])
      expect(options()[2].querySelector('mark')!.textContent).toBe('setup')
      expect(options()[2].querySelector('.ctx')!.textContent).toBe('sam · #general')
      expect(note()).toBeNull()
      expect(activeOption()).toBe(options()[0])
      press('ArrowDown')
      press('ArrowDown')
      expect(activeOption()).toBe(options()[2])
      press('Enter')
      await settleTimers()
      expect(onClose).toHaveBeenCalled()
      expect(m.open).toHaveBeenCalledWith(expect.objectContaining({ message: expect.objectContaining({ id: 'm1' }) }))
      expect(onGo).not.toHaveBeenCalled()
    })

    it('typing on drops the older answer; one character and `>` never search', async () => {
      const m = messages(async (q) => [hit(`m-${q}`, `${q} found`)])
      open([], null, m)
      type('s')
      await wait(MESSAGE_DELAY_MS + 30)
      type('>set')
      await wait(MESSAGE_DELAY_MS + 30)
      expect(m.search).not.toHaveBeenCalled()
      expect(note()).toBeNull()
      type('gen')
      await wait(20)
      type('gene')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(m.search).toHaveBeenCalledTimes(1)
      expect(m.search).toHaveBeenCalledWith('gene')
      expect(names()).toContain('gene found')
    })

    it('nothing anywhere yet: no "Nothing matches" while messages are searched, a quiet note if they fail', async () => {
      const m = messages(() => Promise.reject(new Error('offline')))
      open([], null, m)
      type('zzqx')
      expect(document.querySelector('.empty')).toBeNull()
      expect(note()).toBe('Searching messages…')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(note()).toBe("Couldn't search messages")
      expect(options()).toHaveLength(0)
    })

    it('no scope (Home with nothing open): no Messages section at all', async () => {
      open()
      type('set')
      expect(note()).toBeNull()
      await wait(MESSAGE_DELAY_MS + 30)
      expect(heads()).toEqual(['Jump to', 'Actions'])
    })
  })
  describe('Messages everywhere (#331)', () => {
    // The message search waits for typing to pause: fake timers skip the wait instead of sleeping through it.
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const heads = () => [...document.querySelectorAll('.head')].map((h) => h.textContent)
    const note = () => document.querySelector('.note')?.textContent ?? null
    const ctxOf = (name: string) => options().find((o) => o.querySelector('.name')!.textContent === name)?.querySelector('.ctx')?.textContent ?? null
    const here = (search: Messages['search']): Messages => ({ label: 'Messages in Game Night', serverId: 's1', search: vi.fn(search), open: vi.fn() })
    const everywhere = (search: Everywhere['search']): Everywhere => ({ search: vi.fn(search), open: vi.fn() })
    beforeEach(() => {
      app.state = {
        ...app.state,
        servers: [...app.state.servers, { id: 's2', name: 'Book Club', icon_hash: null }] as never,
        channels: {
          ...app.state.channels,
          c9: ch('c9', 'text', 'lobby', 's2'),
          g1: ch('g1', 'group', 'Trip'),
          n1: ch('n1', 'dm', null),
        } as never,
        dmMembers: { ...app.state.dmMembers, g1: ['U1', 'U2', 'U3'], n1: ['U1'] },
        people: { ...app.state.people, U3: { user: user('U3', 'kim'), online: true } } as never,
      }
    })

    it('follow the first section, leaving out its hits; each says where it is; the keys run through both', async () => {
      const m = here(async () => [hit('m1', 'setup here'), hit('m2', 'setup again')])
      const e = everywhere(async () => [
        hit('m2', 'setup again'),
        hit('e1', 'setup in the club', 'U3', 'c9'),
        hit('e2', 'setup in a dm', 'U2', 'd1'),
        hit('e3', 'setup on the trip', 'U2', 'g1'),
        hit('e4', 'setup note', 'U1', 'n1'),
      ])
      open([], null, m, e)
      type('set')
      expect(note()).toBe('Searching messages…')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(m.search).toHaveBeenCalledWith('set')
      expect(e.search).toHaveBeenCalledWith('set')
      expect(heads()).toEqual(['Jump to', 'Actions', 'Messages in Game Night', 'Messages everywhere'])
      expect(names()).toEqual(['setup', 'Open Settings', 'setup here', 'setup again', 'setup in the club', 'setup in a dm', 'setup on the trip', 'setup note'])
      // the first section's own look; the second also names the server, or the DM or group (once, when it's who wrote it)
      expect(ctxOf('setup here')).toBe('sam · #general')
      expect(ctxOf('setup in the club')).toBe('kim · Book Club · #lobby')
      expect(ctxOf('setup in a dm')).toBe('sam')
      expect(ctxOf('setup on the trip')).toBe('sam · Trip')
      expect(ctxOf('setup note')).toBe('alex · Notes')
      expect(options()[4].querySelector('mark')!.textContent).toBe('setup')
      expect(status()).toBe('8 results')
      expect(note()).toBeNull()
      // the highlight moves from the first section into the second; Enter opens the hit with the second's opener
      for (let i = 0; i < 4; i++) press('ArrowDown')
      expect(activeOption()).toBe(options()[4])
      press('Enter')
      await settleTimers()
      expect(onClose).toHaveBeenCalled()
      expect(e.open).toHaveBeenCalledWith(expect.objectContaining({ message: expect.objectContaining({ id: 'e1' }) }))
      expect(m.open).not.toHaveBeenCalled()
    })

    it('a click on an everywhere hit opens it', async () => {
      const e = everywhere(async () => [hit('e1', 'setup in the club', 'U3', 'c9')])
      open([], null, null, e)
      type('set')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      options().find((o) => o.textContent!.includes('setup in the club'))!.click()
      await settleTimers()
      expect(e.open).toHaveBeenCalledWith(expect.objectContaining({ message: expect.objectContaining({ id: 'e1' }) }))
    })

    it('nowhere searchable (Home, Notes, a server you only view): just the everywhere section', async () => {
      const e = everywhere(async () => [hit('e1', 'setup in the club', 'U3', 'c9')])
      open([], null, null, e)
      type('set')
      expect(note()).toBe('Searching messages…')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(heads()).toEqual(['Jump to', 'Actions', 'Messages everywhere'])
    })

    it("waits for the first section, so its rows never push the second's down under the pointer", async () => {
      let answer: (h: SearchHit[]) => void = () => {}
      const m = here(() => new Promise((r) => (answer = r)))
      const e = everywhere(async () => [hit('e1', 'setup in the club', 'U3', 'c9')])
      open([], null, m, e)
      type('set')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(heads()).toEqual(['Jump to', 'Actions'])
      expect(note()).toBe('Searching messages…')
      answer([hit('m1', 'setup here')])
      await settleTimers()
      flushSync()
      expect(heads()).toEqual(['Jump to', 'Actions', 'Messages in Game Night', 'Messages everywhere'])
      expect(note()).toBeNull()
    })

    it("either failing says so quietly; the other's hits still show", async () => {
      const m = here(() => Promise.reject(new Error('offline')))
      const e = everywhere(async () => [hit('e1', 'setup in the club', 'U3', 'c9')])
      open([], null, m, e)
      type('zzqx')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(heads()).toEqual(['Messages everywhere'])
      expect(note()).toBe("Couldn't search messages")
      const m2 = here(async () => [hit('m1', 'zzqx here')])
      const e2 = everywhere(() => Promise.reject(new Error('offline')))
      if (cmp) unmount(cmp)
      open([], null, m2, e2)
      type('zzqx')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(heads()).toEqual(['Messages in Game Night'])
      expect(note()).toBe("Couldn't search messages")
    })

    it('nothing found anywhere: "No results", no empty headings', async () => {
      const m = here(async () => [])
      const e = everywhere(async () => [])
      open([], null, m, e)
      type('zzqx')
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
      expect(heads()).toEqual([])
      expect(note()).toBeNull()
      expect(document.querySelector('.empty')!.textContent).toContain('Nothing matches')
    })
  })
  describe('Builds (#619)', () => {
    // The message search waits for typing to pause: fake timers skip the wait instead of sleeping through it.
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    type Builds = { search: (q: string, game: string | null) => Promise<Message[]>; open: (m: Message) => void }
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const heads = () => [...document.querySelectorAll('.head')].map((h) => h.textContent)
    const build = (id: string, title: string, archived = false): Message => ({
      id, channel_id: 'b1', author_id: 'U2', kind: 'normal', content: '', reply_to_id: null, created_at: '2026-10-01T10:00:00.000Z', edited_at: null,
      deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, embeds: [], clip: null,
      build: { title, title_auto: false, game_id: 'g1', game_guessed: false, link: null, notes: 'Max crit\nbunny spam', quick_drop: false, updated_at: null,
        archived_at: archived ? '2026-10-05T00:00:00Z' : null, archived_by: archived ? 'U2' : null, reply_count: 0, last_reply_id: null, replies_seen: null },
    })
    let builds: Builds
    const openWith = (b: Builds) => {
      builds = b
      document.body.innerHTML = '<button id="before">before</button>'
      cmp = mount(QuickSwitcher, { target: document.body, props: { context: () => ctx, recents: [], here: null, builds: b, onGo, onClose } })
      flushSync()
    }
    const answer = async () => {
      await wait(MESSAGE_DELAY_MS + 30)
      flushSync()
    }
    beforeEach(() => {
      app.state = {
        ...app.state,
        channels: { ...app.state.channels, b1: ch('b1', 'builds', 'raven-builds', 's1') } as never,
        games: { s1: [{ id: 'g1', server_id: 's1', name: 'The First Descendant', created_by: null, created_at: '2026-10-01T00:00:00Z' }] },
      }
    })

    it('"raven" lists matching builds', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Raven bunny')]), open: vi.fn() })
      type('raven')
      await answer()
      expect(builds.search).toHaveBeenCalledWith('raven', null)
      expect(heads()).toContain('Builds')
      const row = options().find((o) => o.querySelector('.name')!.textContent === 'Raven bunny')!
      expect(row.querySelector('.ctx')!.textContent).toBe('The First Descendant · Game Night')
    })

    it('a bare "builds:" says what to type', () => {
      openWith({ search: vi.fn(async () => []), open: vi.fn() })
      type('builds:')
      expect(document.querySelector('.empty')!.textContent).toBe('Type a game or words to find builds')
      expect(builds.search).not.toHaveBeenCalled()
    })

    it('a plain query of two characters never searches builds', async () => {
      openWith({ search: vi.fn(async () => []), open: vi.fn() })
      type('ra')
      await answer()
      expect(builds.search).not.toHaveBeenCalled()
    })

    it('"builds:" hides places and actions', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Setup build')]), open: vi.fn() })
      type('builds: set')
      expect(names()).toEqual([]) // no "setup" channel, no "Open Settings"
      await answer()
      expect(heads()).toEqual(['Builds'])
      expect(names()).toEqual(['Setup build'])
    })

    it('"builds: tfd" filters by The First Descendant', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Raven bunny')]), open: vi.fn() })
      type('builds: tfd')
      await answer()
      expect(builds.search).toHaveBeenCalledWith('', 'the first descendant')
      expect(names()).toEqual(['Raven bunny'])
    })

    it('"builds: tfd #boss" filters by the game and the tag (#624)', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Raven bunny')]), open: vi.fn() })
      type('builds: tfd #Boss')
      await answer()
      expect(builds.search).toHaveBeenCalledWith('', 'the first descendant', 'boss')
      expect(names()).toEqual(['Raven bunny'])
    })

    it('an ambiguous prefix is searched as text', async () => {
      app.state = { ...app.state, games: { s1: [...app.state.games.s1, { id: 'g2', server_id: 's1', name: 'The Division', created_by: null, created_at: '2026-10-01T00:00:00Z' }] } }
      openWith({ search: vi.fn(async () => []), open: vi.fn() })
      type('builds: the raven')
      await answer()
      expect(builds.search).toHaveBeenCalledWith('the raven', null)
    })

    it('archived builds come last, marked', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Old raven', true), build('m2', 'New raven')]), open: vi.fn() })
      type('builds: raven')
      await answer()
      expect(names()).toEqual(['New raven', 'Old raven'])
      expect(options()[0].querySelector('.badge')).toBeNull()
      expect(options()[1].querySelector('.badge')!.textContent).toBe('ARCHIVED')
    })

    it('Enter opens the build page', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Raven bunny')]), open: vi.fn() })
      type('builds: raven')
      await answer()
      press('Enter')
      await settleTimers()
      expect(onClose).toHaveBeenCalled()
      expect(builds.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }))
    })

    it('Space opens a peek on a build picked with the arrows; typing a space never does', async () => {
      openWith({ search: vi.fn(async () => [build('m1', 'Raven bunny'), build('m2', 'Raven tank')]), open: vi.fn() })
      type('builds: raven')
      await answer()
      expect(press(' ').defaultPrevented, 'a space typed in the field').toBe(false)
      expect(document.querySelector('.build-peek')).toBeNull()
      press('ArrowDown')
      expect(press(' ').defaultPrevented).toBe(true)
      const peek = document.querySelector<HTMLElement>('.build-peek')!
      expect(peek.querySelector('.title')!.textContent).toBe('Raven tank')
      // the field drives it (#636 review), and keeps the focus
      expect(field().getAttribute('aria-controls')!.split(' ')).toContain(peek.id)
      expect(document.activeElement).toBe(field())
      // a held Space doesn't flicker it
      expect(press(' ', { repeat: true }).defaultPrevented).toBe(true)
      expect(document.querySelector('.build-peek')).not.toBeNull()
      expect(peek.querySelector('.notes')!.textContent).toBe('Max crit\nbunny spam')
      // Escape closes the peek, not the switcher
      press('Escape')
      expect(document.querySelector('.build-peek')).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
      // its Open opens the page
      press(' ')
      ;[...document.querySelectorAll<HTMLButtonElement>('.build-peek button')].find((b) => b.textContent?.trim() === 'Open')!.click()
      await settleTimers()
      expect(onClose).toHaveBeenCalled()
      expect(builds.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'm2' }))
    })
  })

  it('Escape closes, and the focus goes back where it was', () => {
    open()
    press('Escape')
    expect(onClose).toHaveBeenCalled()
    expect(document.activeElement).toBe(document.getElementById('before'))
  })
})

describe("a person's menu in the switcher (#335)", () => {
  const menu = () => document.querySelector('[role=menu]')
  const rc = (el: Element) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    el.dispatchEvent(e)
    flushSync()
    return e
  }

  it("right-click a DM row opens the other person's menu, inside the switcher", () => {
    open()
    type('sam')
    const e = rc(options()[0])
    expect(e.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Actions for sam')
    expect(document.querySelector('.launcher')!.contains(menu())).toBe(true)
  })

  it('a row with no person (a channel) opens nothing', () => {
    open()
    type('gene')
    const e = rc(options()[0])
    expect(e.defaultPrevented).toBe(false)
    expect(menu()).toBeNull()
  })

  it('Shift+F10 in the field opens it for the active row; Escape gives the field back, the switcher stays', () => {
    open()
    type('sam')
    press('F10', { shiftKey: true })
    expect(menu()?.getAttribute('aria-label')).toBe('Actions for sam')
    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('picking an entry closes the switcher', () => {
    open()
    type('sam')
    rc(options()[0])
    ;(document.querySelector('[role=menu] [data-item=message]') as HTMLElement).click()
    flushSync()
    expect(onClose).toHaveBeenCalled()
  })

  it("a message row opens its author's menu", async () => {
    vi.useFakeTimers()
    try {
      const m: Messages = { label: 'Messages in Game Night', serverId: 's1', search: vi.fn(async () => [hit('m1', 'setup is done')]), open: vi.fn() }
      open([], null, m)
      type('set')
      await vi.advanceTimersByTimeAsync(MESSAGE_DELAY_MS + 30)
      flushSync()
      const row = options().find((o) => o.querySelector('.name')!.textContent === 'setup is done')!
      rc(row)
      expect(menu()?.getAttribute('aria-label')).toBe('Actions for sam')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('recent: (#835)', () => {
    type Recent = { inbox: () => Promise<InboxItem[]>; openItem: (i: InboxItem) => void; open: (h: SearchHit) => void }
    const msg = (id: string, channel: string, author: string, content: string): Message => ({
      id, channel_id: channel, author_id: author, kind: 'normal', content, reply_to_id: null, created_at: '2026-12-07T10:00:00Z', edited_at: null,
      deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, embeds: [], clip: null,
    }) as Message
    const heads = () => [...document.querySelectorAll('.head')].map((h) => h.textContent)
    let recent: Recent
    const openWith = (r: Recent) => {
      recent = r
      document.body.innerHTML = '<button id="before">before</button>'
      cmp = mount(QuickSwitcher, { target: document.body, props: { context: () => ctx, recents: [], here: null, recent: r, onGo, onClose } })
      flushSync()
    }
    const settle = async () => {
      await nextTask()
      flushSync()
    }
    beforeEach(() => {
      app.state = { ...app.state, messages: { c1: [msg('01A', 'c1', 'U2', 'raid tonight?'), msg('01C', 'c1', 'U2', 'bring snacks')], c2: [msg('01B', 'c2', 'U2', 'setup done')] } }
    })

    it('lists your inbox, then the newest messages, newest first', async () => {
      const mention = { message: msg('01D', 'd1', 'U2', 'hey @alex'), kind: 'mention', replied_to: null, read: true } as InboxItem
      openWith({ inbox: vi.fn(async () => [mention]), openItem: vi.fn(), open: vi.fn() })
      type('recent:')
      expect(names()).toEqual([]) // nothing until the inbox answers, so rows never jump
      await settle()
      expect(recent.inbox).toHaveBeenCalledTimes(1)
      expect(heads()).toEqual(['Mentions & replies', 'Recent messages'])
      expect(names()).toEqual(['hey @alex', 'bring snacks', 'setup done', 'raid tonight?'])
    })

    it('narrows by the words after it, marking them, and hides places and actions', async () => {
      openWith({ inbox: vi.fn(async () => []), openItem: vi.fn(), open: vi.fn() })
      type('recent: raid')
      await settle()
      expect(heads()).toEqual(['Recent messages'])
      expect(names()).toEqual(['raid tonight?'])
      expect(options()[0].querySelector('mark')!.textContent).toBe('raid')
      type('recent: setup') // a "setup" channel exists, but only messages are listed
      expect(names()).toEqual(['setup done'])
      expect(recent.inbox).toHaveBeenCalledTimes(1) // fetched once
    })

    it('Enter opens an inbox item through the inbox, any other message where it lives', async () => {
      const mention = { message: msg('01D', 'd1', 'U2', 'hey'), kind: 'mention', replied_to: null, read: false } as InboxItem
      openWith({ inbox: vi.fn(async () => [mention]), openItem: vi.fn(), open: vi.fn() })
      type('recent:')
      await settle()
      press('Enter')
      await settle()
      expect(recent.openItem).toHaveBeenCalledWith(mention)
      expect(onClose).toHaveBeenCalled()
      openWith({ inbox: vi.fn(async () => []), openItem: vi.fn(), open: vi.fn() })
      type('recent: snacks')
      await settle()
      press('Enter')
      await settle()
      expect(recent.open).toHaveBeenCalledWith(expect.objectContaining({ message: expect.objectContaining({ id: '01C' }) }))
    })

    it('still lists messages when the inbox fails, and says so', async () => {
      openWith({ inbox: vi.fn(async () => { throw new Error('down') }), openItem: vi.fn(), open: vi.fn() })
      type('recent:')
      await settle()
      expect(names().length).toBe(3)
      expect(document.querySelector('.note')!.textContent).toBe("Couldn't load your mentions and replies")
    })

    it('says when nothing is recent', async () => {
      app.state = { ...app.state, messages: {} }
      openWith({ inbox: vi.fn(async () => []), openItem: vi.fn(), open: vi.fn() })
      type('recent:')
      await settle()
      expect(document.querySelector('.empty')!.textContent).toBe('No recent messages yet')
      type('recent: zzz')
      expect(document.querySelector('.empty')!.textContent).toBe('No recent messages match')
    })
  })
})

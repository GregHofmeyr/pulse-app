// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../lib/testMotion'

vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))

import { invoke } from '@tauri-apps/api/core'
import FullProfile from './FullProfile.svelte'
import { app, resetState } from '../lib/store.svelte'
import { applyEvent, emptyState } from '../lib/state'
import { closeCard, closeFull, profileUi } from '../lib/profileCard.svelte'
import { badgeStore } from '../lib/badges.svelte'
import type { User } from '../lib/protocol/User'
import type { Profile } from '../lib/protocol/Profile'

const sam: User = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const alex: User = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const profile = (over: Partial<Profile> = {}): Profile => ({
  user: sam,
  card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null },
  stats: { voice_seconds: 9000, member_since: '2026-10-03T00:00:00Z', top_reaction: null, times_renamed: 0 },
  badges: [],
  name_archive: [],
  showcase: [],
  showcase_chosen: false,
  ...over,
})

let cmp: ReturnType<typeof mount> | undefined
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd)

function show(p: Profile | null = profile(), onClose = vi.fn()) {
  app.state = {
    ...emptyState(),
    me: alex,
    people: { U1: { user: alex, online: true, last_seen_at: null }, U2: { user: sam, online: true, last_seen_at: null } },
    servers: [{ id: 'S1', name: 'Den' }],
    profiles: p ? { U2: p } : {},
  } as never
  cmp = mount(FullProfile, { target: document.body, props: { userId: 'U2', serverId: null, onClose } })
  flushSync()
  return onClose
}
const panel = (title: string) => [...document.querySelectorAll('section.board')].find((s) => s.querySelector('h2')?.textContent === title) as HTMLElement | undefined

beforeEach(() => {
  resetState()
  badgeStore.reset()
  closeCard()
  closeFull()
  vi.mocked(invoke).mockReset()
  vi.mocked(invoke).mockImplementation((async () => undefined) as never)
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

describe('FullProfile', () => {
  it('the fade watches a stable wrapper, so a card that mounts later is seen too (#727)', () => {
    const observed: Element[] = []
    const checks: (() => void)[] = []
    const had = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) { checks.push(cb) }
      observe(el: Element) { observed.push(el) }
      disconnect() {}
    } as never
    try {
      // nobody known yet and nothing cached: no card, only the wrapper (the load never answers here)
      vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
      app.state = { ...emptyState(), me: alex, people: { U1: { user: alex, online: true, last_seen_at: null } } } as never
      cmp = mount(FullProfile, { target: document.body, props: { userId: 'U2', serverId: null, onClose: vi.fn() } })
      flushSync()
      const left = document.querySelector<HTMLElement>('.left')!
      const inner = left.querySelector<HTMLElement>('.left-in')!
      expect(inner.querySelector('.card')).toBeNull()
      expect(observed).toContain(left)
      expect(observed).toContain(inner)
      // the profile arrives and the card mounts inside the same wrapper, which the observer already watches
      app.state = { ...app.state, profiles: { U2: profile() } }
      flushSync()
      expect(inner.querySelector('.card')).not.toBeNull()
      expect(left.querySelector('.left-in')).toBe(inner)
      Object.defineProperty(left, 'scrollHeight', { configurable: true, get: () => 900 })
      Object.defineProperty(left, 'clientHeight', { configurable: true, get: () => 500 })
      checks.forEach((c) => c())
      flushSync()
      expect(left.hasAttribute('data-more')).toBe(true)
    } finally {
      globalThis.ResizeObserver = had
    }
  })

  it('the card column fades at its foot only while more of it lies below (#727)', () => {
    show()
    const left = document.querySelector<HTMLElement>('.left')!
    expect(left.classList.contains('scroll-quiet')).toBe(true)
    expect(left.hasAttribute('data-more')).toBe(false) // jsdom: nothing overflows
    let top = 0
    Object.defineProperty(left, 'scrollHeight', { configurable: true, get: () => 900 })
    Object.defineProperty(left, 'clientHeight', { configurable: true, get: () => 500 })
    Object.defineProperty(left, 'scrollTop', { configurable: true, get: () => top })
    left.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(left.hasAttribute('data-more')).toBe(true)
    top = 400
    left.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(left.hasAttribute('data-more')).toBe(false)
  })

  it("the card's name effect plays briefly (it rests after a few seconds on WebKitGTK, the Linux stutter)", () => {
    show()
    const name = document.querySelector('.card .name')!
    expect(name.classList.contains('fx-play')).toBe(true)
    expect(name.classList.contains('fx-brief')).toBe(true)
  })

  it('shows stats totals', () => {
    show()
    const s = panel('Stats')!.textContent!
    expect(s).toContain('Voice')
    expect(s).toContain('2.5 h')
    expect(s).toContain('Member since')
    expect(s).toContain('Oct 3, 2026')
    expect(document.querySelector('.card.full')).not.toBeNull()
    expect(calls('get_profile')).toHaveLength(0) // cached: no refetch
  })

  it('hides the stat rows the owner switched off', () => {
    show(profile({ stats: { ...profile().stats, shown: ['steam_completion'] } }))
    // nothing else to show: no empty "Stats" heading either (#729)
    expect(panel('Stats')).toBeUndefined()
    expect(document.body.textContent).not.toContain('Invalid Date')
  })

  it('keeps the Stats section when a hidden-voice profile still has a reaction', () => {
    show(profile({ stats: { ...profile().stats, shown: [], top_reaction: '🔥' } }))
    const s = panel('Stats')!.textContent!
    expect(s).toContain('Most-used reaction')
    expect(s).not.toContain('Voice')
  })

  it('shows only the voice row when only voice is shown', () => {
    show(profile({ stats: { ...profile().stats, shown: ['voice'] } }))
    const s = panel('Stats')!.textContent!
    expect(s).toContain('Voice')
    expect(s).not.toContain('Member since')
  })

  it('shows the most-used reaction and times renamed when set', () => {
    show(profile({ stats: { ...profile().stats, top_reaction: '🔥', times_renamed: 3 } }))
    const s = panel('Stats')!
    expect(s.textContent).toContain('Most-used reaction')
    expect(s.querySelector('img')!.getAttribute('alt')).toBe('🔥')
    expect(s.textContent).toContain('Times renamed')
    expect(s.textContent).toContain('3')
  })

  it('hides most-used reaction and times renamed when empty', () => {
    show()
    const s = panel('Stats')!.textContent!
    expect(s).not.toContain('Most-used reaction')
    expect(s).not.toContain('Times renamed')
  })

  it('hides the Name Archive with no rows and lists rows newest first', () => {
    show()
    expect(panel('Name Archive')).toBeUndefined()
    unmount(cmp!)
    cmp = undefined
    show(profile({ name_archive: [
      { server_id: 'S1', name: 'Newer', changed_by: 'U1', changed_at: '2026-10-20T00:00:00Z' },
      { server_id: 'S1', name: 'Older', changed_by: 'U2', changed_at: '2026-10-10T00:00:00Z' },
    ] }))
    const rows = [...panel('Name Archive')!.querySelectorAll('li')]
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Newer')
    expect(rows[0].textContent).toContain('Den')
    expect(rows[0].textContent).toContain('by alex')
    expect(rows[0].textContent).toContain('Oct 20, 2026')
    expect(rows[1].textContent).toContain('Older')
  })

  it("who made a change: their name opens their full profile here, and right-click their person menu (#335)", () => {
    const onClose = show(profile({ name_archive: [{ server_id: 'S1', name: 'Newer', changed_by: 'U1', changed_at: '2026-10-20T00:00:00Z' }] }))
    const by = panel('Name Archive')!.querySelector<HTMLButtonElement>('button.by')!
    expect(by.textContent).toBe('alex')
    by.click()
    expect(profileUi.full).toEqual({ userId: 'U1', serverId: 'S1' })
    closeFull()
    by.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    flushSync()
    const menu = document.querySelector<HTMLElement>('.modal [role="menu"]')!
    expect(menu).not.toBeNull()
    menu.querySelector<HTMLButtonElement>('[data-item="profile"]')!.click()
    flushSync()
    expect(profileUi.full).toEqual({ userId: 'U1', serverId: 'S1' })
    expect(profileUi.card).toBeNull()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    // from the keyboard too
    by.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    flushSync()
    expect(document.querySelector('.modal [role="menu"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('trophy case shows No trophies yet, then badges', () => {
    show()
    expect(panel('Trophy case')!.textContent).toContain('No trophies yet')
    unmount(cmp!)
    cmp = undefined
    show(profile({ badges: [{ key: 'night_owl', earned_at: '2026-10-03T00:00:00Z', first_earner: false, tier: 1, rarity: 'common', first_tiers: [], count: 0, hidden: false, seen: true }] }))
    const t = panel('Trophy case')!
    expect(t.textContent).not.toContain('No trophies yet')
    expect(t.textContent).toContain('Night Owl')
    expect(t.textContent).toContain('Oct 3, 2026')
  })

  it('an unknown badge key gets a readable name', () => {
    show(profile({ badges: [{ key: 'early-bird_2026', earned_at: '2026-10-03T00:00:00Z', first_earner: true, tier: 1, rarity: 'common', first_tiers: [1], count: 0, hidden: false, seen: true }] }))
    expect(panel('Trophy case')!.textContent).toContain('Early Bird 2026')
  })

  it('fetches the profile when it is not cached', async () => {
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile() : undefined)) as never)
    show(null)
    await vi.waitFor(() => expect(calls('get_profile')).toHaveLength(1))
  })

  it('rows identical but for who renamed them are both kept', () => {
    show(profile({ name_archive: [
      { server_id: 'S1', name: 'Same', changed_by: 'U1', changed_at: '2026-10-20T00:00:00Z' },
      { server_id: 'S1', name: 'Same', changed_by: 'U2', changed_at: '2026-10-20T00:00:00Z' },
    ] }))
    expect(panel('Name Archive')!.querySelectorAll('li')).toHaveLength(2)
  })

  describe("in a server: that server's Name Archive, paged (#48)", () => {
    const row = (name: string | null, by: string, at: string) => ({ name, changed_by: by, changed_at: at })
    function inServer(pages: Record<string, unknown>) {
      vi.mocked(invoke).mockImplementation((async (cmd: string, args: { cursor: string | null }) =>
        cmd === 'name_archive' ? pages[args.cursor ?? 'first'] : undefined) as never)
      app.state = {
        ...emptyState(),
        me: alex,
        people: { U1: { user: alex, online: true, last_seen_at: null }, U2: { user: sam, online: true, last_seen_at: null } },
        members: { S1: [{ user: alex, nickname: null }, { user: sam, nickname: 'Big Dog' }] },
        servers: [{ id: 'S1', name: 'Den' }],
        profiles: { U2: profile() },
      } as never
      cmp = mount(FullProfile, { target: document.body, props: { userId: 'U2', serverId: 'S1', onClose: vi.fn() } })
      flushSync()
    }

    it('lists it newest first with the count, resets included, and loads more', async () => {
      inServer({
        first: { entries: [row(null, 'U1', '2026-10-21T00:00:00Z'), row('Big Dog', 'U2', '2026-10-20T00:00:00Z')], total: 3, next_cursor: 'c1' },
        c1: { entries: [row('Pup', 'U1', '2026-10-10T00:00:00Z')], total: 3, next_cursor: null },
      })
      await vi.waitFor(() => expect(panel('Name Archive')).toBeDefined())
      expect(calls('name_archive')[0][1]).toEqual({ serverId: 'S1', userId: 'U2', cursor: null })
      const p = panel('Name Archive')!
      expect(p.textContent).toContain('Renamed 3 times')
      let rows = [...p.querySelectorAll('li')]
      expect(rows).toHaveLength(2)
      expect(rows[0].textContent).toContain('Reset')
      expect(rows[0].textContent).toContain('by alex')
      expect(rows[1].textContent).toContain('Big Dog')
      expect(rows[1].textContent).not.toContain('Den') // one server: not named on every row
      ;[...p.querySelectorAll('button')].find((b) => b.textContent === 'Load more')!.click()
      await vi.waitFor(() => expect(panel('Name Archive')!.querySelectorAll('li')).toHaveLength(3))
      rows = [...panel('Name Archive')!.querySelectorAll('li')]
      expect(rows[2].textContent).toContain('Pup')
      expect([...panel('Name Archive')!.querySelectorAll('button')].some((b) => b.textContent === 'Load more')).toBe(false)
    })

    it('a rename while a page is loading: the reload wins, the stale page is dropped', async () => {
      let stale!: (v: unknown) => void
      let reloaded = false
      vi.mocked(invoke).mockImplementation((async (cmd: string, args: { cursor: string | null }) => {
        if (cmd !== 'name_archive') return undefined
        if (args.cursor === 'c1') return new Promise((r) => (stale = r))
        return reloaded
          ? { entries: [row('Captain', 'U1', '2026-10-22T00:00:00Z'), row('Big Dog', 'U2', '2026-10-20T00:00:00Z')], total: 4, next_cursor: 'c2' }
          : { entries: [row('Big Dog', 'U2', '2026-10-20T00:00:00Z')], total: 3, next_cursor: 'c1' }
      }) as never)
      app.state = {
        ...emptyState(), me: alex,
        people: { U1: { user: alex, online: true, last_seen_at: null }, U2: { user: sam, online: true, last_seen_at: null } },
        members: { S1: [{ user: alex, nickname: null }, { user: sam, nickname: 'Big Dog' }] },
        servers: [{ id: 'S1', name: 'Den' }], profiles: { U2: profile() },
      } as never
      cmp = mount(FullProfile, { target: document.body, props: { userId: 'U2', serverId: 'S1', onClose: vi.fn() } })
      flushSync()
      await vi.waitFor(() => expect(panel('Name Archive')).toBeDefined())
      ;[...panel('Name Archive')!.querySelectorAll('button')].find((b) => b.textContent === 'Load more')!.click()
      await vi.waitFor(() => expect(stale).toBeTypeOf('function'))
      reloaded = true
      app.state = { ...app.state, members: { S1: [{ user: alex, nickname: null }, { user: sam, nickname: 'Captain' }] } }
      flushSync()
      await vi.waitFor(() => expect(panel('Name Archive')!.textContent).toContain('Renamed 4 times'))
      stale({ entries: [row('Pup', 'U1', '2026-10-10T00:00:00Z')], total: 3, next_cursor: null })
      await tick()
      flushSync()
      const rows = [...panel('Name Archive')!.querySelectorAll('li')].map((li) => li.querySelector('.was')!.textContent)
      expect(rows).toEqual(['Captain', 'Big Dog'])
      expect([...panel('Name Archive')!.querySelectorAll('button')].some((b) => b.textContent === 'Load more')).toBe(true)
    })

    it('no renames: no archive panel', async () => {
      inServer({ first: { entries: [], total: 0, next_cursor: null } })
      await vi.waitFor(() => expect(calls('name_archive')).toHaveLength(1))
      flushSync()
      expect(panel('Name Archive')).toBeUndefined()
    })
  })

  it('a server you are not in reads "a server"', () => {
    show(profile({ name_archive: [{ server_id: 'S9', name: 'Elsewhere', changed_by: 'U2', changed_at: '2026-10-20T00:00:00Z' }] }))
    expect(panel('Name Archive')!.querySelector('li')!.textContent).toContain('a server')
  })

  it('restyles live on a ProfileUpdated', () => {
    show()
    const styled = { ...sam, style: { font: 'fredoka', colors: ['#a3d8ff'] } }
    const card = { ...profile().card, bio: 'new bio', theme_top: '#8a3cff', theme_bottom: '#ff8a2a' }
    app.state = applyEvent(app.state, { t: 'ProfileUpdated', d: { user: styled, card } }, 0)
    flushSync()
    expect(document.querySelector('.card .name')!.getAttribute('style')).toContain('Fredoka')
    expect(document.querySelector('.bio')!.textContent).toContain('new bio')
    expect((document.querySelector('.modal') as HTMLElement).style.getPropertyValue('--glow-top')).toBe('#8a3cff')
    expect(panel('Stats')!.textContent).toContain('2.5 h') // stats kept
  })

  it('a failed load with nothing cached offers Retry', async () => {
    vi.mocked(invoke).mockImplementation((async (cmd: string) => { if (cmd === 'get_profile') throw 'offline' }) as never)
    show(null)
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('offline'))
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile() : undefined)) as never)
    const retry = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!
    retry.click()
    await vi.waitFor(() => expect(panel('Stats')).toBeDefined())
    expect(calls('get_profile')).toHaveLength(2)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it('the board background is the theme\'s tinted surface', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(__dirname, 'FullProfile.svelte'), 'utf8')
    const modal = /\.modal \{([^}]*)\}/.exec(src)![1]
    expect(modal).toContain('background: linear-gradient(var(--card-top), var(--card-bottom))')
    expect(modal).not.toContain('var(--bg-1)')
  })

  it('Escape closes', () => {
    const onClose = show()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalled()
  })
})

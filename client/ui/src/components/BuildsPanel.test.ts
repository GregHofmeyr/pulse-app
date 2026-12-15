// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'
import type { Build } from '../lib/protocol/Build'
import type { BuildFacets } from '../lib/protocol/BuildFacets'
import { FakeIntersectionObserver, fakeMatchMedia } from '../lib/testMotion'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args), convertFileSrc: (s: string) => s }))
const listeners = new Map<string, (e: { payload: unknown }) => void>()
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    listeners.set(name, fn)
    return () => {}
  },
}))
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import BuildsChannel from './BuildsChannel.svelte'
import { app, handleReady, startListening, ui } from '../lib/store.svelte'
import { applyEvent, applyReady, emptyState } from '../lib/state'
import { testMe, testReady } from '../lib/testReady'
import { chooseOption, selectLabels, selectTrigger, selectValue } from './selectHarness'
import { nextTask } from '../lib/testSettle'

const DAY = 86_400_000
const ready = () =>
  testReady([{ id: 'B1', server_id: 'S1', kind: 'builds', name: 'raven-builds', position: 0 }], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }] }],
    games: [
      { id: 'G1', server_id: 'S1', name: 'The First Descendant', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' },
      { id: 'G2', server_id: 'S1', name: 'Warframe', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' },
    ],
  })

const build = (id: string, b: Partial<Build> = {}): Message => ({
  id, channel_id: 'B1', author_id: 'U1', kind: 'normal', content: '', reply_to_id: null,
  created_at: '2026-10-01T10:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null,
  quote: null, qoty_card: null, embeds: [], clip: null,
  build: {
    title: `Build ${id}`, title_auto: false, game_id: 'G1', game_guessed: false, link: null, notes: null, quick_drop: false,
    updated_at: null, archived_at: null, archived_by: null, reply_count: 0, last_reply_id: null, replies_seen: null, ...b,
  },
})

const live = [build('M003'), build('M002', { game_id: 'G2' }), build('M001')]
const old = build('M000', { archived_at: '2026-10-05T00:00:00.000Z', archived_by: 'U1' })
const counts = (live: number, all: number): Record<string, BuildFacets> => ({
  false: { total: live, games: [{ game_id: 'G1', count: live - 1 }, { game_id: 'G2', count: 1 }] },
  true: { total: all, games: [{ game_id: 'G1', count: all - 1 }, { game_id: 'G2', count: 1 }] },
})
let facets = counts(3, 4)
/** `build_facets` fails while this says so (by its `archived` argument). */
let facetsFail: (archived: boolean) => boolean = () => false
let bulk: (body: { game_id: string | null; before: string; dry_run: boolean }) => unknown = () => ({ builds: [], archived: 0 })

let cmp: ReturnType<typeof mount> | undefined
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd)
const order = () => [...document.querySelectorAll<HTMLElement>('[data-build-id]')].map((e) => e.dataset.buildId)
const panel = () => document.querySelector<HTMLElement>('.builds-panel')
const gameRow = (name: string) => [...panel()!.querySelectorAll<HTMLButtonElement>('.games button')].find((b) => b.querySelector('.name')?.textContent === name)!
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)
const calendar = () => panel()!.querySelector<HTMLButtonElement>('.when .cal')!
/** A day in last month (always in the past), as the picker writes it. */
const prevMonthDay = (d: number) => {
  const t = new Date()
  const m = new Date(t.getFullYear(), t.getMonth() - 1, d)
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}-${String(m.getDate()).padStart(2, '0')}`
}
/** Opens the calendar, goes back a month and clicks `day`. */
function pickDay(day: string) {
  calendar().click()
  flushSync()
  document.querySelector<HTMLButtonElement>('.date-picker [aria-label="Previous month"]')!.click()
  flushSync()
  document.querySelector<HTMLButtonElement>(`.date-picker [data-day="${day}"]`)!.click()
  flushSync()
}
const showArchived = () => panel()!.querySelector<HTMLInputElement>('input[type=checkbox]')!

beforeEach(() => {
  invoke.mockReset()
  try { localStorage.clear() } catch { /* none */ }
  bulk = () => ({ builds: [], archived: 0 })
  facets = counts(3, 4)
  facetsFail = () => false
  ui.notice = null
  invoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = (args ?? {}) as Record<string, unknown>
    if (cmd === 'list_builds') return [...live, ...(a.archived ? [old] : [])].filter((m) => !a.game || m.build!.game_id === a.game)
    if (cmd === 'build_facets') {
      if (facetsFail(!!a.archived)) throw new Error('offline')
      return facets[String(a.archived)]
    }
    if (cmd === 'bulk_archive_builds') return bulk(a.body as never)
    return undefined
  })
  app.state = applyReady(emptyState(), ready())
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

async function show() {
  cmp = mount(BuildsChannel, { target: document.body, props: { channelId: 'B1', serverId: 'S1' } })
  flushSync()
  await nextTask()
  flushSync()
}

describe('BuildsPanel', () => {
  it('clicking a game filters the view', async () => {
    await show()
    expect(panel()).not.toBeNull()
    const rows = [...panel()!.querySelectorAll<HTMLButtonElement>('.games button')].map((b) => [b.querySelector('.name')?.textContent, b.querySelector('.n')?.textContent])
    expect(rows).toEqual([['All games', '3'], ['The First Descendant', '2'], ['Warframe', '1']])
    expect(gameRow('All games').getAttribute('aria-pressed')).toBe('true')
    gameRow('Warframe').click()
    await nextTask()
    flushSync()
    expect(calls('list_builds').at(-1)![1]).toMatchObject({ game: 'G2' })
    expect(order()).toEqual(['M002'])
    expect(document.querySelector('.builds-head h2')?.textContent).toBe('Warframe')
    expect(document.querySelector('.builds-head .count')?.textContent).toBe('1 build')
    gameRow('All games').click()
    await nextTask()
    flushSync()
    expect(order()).toEqual(['M003', 'M002', 'M001'])
  })

  it('Show archived is the shared on/off switch, not a custom tick box', async () => {
    await show()
    const box = showArchived()
    // the app-wide switch from app.css, the same markup as Inbox filters' "Only unread"
    expect(box.matches('input[type="checkbox"][role="switch"].switch')).toBe(true)
    expect(box.closest('label')?.textContent?.trim()).toBe('Show archived')
    // no local sizing or accent left to fight the shared rule
    const src = readFileSync(resolve(__dirname, 'BuildsPanel.svelte'), 'utf8')
    expect(src).not.toMatch(/accent-color/)
    expect(src).not.toMatch(/\.check input/)
  })

  it('sections: shared headers, a divider between each, nothing loose', async () => {
    await show()
    const kids = [...panel()!.children]
    // Games | Sort | Show archived | Archive old builds, each its own section, a separator between each
    expect(kids.map((k) => (k.matches('[role=separator]') ? 'sep' : k.tagName.toLowerCase()))).toEqual(['section', 'sep', 'section', 'sep', 'section', 'sep', 'section'])
    for (const s of kids.filter((k) => k.matches('[role=separator]'))) expect(s.classList.contains('sep')).toBe(true)
    // section headers are the app's shared .menu-label, the MemberList group-header look
    expect([...panel()!.querySelectorAll('h3')].map((h) => [h.textContent, h.classList.contains('menu-label')])).toEqual([['Games', true], ['Sort', true], ['Archive old builds', true]])
    expect(kids[4].querySelector('input.switch')).not.toBeNull()
    // Archive old builds: each control labelled, stacked, full width
    const bulk = kids[6]
    expect([...bulk.querySelectorAll('.field-label')].map((l) => l.textContent)).toEqual(['Game', 'Saved before'])
  })

  it('panel CSS: one inset for every row and label, the settings divider token, full-width controls', () => {
    // the panel and its Games are the shared GameFilterPanel / FilterList (#663); Builds adds the switch row
    const read = (f: string) => readFileSync(resolve(__dirname, f), 'utf8').split('<style>')[1]
    const shellCss = read('GameFilterPanel.svelte')
    const listCss = read('FilterList.svelte')
    const panelCss = read('BuildsPanel.svelte')
    const bulkCss = read('BulkArchive.svelte')
    const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? ''
    expect(rule(shellCss, '.filter-panel')).toMatch(/--inset: 10px/)
    // headers, game rows, the switch row and the field labels all put their text on the same edge
    for (const [css, sel] of [[listCss, 'h3'], [listCss, '.list button'], [panelCss, '.check'], [bulkCss, 'h3'], [bulkCss, '.field-label']] as const)
      expect(rule(css, sel), sel).toMatch(/padding-inline: var\(--inset\)|padding: [^;]*var\(--inset\)/)
    // the divider is Settings' row/sidebar rule
    expect(rule(shellCss, '.filter-panel > :global(.sep)')).toMatch(/background: var\(--line-soft\)/)
    // the same vertical rhythm for every section
    expect(rule(shellCss, '.filter-panel > :global(section)')).toMatch(/padding-block: 14px/)
    expect(rule(bulkCss, '.bulk')).not.toMatch(/padding/) // takes the panel's section rule
    expect(rule(bulkCss, '.when')).toMatch(/grid-template-columns: 1fr 1fr/)
    expect(rule(bulkCss, '.go')).toMatch(/width: 100%/)
  })

  it('counts follow Show archived', async () => {
    await show()
    showArchived().click()
    await nextTask()
    flushSync()
    expect(calls('build_facets').at(-1)![1]).toEqual({ channelId: 'B1', archived: true })
    expect(gameRow('All games').querySelector('.n')?.textContent).toBe('4')
    expect(gameRow('The First Descendant').querySelector('.n')?.textContent).toBe('3')
    // the archived build shows, greyed with its badge
    expect(order()).toEqual(['M003', 'M002', 'M001', 'M000'])
    const card = document.querySelector<HTMLElement>('[data-build-id="M000"]')!
    expect(card.classList.contains('archived')).toBe(true)
    expect([...card.querySelectorAll('.badge')].map((b) => b.textContent)).toContain('ARCHIVED')
  })

  it('the bulk archive preview lists what it will archive before confirming', async () => {
    bulk = (b) => ({ builds: b.dry_run ? [{ message_id: 'M001', title: 'Build M001', game_id: 'G1', created_at: '2026-08-01T00:00:00Z' }, { message_id: 'M003', title: 'Build M003', game_id: 'G1', created_at: '2026-08-02T00:00:00Z' }] : [], archived: b.dry_run ? 0 : 2 })
    await show()
    const game = selectTrigger('Game to archive')!
    expect(selectLabels(game)).toEqual(['All games', 'The First Descendant', 'Warframe'])
    expect(selectValue(game)).toBe('')
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    const body = (calls('bulk_archive_builds')[0][1] as { body: { game_id: string | null; before: string; dry_run: boolean } }).body
    expect(body.dry_run).toBe(true)
    expect(body.game_id).toBeNull()
    // 30 days ago by default
    expect(Math.abs(Date.parse(body.before) - (Date.now() - 30 * DAY))).toBeLessThan(60_000)
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
    expect(dialog.textContent).toContain('2 builds')
    expect([...dialog.querySelectorAll('li')].map((l) => l.textContent?.trim())).toEqual(['Build M001', 'Build M003'])
    expect(calls('bulk_archive_builds')).toHaveLength(1) // nothing archived yet
  })

  it('the confirm sends the same filter without dry run', async () => {
    bulk = (b) => ({ builds: [{ message_id: 'M001', title: 'Build M001', game_id: 'G1', created_at: '2026-08-01T00:00:00Z' }], archived: b.dry_run ? 0 : 1 })
    await show()
    gameRow('The First Descendant').click()
    await nextTask()
    flushSync()
    // the dropdown follows the selected game; 90 days ago
    expect(selectValue(selectTrigger('Game to archive')!)).toBe('G1')
    button('90 days ago')!.click()
    flushSync()
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    button('Archive 1 build')!.click()
    await nextTask()
    flushSync()
    const [dry, real] = calls('bulk_archive_builds').map((c) => (c[1] as { body: { game_id: string | null; before: string; dry_run: boolean } }).body)
    expect(dry).toMatchObject({ game_id: 'G1', dry_run: true })
    expect(Math.abs(Date.parse(dry.before) - (Date.now() - 90 * DAY))).toBeLessThan(60_000)
    expect(real).toEqual({ ...dry, dry_run: false })
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(ui.notice).toBe('Archived 1 build')
  })

  it('a date picked archives builds saved before the start of that local day', async () => {
    bulk = () => ({ builds: [], archived: 0 })
    await show()
    chooseOption(selectTrigger('Game to archive')!, 'G2')
    pickDay(prevMonthDay(1))
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    const body = (calls('bulk_archive_builds')[0][1] as { body: { game_id: string | null; before: string } }).body
    expect(body.game_id).toBe('G2')
    const d = new Date()
    expect(body.before).toBe(new Date(d.getFullYear(), d.getMonth() - 1, 1).toISOString())
  })

  it("a non-owner's preview counts only their own builds (renders what the server returns)", async () => {
    bulk = () => ({ builds: [], archived: 0 })
    await show()
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    const none = button('No builds match')!
    expect(none.disabled).toBe(true)
    // changing what it matches asks again
    button('90 days ago')!.click()
    flushSync()
    expect(button('Archive matching builds…')).toBeDefined()
  })

  it('chips: the calendar is pressed once a day is picked and shows it; 30 or 90 days un-presses it', async () => {
    await show()
    const cal = calendar()
    // a calendar chip in the same row as the day chips, styled as one
    expect(cal.closest('.when')).toBe(button('30 days ago')!.closest('.when'))
    expect(cal.classList.contains('toggle-chip')).toBe(true)
    expect(document.querySelector('.bulk input[type=date]')).toBeNull()
    expect(cal.getAttribute('aria-pressed')).toBe('false')
    expect(button('30 days ago')!.getAttribute('aria-pressed')).toBe('true')
    const day = prevMonthDay(1)
    pickDay(day)
    expect(cal.getAttribute('aria-pressed')).toBe('true')
    expect(button('30 days ago')!.getAttribute('aria-pressed')).toBe('false')
    expect(button('90 days ago')!.getAttribute('aria-pressed')).toBe('false')
    const [y, m] = day.split('-').map(Number)
    const label = `Before 1 ${new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'short' })}`
    expect(cal.getAttribute('data-tip')).toBe(label)
    expect(cal.getAttribute('aria-label')).toBe(`Pick a day: ${label}`)
    // the picker closed and the focus came back to the chip
    expect(document.querySelector('.date-picker')).toBeNull()
    expect(document.activeElement).toBe(cal)
    button('90 days ago')!.click()
    flushSync()
    expect(cal.getAttribute('aria-pressed')).toBe('false')
    expect(cal.getAttribute('aria-label')).toBe('Pick a day')
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    const body = (calls('bulk_archive_builds')[0][1] as { body: { before: string } }).body
    expect(Math.abs(Date.parse(body.before) - (Date.now() - 90 * DAY))).toBeLessThan(60_000)
  })

  it('the calendar opens on a click, marks today, disables later days, and Escape closes it back to the chip', async () => {
    await show()
    calendar().click()
    flushSync()
    const picker = document.querySelector<HTMLElement>('.date-picker')!
    expect(picker).not.toBeNull()
    expect(calendar().getAttribute('aria-expanded')).toBe('true')
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const now = new Date()
    expect(picker.querySelector(`[data-day="${fmt(now)}"]`)!.getAttribute('aria-current')).toBe('date')
    const future = picker.querySelector<HTMLButtonElement>(`[data-day="${fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))}"]`)
    if (future) expect(future.disabled).toBe(true) // absent only when today ends the grid's last week
    ;(document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(document.querySelector('.date-picker')).toBeNull()
    expect(document.activeElement).toBe(calendar())
  })

  it('no matches is announced', async () => {
    await show()
    expect(document.querySelector('.bulk [role=status]')?.textContent?.trim() ?? '').toBe('')
    button('Archive matching builds…')!.click()
    await nextTask()
    flushSync()
    expect(document.querySelector('.bulk [role=status]')?.textContent?.trim()).toBe('No builds match. Try another game or an earlier day.')
  })

  it('the panel collapses and stays collapsed', async () => {
    await show()
    const toggle = document.querySelector<HTMLButtonElement>('.builds-head button[aria-label="Hide games panel"]')!
    // the toggle is the header's rightmost control
    expect(toggle.parentElement!.lastElementChild).toBe(toggle)
    // a collapsible region's toggle (#663): expanded, pointing at the panel; not a pressed button
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.hasAttribute('aria-pressed')).toBe(false)
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBe(panel())
    toggle.click()
    flushSync()
    expect(panel()).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.hasAttribute('aria-controls')).toBe(false) // never points at nothing
    unmount(cmp!)
    await show()
    expect(panel()).toBeNull()
    document.querySelector<HTMLButtonElement>('.builds-head button[aria-label="Show games panel"]')!.click()
    flushSync()
    expect(panel()).not.toBeNull()
  })
})

describe('BuildsChannel counts', () => {
  const total = () => gameRow('All games').querySelector('.n')?.textContent
  const added = (id: string) => ({ t: 'MessageCreated' as const, d: { message: build(id), nonce: null } })
  const toggleArchived = async () => {
    showArchived().click()
    await nextTask()
    flushSync()
  }

  it('coming back to a channel after a build was added elsewhere shows the new count', async () => {
    await show()
    expect(total()).toBe('3')
    unmount(cmp!)
    cmp = undefined
    // a build lands while another channel is open
    app.state = applyEvent(app.state, added('M004'), Date.now())
    facets = counts(4, 5)
    await show()
    expect(total()).toBe('4')
  })

  it('after Show archived was on and off, a build change refetches the archived counts too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      cmp = mount(BuildsChannel, { target: document.body, props: { channelId: 'B1', serverId: 'S1' } })
      flushSync()
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      const toggle = async () => {
        showArchived().click()
        flushSync()
        await vi.advanceTimersByTimeAsync(0)
        flushSync()
      }
      await toggle()
      expect(total()).toBe('4')
      await toggle()
      expect(total()).toBe('3')
      await startListening()
      facets = counts(4, 5)
      const asked = calls('build_facets').length
      listeners.get('pulse://event')!({ payload: added('M004') })
      flushSync()
      // the counts held stay on screen until the fresh ones land, a second later
      await vi.advanceTimersByTimeAsync(500)
      flushSync()
      expect(total()).toBe('3')
      expect(calls('build_facets')).toHaveLength(asked)
      await vi.advanceTimersByTimeAsync(500)
      flushSync()
      expect(total()).toBe('4')
      await toggle()
      expect(total()).toBe('5')
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts follow the search (#664): asked with its words, the last ones held meanwhile, thrown away after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let release: (() => void) | null = null
      const raven: BuildFacets = { total: 1, games: [{ game_id: 'G2', count: 1 }] }
      invoke.mockImplementation(async (cmd: string, args?: unknown) => {
        const a = (args ?? {}) as Record<string, unknown>
        if (cmd === 'list_builds') return a.q ? [live[1]] : live
        if (cmd === 'build_facets') return a.q ? new Promise((r) => (release = () => r(raven))) : facets[String(a.archived)]
        return undefined
      })
      cmp = mount(BuildsChannel, { target: document.body, props: { channelId: 'B1', serverId: 'S1' } })
      flushSync()
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      expect(total()).toBe('3')
      const box = document.querySelector<HTMLInputElement>('.builds-head input[type=search]')!
      box.value = ' raven '
      box.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(300)
      flushSync()
      expect(calls('build_facets').at(-1)![1]).toEqual({ channelId: 'B1', archived: false, q: 'raven' })
      // the whole channel's counts stay on screen until the search's land
      expect(total()).toBe('3')
      release!()
      await vi.advanceTimersByTimeAsync(0)
      flushSync()
      const rows = [...panel()!.querySelectorAll<HTMLButtonElement>('.games button')].map((b) => [b.querySelector('.name')?.textContent, b.querySelector('.n')?.textContent])
      expect(rows).toEqual([['All games', '1'], ['Warframe', '1']])
      expect(Object.keys(app.state.buildFacets)).toContain('B1|0|raven')
      // words cleared: the whole channel's counts again (still held, not asked for), the search's thrown away
      const asked = calls('build_facets').length
      box.value = ''
      box.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(300)
      flushSync()
      expect(total()).toBe('3')
      expect(calls('build_facets')).toHaveLength(asked)
      expect(Object.keys(app.state.buildFacets)).toEqual(['B1|0'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed count fetch does not stop the other variant loading', async () => {
    facetsFail = (archived) => !archived
    await show()
    expect(total()).toBe('')
    await toggleArchived()
    expect(calls('build_facets').at(-1)![1]).toEqual({ channelId: 'B1', archived: true })
    expect(total()).toBe('4')
    // and back: the live counts are asked for again
    facetsFail = () => false
    await toggleArchived()
    expect(total()).toBe('3')
  })

  it('a failed count fetch is tried again after a reconnect', async () => {
    facetsFail = () => true
    await show()
    expect(total()).toBe('')
    const asked = calls('build_facets').length
    facetsFail = () => false
    handleReady(ready())
    await nextTask()
    flushSync()
    expect(calls('build_facets').length).toBeGreaterThan(asked)
    expect(total()).toBe('3')
  })
})

describe('Tags (#624)', () => {
  const tagged = [build('M003', { tags: ['Boss', 'farming'] }), build('M002', { game_id: 'G2', tags: ['Boss'] }), build('M001', { tags: ['farming'] })]
  /** The server's counts for the view asked (`game`, `tags`), as the route counts them. */
  function serverFacets(a: Record<string, unknown>): BuildFacets {
    const picked = (a.tags as string[] | undefined) ?? []
    const has = (m: Message) => picked.every((k) => m.build!.tags!.some((t) => t.toLowerCase() === k))
    const inView = tagged.filter(has)
    const forTags = inView.filter((m) => !a.game || m.build!.game_id === a.game)
    const tally = new Map<string, number>()
    for (const m of forTags) for (const t of m.build!.tags!) tally.set(t, (tally.get(t) ?? 0) + 1)
    const tags = [...tally].map(([name, count]) => ({ key: name.toLowerCase(), name, count })).sort((x, y) => y.count - x.count || x.key.localeCompare(y.key))
    for (const k of picked) if (!tags.some((t) => t.key === k)) tags.push({ key: k, name: k, count: 0 })
    const games = ['G1', 'G2'].map((g) => ({ game_id: g, count: inView.filter((m) => m.build!.game_id === g).length })).filter((g) => g.count)
    return { total: inView.length, games, tags }
  }
  const tagRows = () => [...panel()!.querySelectorAll<HTMLButtonElement>('.tag-filter .list button')].map((b) => [b.querySelector('.name')?.textContent, b.querySelector('.n')?.textContent, b.getAttribute('aria-pressed')])
  const tagRow = (name: string) => [...panel()!.querySelectorAll<HTMLButtonElement>('.tag-filter .list button')].find((b) => b.querySelector('.name')?.textContent === name)!
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await nextTask()
      flushSync()
    }
  }

  beforeEach(() => {
    Element.prototype.scrollTo = () => {}
    invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = (args ?? {}) as Record<string, unknown>
      if (cmd === 'list_replies' || cmd === 'attachment_urls') return []
      const picked = (a.tags as string[] | undefined) ?? []
      if (cmd === 'list_builds') return tagged.filter((m) => (!a.game || m.build!.game_id === a.game) && picked.every((k) => m.build!.tags!.some((t) => t.toLowerCase() === k)))
      if (cmd === 'build_facets') return serverFacets(a)
      return undefined
    })
  })

  it('lists the tags in view under Games, most used first; picking them narrows the view (AND) and the counts', async () => {
    await show()
    // its own section right under Games, behind the panel's rule
    const kids = [...panel()!.children]
    expect(kids[1].matches('.sep')).toBe(true)
    expect(kids[2].matches('section.tag-filter')).toBe(true)
    expect(kids[2].querySelector('h3.menu-label')?.textContent).toBe('Tags')
    expect(tagRows()).toEqual([['#Boss', '2', 'false'], ['#farming', '2', 'false']])
    tagRow('#Boss').click()
    await settle()
    expect(calls('list_builds').at(-1)![1]).toMatchObject({ tags: ['boss'] })
    expect(calls('build_facets').at(-1)![1]).toMatchObject({ tags: ['boss'] })
    expect(order()).toEqual(['M003', 'M002'])
    // the header names the filter, so it's seen with the panel closed
    expect(document.querySelector('.builds-head h2')?.textContent).toBe('All games · #Boss')
    // the games follow the picked tag; the other tags follow it too
    expect(gameRow('All games').querySelector('.n')?.textContent).toBe('2')
    expect(tagRows()).toEqual([['#Boss', '2', 'true'], ['#farming', '1', 'false']])
    tagRow('#farming').click()
    await settle()
    expect(calls('list_builds').at(-1)![1]).toMatchObject({ tags: ['boss', 'farming'] })
    expect(order()).toEqual(['M003'])
    expect(document.querySelector('.builds-head h2')?.textContent).toBe('All games · #Boss #farming')
    // Clear unpicks them all
    panel()!.querySelector<HTMLButtonElement>('.tag-filter .clear')!.click()
    await settle()
    expect(order()).toEqual(['M003', 'M002', 'M001'])
    expect(panel()!.querySelector('.tag-filter .clear')).toBeNull()
    // a game: the tags are counted among its builds
    gameRow('Warframe').click()
    await settle()
    expect(calls('build_facets').at(-1)![1]).toMatchObject({ game: 'G2' })
    expect(tagRows()).toEqual([['#Boss', '1', 'false']])
    tagRow('#Boss').click()
    await settle()
    expect(order()).toEqual(['M002'])
    expect(document.querySelector('.builds-head h2')?.textContent).toBe('Warframe · #Boss')
  })

  it('shows the top 12, then "Show all (N)"; a picked tag past them keeps its row', async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ key: `t${String(i).padStart(2, '0')}`, name: `t${String(i).padStart(2, '0')}`, count: 20 - i }))
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_builds') return []
      if (cmd === 'build_facets') return { total: 0, games: [], tags: many }
      return undefined
    })
    await show()
    expect(tagRows()).toHaveLength(12)
    const more = panel()!.querySelector<HTMLButtonElement>('.tag-filter .more')!
    expect(more.textContent).toBe('Show all (15)')
    more.click()
    flushSync()
    expect(tagRows()).toHaveLength(15)
    tagRow('#t14').click()
    await settle()
    panel()!.querySelector<HTMLButtonElement>('.tag-filter .more')!.click() // Show fewer
    flushSync()
    expect(tagRows().map((r) => r[0])).toContain('#t14')
    expect(tagRows()).toHaveLength(13)
  })

  it('a server older than tags (no `tags` in its counts) shows no Tags section', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_builds') return live
      if (cmd === 'build_facets') return { total: 3, games: [] }
      return undefined
    })
    await show()
    expect(panel()!.querySelector('.tag-filter')).toBeNull()
  })

  it('cards and rows show the tags as muted #text on one line, cut rather than spilling', async () => {
    await show()
    const card = document.querySelector<HTMLElement>('[data-build-id="M003"]')!
    expect(card.querySelector('.build-tags')?.textContent).toBe('#Boss  #farming')
    expect(card.querySelector('.build-tags button')).toBeNull()
    const css = readFileSync(resolve(__dirname, 'BuildTags.svelte'), 'utf8').split('<style>')[1]
    const rule = css.match(/\.build-tags \{([^}]*)\}/)![1]
    for (const r of [/overflow: hidden/, /text-overflow: ellipsis/, /min-width: 0/, /white-space: pre/]) expect(rule).toMatch(r)
    // no pill: no background or border
    expect(rule).not.toMatch(/background|border/)
  })

  it('a tag clicked on a build page shows the browse view filtered by it', async () => {
    await show()
    document.querySelector<HTMLButtonElement>('[data-build-id="M001"] button.open')!.click()
    await settle()
    const link = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="build-page"] .tag-link')]
    expect(link.map((b) => b.textContent)).toEqual(['#farming'])
    link[0].click()
    await settle()
    expect(document.querySelector('[data-testid="build-page"]')).toBeNull()
    expect(calls('list_builds').at(-1)![1]).toMatchObject({ tags: ['farming'] })
    expect(order()).toEqual(['M003', 'M001'])
  })
})

// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomEmoji } from '../lib/protocol/CustomEmoji'
import type { Server } from '../lib/protocol/Server'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }))

import EmojiPicker from './EmojiPicker.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { byShortcode, standard } from '../lib/emoji'
import { spriteOf } from '../lib/emojiSprites'

const servers: Server[] = [
  { id: 'S1', name: 'Main', icon_hash: null },
  { id: 'S2', name: 'Other', icon_hash: null },
]
const custom = (id: string, server_id: string, name: string, hash: string | null = 'h' + id): CustomEmoji => ({
  id, server_id, name, hash, still_hash: null, animated: false, added_by: null, created_at: '2026-10-01T00:00:00.000Z',
})

let cmp: ReturnType<typeof mount> | undefined
const scrollIntoView = vi.fn()
const onPick = vi.fn()
const onClose = vi.fn()

/** Frames asked for (the picker mounts most of its cells a frame after it opens, #180). */
let frames: FrameRequestCallback[] = []
function runFrames() {
  for (let i = 0; i < 5 && frames.length; i++) {
    const fs = frames
    frames = []
    for (const f of fs) f(0)
  }
  flushSync()
}
/** Opens the picker with all its cells mounted, unless `settle` is false (just opened). */
function open(memberOf = new Set(['S1']), settle = true) {
  cmp = mount(EmojiPicker, { target: document.body, props: { onPick, onClose, servers, memberOf } })
  flushSync()
  if (settle) runFrames()
}
const key = (el: Element, k: string) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
  flushSync()
}
const search = () => document.querySelector('.search') as HTMLInputElement
const type = (v: string) => {
  search().value = v
  search().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const cells = () => [...document.querySelectorAll('.cell')]

beforeEach(() => {
  app.state = emptyState()
  Element.prototype.scrollIntoView = scrollIntoView
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  localStorage.clear()
  onPick.mockClear(); onClose.mockClear(); scrollIntoView.mockClear()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('EmojiPicker', () => {
  it('shift_mousedown_on_a_cell_does_not_extend_a_text_selection', () => {
    open()
    const shift = new MouseEvent('mousedown', { bubbles: true, cancelable: true, shiftKey: true })
    cells()[0].dispatchEvent(shift)
    expect(shift.defaultPrevented).toBe(true)
    // a plain press keeps its default (focus moves to the cell as usual)
    const plain = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    cells()[0].dispatchEvent(plain)
    expect(plain.defaultPrevented).toBe(false)
  })

  it('search_filters_and_enter_picks_first', () => {
    open()
    type('thumbs')
    key(search(), 'Enter')
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][0].u).toBe('👍')
  })

  it('rail_click_scrolls_to_section', async () => {
    open()
    const btn = document.querySelector('[data-rail="group:objects"]') as HTMLElement
    btn.click()
    await tick()
    expect(scrollIntoView).toHaveBeenCalled()
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(document.querySelector('[data-section="group:objects"]'))
  })

  it('arrows_move_highlight', () => {
    open()
    const second = cells()[1].getAttribute('data-key')
    key(search(), 'ArrowRight')
    key(search(), 'Enter')
    expect(onPick.mock.calls[0][0].u).toBe(second)
  })

  it('escape_closes', () => {
    open()
    key(search(), 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('custom_from_non_member_servers_hidden', () => {
    app.state = {
      ...emptyState(),
      customEmoji: { a: custom('a', 'S1', 'mine'), b: custom('b', 'S2', 'theirs'), c: custom('c', 'S1', 'gone', null) },
    }
    open()
    const keys = cells().map((c) => c.getAttribute('data-key'))
    expect(keys).toContain('custom:a')
    expect(keys).not.toContain('custom:b')
    expect(keys).not.toContain('custom:c')
    expect(document.querySelector('[data-rail="server:S2"]')).toBeNull()
    expect(document.querySelector('[data-rail="server:S1"]')).not.toBeNull()
  })

  it('frequently_used_first', () => {
    app.state = { ...emptyState(), frequentEmoji: ['🔥', 'custom:a'], customEmoji: { a: custom('a', 'S1', 'mine') } }
    open()
    const first = document.querySelector('section')!
    expect(first.getAttribute('data-section')).toBe('frequent')
    expect([...first.querySelectorAll('.cell')].map((c) => c.getAttribute('data-key'))).toEqual(['🔥', 'custom:a'])
  })

  it('frequent_tones_of_one_emoji_do_not_collide', () => {
    app.state = { ...emptyState(), frequentEmoji: ['👍', '👍🏽'] }
    open()
    const first = document.querySelector('[data-section="frequent"]')!
    expect([...first.querySelectorAll('.cell')].map((c) => c.getAttribute('data-key'))).toEqual(['👍', '👍🏽'])
  })

  it('frequent_dedupes_fe0f_variants', () => {
    app.state = { ...emptyState(), frequentEmoji: ['❤️', '❤', '👍', '👍'] }
    open()
    const first = document.querySelector('[data-section="frequent"]')!
    const cells = [...first.querySelectorAll('.cell')]
    expect(cells.map((c) => c.getAttribute('data-key'))).toEqual(['❤', '👍'])
    // drawn from its sprite sheet (B3), at the place the sheets give it
    const sp = cells[0].querySelector<HTMLElement>('.sprite')!
    const where = spriteOf('❤')!
    expect(sp.classList.contains(`es-${where.sheet}`)).toBe(true)
    expect(sp.style.backgroundPosition).toBe(`-${where.x}px -${where.y}px`)
  })

  it('frequent_fills_to_27_past_unusable_keys', () => {
    const smileys = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x1f600 + i))
    app.state = {
      ...emptyState(),
      frequentEmoji: ['custom:gone', 'custom:b', 'custom:zzz', ...smileys],
      customEmoji: { gone: custom('gone', 'S1', 'gone', null), b: custom('b', 'S2', 'theirs') },
    }
    open()
    const first = document.querySelector('[data-section="frequent"]')!
    expect([...first.querySelectorAll('.cell')].map((c) => c.getAttribute('data-key'))).toEqual(smileys.slice(0, 27))
  })

  it('skin_tone_applies_to_toned_emoji', () => {
    open()
    const wave = byShortcode('wave')!
    ;(document.querySelector('[aria-label="Skin tone 3"]') as HTMLElement).click()
    flushSync()
    expect(localStorage.getItem('pulse.skinTone')).toBe('3')
    type('wave')
    key(search(), 'Enter')
    expect(onPick.mock.calls[0][0].u).toBe(wave.s![2])
  })

  it('frequent_caps_at_27_of_usable_mixed_keys', () => {
    const ids = Array.from({ length: 10 }, (_, i) => 'c' + i)
    const smileys = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x1f600 + i))
    app.state = {
      ...emptyState(),
      frequentEmoji: [...ids.map((i) => 'custom:' + i), ...smileys],
      customEmoji: Object.fromEntries(ids.map((i) => [i, custom(i, 'S1', 'e' + i)])),
    }
    open()
    const keys = [...document.querySelectorAll('[data-section="frequent"] .cell')].map((c) => c.getAttribute('data-key'))
    expect(keys).toEqual([...ids.map((i) => 'custom:' + i), ...smileys.slice(0, 17)])
  })

  it('left_right_move_the_caret_in_a_typed_search_until_the_grid_is_entered', () => {
    open()
    type('thumbs')
    const ev = (k: string) => {
      const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
      search().dispatchEvent(e)
      flushSync()
      return e.defaultPrevented
    }
    expect(ev('ArrowLeft')).toBe(false)
    expect(ev('ArrowRight')).toBe(false)
    expect(ev('ArrowDown')).toBe(true) // enters the grid
    expect(ev('ArrowRight')).toBe(true) // now navigating it
  })

  it('left_right_navigate_the_grid_when_the_search_is_empty', () => {
    open()
    const e = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    search().dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
  })

  it('shift_click_reports_keep', () => {
    open()
    const [a, b] = cells() as HTMLElement[]
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    b.click()
    expect(onPick.mock.calls[0][1]).toEqual({ keep: true })
    expect(onPick.mock.calls[1][1]).toEqual({ keep: false })
  })

  it('shift_enter_reports_keep_and_focuses_search', () => {
    open()
    const cell = cells()[3] as HTMLElement
    cell.focus()
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, shiftKey: true }))
    flushSync()
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][1]).toEqual({ keep: true })
    expect(document.activeElement).toBe(search())
  })

  it('enter_on_a_tab_focused_cell_picks_that_cell', () => {
    open()
    const cell = cells()[5] as HTMLElement
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][0].u).toBe(cell.getAttribute('data-key'))
  })

  it('enter_with_nothing_highlighted_and_no_search_does_nothing', () => {
    open()
    key(search(), 'Enter')
    expect(onPick).not.toHaveBeenCalled()
  })

  it('active_is_clamped_when_a_section_collapses', () => {
    open()
    for (let i = 0; i < 150; i++) key(search(), 'ArrowDown')
    const heads = [...document.querySelectorAll('.head')] as HTMLElement[]
    for (const h of heads.slice(0, -1)) h.click()
    flushSync()
    key(search(), 'Enter')
    const last = cells().at(-1)!.getAttribute('data-key')
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][0].u).toBe(last)
    expect(document.querySelector('.cell.active')).toBe(cells().at(-1))
  })

  it('enter_on_other_controls_does_not_pick_the_highlight', () => {
    open()
    key(search(), 'ArrowDown')
    for (const sel of ['.tone', '.head', '.rail-btn']) {
      key(document.querySelector(sel)!, 'Enter')
    }
    expect(onPick).not.toHaveBeenCalled()
  })

  it('rail_click_during_search_clears_it_and_scrolls', async () => {
    open()
    type('wave')
    expect(cells().length).toBeLessThan(60)
    ;(document.querySelector('[data-rail="group:objects"]') as HTMLElement).click()
    await tick()
    expect(search().value).toBe('')
    expect(document.querySelector('[data-section="group:objects"] .cell')).not.toBeNull()
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(document.querySelector('[data-section="group:objects"]'))
  })

  it('opens_with_only_the_first_sections_cells_and_mounts_the_rest_after_its_first_frames', () => {
    open(undefined, false)
    const first = cells().length
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(standard.length / 4)
    // the rest keep their height meanwhile, so the scrollbar and the rail's jumps are right from the start
    const later = document.querySelector<HTMLElement>('[data-section="group:objects"] .cells')!
    expect(later.classList.contains('pending')).toBe(true)
    expect(later.style.height).toMatch(/^\d+px$/)
    runFrames()
    expect(cells().length).toBe(standard.length)
    expect(document.querySelector('.cells.pending')).toBeNull()
  })

  it('a key or a rail jump before those frames mounts everything at once', async () => {
    open(undefined, false)
    key(search(), 'ArrowDown')
    expect(cells().length).toBe(standard.length)
    unmount(cmp!); cmp = undefined; document.body.innerHTML = ''
    open(undefined, false)
    document.querySelector<HTMLButtonElement>('[data-rail="group:objects"]')!.click()
    flushSync()
    await tick()
    expect(document.querySelector('[data-section="group:objects"] .cell')).not.toBeNull()
  })

  it('closing_right_after_a_key_or_a_rail_jump_leaves_no_failing_scroll_behind', async () => {
    // The scroll after a move or a jump waits a tick; the picker can be gone by then (#240).
    const rejections: unknown[] = []
    const onRejection = (r: unknown) => rejections.push(r)
    process.on('unhandledRejection', onRejection)
    try {
      open()
      key(search(), 'ArrowDown')
      unmount(cmp!); cmp = undefined
      open()
      document.querySelector<HTMLButtonElement>('[data-rail="group:objects"]')!.click()
      unmount(cmp!); cmp = undefined
      await new Promise((r) => setTimeout(r, 0))
    } finally {
      process.off('unhandledRejection', onRejection)
    }
    expect(rejections).toEqual([])
  })

  it('renders_every_standard_emoji_from_sprite_sheets_not_images', () => {
    open()
    expect(cells().length).toBe(standard.length)
    // B3: no per-emoji image documents; every standard cell is a sprite with its accessible name on the button
    expect(document.querySelectorAll('.cell img')).toHaveLength(0)
    expect(document.querySelectorAll('.cell .sprite')).toHaveLength(standard.length)
    expect(cells().every((c) => /^:.+:$/.test(c.getAttribute('aria-label') ?? ''))).toBe(true)
    // the sheets' classes are on the page once
    expect(document.querySelectorAll('style[data-emoji-sprites]')).toHaveLength(1)
  })

  it('a skin tone moves toned emoji to that tone\'s sheet', () => {
    open()
    ;(document.querySelector('[aria-label="Skin tone 2"]') as HTMLElement).click()
    flushSync()
    const thumb = document.querySelector<HTMLElement>(`.cell[aria-label=":${byShortcode('thumbsup')!.n}:"] .sprite`)!
    const toned = spriteOf(byShortcode('thumbsup')!.s![1])!
    expect(thumb.classList.contains(`es-${toned.sheet}`)).toBe(true)
    expect(toned.sheet.endsWith('-2')).toBe(true)
  })
})

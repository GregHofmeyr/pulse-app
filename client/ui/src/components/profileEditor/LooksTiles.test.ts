// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../../lib/testMotion'

vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))

import { invoke } from '@tauri-apps/api/core'
import LooksTiles from './LooksTiles.svelte'
import ProfileEditor from './ProfileEditor.svelte'
import { closeProfileEditor, openProfileEditor, ProfileEditorState } from '../../lib/profileEditor.svelte'
import { ringPrefs } from '../../lib/speakingRing.svelte'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { app } from '../../lib/store.svelte'
import { emptyState } from '../../lib/state'
import type { Profile } from '../../lib/protocol/Profile'
import type { User } from '../../lib/protocol/User'

const alex: User = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const HASH = 'a'.repeat(64)
const profile = (avatar: string | null = null): Profile => ({
  user: { ...alex, avatar_hash: avatar, avatar_still: avatar },
  card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null },
  stats: { voice_seconds: 0, member_since: '2026-10-03T00:00:00Z', top_reaction: null, times_renamed: 0 },
  badges: [],
  name_archive: [],
  showcase: [],
  showcase_chosen: false,
})

let cmp: ReturnType<typeof mount> | undefined
let st: ProfileEditorState
beforeEach(() => {
  vi.mocked(invoke).mockReset()
  vi.mocked(invoke).mockImplementation((async () => undefined) as never)
  app.state = { ...emptyState(), me: alex, people: { U1: { user: alex, online: true, last_seen_at: null } } } as never
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  closeProfileEditor()
  document.body.innerHTML = ''
})

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!
const click = (el: Element) => { (el as HTMLElement).click(); flushSync() }
const tile = (label: string) => q(`button[aria-label="${label}"]`)
const items = () => [...document.querySelectorAll('[role=menuitem]')].map((b) => b.textContent?.trim())
function show(p = profile()) {
  st = new ProfileEditorState(p)
  cmp = mount(LooksTiles, { target: document.body, props: { state: st } })
  flushSync()
}

describe('the Looks tiles', () => {
  it('tiles_grouped_under_headings', () => {
    show()
    expect([...document.querySelectorAll('h3')].map((h) => h.textContent?.trim())).toEqual(['Avatar & banner', 'Name', 'Card', 'Speaking ring'])
    const groups = [...document.querySelectorAll('section')].map((s) => [...s.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')))
    expect(groups).toEqual([['Avatar', 'Banner'], ['Name style'], ['Card theme', 'Glow'], ['Ring style', 'Ring colour']])
  })

  it('avatar_banner_tiles_open_change_remove_menu', () => {
    show(profile(HASH))
    click(tile('Avatar'))
    expect(items()).toEqual(['Change', 'Remove'])
    click(q('[role=menuitem]:last-child')) // Remove
    expect(st.draft.avatarHash).toBeNull()
    click(tile('Banner'))
    expect(items()).toEqual(['Change']) // no banner to remove
  })

  it('glow_tile_toggles_draft_glow', () => {
    show()
    const was = st.draft.glow
    expect(tile('Glow').getAttribute('aria-checked')).toBe(String(was))
    click(tile('Glow'))
    expect(st.draft.glow).toBe(!was)
    expect(tile('Glow').getAttribute('aria-checked')).toBe(String(!was))
    expect(st.dirty).toBe(true)
  })

  it('help_is_a_tooltip_on_the_glow_tile', () => {
    show()
    expect(tile('Glow').dataset.tip).toContain('soft glow')
    expect(document.body.textContent).not.toContain('soft glow')
  })

  describe('the name nudge (#47)', () => {
    beforeEach(() => { try { localStorage.clear() } catch { /* none */ } })
    it('nudges_once_while_your_name_is_still_your_username_until_dismissed', () => {
      show()
      expect(q('.nudge').textContent).toContain('Pick how your name looks')
      click([...document.querySelectorAll('.nudge button')].find((b) => b.textContent?.trim() === 'Dismiss')!)
      expect(document.querySelector('.nudge')).toBeNull()
      expect(localStorage.getItem('pulse.nameNudgeDismissed.U1')).toBe('1')
      unmount(cmp!)
      document.body.innerHTML = ''
      show()
      expect(document.querySelector('.nudge')).toBeNull()
    })
    it('no_nudge_once_you_have_a_display_name_of_your_own', () => {
      show({ ...profile(), user: { ...alex, display_name: 'Alex A' } })
      expect(document.querySelector('.nudge')).toBeNull()
    })
  })

  it('theme_tile_opens_card_theme_popover', () => {
    show()
    expect(document.querySelector("[role=dialog][aria-label=\"Card theme\"]")).toBeNull()
    expect(document.querySelector('[data-editor-layer]')).toBeNull()
    click(tile('Card theme'))
    expect(q('[role=dialog][aria-label="Card theme"]')).not.toBeNull()
    expect(q('[data-editor-layer]')).not.toBeNull()
  })
  it('name_tile_opens_name_style_popover', () => {
    show()
    click(tile('Name style'))
    expect(q('[role=dialog][aria-label="Name style"]')).not.toBeNull()
  })
  it('both_ring_tiles_open_the_speaking_ring_popover', () => {
    for (const label of ['Ring style', 'Ring colour']) {
      show()
      click(tile(label))
      expect(q('[role=dialog][aria-label="Speaking ring"]')).not.toBeNull()
      click(q('[role=dialog] button[aria-label="Cancel"]'))
      expect(document.querySelector('[role=dialog][aria-label="Speaking ring"]')).toBeNull()
    }
  })
})

describe('tile faces', () => {
  it('ring_tile_shows_the_draft_style_even_with_classic_for_all', () => {
    ringPrefs.classic = true
    show()
    st.draft.ringStyle = 'orbit'
    flushSync()
    const box = tile('Ring style').querySelector<HTMLElement>('.ring-box')!
    expect(box.dataset.style).toBe('orbit')
    expect(box.dataset.ring).toBe('still')
    ringPrefs.classic = false
  })
  // Glow read as a second Theme tile (#727): it is a plain chip with a halo and a switch, never a miniature card
  it('glow_tile_is_a_haloed_chip_with_a_switch_not_a_second_card (#727)', () => {
    show()
    const g = tile('Glow')
    expect(g.querySelector('.mc')).toBeNull()
    expect(tile('Card theme').querySelector('.mc')).not.toBeNull()
    expect(g.querySelector('.glow-chip')).not.toBeNull()
    expect(g.querySelector('.sw')).not.toBeNull()
    // the card's own colours reach it, for the chip and its halo
    expect(g.getAttribute('style')).toContain('--glow-top')
  })

  it('glow_halo_fits_round_the_chip_and_shows_on_a_light_theme (#727)', () => {
    const css = readFileSync(resolve(__dirname, 'LooksTiles.svelte'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const tileH = Number(css.match(/\.tile \{[^}]*\bheight: (\d+)px/)![1])
    const border = Number(css.match(/\.tile \{[^}]*border: (\d+)px/)![1])
    const chipH = Number(css.match(/\.glow-chip \{[^}]*\bheight: (\d+)px/)![1])
    const halo = css.match(/\.tile\.glow\[aria-checked='true'\] \.glow-chip \{ box-shadow: ([^;]*);/)![1]
    const reach = halo.split(/,\s*(?=inset|\d)/).filter((l) => !l.startsWith('inset')).map((l) => {
      const [x, y, blur, spread] = l.trim().split(/\s+/).slice(0, 4).map((v) => parseInt(v))
      return Math.max(Math.abs(x), Math.abs(y)) + blur + (spread || 0)
    })
    expect(Math.max(...reach)).toBeLessThanOrEqual((tileH - 2 * border - chipH) / 2)
    // on, the tile itself takes a haze of the card's colour (a halo alone fades into a light theme's tile) ...
    expect(css).toMatch(/\.tile\.glow\[aria-checked='true'\] \{ background: radial-gradient\([^)]*var\(--glow-top-a\)/)
    // ... and the switch says on or off in theme colours either way
    expect(css).toMatch(/\.tile\.glow\[aria-checked='true'\] \.sw \{ background: var\(--accent\)/)
    expect(css).toMatch(/\.tile\.glow\[aria-checked='false'\] \.glow-chip \{[^}]*opacity/)
  })
})

describe('inside the editor', () => {
  async function open() {
    openProfileEditor('looks')
    st = new ProfileEditorState(profile())
    cmp = mount(ProfileEditor, { target: document.body, props: { state: st } })
    flushSync()
  }
  const send = (key: string) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    window.dispatchEvent(e)
    flushSync()
    return e
  }

  it('escape_in_popover_cancels_only_the_popover', async () => {
    await open()
    click(tile('Card theme'))
    const before = st.draft.themeTop
    click(q('button[aria-label="Berry"]'))
    expect(st.draft.themeTop).not.toBe(before)
    send('Escape')
    expect(document.querySelector('[data-editor-layer]')).toBeNull()
    expect(document.querySelector('[role=dialog][aria-label="Edit profile"]')).not.toBeNull()
    expect(document.querySelector('[role=alert]')).toBeNull() // no close prompt
    expect(st.draft.themeTop).toBe(before) // cancelled
  })

  it('editor_is_inert_while_popover_is_open', async () => {
    await open()
    click(tile('Card theme'))
    expect(q('header').hasAttribute('inert')).toBe(true)
    expect(q('.body').hasAttribute('inert')).toBe(true)
    click(q('button[aria-label="Cancel"]'))
    expect(q('header').hasAttribute('inert')).toBe(false)
  })

  it('cancel_restores_draft_exactly', async () => {
    await open()
    const before = { top: st.draft.themeTop, bottom: st.draft.themeBottom }
    click(tile('Card theme'))
    click(q('button[aria-label="Custom"]'))
    const top = q<HTMLInputElement>('input[aria-label="Top colour"]')
    top.value = '#123456'
    top.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    click(q('button[aria-label="Cancel"]'))
    await new Promise((r) => requestAnimationFrame(() => r(null))) // the perFrame pickers would have flushed by now
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    flushSync()
    expect({ top: st.draft.themeTop, bottom: st.draft.themeBottom }).toEqual(before)
    expect(st.dirty).toBe(false)
  })

  it('apply_keeps_changes_in_draft_unsaved', async () => {
    await open()
    click(tile('Card theme'))
    click(q('button[aria-label="Berry"]'))
    click(q('button[aria-label="Apply"]'))
    expect(document.querySelector('[data-editor-layer]')).toBeNull()
    expect(st.draft.themeTop).toBe('#c2457a')
    expect(st.dirty).toBe(true)
    const save = [...document.querySelectorAll<HTMLButtonElement>('footer button')].find((b) => b.textContent?.trim() === 'Save')!
    expect(save.disabled).toBe(false)
    expect(vi.mocked(invoke).mock.calls.filter((c) => c[0] === 'update_profile')).toEqual([])
  })
})

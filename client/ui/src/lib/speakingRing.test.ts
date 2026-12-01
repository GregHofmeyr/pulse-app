// Speaking rings (#651): the eleven styles and nine colours, keyed as the server keys them.
import { describe, expect, it } from 'vitest'
import { contrast } from './color'
import type { User } from './protocol/User'
import { effectiveStyle, envelopeStep, PREVIEW_BOX, PREVIEW_D, RING_COLORS, RING_STYLES, ringColorOf, ringState, ringStyleOf, speakCss, watchesLevels, type RingPlace, type RingStyle } from './speakingRing'

const user = (extra: Partial<User> = {}, colors: string[] = []): User => ({
  id: 'U1',
  username: 'alex',
  display_name: 'alex',
  avatar_hash: null,
  avatar_still: null,
  style: { font: null, colors },
  ...extra,
})

describe('speaking rings (#651)', () => {
  /** A literal copy of RING_STYLES / RING_COLORS in server/src/profiles/mod.rs: change one side and both tests fail. */
  it('the_eleven_styles_and_nine_colours_keyed_as_the_server_keys_them', () => {
    expect(RING_STYLES.map((s) => s.key)).toEqual([
      'classic',
      'glow',
      'pulse',
      'ripple',
      'sweep',
      'orbit',
      'halo',
      'viewfinder',
      'liquid',
      'dots',
      'bars',
    ])
    expect(RING_STYLES.map((s) => s.label)).toEqual([
      'Classic',
      'Soft glow',
      'Pulse',
      'Ripple',
      'Sweep',
      'Orbit',
      'Halo',
      'Viewfinder',
      'Liquid',
      'Wave of dots',
      'Bars round the ring',
    ])
    expect(RING_STYLES.filter((s) => s.reactive).map((s) => s.key)).toEqual(['liquid', 'dots', 'bars'])
    expect(RING_COLORS.map((c) => c.key)).toEqual(['green', 'blue', 'gold', 'pink', 'cyan', 'orange', 'white', 'purple', 'profile'])
    expect(RING_COLORS.map((c) => c.label)).toEqual([
      'Green',
      'Pulse blue',
      'Gold',
      'Pink',
      'Cyan',
      'Orange',
      'White',
      'Purple',
      'Profile colour',
    ])
  })

  it('unknown_absent_or_emptied_users_are_classic_green', () => {
    expect(ringStyleOf(null)).toBe('classic')
    expect(ringColorOf(null)).toBe('green')
    expect(ringStyleOf(user({ ring_style: 'sparkle', ring_color: 'red' }))).toBe('classic')
    expect(ringColorOf(user({ ring_style: 'sparkle', ring_color: 'red' }))).toBe('green')
    // what a blocked viewer gets (§6.4): no fields at all
    expect(ringStyleOf(user())).toBe('classic')
    expect(ringColorOf(user())).toBe('green')
    expect(ringStyleOf(user({ ring_style: 'bars', ring_color: 'purple' }))).toBe('bars')
    expect(ringColorOf(user({ ring_style: 'bars', ring_color: 'purple' }))).toBe('purple')
  })

  it('a_palette_colour_is_its_theme_token', () => {
    expect(speakCss(user(), 'gold', '#1b1c21')).toBe('var(--speak-gold)')
    expect(speakCss(null, 'green', '#1b1c21')).toBe('var(--speak-green)')
  })

  it('profile_colour_is_the_first_name_colour_or_green', () => {
    expect(speakCss(user({}, ['#ffc4a3', '#ff7fae']), 'profile', '#1b1c21')).toBe('#ffc4a3')
    expect(speakCss(user({}, []), 'profile', '#1b1c21')).toBe('var(--speak-green)')
    expect(speakCss(null, 'profile', '#1b1c21')).toBe('var(--speak-green)')
    expect(speakCss(user({}, ['not-a-colour']), 'profile', '#1b1c21')).toBe('var(--speak-green)')
  })

  it('profile_colour_is_made_readable_on_the_theme', () => {
    const c = speakCss(user({}, ['#ffe58f']), 'profile', '#f4f4f6')
    expect(c).toMatch(/^#[0-9a-f]{6}$/i)
    expect(contrast(c, '#f4f4f6')).toBeGreaterThanOrEqual(3)
  })

  it('ring_state_table', () => {
    const base = { lit: true, place: 'stage' as RingPlace, style: 'classic' as RingStyle, reducedMotion: false, streaming: false, animating: true, focused: true }
    expect(ringState({ ...base, lit: false })).toBe('off')
    expect(ringState(base)).toBe('on')
    expect(ringState({ ...base, style: 'bars' })).toBe('on')
    expect(ringState({ ...base, reducedMotion: true })).toBe('still')
    expect(ringState({ ...base, streaming: true })).toBe('still')
    expect(ringState({ ...base, animating: false })).toBe('still')
    expect(ringState({ ...base, place: 'list' })).toBe('still')
    expect(ringState({ ...base, place: 'list', lit: false })).toBe('off')
  })

  // #705: behind a game every lit ring is still (lit = speaking), unlit stays off, and focus back animates at once
  it('an_unfocused_window_shows_every_lit_ring_still', () => {
    const base = { lit: true, place: 'stage' as RingPlace, style: 'bars' as RingStyle, reducedMotion: false, streaming: false, animating: true, focused: false }
    for (const s of RING_STYLES) expect(ringState({ ...base, style: s.key }), s.key).toBe('still')
    for (const place of ['stage', 'strip', 'band', 'preview'] as RingPlace[]) expect(ringState({ ...base, place }), place).toBe('still')
    expect(ringState({ ...base, lit: false })).toBe('off')
    expect(ringState({ ...base, focused: true })).toBe('on')
  })

  // #806: on WebKitGTK every lit call ring is still and asks for no levels; the preview still moves
  it('a_lite_engine_shows_lit_call_rings_still', () => {
    const base = { lit: true, place: 'stage' as RingPlace, style: 'bars' as RingStyle, reducedMotion: false, streaming: false, animating: true, focused: true, lite: true }
    for (const s of RING_STYLES) expect(ringState({ ...base, style: s.key }), s.key).toBe('still')
    for (const place of ['stage', 'strip', 'band', 'list'] as RingPlace[]) expect(ringState({ ...base, place }), place).toBe('still')
    expect(ringState({ ...base, place: 'preview' })).toBe('on')
    expect(ringState({ ...base, lit: false })).toBe('off')
    expect(ringState({ ...base, lite: false })).toBe('on')
    const o = { reducedMotion: false, streaming: false, focused: true, place: 'stage' as RingPlace, lite: true }
    for (const s of RING_STYLES) expect(watchesLevels(s.key, o), s.key).toBe(false)
    expect(watchesLevels('bars', { ...o, lite: false })).toBe(true)
  })

  it('classic_for_all_forces_the_style_but_keeps_the_colour', () => {
    expect(effectiveStyle('bars', { classicForAll: true })).toBe('classic')
    expect(effectiveStyle('bars', { classicForAll: false })).toBe('bars')
    // the colour comes from the user, untouched by the setting
    expect(ringColorOf(user({ ring_style: 'bars', ring_color: 'purple' }))).toBe('purple')
  })

  it('only_visible_reactive_effective_styles_watch_levels', () => {
    const o = { reducedMotion: false, streaming: false, focused: true, place: 'stage' as RingPlace }
    for (const s of RING_STYLES) expect(watchesLevels(s.key, o), s.key).toBe(s.reactive)
    expect(watchesLevels('bars', { ...o, reducedMotion: true })).toBe(false)
    expect(watchesLevels('bars', { ...o, streaming: true })).toBe(false)
    for (const s of RING_STYLES) expect(watchesLevels(s.key, { ...o, focused: false }), s.key).toBe(false) // #705
    expect(watchesLevels('bars', { ...o, place: 'list' })).toBe(false)
    expect(watchesLevels('bars', { ...o, place: 'preview' })).toBe(false)
    expect(watchesLevels('dots', { ...o, place: 'band' })).toBe(true)
    expect(watchesLevels('liquid', { ...o, place: 'strip' })).toBe(true)
  })
})

describe('the Profile settings preview (#651 §7.1)', () => {
  // a small seeded PRNG (mulberry32), so the walk is the same every run
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  it('the_preview_envelope_stays_in_range_and_pauses', () => {
    for (const seed of [1, 7, 651]) {
      const rand = seeded(seed)
      let s = { lvl: 0, pause: 0 }
      const lvls: number[] = []
      for (let i = 0; i < 300; i++) {
        s = envelopeStep(s, rand())
        lvls.push(s.lvl)
      }
      expect(lvls.every((l) => l >= 0 && l <= 1), `seed ${seed}`).toBe(true)
      // a pause: three or more ticks at 0 in a row, like a breath between words
      let run = 0
      let longest = 0
      for (const l of lvls) longest = Math.max(longest, (run = l === 0 ? run + 1 : 0))
      expect(longest, `seed ${seed}`).toBeGreaterThanOrEqual(3)
      // and loud enough somewhere to show the top of the scale
      expect(Math.max(...lvls), `seed ${seed}`).toBeGreaterThanOrEqual(0.7)
    }
  })

  it('the_preview_avatar_and_its_ring_box_fit_the_panel', () => {
    expect(PREVIEW_D).toBe(96)
    expect(PREVIEW_BOX).toBe(200)
    expect(PREVIEW_D * 1.32).toBeLessThanOrEqual(PREVIEW_BOX)
  })
})

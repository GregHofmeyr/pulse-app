// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from './testMotion'


type Mod = typeof import('./animate.svelte')
// The watchers install once per module: each test gets a fresh one.
// (Svelte's runtime is fresh too, so flush through that one.)
let flushSync: () => void
async function fresh(): Promise<Mod> {
  vi.resetModules()
  const m = await import('./animate.svelte')
  flushSync = (await import('svelte')).flushSync
  return m
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  FakeIntersectionObserver.all = []
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('shouldCelebrate', () => {
  // #139: a one-off flourish (the badge toast's confetti) follows the same switches as emoji, minus focus/on-screen/hover
  it('off under reduced motion, while live, or with animation set to never', async () => {
    const { shouldCelebrate } = await fresh()
    for (const mode of ['always', 'hover', 'never'] as const)
      for (const reducedMotion of [true, false])
        for (const streaming of [true, false]) {
          const want = !reducedMotion && !streaming && mode !== 'never'
          expect(shouldCelebrate({ mode, reducedMotion, streaming }), JSON.stringify({ mode, reducedMotion, streaming })).toBe(want)
        }
  })
})

describe('shouldAnimate', () => {
  it('streaming_shows_the_still_frame', async () => {
    const { shouldAnimate } = await fresh()
    const base = { mode: 'always' as const, focused: true, visible: true, hovered: true, reducedMotion: false }
    expect(shouldAnimate({ ...base, streaming: false })).toBe(true)
    expect(shouldAnimate({ ...base, streaming: true })).toBe(false)
  })

  it('needs focus, on-screen, no reduced motion and not streaming; then the mode decides', async () => {
    const { shouldAnimate } = await fresh()
    const modes = ['always', 'hover', 'never'] as const
    for (const mode of modes)
      for (const focused of [true, false])
        for (const visible of [true, false])
          for (const hovered of [true, false])
            for (const reducedMotion of [true, false])
              for (const streaming of [true, false]) {
                const want = focused && visible && !reducedMotion && !streaming && (mode === 'always' || (mode === 'hover' && hovered))
                expect(shouldAnimate({ mode, focused, visible, hovered, reducedMotion, streaming }), JSON.stringify({ mode, focused, visible, hovered, reducedMotion, streaming })).toBe(want)
              }
  })
})

describe('shouldPlayGif', () => {
  // #58: GIFs play on their own, but never under reduced motion until pointed at or clicked
  const on = { focused: true, visible: true, hovered: false, reducedMotion: false, streaming: false }
  it('plays while focused and on screen; a click pauses it', async () => {
    const { shouldPlayGif } = await fresh()
    expect(shouldPlayGif(on, false)).toBe(true)
    expect(shouldPlayGif(on, true)).toBe(false)
    expect(shouldPlayGif({ ...on, focused: false }, false)).toBe(false)
    expect(shouldPlayGif({ ...on, visible: false }, false)).toBe(false)
    expect(shouldPlayGif({ ...on, streaming: true }, false)).toBe(false)
  })
  it('under reduced motion: the still, until hovered or clicked', async () => {
    const { shouldPlayGif } = await fresh()
    const reduced = { ...on, reducedMotion: true }
    expect(shouldPlayGif(reduced, false)).toBe(false)
    expect(shouldPlayGif({ ...reduced, hovered: true }, false)).toBe(true)
    expect(shouldPlayGif(reduced, true)).toBe(true)
    expect(shouldPlayGif({ ...reduced, visible: false }, true)).toBe(false)
  })
  it('"Animate emoji" doesn\'t apply', async () => {
    const m = await fresh()
    m.setAnimateMode('never')
    expect(m.shouldPlayGif(on, false)).toBe(true)
  })
})

describe('shouldAnimateProfile', () => {
  const on = { focused: true, visible: true, hovered: false, reducedMotion: false, streaming: false }
  it('lists show the still and animate on hover', async () => {
    const { shouldAnimateProfile } = await fresh()
    expect(shouldAnimateProfile('list', on)).toBe(false)
    expect(shouldAnimateProfile('list', { ...on, hovered: true })).toBe(true)
    expect(shouldAnimateProfile('list', { ...on, hovered: true, focused: false })).toBe(false)
    expect(shouldAnimateProfile('list', { ...on, hovered: true, visible: false })).toBe(false)
  })
  it('cards animate', async () => {
    const { shouldAnimateProfile } = await fresh()
    expect(shouldAnimateProfile('card', on)).toBe(true)
    expect(shouldAnimateProfile('card', { ...on, focused: false })).toBe(false)
    expect(shouldAnimateProfile('card', { ...on, visible: false })).toBe(false)
  })
  it('reduced motion never animates', async () => {
    const { shouldAnimateProfile } = await fresh()
    expect(shouldAnimateProfile('card', { ...on, reducedMotion: true })).toBe(false)
    expect(shouldAnimateProfile('list', { ...on, hovered: true, reducedMotion: true })).toBe(false)
  })
  it('going live freezes', async () => {
    const { shouldAnimateProfile } = await fresh()
    expect(shouldAnimateProfile('card', { ...on, streaming: true })).toBe(false)
    expect(shouldAnimateProfile('list', { ...on, hovered: true, streaming: true })).toBe(false)
  })
  it('on WebKitGTK cards wait for the pointer too', async () => {
    const { shouldAnimateProfile } = await fresh()
    expect(shouldAnimateProfile('card', on, true)).toBe(false)
    expect(shouldAnimateProfile('card', { ...on, hovered: true }, true)).toBe(true)
    expect(shouldAnimateProfile('card', { ...on, hovered: true, focused: false }, true)).toBe(false)
    expect(shouldAnimateProfile('list', { ...on, hovered: true }, true)).toBe(true)
  })
  it("Animate emoji = never doesn't stop avatars", async () => {
    const m = await fresh()
    m.setAnimateMode('never')
    expect(m.shouldAnimateProfile('card', on)).toBe(true)
    expect(m.shouldAnimateProfile('list', { ...on, hovered: true })).toBe(true)
  })
})

describe('Animate emoji setting', () => {
  it('defaults to always and persists a choice', async () => {
    let m = await fresh()
    expect(m.motion.mode).toBe('always')
    m.setAnimateMode('hover')
    expect(m.motion.mode).toBe('hover')
    m = await fresh()
    expect(m.motion.mode).toBe('hover')
    m.setAnimateMode('never')
    expect((await fresh()).motion.mode).toBe('never')
  })

  it('an unknown stored value falls back to always', async () => {
    localStorage.setItem('pulse.animateEmoji', 'sometimes')
    expect((await fresh()).motion.mode).toBe('always')
  })
})

describe('reduced motion', () => {
  it('follows prefers-reduced-motion live', async () => {
    const mm = fakeMatchMedia(true)
    vi.stubGlobal('matchMedia', mm.matchMedia)
    const m = await fresh()
    m.watchMotion()
    expect(m.motion.reducedMotion).toBe(true)
    mm.set(false)
    expect(m.motion.reducedMotion).toBe(false)
  })

  it('without matchMedia, reduced motion is off', async () => {
    vi.stubGlobal('matchMedia', undefined)
    const m = await fresh()
    m.watchMotion()
    expect(m.motion.reducedMotion).toBe(false)
  })
})

describe('wireEmoji', () => {
  const STILL = 'pulse-media://localhost/still'
  const ANIM = 'pulse-media://localhost/anim'
  function img(inButton = false) {
    const i = document.createElement('img')
    i.setAttribute('src', STILL)
    if (inButton) {
      const b = document.createElement('button')
      b.append(i)
      document.body.append(b)
    } else document.body.append(i)
    return i
  }

  it('shares one IntersectionObserver and swaps src when on-screen', async () => {
    const m = await fresh()
    const a = img()
    const b = img()
    const stopA = m.wireEmoji(a, ANIM, STILL)
    const stopB = m.wireEmoji(b, ANIM, STILL)
    flushSync()
    expect(FakeIntersectionObserver.all).toHaveLength(1)
    expect(a.getAttribute('src')).toBe(STILL) // not yet reported on-screen
    FakeIntersectionObserver.set(a, true)
    flushSync()
    expect(a.getAttribute('src')).toBe(ANIM)
    expect(b.getAttribute('src')).toBe(STILL)
    FakeIntersectionObserver.set(a, false)
    flushSync()
    expect(a.getAttribute('src')).toBe(STILL)
    stopA()
    stopB()
    expect(FakeIntersectionObserver.watching()).toBe(0)
  })

  it('without IntersectionObserver, images count as on-screen', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const m = await fresh()
    const a = img()
    m.wireEmoji(a, ANIM, STILL)
    flushSync()
    expect(a.getAttribute('src')).toBe(ANIM)
  })

  it('on hover, animates while the pointer is over the containing button', async () => {
    const m = await fresh()
    m.setAnimateMode('hover')
    const a = img(true)
    m.wireEmoji(a, ANIM, STILL)
    FakeIntersectionObserver.set(a, true)
    flushSync()
    expect(a.getAttribute('src')).toBe(STILL)
    a.parentElement!.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(a.getAttribute('src')).toBe(ANIM)
    a.parentElement!.dispatchEvent(new Event('pointerleave'))
    flushSync()
    expect(a.getAttribute('src')).toBe(STILL)
  })

  it('animateEmojiIn wires only a stored-media still with an exact hash', async () => {
    const m = await fresh()
    const H = 'a'.repeat(64)
    const box = document.createElement('div')
    const good = `<img src="pulse-media://localhost/${'b'.repeat(64)}" data-anim="${H}">`
    const bad = [
      `<img src="https://evil.example/x.webp" data-anim="${H}">`,
      `<img src="/emoji/1f44d.svg" data-anim="${H}">`,
      `<img src="pulse-media://localhost/${'b'.repeat(64)}" data-anim="../${H}">`,
    ]
    box.innerHTML = good + bad.join('')
    document.body.append(box)
    const stop = m.animateEmojiIn(box.innerHTML)(box) as () => void
    expect(FakeIntersectionObserver.watching()).toBe(1)
    for (const img of box.querySelectorAll('img')) FakeIntersectionObserver.set(img, true)
    flushSync()
    const srcs = [...box.querySelectorAll('img')].map((i) => i.getAttribute('src'))
    expect(srcs[0]).toBe(`pulse-media://localhost/${H}`)
    expect(srcs.slice(1)).toEqual(['https://evil.example/x.webp', '/emoji/1f44d.svg', `pulse-media://localhost/${'b'.repeat(64)}`])
    stop()
  })
})

// #806: wireAnimated's brief play (no longer used by profile cards, which wait for the pointer on WebKitGTK)
describe('a brief play (#806)', () => {
  const STILL = 'pulse-media://localhost/still'
  const ANIM = 'pulse-media://localhost/anim'
  afterEach(() => vi.useRealTimers())

  it('plays that long, rests on the still, plays again while hovered, and starts over after going off screen', async () => {
    vi.useFakeTimers()
    const m = await fresh()
    const i = document.createElement('img')
    i.setAttribute('src', STILL)
    document.body.append(i)
    const stop = m.wireAnimated(i, ANIM, STILL, (s) => m.shouldAnimateProfile('card', s), undefined, 1000)
    FakeIntersectionObserver.set(i, true)
    flushSync()
    expect(i.getAttribute('src')).toBe(ANIM)
    vi.advanceTimersByTime(999)
    flushSync()
    expect(i.getAttribute('src')).toBe(ANIM)
    vi.advanceTimersByTime(1)
    flushSync()
    expect(i.getAttribute('src')).toBe(STILL)
    i.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(i.getAttribute('src')).toBe(ANIM)
    i.dispatchEvent(new Event('pointerleave'))
    flushSync()
    expect(i.getAttribute('src')).toBe(STILL)
    FakeIntersectionObserver.set(i, false)
    flushSync()
    FakeIntersectionObserver.set(i, true)
    flushSync()
    expect(i.getAttribute('src')).toBe(ANIM)
    stop()
  })

  it('without a brief it plays for as long as it may', async () => {
    vi.useFakeTimers()
    const m = await fresh()
    const i = document.createElement('img')
    document.body.append(i)
    m.wireAnimated(i, ANIM, STILL, (s) => m.shouldAnimateProfile('card', s))
    FakeIntersectionObserver.set(i, true)
    flushSync()
    vi.advanceTimersByTime(60_000)
    flushSync()
    expect(i.getAttribute('src')).toBe(ANIM)
  })
})

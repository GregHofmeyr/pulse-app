// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../lib/testMotion'

vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import Avatar from './Avatar.svelte'
import { app } from '../lib/store.svelte'
import { applyEvent, emptyState } from '../lib/state'
import { profileUi, closeCard } from '../lib/profileCard.svelte'
import { motion, watchMotion } from '../lib/animate.svelte'

// The first animated picture starts the app-wide motion watch, which reads reduced motion from matchMedia once: start
// it here, so it can't overwrite what a test set (whichever test happens to mount the first one).
watchMotion()

const A = 'a'.repeat(64)
const S = 'b'.repeat(64)
const url = (h: string) => `pulse-media://localhost/${h}`
// a list's still is the server's 96 px copy
const small = (h: string) => `${url(h)}/96`
let cmp: ReturnType<typeof mount> | undefined
const origAdd = EventTarget.prototype.addEventListener
const origRemove = EventTarget.prototype.removeEventListener

beforeEach(() => {
  app.state = emptyState()
  motion.streaming = false
  window.dispatchEvent(new Event('focus'))
  closeCard()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})
function mountAv(props: Record<string, unknown>, user: { avatar_hash: string | null; avatar_still: string | null } | null) {
  if (user) app.state.people = { U2: { user: { id: 'U2', username: 'sam', style: { font: null, colors: [] }, ...user } } } as never
  cmp = mount(Avatar, { target: document.body, props: { id: 'U2', name: 'sam', ...props } })
  flushSync()
}

describe('Avatar', () => {
  it('initial when no avatar', () => {
    mountAv({}, { avatar_hash: null, avatar_still: null })
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('.av')!.textContent!.trim()).toBe('S')
  })
  it('initial for unknown users, with the presence dot', () => {
    mountAv({ presence: { kind: 'online', label: 'Online', lastSeen: null } }, null)
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('.pres')).not.toBeNull()
  })
  it('the dot for each presence (#45): its kind as a class, its label for screen readers; none without one', () => {
    for (const [kind, label] of [['online', 'Online'], ['dnd', 'Do Not Disturb'], ['offline', 'Offline'], ['invisible', 'Invisible']]) {
      mountAv({ presence: { kind, label, lastSeen: null } }, null)
      const dot = document.querySelector('.pres')!
      expect(dot.classList.contains(kind)).toBe(true)
      expect(dot.getAttribute('role')).toBe('img')
      expect(dot.getAttribute('aria-label')).toBe(label)
      unmount(cmp!)
      cmp = undefined
      document.body.innerHTML = ''
    }
    mountAv({}, null)
    expect(document.querySelector('.pres')).toBeNull()
  })
  it('still src in a list, animated src on a card', () => {
    mountAv({}, { avatar_hash: A, avatar_still: S })
    const img = document.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    flushSync()
    expect(img.getAttribute('src')).toBe(small(S))
    img.closest('.av')!.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
    unmount(cmp!)
    document.body.innerHTML = ''
    mountAv({ place: 'card' }, { avatar_hash: A, avatar_still: S })
    const c = document.querySelector('img')!
    FakeIntersectionObserver.set(c, true)
    flushSync()
    expect(c.getAttribute('src')).toBe(url(A))
  })
  it('a still-only avatar uses its hash', () => {
    mountAv({ place: 'card' }, { avatar_hash: A, avatar_still: null })
    const img = document.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
  })
  it('a touch tap does not leave a list avatar animating', () => {
    mountAv({}, { avatar_hash: A, avatar_still: S })
    const img = document.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    const av = img.closest('.av')!
    av.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
    av.dispatchEvent(Object.assign(new Event('pointerup', { bubbles: true }), { pointerType: 'touch' }))
    flushSync()
    expect(img.getAttribute('src')).toBe(small(S))
    av.dispatchEvent(new Event('pointerenter'))
    av.dispatchEvent(new Event('pointercancel'))
    flushSync()
    expect(img.getAttribute('src')).toBe(small(S))
    // a mouse button release over it keeps it playing
    av.dispatchEvent(new Event('pointerenter'))
    av.dispatchEvent(Object.assign(new Event('pointerup', { bubbles: true }), { pointerType: 'mouse' }))
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
  })
  it('only an animated avatar watches the pointer', () => {
    // the pointer listeners the avatar puts on its own element, live (added and not yet removed)
    const live = new Map<string, number>()
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (this instanceof HTMLElement && this.classList.contains('av') && type.startsWith('pointer')) live.set(type, (live.get(type) ?? 0) + 1)
      return origAdd.call(this, type, ...(rest as [EventListener]))
    })
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (this instanceof HTMLElement && this.classList.contains('av') && type.startsWith('pointer')) live.set(type, (live.get(type) ?? 0) - 1)
      return origRemove.call(this, type, ...(rest as [EventListener]))
    })
    const watching = () => [...live].filter(([, n]) => n > 0).map(([t]) => t).sort()
    try {
      for (const user of [{ avatar_hash: null, avatar_still: null }, { avatar_hash: A, avatar_still: null }, { avatar_hash: A, avatar_still: A }]) {
        mountAv({}, user)
        expect(watching(), JSON.stringify(user)).toEqual([])
        unmount(cmp!)
        cmp = undefined
        document.body.innerHTML = ''
      }
      mountAv({}, { avatar_hash: A, avatar_still: S })
      expect(watching()).toEqual(['pointercancel', 'pointerenter', 'pointerleave', 'pointerup'])
      // it stops once the picture no longer animates
      app.state = applyEvent(app.state, { t: 'ProfileUpdated', d: { user: { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: A, avatar_still: null, style: { font: null, colors: [] } }, card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null } } }, 0)
      flushSync()
      expect(watching()).toEqual([])
    } finally {
      add.mockRestore()
      remove.mockRestore()
    }
  })
  it('a hover is forgotten when the picture stops animating', () => {
    const update = (avatar_still: string | null) => {
      app.state = applyEvent(app.state, { t: 'ProfileUpdated', d: { user: { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: A, avatar_still, style: { font: null, colors: [] } }, card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null } } }, 0)
      flushSync()
    }
    mountAv({}, { avatar_hash: A, avatar_still: S })
    const img = document.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    img.closest('.av')!.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
    // still-only while hovered (its listeners go, so no pointerleave is heard), then animated again
    update(null)
    update(S)
    const again = document.querySelector('img')!
    FakeIntersectionObserver.set(again, true)
    flushSync()
    expect(again.getAttribute('src')).toBe(small(S))
  })
  it('small slots get the 96 px copy; the card, big tiles and an animation the full picture (B2)', () => {
    const N = 'c'.repeat(64)
    const src = (props: Record<string, unknown>, dpr = 1) => {
      vi.stubGlobal('devicePixelRatio', dpr)
      try {
        mountAv(props, { avatar_hash: N, avatar_still: null })
        return document.querySelector('img')!.getAttribute('src')
      } finally {
        unmount(cmp!)
        cmp = undefined
        document.body.innerHTML = ''
        vi.unstubAllGlobals()
        vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
        vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)
      }
    }
    expect(src({})).toBe(small(N)) // 30 px
    expect(src({ size: 48 }, 2)).toBe(small(N)) // 96 device px: the copy is exactly sharp
    expect(src({ size: 96 }, 1)).toBe(small(N))
    expect(src({ size: 56 }, 2)).toBe(url(N)) // bigger than the copy on this screen
    expect(src({ size: 40 }, 3)).toBe(url(N))
    expect(src({ size: 64 }, 1.5)).toBe(small(N)) // 96 device px
    expect(src({ size: 72 }, 1.5)).toBe(url(N))
    expect(src({ size: 32, place: 'card' })).toBe(url(N)) // a card always shows the full picture
  })
  it('a list avatar loads lazily and decodes off the main thread', () => {
    mountAv({}, { avatar_hash: A, avatar_still: null })
    const img = document.querySelector('img')!
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
  })
  it('swaps the picture live on a ProfileUpdated', () => {
    const N = 'c'.repeat(64)
    mountAv({ place: 'card' }, { avatar_hash: A, avatar_still: null })
    expect(document.querySelector('img')!.getAttribute('src')).toBe(url(A))
    app.state = applyEvent(app.state, { t: 'ProfileUpdated', d: { user: { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: N, avatar_still: null, style: { font: null, colors: [] } }, card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null } } }, 0)
    flushSync()
    expect(document.querySelector('img')!.getAttribute('src')).toBe(url(N))
  })
  it('holds the still under reduced motion, even on a card', () => {
    motion.reducedMotion = true
    try {
      mountAv({ place: 'card' }, { avatar_hash: A, avatar_still: S })
      const img = document.querySelector('img')!
      FakeIntersectionObserver.set(img, true)
      img.closest('.av')!.dispatchEvent(new Event('pointerenter'))
      flushSync()
      expect(img.getAttribute('src')).toBe(url(S))
    } finally {
      motion.reducedMotion = false
    }
  })
  it('interactive avatar opens the card', () => {
    mountAv({ interactive: true, serverId: 'S1' }, { avatar_hash: null, avatar_still: null })
    const b = document.querySelector('button')!
    b.click()
    flushSync()
    expect(profileUi.card).toMatchObject({ userId: 'U2', serverId: 'S1' })
  })
})

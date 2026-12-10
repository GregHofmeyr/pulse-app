// @vitest-environment jsdom
// Against Svelte itself: the height is read before the {#if} swaps its content, and eased to the new one after (#853).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import HeightFixture from './testFixtures/HeightFixture.svelte'
import GlideFixture from './testFixtures/GlideFixture.svelte'

describe('tweenHeightOn', () => {
  let target: HTMLElement
  let animate: ReturnType<typeof vi.fn>
  beforeEach(() => {
    target = document.body.appendChild(document.createElement('div'))
    animate = vi.fn(() => ({ cancel() {}, onfinish: null, oncancel: null }))
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, writable: true, value: animate })
    // jsdom lays nothing out: an edit box is 80px tall, text 20px
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) { return this.querySelector('textarea') ? 80 : 20 },
    })
  })
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate
    delete (HTMLElement.prototype as { offsetHeight?: unknown }).offsetHeight
    target.remove()
  })

  it('measures nothing on mount', () => {
    const cmp = mount(HeightFixture, { target, props: { editing: false } })
    flushSync()
    expect(animate).not.toHaveBeenCalled()
    unmount(cmp)
  })

  it('opens from the old height to the new, and closes back', () => {
    const props = $state({ editing: false })
    const cmp = mount(HeightFixture, { target, props })
    flushSync()
    props.editing = true
    flushSync()
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames] = animate.mock.calls[0] as unknown as [Keyframe[]]
    expect(frames[0].height).toBe('20px')
    expect(frames[1].height).toBe('80px')
    props.editing = false
    flushSync()
    const [back] = animate.mock.calls[1] as unknown as [Keyframe[]]
    expect(back[0].height).toBe('80px')
    expect(back[1].height).toBe('20px')
    unmount(cmp)
  })
})

describe('glideOn', () => {
  let target: HTMLElement
  let animate: ReturnType<typeof vi.fn>
  beforeEach(() => {
    target = document.body.appendChild(document.createElement('div'))
    animate = vi.fn(() => ({ cancel() {}, onfinish: null, oncancel: null }))
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, writable: true, value: animate })
    // jsdom lays nothing out: rows are 40px tall, stacked in DOM order; the list is 400px
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
      configurable: true, writable: true,
      value(this: Element) {
        const i = this.classList.contains('row') ? [...this.parentElement!.children].indexOf(this) : 0
        const h = this.classList.contains('row') ? 40 : 400
        return { left: 0, top: i * 40, width: 100, height: h, right: 100, bottom: i * 40 + h, x: 0, y: i * 40 } as DOMRect
      },
    })
  })
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate
    delete (Element.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect
    target.remove()
  })

  it('the rows that moved glide from where they were; new ones just land', () => {
    const props = $state({ ids: ['a', 'b', 'c'] })
    const cmp = mount(GlideFixture, { target, props })
    flushSync()
    expect(animate).not.toHaveBeenCalled()
    props.ids = ['c', 'a', 'b', 'd']
    flushSync()
    // c came up two rows, a and b went down one each; d is new
    const moves = animate.mock.calls.map(([f]) => (f as Keyframe[])[0].translate)
    expect(moves.sort()).toEqual(['0px -40px', '0px -40px', '0px 80px'])
    unmount(cmp)
  })

  it('nothing glides while off (a drag), nor across a scope change (another server)', () => {
    const props = $state({ ids: ['a', 'b'], off: true, scope: 's1' })
    const cmp = mount(GlideFixture, { target, props })
    flushSync()
    props.ids = ['b', 'a']
    flushSync()
    expect(animate).not.toHaveBeenCalled()
    props.off = false
    props.scope = 's2'
    props.ids = ['a', 'b']
    flushSync()
    expect(animate).not.toHaveBeenCalled()
    unmount(cmp)
  })
})

describe('fadeOn', () => {
  it('plays on a change, not on mount, and the list is the same element', async () => {
    const { default: FadeFixture } = await import('./testFixtures/FadeFixture.svelte')
    const target = document.body.appendChild(document.createElement('div'))
    const animate = vi.fn(() => ({ cancel() {} }))
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, writable: true, value: animate })
    const props = $state({ serverId: 'a' })
    const cmp = mount(FadeFixture, { target, props })
    flushSync()
    const list = target.querySelector('.list')
    expect(animate).not.toHaveBeenCalled()
    props.serverId = 'b'
    flushSync()
    expect(animate).toHaveBeenCalledTimes(1)
    expect(target.querySelector('.list')).toBe(list)
    unmount(cmp)
    delete (Element.prototype as { animate?: unknown }).animate
    target.remove()
  })
})

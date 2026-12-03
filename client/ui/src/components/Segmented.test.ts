// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Segmented from './Segmented.svelte'

let cmp: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})
const options = ['All', 'Mentions', 'Threads', 'Reminders', 'Scheduled', 'Saved'].map((l) => ({ value: l.toLowerCase(), label: l }))
const seg = () => document.querySelector<HTMLDivElement>('.seg')!

describe('Segmented', () => {
  it('a radiogroup of radios; a click picks', () => {
    const onchange = vi.fn()
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange } })
    flushSync()
    expect(seg().getAttribute('role')).toBe('radiogroup')
    const radios = [...seg().querySelectorAll('[role=radio]')]
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false'])
    ;(radios[5] as HTMLButtonElement).click()
    expect(onchange).toHaveBeenCalledWith('saved')
  })

  it('size sm marks the compact row', () => {
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {}, size: 'sm' } })
    flushSync()
    expect(seg().classList.contains('sm')).toBe(true)
  })

  it('fades the side that has more to scroll to (#454)', () => {
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {} } })
    flushSync()
    const el = seg()
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 500 })
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 300 })
    el.scrollLeft = 0
    el.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(el.classList.contains('more-start')).toBe(false)
    expect(el.classList.contains('more-end')).toBe(true)
    el.scrollLeft = 200
    el.dispatchEvent(new Event('scroll'))
    flushSync()
    expect(el.classList.contains('more-start')).toBe(true)
    expect(el.classList.contains('more-end')).toBe(false)
  })

  it('a vertical wheel scrolls the overflowing row sideways', () => {
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {} } })
    flushSync()
    const el = seg()
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 500 })
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 300 })
    const e = new WheelEvent('wheel', { deltaY: 60, cancelable: true })
    el.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
    expect(el.scrollLeft).toBe(60)
  })

  it('scrolls the picked option into view inside the row, not the page', () => {
    const W = 80
    const idx = (el: HTMLElement) => (el.parentElement ? [...el.parentElement.children].indexOf(el) : 0)
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return idx(this) * W }),
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(W),
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300),
    ]
    try {
      cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'saved', onchange: () => {} } })
      flushSync()
      expect(seg().scrollLeft).toBe(5 * W + W - 300 + 24)
    } finally {
      for (const s of spies) s.mockRestore()
    }
  })

  it('with tabs: a tablist whose tabs control their panels; arrows, Home and End move and pick (#716)', () => {
    const onchange = vi.fn()
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'threads', onchange, tabs: 'x' } })
    flushSync()
    expect(seg().getAttribute('role')).toBe('tablist')
    const tabs = [...seg().querySelectorAll<HTMLButtonElement>('[role=tab]')]
    expect(tabs[2].id).toBe('x-tab-threads')
    expect(tabs[2].getAttribute('aria-controls')).toBe('x-panel-threads')
    expect(tabs[2].getAttribute('aria-selected')).toBe('true')
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1])
    const cases: [string, string, number][] = [['ArrowRight', 'reminders', 3], ['ArrowLeft', 'mentions', 1], ['Home', 'all', 0], ['End', 'saved', 5]]
    for (const [key, picked, focused] of cases) {
      tabs[2].focus()
      tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      expect(onchange).toHaveBeenLastCalledWith(picked)
      expect(document.activeElement).toBe(tabs[focused])
    }
  })

  it('as a radiogroup keeps a native radio group\'s keys: one tab stop, arrows (all four) pick and wrap, Home / End', () => {
    const onchange = vi.fn()
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'threads', onchange } })
    flushSync()
    const radios = [...seg().querySelectorAll<HTMLButtonElement>('[role=radio]')]
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1])
    const cases: [string, string, number][] = [['ArrowRight', 'reminders', 3], ['ArrowDown', 'reminders', 3], ['ArrowLeft', 'mentions', 1], ['ArrowUp', 'mentions', 1], ['Home', 'all', 0], ['End', 'saved', 5]]
    for (const [key, picked, focused] of cases) {
      radios[2].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      expect(onchange).toHaveBeenLastCalledWith(picked)
      expect(document.activeElement).toBe(radios[focused])
    }
  })

  it('with no option picked, the first is the tab stop', () => {
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'gone', onchange: () => {} } })
    flushSync()
    expect([...seg().querySelectorAll<HTMLButtonElement>('[role=radio]')].map((r) => r.tabIndex)).toEqual([0, -1, -1, -1, -1, -1])
  })

  it('a value picker is the bordered row; view tabs (track, or a tablist) take the shared .tab-track look', () => {
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {} } })
    flushSync()
    expect(seg().classList.contains('tab-track')).toBe(false)
    unmount(cmp)
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {}, track: true } })
    flushSync()
    expect(seg().getAttribute('role')).toBe('radiogroup')
    expect(seg().classList.contains('tab-track')).toBe(true)
    unmount(cmp)
    cmp = mount(Segmented, { target: document.body, props: { label: 'Show', options, value: 'all', onchange: () => {}, tabs: 'x' } })
    flushSync()
    expect(seg().classList.contains('tab-track')).toBe(true)
  })
})

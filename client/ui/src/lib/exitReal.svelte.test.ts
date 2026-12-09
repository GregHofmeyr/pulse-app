// @vitest-environment jsdom
// Against Svelte itself (not a stub of it): a dialog closed by its {#if} or swapped by its {#key}, and a portalled
// cursor menu, are off the page when their action's cleanup runs, so motion.ts puts them back for their exit (#845).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import ExitFixture from './testFixtures/ExitFixture.svelte'
import { markMotion } from './motion'

describe('dialog and menu exits, with real Svelte teardown', () => {
  let target: HTMLElement
  beforeEach(() => {
    target = document.body.appendChild(document.createElement('div'))
    // motion on: jsdom has no Web Animations
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true, writable: true,
      value: () => ({ cancel() {}, finished: new Promise(() => {}), onfinish: null, oncancel: null }),
    })
  })
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate
    target.remove()
    document.querySelectorAll('[data-test]').forEach((el) => el.remove())
  })

  it('a dialog its {#if} closes comes back, inert and without ids, in the same place', async () => {
    const props = $state({ dialog: true, menu: false, keyed: 0 })
    const cmp = mount(ExitFixture, { target, props })
    flushSync()
    props.dialog = false
    flushSync()
    await Promise.resolve()
    const ghost = document.querySelector<HTMLElement>('[data-test="overlay-0"]')
    expect(ghost).not.toBeNull()
    expect(ghost!.inert).toBe(true)
    expect(ghost!.parentElement?.classList.contains('app-root')).toBe(true)
    expect(ghost!.querySelector('[id]')).toBeNull()
    expect(ghost!.classList.contains('fade-in')).toBe(false)
    unmount(cmp)
  })

  it('swapped by its {#key}: the old one leaves beneath the new one, which is the live one', async () => {
    const props = $state({ dialog: true, menu: false, keyed: 0 })
    const cmp = mount(ExitFixture, { target, props })
    flushSync()
    props.keyed = 1
    flushSync()
    await Promise.resolve()
    const old = document.querySelector<HTMLElement>('[data-test="overlay-0"]')
    const now = document.querySelector<HTMLElement>('[data-test="overlay-1"]')
    expect(now).not.toBeNull()
    expect(now!.inert).not.toBe(true)
    expect(old?.inert).toBe(true)
    // beneath the one opened in the same tick
    expect(old!.compareDocumentPosition(now!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1)
    expect(document.querySelectorAll('#field').length).toBe(1)
    unmount(cmp)
  })

  it('a portalled cursor menu comes back on the body for its exit', () => {
    const props = $state({ dialog: false, menu: true, keyed: 0 })
    const cmp = mount(ExitFixture, { target, props })
    flushSync()
    expect(document.querySelector('[data-test="menu"]')?.parentElement).toBe(document.body)
    props.menu = false
    flushSync()
    const ghost = document.querySelector<HTMLElement>('[data-test="menu"]')
    expect(ghost?.inert).toBe(true)
    expect(ghost?.parentElement).toBe(document.body)
    unmount(cmp)
  })

  it('gated |global row exits: unmarked, a whole list going is gone at once; a marked row is held for its exit', () => {
    const props = $state({ dialog: false, menu: false, keyed: 0, list: true, rows: ['a', 'b', 'c'] })
    const cmp = mount(ExitFixture, { target, props })
    flushSync()
    props.list = false
    flushSync()
    expect(document.querySelector('.list')).toBeNull()
    props.list = true
    flushSync()
    markMotion(['gone:b'])
    props.rows = ['a', 'c']
    flushSync()
    expect(document.querySelector('[data-row="b"]')).not.toBeNull()
    expect(document.querySelectorAll('.row').length).toBe(3)
    unmount(cmp)
  })
})

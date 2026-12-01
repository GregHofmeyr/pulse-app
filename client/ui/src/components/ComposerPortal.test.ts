// @vitest-environment jsdom
// The composer's popovers drawn out at the page (#775, as the cursor menus in #763): a `position: fixed` popover inside
// an ancestor with a transform (a panel mid-slide, a popout) is placed against that ancestor, not the window. The +
// menu, Send later (and its own date picker) and the Scheduled list each move out to the page, or to the open modal
// they were opened in, and keep working from there: the keys move in them, Escape and Tab go back to where they hang
// off, a press outside closes them, and focus moving into one isn't focus leaving the composer.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }))

import Composer from './Composer.svelte'
import ScheduledPopover from './ScheduledPopover.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { positionAt } from '../lib/composerDom'
import { modal } from '../lib/actions'
import { plusButton, plusItem } from './plusMenuHarness'

let cmp: ReturnType<typeof mount> | undefined
let tile: HTMLDivElement
beforeEach(() => {
  app.state = { ...emptyState() }
  // a transformed ancestor, as a panel mid-slide
  tile = document.createElement('div')
  tile.style.transform = 'translate(200px, 120px)'
  document.body.append(tile)
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

function show(target: HTMLElement = tile, extra: Record<string, unknown> = {}) {
  cmp = mount(Composer, {
    target,
    props: {
      placeholder: 'Message', draftKey: `K${Math.random()}`, replyingTo: null, onCancelReply: () => {}, onSend: () => {}, onTyping: () => {},
      files: true, onSchedule: async () => {}, scheduledCount: 1, onShowScheduled: () => {},
      mentionables: [{ id: 'U2', name: 'sam', username: 'sam', alts: ['sam'] }], serverId: 'S1', ...extra,
    },
  })
  flushSync()
  return document.querySelector<HTMLElement>('[role="textbox"]')!
}
function type(box: HTMLElement, text: string) {
  box.replaceChildren(document.createTextNode(text))
  box.focus()
  const p = positionAt(box, text.length)
  const r = document.createRange()
  r.setStart(p.node, p.offset)
  r.collapse(true)
  getSelection()!.removeAllRanges()
  getSelection()!.addRange(r)
  document.dispatchEvent(new Event('selectionchange'))
  box.dispatchEvent(new InputEvent('input', { bubbles: true }))
  flushSync()
}
const settle = () => new Promise((r) => setTimeout(r, 0))
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
const plusMenu = () => document.querySelector<HTMLElement>('[role=menu][aria-label="Add to your message"]')
const laterMenu = () => document.querySelector<HTMLElement>('[role=menu][aria-label="Send later"]')

describe('composer popovers drawn out at the page (#775)', () => {
  it('the + menu opened inside a transformed panel is drawn on <body>, its first row focused', async () => {
    show()
    plusButton()!.click()
    flushSync()
    await settle()
    expect(plusMenu()!.parentElement).toBe(document.body)
    expect(tile.contains(plusMenu())).toBe(false)
    expect(plusMenu()!.contains(document.activeElement)).toBe(true)
  })

  it('the + menu: arrows still move, Escape closes it back on the + button', async () => {
    show()
    plusButton()!.click()
    flushSync()
    await settle()
    const first = document.activeElement
    key(first!, 'ArrowDown')
    expect(document.activeElement).not.toBe(first)
    key(document.activeElement!, 'Escape')
    flushSync()
    expect(plusMenu()).toBeNull()
    expect(document.activeElement).toBe(plusButton())
  })

  it('Send later is drawn on <body>; Escape closes it back on the + button; a press outside closes it', async () => {
    show()
    plusItem('later')!.click()
    flushSync()
    await settle()
    expect(laterMenu()!.parentElement).toBe(document.body)
    expect(laterMenu()!.contains(document.activeElement)).toBe(true)
    key(document.activeElement!, 'Escape')
    flushSync()
    expect(laterMenu()).toBeNull()
    expect(document.activeElement).toBe(plusButton())

    plusItem('later')!.click()
    flushSync()
    await settle()
    // a press in it doesn't close it
    laterMenu()!.querySelector('[role=menuitem]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    flushSync()
    expect(laterMenu()).not.toBeNull()
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    flushSync()
    expect(laterMenu()).toBeNull()
  })

  it('Tab off the end of Send later closes it back on the + button (not off the end of the page)', async () => {
    show()
    plusItem('later')!.click()
    flushSync()
    await settle()
    const items = [...laterMenu()!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    items[items.length - 1].focus()
    key(items[items.length - 1], 'Tab')
    flushSync()
    expect(laterMenu()).toBeNull()
    expect(document.activeElement).toBe(plusButton())
  })

  it("Send later's date picker is drawn on <body> too, and Tab stays in it", async () => {
    type(show(), 'see you at 8')
    plusItem('later')!.click()
    flushSync()
    await settle()
    ;[...laterMenu()!.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find((b) => b.textContent?.includes('Pick a date'))!.click()
    flushSync()
    await settle()
    const picker = document.querySelector<HTMLElement>('[role=dialog][aria-label="Send later"]')!
    expect(picker.parentElement).toBe(document.body)
    const list = [...picker.querySelectorAll<HTMLElement>('button:not(:disabled), input')]
    list[list.length - 1].focus()
    key(list[list.length - 1], 'Tab')
    expect(picker.contains(document.activeElement)).toBe(true)
    key(document.activeElement!, 'Escape')
    flushSync()
    expect(document.querySelector('[role=dialog][aria-label="Send later"]')).toBeNull()
    expect(document.activeElement).toBe(plusButton())
  })

  it('inside an open modal they go to the modal root instead (the rest of the page is inert)', async () => {
    const dialog = document.createElement('div')
    dialog.tabIndex = -1
    const inner = document.createElement('div')
    inner.style.transform = 'scale(.9)'
    dialog.append(inner)
    document.body.append(dialog)
    const m = modal(dialog, () => {})
    show(inner)
    plusButton()!.click()
    flushSync()
    await settle()
    expect(plusMenu()!.parentElement).toBe(dialog)
    expect(plusMenu()!.contains(document.activeElement)).toBe(true)
    m.destroy()
  })

  it("focus moving into the + menu isn't focus leaving the composer: a suggestion list stays", async () => {
    const box = show()
    type(box, 'hi @s')
    expect(document.querySelector('[role=listbox]')).not.toBeNull()
    plusButton()!.click()
    flushSync()
    await settle()
    expect(plusMenu()!.parentElement).toBe(document.body)
    expect(plusMenu()!.contains(document.activeElement)).toBe(true)
    flushSync()
    expect(document.querySelector('[role=listbox]')).not.toBeNull()
    // focus going somewhere else on the page still closes it
    const outside = document.createElement('input')
    document.body.append(outside)
    outside.focus()
    flushSync()
    expect(document.querySelector('[role=listbox]')).toBeNull()
  })

  describe('the Scheduled list', () => {
    let anchor: HTMLButtonElement
    beforeEach(() => {
      anchor = document.createElement('button')
      anchor.textContent = '1 scheduled message'
      tile.append(anchor)
    })

    it('is drawn on <body>, takes the focus, and Escape closes it back on its button', async () => {
      const onClose = vi.fn()
      cmp = mount(ScheduledPopover, { target: tile, props: { anchor, channelId: 'C1', onClose } })
      flushSync()
      await settle()
      const pop = document.querySelector<HTMLElement>('[role=dialog][aria-label="Scheduled messages"]')!
      expect(pop.parentElement).toBe(document.body)
      expect(pop.contains(document.activeElement)).toBe(true)
      key(document.activeElement!, 'Escape')
      expect(onClose).toHaveBeenCalled()
      expect(document.activeElement).toBe(anchor)
    })

    it('a press outside closes it, a press in it does not', async () => {
      const onClose = vi.fn()
      cmp = mount(ScheduledPopover, { target: tile, props: { anchor, channelId: 'C1', onClose } })
      flushSync()
      await settle()
      const pop = document.querySelector<HTMLElement>('[role=dialog][aria-label="Scheduled messages"]')!
      pop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      expect(onClose).not.toHaveBeenCalled()
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      expect(onClose).toHaveBeenCalled()
    })
  })
})

// @vitest-environment jsdom
// The rest of the popovers drawn out at the page (#790, after #763 and #775): a `position: fixed` popover inside an
// ancestor with a transform (a panel mid-slide, a popout) is placed against that ancestor, not the window. The
// composer's wheel, poll and plan popovers (off its + button) and the Remind me date picker (a message's, a quote's,
// a clip's) each move out to the page and keep working from there: Tab stays in them, Escape closes them back on what
// they hang off, a press outside closes them, and focus moving into one isn't focus leaving the composer.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string) => (cmd.startsWith('list_') ? [] : undefined) }))

import Composer from './Composer.svelte'
import MessageItem from './MessageItem.svelte'
import QuoteItem from './QuoteItem.svelte'
import ClipActions from './ClipActions.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { positionAt } from '../lib/composerDom'
import { setPlanSomething } from '../lib/plans.svelte'
import { plusButton, plusItem } from './plusMenuHarness'

let cmp: ReturnType<typeof mount> | undefined
let tile: HTMLDivElement
beforeEach(() => {
  app.state = {
    ...emptyState(),
    channels: { C1: { id: 'C1', server_id: 'S1', kind: 'text', name: 'general', position: 0 } },
  }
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

const settle = () => new Promise((r) => setTimeout(r, 0))
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
const focusables = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((e) => e.tabIndex >= 0) // as lib/actions: a Segmented's unpicked options are -1

function showComposer() {
  cmp = mount(Composer, {
    target: tile,
    props: {
      placeholder: 'Message', draftKey: `K${Math.random()}`, replyingTo: null, onCancelReply: () => {}, onSend: () => {}, onTyping: () => {},
      wheelChannel: 'C1', pollChannel: 'C1', planChannel: 'C1',
      mentionables: [{ id: 'U2', name: 'sam', username: 'sam', alts: ['sam'] }], serverId: 'S1',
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

const tools = [
  { id: 'wheel', label: 'Picker wheel' },
  { id: 'poll', label: 'New poll' },
  { id: 'plan', label: 'New plan' },
]

describe("the composer's wheel, poll and plan popovers drawn out at the page (#790)", () => {
  beforeEach(() => setPlanSomething(true))

  for (const t of tools) {
    const pop = () => document.querySelector<HTMLElement>(`[role=dialog][aria-label="${t.label}"]`)

    it(`${t.id}: drawn on <body>, focus in it; Escape closes it back on the + button`, async () => {
      showComposer()
      plusItem(t.id)!.click()
      flushSync()
      await settle()
      flushSync()
      expect(pop()!.parentElement).toBe(document.body)
      expect(tile.contains(pop())).toBe(false)
      expect(pop()!.contains(document.activeElement)).toBe(true)
      // a field's own Escape (the wheel's leaves the field first) aside, Escape on the popover closes it
      pop()!.focus()
      key(pop()!, 'Escape')
      flushSync()
      expect(pop()).toBeNull()
      expect(document.activeElement).toBe(plusButton())
    })

    it(`${t.id}: Tab off either end stays in it (not off the end of the page)`, async () => {
      showComposer()
      plusItem(t.id)!.click()
      flushSync()
      await settle()
      flushSync()
      const list = focusables(pop()!)
      list[list.length - 1].focus()
      key(list[list.length - 1], 'Tab')
      expect(document.activeElement).toBe(list[0])
      key(list[0], 'Tab', { shiftKey: true })
      expect(document.activeElement).toBe(list[list.length - 1])
    })

    it(`${t.id}: a press in it doesn't close it, a press outside does`, async () => {
      showComposer()
      plusItem(t.id)!.click()
      flushSync()
      await settle()
      flushSync()
      pop()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      flushSync()
      expect(pop()).not.toBeNull()
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      flushSync()
      expect(pop()).toBeNull()
    })
  }

  it("focus moving into the poll composer isn't focus leaving the composer: a suggestion list stays", async () => {
    const box = showComposer()
    type(box, 'hi @s')
    expect(document.querySelector('[role=listbox][aria-label]:not([aria-label="Wheels"])')).not.toBeNull()
    const list = () => document.querySelector('.wrap [role=listbox]')
    expect(list()).not.toBeNull()
    plusItem('poll')!.click()
    flushSync()
    await settle()
    flushSync()
    const pop = document.querySelector<HTMLElement>('[role=dialog][aria-label="New poll"]')!
    expect(pop.parentElement).toBe(document.body)
    expect(pop.contains(document.activeElement)).toBe(true)
    expect(list()).not.toBeNull()
  })
})

describe('the Remind me date picker drawn out at the page (#790)', () => {
  const msg = (over: Partial<Message> = {}): Message => ({
    id: 'M1', channel_id: 'C1', author_id: 'U2', kind: 'normal', content: 'the plan for friday',
    reply_to_id: null, created_at: '2026-11-16T09:00:00.000Z', edited_at: null, deleted: false, mentions: [],
    reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], ...over,
  })
  const hover = (el: Element) => { el.dispatchEvent(new Event('pointerover', { bubbles: true })); el.dispatchEvent(new Event('pointerenter')); flushSync() }
  const custom = () => [...document.querySelectorAll<HTMLButtonElement>('[role=menu][aria-label="Remind me about this"] [role=menuitem]')].at(-1)!
  const picker = () => document.querySelector<HTMLElement>('[role=dialog][aria-label="Remind me about this"]')
  const nameOf = (id: string | null) => (id === 'U2' ? 'sam' : 'alex')

  async function check() {
    custom().click()
    flushSync()
    await settle()
    flushSync()
    expect(picker()!.parentElement).toBe(document.body)
    expect(tile.contains(picker())).toBe(false)
    expect(picker()!.contains(document.activeElement)).toBe(true)
    const list = focusables(picker()!)
    list[list.length - 1].focus()
    key(list[list.length - 1], 'Tab')
    expect(picker()!.contains(document.activeElement)).toBe(true)
    key(document.activeElement!, 'Escape')
    flushSync()
    expect(picker()).toBeNull()
  }

  it("a message's", async () => {
    const m = msg()
    app.state = { ...app.state, messages: { C1: [m] } }
    cmp = mount(MessageItem, { target: tile, props: {
      message: m, serverId: null, name: 'sam', nameOf, replyTo: null,
      grouped: false, mine: false, onReply: () => {}, onEdit: async () => {}, onDelete: async () => {}, meId: 'U1',
    } })
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click()
    flushSync()
    hover([...document.querySelectorAll<HTMLButtonElement>('[role=menu][aria-label="Message actions"] > [role=menuitem]')].find((b) => b.textContent?.trim() === 'Remind me')!)
    await check()
  })

  it("a quote's", async () => {
    const q = msg({ content: '“hi” — sam', quote: { lines: [{ id: 'L1', speaker_id: 'U2', speaker_name: null, text: 'hi', media: null, caption: null, awards: 0, awarders: [], awarded: false }], year: 2026, said_on: null, reply_count: 0, last_reply_id: null, replies_seen: null, wins: [] } })
    app.state = { ...app.state, channels: { C1: { id: 'C1', server_id: 'S1', kind: 'quotes', name: 'quotes', position: 0 } }, messages: { C1: [q] } }
    cmp = mount(QuoteItem, { target: tile, props: { message: q, serverId: 'S1', meId: 'U1', nameOf, onReply: () => {}, onEdit: () => {}, onDelete: async () => {} } })
    flushSync()
    document.querySelector<HTMLElement>('.line')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    flushSync()
    hover([...document.querySelectorAll<HTMLButtonElement>('[role=menu][aria-label="Line actions"] > [role=menuitem]')].find((b) => b.textContent?.trim() === 'Remind me')!)
    await check()
  })

  it("a clip's", async () => {
    const c = msg({ content: 'nice shot', clip: { game_id: null } as unknown as Message['clip'] })
    app.state = { ...app.state, channels: { C1: { id: 'C1', server_id: 'S1', kind: 'clips', name: 'clips', position: 0 } }, messages: { C1: [c] } }
    cmp = mount(ClipActions, { target: tile, props: { message: c, serverId: 'S1', mine: false, onDownload: () => {} } })
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label="Clip actions"]')!.click()
    flushSync()
    hover([...document.querySelectorAll<HTMLButtonElement>('.clip-actions [role=menu] > [role=menuitem]')].find((b) => b.textContent?.trim() === 'Remind me')!)
    await check()
  })
})

// @vitest-environment jsdom
// Menus drawn out at the page (#763): a `position: fixed` menu inside an ancestor with a transform (a tile, a popover
// mid-entrance) is placed against that ancestor, not the window. Each cursor menu moves itself out to the page, or to
// the open modal it was opened in (everything else is inert there), and keeps working from there: focus goes in and
// back, Escape and outside presses close it, and a press in it isn't a press outside the popover it came from.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))

import MemberMenu from './MemberMenu.svelte'
import ParticipantMenu from './ParticipantMenu.svelte'
import MessageMenu from './MessageMenu.svelte'
import ConversationMenu from './ConversationMenu.svelte'
import ServerMenu from './ServerMenu.svelte'
import PersonMenu from './PersonMenu.svelte'
import { app } from '../lib/store.svelte'
import { applyReady, emptyState } from '../lib/state'
import { testMe, testReady } from '../lib/testReady'
import { clickOutside, containsOwned, modal } from '../lib/actions'

const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }

let cmp: ReturnType<typeof mount> | undefined
let opener: HTMLButtonElement
let tile: HTMLDivElement
beforeEach(() => {
  app.state = applyReady(emptyState(), testReady([], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }, { user: sam, nickname: null }] }],
  }))
  // a transformed ancestor, as a grid tile or a popover mid-entrance
  tile = document.createElement('div')
  tile.style.transform = 'translate(200px, 120px)'
  opener = document.createElement('button')
  opener.textContent = 'sam'
  tile.append(opener)
  document.body.append(tile)
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const menu = () => document.querySelector<HTMLElement>('[role=menu]')
const noop = () => {}
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))

// [name, open, takes the focus on open] (the conversation menu leaves it where it was)
const MENUS: [string, () => ReturnType<typeof mount>, boolean][] = [
  ['MemberMenu', () => mount(MemberMenu, { target: tile, props: { serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose: noop } }), true],
  ['ParticipantMenu', () => mount(ParticipantMenu, { target: tile, props: { channelId: 'V1', serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose: noop } as never }), true],
  ['MessageMenu', () => mount(MessageMenu, { target: tile, props: { pinned: false, x: 24, y: 24, opener, onPin: noop, onClose: noop } as never }), true],
  ['ConversationMenu', () => mount(ConversationMenu, { target: tile, props: { channel: { id: 'D1', server_id: null, kind: 'dm', name: null, position: 0 }, muted: false, show: 'all', at: { x: 24, y: 24 }, onClose: noop } as never }), false],
  ['ServerMenu', () => mount(ServerMenu, { target: tile, props: { serverId: 'S1', name: 'Home', x: 24, y: 24, opener, onClose: noop } as never }), true],
]

describe('menus drawn out at the page (#763)', () => {
  it.each(MENUS)('%s opened inside a transformed tile is drawn on <body>, with the focus in it', async (_, open, focuses) => {
    cmp = open()
    flushSync()
    expect(menu()).not.toBeNull()
    expect(menu()!.parentElement).toBe(document.body)
    expect(tile.contains(menu())).toBe(false)
    if (focuses) expect(menu()!.contains(document.activeElement)).toBe(true)
  })

  it('arrow keys still move through it, and Escape closes it with the focus back on what opened it', async () => {
    const onClose = vi.fn()
    cmp = mount(MemberMenu, { target: tile, props: { serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose } })
    flushSync()
    const first = document.activeElement
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).not.toBe(first)
    expect(menu()!.contains(document.activeElement)).toBe(true)
    key(document.activeElement!, 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('closing takes it off the page, and only it', () => {
    cmp = mount(MemberMenu, { target: tile, props: { serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose: noop } })
    flushSync()
    // what else is on the page after it (the tooltip, another popover) stays
    const after = document.createElement('div')
    document.body.append(after)
    unmount(cmp)
    cmp = undefined
    expect(menu()).toBeNull()
    expect(after.isConnected).toBe(true)
    expect(opener.isConnected).toBe(true)
  })

  it('a press in it is not a press outside the popover it was opened in (a profile card stays open)', async () => {
    const outside = vi.fn()
    const card = clickOutside(tile, outside)
    cmp = mount(MemberMenu, { target: tile, props: { serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose: noop } })
    flushSync()
    await new Promise((r) => setTimeout(r, 0))
    expect(containsOwned(tile, menu()!.querySelector('[data-item]'))).toBe(true)
    menu()!.querySelector('[data-item]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(outside).not.toHaveBeenCalled()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(outside).toHaveBeenCalledTimes(1)
    card.destroy()
  })

  it("inside an open modal it goes to the modal's root instead (the rest of the page is inert), e.g. the quick switcher", async () => {
    const dialog = document.createElement('div')
    dialog.tabIndex = -1
    const inner = document.createElement('div')
    inner.style.transform = 'scale(.9)'
    dialog.append(inner)
    document.body.append(dialog)
    const m = modal(dialog, noop)
    cmp = mount(MemberMenu, { target: inner, props: { serverId: 'S1', userId: 'U2', x: 24, y: 24, opener, onClose: noop } })
    flushSync()
    expect(menu()!.parentElement).toBe(dialog)
    expect(menu()!.contains(document.activeElement)).toBe(true)
    m.destroy()
  })

  it("a person menu's Escape still goes no further than the menu (the inbox or search around it stays open)", () => {
    const around = vi.fn()
    const win = (e: KeyboardEvent) => { if (e.key === 'Escape') around() }
    window.addEventListener('keydown', win)
    const onClose = vi.fn()
    cmp = mount(PersonMenu, { target: tile, props: { menu: { userId: 'U2', serverId: 'S1', x: 24, y: 24, opener }, onClose } })
    flushSync()
    expect(menu()!.parentElement).toBe(document.body)
    key(document.activeElement!, 'Escape')
    expect(onClose).toHaveBeenCalled()
    expect(around).not.toHaveBeenCalled()
    window.removeEventListener('keydown', win)
  })
})

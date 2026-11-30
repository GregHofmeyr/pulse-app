// @vitest-environment jsdom
// The shared person zone (#335): every surface that names someone wraps the name, avatar or line in it, so a
// right-click (or ContextMenu / Shift+F10 on what has focus inside) opens their person menu, the same MemberMenu as
// everywhere: the self variant for you, Unblock for someone you've blocked, nothing for no one.
import { createRawSnippet, flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))

import PersonZone from './PersonZone.svelte'
import Harness from './PersonZoneHarness.test.svelte'
import { app } from '../lib/store.svelte'
import { applyReady, emptyState } from '../lib/state'
import { testMe, testReady } from '../lib/testReady'

const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const kim = { id: 'U3', username: 'kim', display_name: 'kim', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }

let cmp: ReturnType<typeof mount> | undefined
beforeEach(() => {
  app.state = applyReady(emptyState(), testReady([], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }, { user: sam, nickname: null }, { user: kim, nickname: null }] }],
  }))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const menu = () => document.querySelector('[role=menu]')
const items = () => [...document.querySelectorAll('[role=menu] > [data-item]')].map((b) => b.getAttribute('data-item'))
const rightClick = (el: Element) => {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  el.dispatchEvent(e)
  flushSync()
  return e
}
function show(userId: string | null, html = '<span class="who">them</span>', extra: Record<string, unknown> = {}) {
  cmp = mount(PersonZone, { target: document.body, props: { userId, serverId: 'S1', children: createRawSnippet(() => ({ render: () => html })), ...extra } })
  flushSync()
}

describe('PersonZone (#335)', () => {
  it("right-click opens that person's menu, and claims the event", () => {
    show('U2')
    const e = rightClick(document.querySelector('.who')!)
    expect(e.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Actions for sam')
    expect(items()).toContain('message')
    expect(items()).toContain('block')
  })

  it('on yourself: the self variant (no Message, no Block)', () => {
    show('U1')
    rightClick(document.querySelector('.who')!)
    expect(menu()?.getAttribute('aria-label')).toBe('Actions for alex')
    expect(items()).not.toContain('message')
    expect(items()).not.toContain('block')
  })

  it("on someone you've blocked: Unblock", () => {
    app.state = { ...app.state, blocks: [{ user_id: 'U3', mode: 'block' }] } as never
    show('U3')
    rightClick(document.querySelector('.who')!)
    expect(items()).toContain('unblock')
  })

  it('no one (a system line): nothing opens and the event is left alone', () => {
    show(null)
    const e = rightClick(document.querySelector('.who')!)
    expect(e.defaultPrevented).toBe(false)
    expect(menu()).toBeNull()
  })

  it('Shift+F10 on a button inside opens it, and focus goes back there on Escape', () => {
    show('U2', '<button type="button" class="who">sam</button>')
    const b = document.querySelector<HTMLButtonElement>('button.who')!
    b.focus()
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    flushSync()
    expect(menu()).not.toBeNull()
    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(b)
  })

  it("adds no space round running text, and a click in the menu doesn't reach the button it sits in", () => {
    const onOuter = vi.fn()
    cmp = mount(Harness, { target: document.body, props: { onOuter } })
    flushSync()
    expect(document.querySelector('.outer')?.textContent).toBe('Forwarded · sam · now')
    rightClick(document.querySelector('.who')!)
    ;(document.querySelector('[data-item=profile]') as HTMLElement).click()
    flushSync()
    expect(onOuter).not.toHaveBeenCalled()
  })
})

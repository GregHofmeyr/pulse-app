// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))
import VoterStack from './VoterStack.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'

let cmp: ReturnType<typeof mount> | undefined
const names: Record<string, string> = { U1: 'alex', U2: 'sam', U3: 'kim', U4: 'jo', U5: 'member5', U6: 'member6', U7: 'member7' }
const show = (userIds: string[], max?: number) => {
  cmp = mount(VoterStack, { target: document.body, props: { userIds, nameOf: (id: string | null) => names[id ?? ''] ?? '?', ...(max ? { max } : {}) } })
  flushSync()
}
afterEach(() => { if (cmp) unmount(cmp); cmp = undefined; document.body.innerHTML = '' })

describe('VoterStack', () => {
  it('shows up to 5 then +N and names every voter on hover', () => {
    show(['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7'])
    expect(document.querySelectorAll('.av').length).toBe(5)
    expect(document.querySelector('.more')?.textContent).toBe('+2')
    const tip = document.querySelector('.stack')!.getAttribute('data-tip')
    expect(tip).toBe('alex, sam, kim, jo, member5, member6 and member7')
  })

  it('shows no +N when everyone fits', () => {
    show(['U1', 'U2'])
    expect(document.querySelectorAll('.av').length).toBe(2)
    expect(document.querySelector('.more')).toBeNull()
  })

  it('renders nothing for no voters', () => {
    show([])
    expect(document.body.innerHTML.replace(/<!--.*?-->/g, '').trim()).toBe('')
  })

  it('names every voter past ten, in the tip and the label, and can be focused', () => {
    const ids = Array.from({ length: 13 }, (_, n) => `V${n}`)
    cmp = mount(VoterStack, { target: document.body, props: { userIds: ids, nameOf: (id: string | null) => `name${id}` } })
    flushSync()
    const stack = document.querySelector('.stack')!
    for (const a of ['data-tip', 'aria-label']) {
      const t = stack.getAttribute(a)!
      for (const id of ids) expect(t).toContain(`name${id}`)
      expect(t).not.toContain('other')
    }
    expect(stack.getAttribute('tabindex')).toBe('0')
  })
})

describe('VoterStack person menus (#335)', () => {
  const person = (id: string) => ({ user: { id, username: names[id], display_name: names[id], avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, online: true, last_seen_at: null })
  const menuOf = () => document.querySelector('[role=menu]')?.getAttribute('aria-label')
  const list = () => document.querySelector('[role=dialog]')
  const rc = (el: Element) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
  const withPeople = () => {
    app.state = { ...emptyState(), me: person('U1').user, people: Object.fromEntries(Object.keys(names).map((id) => [id, person(id)])) } as never
  }

  it("right-click an avatar opens that voter's menu", () => {
    withPeople()
    show(['U2', 'U3'])
    rc(document.querySelectorAll('.stack .av')[1])
    flushSync()
    expect(menuOf()).toBe('Actions for kim')
  })

  it('right-click +N lists everyone; right-click a row opens their menu', () => {
    withPeople()
    show(['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7'], 3)
    rc(document.querySelector('.more')!)
    flushSync()
    expect(list()?.querySelectorAll('li')).toHaveLength(7)
    rc(list()!.querySelectorAll('.who')[6])
    flushSync()
    expect(menuOf()).toBe('Actions for member7')
  })

  it('Shift+F10 on the stack opens the list; Escape closes it and focus goes back to the stack', () => {
    withPeople()
    show(['U2', 'U3'])
    const stack = document.querySelector<HTMLElement>('.stack')!
    stack.focus()
    stack.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    flushSync()
    expect(list()).not.toBeNull()
    expect(list()!.contains(document.activeElement)).toBe(true)
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(stack)
  })
})

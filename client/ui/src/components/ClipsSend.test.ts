// @vitest-environment jsdom
// Sharing a clip from a clips channel: dropping a file or picking one opens the editor; the clips being sent
// show as pending cards at the newest end of the feed.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'
import type { ClipJob, ClipSource } from '../lib/tauri'
import { FakeIntersectionObserver, fakeMatchMedia } from '../lib/testMotion'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args), convertFileSrc: (s: string) => `asset://${s}` }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
type DragDrop = { type: 'enter'; paths: string[] } | { type: 'over' } | { type: 'drop'; paths: string[] } | { type: 'leave' }
const drag = vi.hoisted(() => ({ handler: null as ((e: { payload: unknown }) => void) | null }))
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (fn: (e: { payload: unknown }) => void) => {
      drag.handler = fn
      return () => {
        if (drag.handler === fn) drag.handler = null
      }
    },
  }),
}))
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import ClipsChannel from './ClipsChannel.svelte'
import { app, ui } from '../lib/store.svelte'
import { clipDrop, PENDING_MS } from '../lib/clipDrop.svelte'
import { applyEvent, applyReady, emptyState, setClipJob } from '../lib/state'
import { testMe, testReady } from '../lib/testReady'
import { positionAt } from '../lib/composerDom'
import { nextTask } from '../lib/testSettle'

const ready = (over = {}) =>
  testReady([{ id: 'C1', server_id: 'S1', kind: 'clips', name: 'highlights', position: 0 }], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }] }],
    games: [{ id: 'G1', server_id: 'S1', name: 'Apex', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' }],
    ...over,
  })
const clip = (id: string): Message => ({
  id, channel_id: 'C1', author_id: 'U1', kind: 'normal', content: `caption ${id}`, reply_to_id: null,
  created_at: '2026-10-01T10:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null,
  quote: null, qoty_card: null, embeds: [],
  clip: { thumb_hash: id.toLowerCase().padEnd(64, '0'), duration_ms: 65000, width: 1280, height: 720, size: 1000, game_id: 'G1', reply_count: 0, last_reply_id: null, replies_seen: null },
})
const source: ClipSource = {
  id: 'SRC1', path: '/home/alex/Videos/Apex/replay.mp4', file_name: 'replay.mp4', size: 300_000_000, duration_ms: 41_000,
  width: 2560, height: 1440, fps: 60, video_codec: 'h264', game_guess: 'apex', preview: 'direct',
}
const job = (id: string, channel_id: string, over: Partial<ClipJob> = {}): ClipJob => ({
  id, channel_id, stage: 'uploading', progress: 0.25, error: null, caption: `sending ${id}`, game_id: null, kept_ms: 9000,
  thumb_path: null, message_id: null, ...over,
})

let support = { can_send: true, reason: null as string | null }
let picked: string | null = null
let opens: (() => Promise<ClipSource>) = async () => source
let cmp: ReturnType<typeof mount> | undefined
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd)
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!
const editor = () => document.querySelector('[role="dialog"][aria-label="Share a clip"]')
const chan = () => document.querySelector<HTMLElement>('.chan')!
// jsdom has no scrollTo: a test that stubs it puts this back afterwards
const realScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo')

async function show() {
  cmp = mount(ClipsChannel, { target: document.body, props: { channelId: 'C1', serverId: 'S1' } })
  flushSync()
  await nextTask()
  flushSync()
}
// What is under the pointer (jsdom lays nothing out; the channel unless a test says otherwise), and the points asked.
let under: () => Element | null = () => chan()
const pointed: [number, number][] = []
Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => { pointed.push([x, y]); return under() } })
async function dragEvent(e: DragDrop, position = { x: 10, y: 10 }) {
  drag.handler!({ payload: { ...e, position } })
  flushSync()
  await nextTask()
  await nextTask()
  flushSync()
}

beforeEach(() => {
  support = { can_send: true, reason: null }
  picked = null
  opens = async () => source
  drag.handler = null
  under = () => chan()
  pointed.length = 0
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
  invoke.mockReset()
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_clips') return [clip('M2'), clip('M1')]
    if (cmd === 'clip_facets') return { games: [], authors: [] }
    if (cmd === 'clip_support') return support
    if (cmd === 'pick_clip_file') return picked
    if (cmd === 'open_clip') return opens()
    if (cmd === 'clip_filmstrip') return { path: '/tmp/film.jpg', tiles: 24 }
    if (cmd === 'list_replies') return []
    return undefined
  })
  app.state = applyReady(emptyState(), ready())
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
  if (realScrollTo) Object.defineProperty(Element.prototype, 'scrollTo', realScrollTo)
  else delete (Element.prototype as Partial<Element>).scrollTo
})

describe('ClipsSend', () => {
  it('dropping a video opens the editor', async () => {
    await show()
    expect(drag.handler).not.toBeNull()
    await dragEvent({ type: 'enter', paths: ['/home/alex/Videos/Apex/replay.mp4'] })
    await dragEvent({ type: 'over' })
    expect(chan().querySelector('.drop-zone')).not.toBeNull() // highlighted while a file is over it
    await dragEvent({ type: 'drop', paths: ['/home/alex/Videos/Apex/replay.mp4'] })
    expect(chan().querySelector('.drop-zone')).toBeNull()
    expect(calls('clip_support')).toHaveLength(1)
    expect(calls('open_clip')).toEqual([['open_clip', { path: '/home/alex/Videos/Apex/replay.mp4' }]])
    expect(editor()).not.toBeNull()
    expect(editor()!.textContent).toContain('replay.mp4')

    // a drag that leaves takes the highlight with it
    await dragEvent({ type: 'over' })
    await dragEvent({ type: 'leave' })
    expect(chan().querySelector('.drop-zone')).toBeNull()

    // the editor's Close puts it away
    editor()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
    await nextTask()
    flushSync()
    expect(editor()).toBeNull()

    // leaving the channel stops listening
    unmount(cmp!)
    cmp = undefined
    await nextTask()
    expect(drag.handler).toBeNull()
  })

  // A file dropped anywhere else in the window (the sidebar, or a modal over the channel) is not a clip to share.
  const VIDEO = '/home/alex/Videos/Apex/replay.mp4'
  async function dragOverAndDrop() {
    await dragEvent({ type: 'enter', paths: [VIDEO] })
    await dragEvent({ type: 'over' })
    const lit = !!chan().querySelector('.drop-zone')
    await dragEvent({ type: 'drop', paths: [VIDEO] })
    return lit
  }
  const settingsModal = () => {
    const o = document.createElement('div')
    o.innerHTML = '<div class="backdrop" data-backdrop></div><div role="dialog" aria-modal="true" aria-label="Settings"><button>Close</button></div>'
    document.body.appendChild(o)
    return o
  }

  it('a drop outside the channel does nothing', async () => {
    await show()
    const sidebar = document.body.appendChild(document.createElement('nav'))
    under = () => sidebar
    expect(await dragOverAndDrop()).toBe(false)
    expect(calls('clip_support')).toHaveLength(0)
    expect(calls('open_clip')).toHaveLength(0)
    expect(editor()).toBeNull()
  })

  it('a drop on a modal over the channel (settings) does nothing', async () => {
    await show()
    const m = settingsModal()
    under = () => m.querySelector('button')
    expect(await dragOverAndDrop()).toBe(false)
    under = () => m.querySelector('[data-backdrop]')
    expect(await dragOverAndDrop()).toBe(false)
    expect(calls('open_clip')).toHaveLength(0)
  })

  it('while a modal is open, even a point on the channel takes no drop', async () => {
    await show()
    settingsModal()
    expect(await dragOverAndDrop()).toBe(false)
    expect(calls('open_clip')).toHaveLength(0)
  })

  it("a modal opened from inside the channel (a clip's Edit) takes no drop", async () => {
    await show()
    const o = chan().appendChild(document.createElement('div'))
    o.innerHTML = '<div class="backdrop" data-backdrop></div><div role="dialog" aria-modal="true" aria-label="Edit clip"><input /></div>'
    under = () => o.querySelector('[data-backdrop]')
    expect(await dragOverAndDrop()).toBe(false)
    under = () => o.querySelector('input')
    expect(await dragOverAndDrop()).toBe(false)
    expect(calls('open_clip')).toHaveLength(0)
  })

  it('the drop position is taken from physical to CSS pixels', async () => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
    await show()
    await dragEvent({ type: 'drop', paths: [VIDEO] }, { x: 40, y: 20 })
    expect(pointed.at(-1)).toEqual([20, 10])
    expect(calls('open_clip')).toEqual([['open_clip', { path: VIDEO }]])
  })

  it('a drop on the open share editor still says one at a time', async () => {
    await show()
    await dragEvent({ type: 'drop', paths: [VIDEO] })
    expect(editor()).not.toBeNull()
    under = () => editor()
    await dragEvent({ type: 'drop', paths: ['/v/second.mp4'] })
    expect(calls('open_clip')).toHaveLength(1)
    expect(document.body.textContent).toContain('One clip at a time.')
  })

  it('two files open the first and say one at a time', async () => {
    await show()
    await dragEvent({ type: 'drop', paths: ['/v/first.mp4', '/v/second.mp4'] })
    expect(calls('open_clip')).toEqual([['open_clip', { path: '/v/first.mp4' }]])
    expect(document.body.textContent).toContain('One clip at a time.')
    expect(editor()).not.toBeNull()
  })

  it('share picks a file and opens it', async () => {
    picked = '/v/picked.mp4'
    await show()
    button('Share a clip').click()
    await nextTask()
    await nextTask()
    flushSync()
    expect(calls('pick_clip_file')).toHaveLength(1)
    expect(calls('open_clip')).toEqual([['open_clip', { path: '/v/picked.mp4' }]])
    expect(editor()).not.toBeNull()
  })

  // #382: an offered recording's Share opens the same editor on that file, and the channel is remembered for the next
  it('an offered recording opens in the editor here, and this channel is remembered', async () => {
    clipDrop.last = null
    await show()
    ui.shareClip = { channelId: 'C9', path: '/v/elsewhere.mp4', at: Date.now() } // another channel's: not ours
    flushSync()
    await nextTask()
    expect(calls('open_clip')).toEqual([])
    ui.shareClip = { channelId: 'C1', path: '/v/Apex/new.mp4', at: Date.now() }
    flushSync()
    await nextTask()
    await nextTask()
    flushSync()
    expect(ui.shareClip).toBeNull()
    expect(calls('open_clip')).toEqual([['open_clip', { path: '/v/Apex/new.mp4' }]])
    expect(editor()).not.toBeNull()
    expect(clipDrop.last).toBe('C1')
    ui.shareClip = null
  })

  // #394: a Share whose channel never opened when asked doesn't open the editor the next time the channel shows
  it("a stale offered recording is dropped, not opened", async () => {
    await show()
    ui.shareClip = { channelId: 'C1', path: '/v/Apex/old.mp4', at: Date.now() - PENDING_MS - 1000 }
    flushSync()
    await nextTask()
    await nextTask()
    flushSync()
    expect(ui.shareClip).toBeNull()
    expect(calls('open_clip')).toEqual([])
    expect(editor()).toBeNull()
  })

  it('cancelling the picker opens nothing', async () => {
    picked = null
    await show()
    button('Share a clip').click()
    await nextTask()
    await nextTask()
    flushSync()
    expect(calls('open_clip')).toHaveLength(0)
    expect(editor()).toBeNull()
  })

  it('on linux share says windows-only and opens nothing', async () => {
    support = { can_send: false, reason: 'Sharing clips is Windows-only for now.' }
    await show()
    button('Share a clip').click()
    await nextTask()
    await nextTask()
    flushSync()
    expect(document.body.textContent).toContain('Sharing clips is Windows-only for now.')
    expect(calls('pick_clip_file')).toHaveLength(0)
    expect(calls('open_clip')).toHaveLength(0)
    // a drop is refused the same way
    await dragEvent({ type: 'drop', paths: ['/v/a.mp4'] })
    expect(calls('open_clip')).toHaveLength(0)
    expect(editor()).toBeNull()
  })

  it('an unreadable file says so', async () => {
    opens = async () => { throw "Pulse couldn't read that video." }
    await show()
    await dragEvent({ type: 'drop', paths: ['/v/notes.txt'] })
    expect(document.body.textContent).toContain("Pulse couldn't read that video.")
    expect(editor()).toBeNull()
    // whatever the failure, it says the same
    opens = async () => { throw new Error('probe exploded') }
    await dragEvent({ type: 'drop', paths: ['/v/broken.mp4'] })
    expect(document.body.textContent).toContain("Pulse couldn't read that video.")
    expect(document.body.textContent).not.toContain('probe exploded')
  })

  it("a job for another channel isn't shown here", async () => {
    app.state = setClipJob(setClipJob(app.state, job('J1', 'C1')), job('J2', 'C9'))
    await show() // the wall: newest top-left
    const pending = () => [...document.querySelectorAll<HTMLElement>('.pending-clip')]
    expect(pending()).toHaveLength(1)
    expect(pending()[0].textContent).toContain('sending J1')
    expect(document.body.textContent).not.toContain('sending J2')
    const wall = [...document.querySelectorAll<HTMLElement>('.grid > *')]
    expect(wall[0].classList.contains('pending-clip')).toBe(true)
    // (each clip sits in its own cell, for its exit motion, #845)
    expect(wall[1].querySelector<HTMLElement>('[data-clip-id]')!.dataset.clipId).toBe('M2')

    // the list: newest at the bottom
    unmount(cmp!)
    app.state = applyReady(emptyState(), ready({ clip_views: [{ channel_id: 'C1', view: 'list' }] }))
    app.state = setClipJob(app.state, job('J1', 'C1'))
    await show()
    const list = [...document.querySelectorAll<HTMLElement>('.items > *')]
    expect(list.at(-1)!.querySelector('.pending-clip')).not.toBeNull()
    expect(list.at(-2)!.querySelector<HTMLElement>('[data-clip-id]')!.dataset.clipId).toBe('M2')

    // cancelled: gone
    app.state = setClipJob(app.state, job('J1', 'C1', { stage: 'done' }))
    flushSync()
    expect(pending()).toHaveLength(0)
  })

  it('a posted clip takes its card\'s place without a gap', async () => {
    app.state = applyReady(emptyState(), ready({ clip_views: [{ channel_id: 'C1', view: 'list' }] }))
    app.state = setClipJob(app.state, job('J1', 'C1', { stage: 'posting', progress: 1 }))
    await show()
    const pending = () => [...document.querySelectorAll<HTMLElement>('.pending-clip')]
    // the core says it posted before the clip itself arrives: the card stays
    app.state = setClipJob(app.state, job('J1', 'C1', { stage: 'done', message_id: 'M3' }))
    flushSync()
    expect(pending()).toHaveLength(1)
    app.state = applyEvent(app.state, { t: 'MessageCreated', d: { message: clip('M3'), nonce: null } }, Date.now())
    flushSync()
    expect(pending()).toHaveLength(0)
    expect(document.querySelector('[data-clip-id="M3"]')).not.toBeNull()
  })

  it('leaving the channel with the editor open lets its source go', async () => {
    await show()
    await dragEvent({ type: 'drop', paths: ['/v/a.mp4'] })
    expect(editor()).not.toBeNull()
    unmount(cmp!)
    cmp = undefined
    await nextTask()
    expect(calls('close_clip_source')).toEqual([['close_clip_source', { source: 'SRC1' }]])
  })

  it('an empty channel with a clip on its way does not say there are none', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'list_clips' ? [] : cmd === 'clip_facets' ? { games: [], authors: [] } : undefined))
    app.state = setClipJob(app.state, job('J1', 'C1'))
    await show()
    expect(document.querySelectorAll('.pending-clip')).toHaveLength(1)
    expect(document.body.textContent).not.toContain('No clips yet')
    app.state = setClipJob(app.state, job('J1', 'C1', { stage: 'done' }))
    flushSync()
    expect(document.body.textContent).toContain('No clips yet. Share one!')
  })

  it('a clip with no replies yet can start its thread from the channel', async () => {
    Element.prototype.scrollTo = () => {}
    await show()
    const card = document.querySelector<HTMLElement>('[data-clip-id="M1"]')!
    expect(card.querySelector('.replies')).toBeNull()
    card.querySelector<HTMLButtonElement>('button[aria-label="Reply"]')!.click()
    flushSync()
    await nextTask()
    flushSync()
    const panel = document.querySelector<HTMLElement>('.replies-panel')!
    expect(panel.querySelector('.pinned [data-clip-id="M1"]')).not.toBeNull()
    const box = panel.querySelector<HTMLElement>('[role="textbox"]')!
    box.focus()
    box.replaceChildren(document.createTextNode('nice'))
    const p = positionAt(box, 4)
    const r = document.createRange()
    r.setStart(p.node, p.offset)
    r.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(r)
    box.dispatchEvent(new InputEvent('input', { bubbles: true }))
    flushSync()
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    flushSync()
    expect(calls('send_reply')[0][1]).toMatchObject({ channelId: 'C1', rootId: 'M1', content: 'nice' })
    // the server's echo of the reply counts it on the clip
    const reply: Message = { ...clip('R1'), content: 'nice', clip: null, thread_root_id: 'M1' }
    app.state = applyEvent(app.state, { t: 'MessageCreated', d: { message: reply, nonce: null } }, Date.now())
    flushSync()
    expect(card.querySelector('.replies')?.textContent?.trim()).toMatch(/^View 1 reply\b/)
  })
})

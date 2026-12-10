// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a), convertFileSrc: (s: string) => s }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {}, isFocused: async () => true, minimize() {}, toggleMaximize() {}, close() {}, startDragging() {} }),
}))
const room = vi.hoisted(() => ({
  connected: true,
  onLost: () => {},
  disconnect: async () => {},
  watch: async () => 0,
  unwatch: () => {},
  setLayer: vi.fn(),
  remoteStats: async () => undefined,
}))
vi.mock('../lib/stream/room', () => ({ StreamRoom: { connect: async () => room, pick: async () => null }, STREAM_UNAVAILABLE: 'unavailable' }))

import Shell from '../routes/Shell.svelte'
import MiniPreview from './MiniPreview.svelte'
import { app } from '../lib/store.svelte'
import { applyReady, emptyState } from '../lib/state'
import { voice } from '../lib/voice.svelte'
import { stream, streamApi } from '../lib/stream/stream.svelte'
import { callView, openFull } from '../lib/stream/viewer.svelte'
import type { Ready } from '../lib/protocol/Ready'
import { settleTask } from '../lib/testSettle'

const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const flags = { muted: false, deafened: false }
const samStream = { channel_id: 'V1', user_id: 'U2', settings: { height: 720, fps: 60, audio: false, allow_ghosts: true }, status: 'live' as const, viewers: [], ghosts: 0, started_at: '2026-10-26T10:00:00Z' }
const ready: Ready = {
  me,
  servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
  channels: [
    { id: 'T1', server_id: 'S1', kind: 'text', name: 'general', position: 0 },
    { id: 'V1', server_id: 'S1', kind: 'voice', name: 'Lounge', position: 1 },
  ],
  members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }],
  dm_members: [], voice: [{ channel_id: 'V1', members: [{ user_id: 'U1', flags }, { user_id: 'U2', flags }] }],
  people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [samStream], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [],
}
const SAM = { channelId: 'V1', streamer: 'U2' }

let cmp: ReturnType<typeof mount> | undefined
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const mountShell = () => {
  cmp = mount(Shell, { target: document.body, props: { user: me, onLogout: () => {} } })
  flushSync()
}
/** Shows a channel in the main area, as the shell's own navigation would. */
const goTo = (id: string) => {
  callView.goTo = id
  flushSync()
}

beforeEach(() => {
  invoke.mockReset()
  // a text channel opening asks for its history
  invoke.mockImplementation(async (cmd: string) => (cmd === 'list_messages' ? [] : undefined))
  // jsdom has no scrolling
  Element.prototype.scrollTo ??= () => {}
  localStorage.clear()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0)')
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  app.state = applyReady(emptyState(), ready)
  voice.channelId = 'V1'
  voice.joining = null
  voice.leaving = null
  voice.joinFailed = null
  voice.connection = 'connected'
  voice.stage = { stage: 'connected', attempt: null }
  stream.live = null
  stream.watching = []
  callView.full = null
  callView.goTo = null
  callView.joinThenWatch = null
  room.setLayer.mockClear()
})
afterEach(async () => {
  if (cmp) unmount(cmp)
  cmp = undefined
  callView.full = null
  await streamApi.unwatchAll()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('mini-preview in the shell', () => {
  it('shows_when_watching_and_away_from_the_call', async () => {
    mountShell()
    goTo('V1')
    await streamApi.watch('V1', 'U2')
    await settleTask()
    expect(q('.mini-preview')).toBeNull()
    expect(q('[data-stream="U2"] video')).not.toBeNull()

    goTo('T1')
    await settleTask()
    const mini = q('.mini-preview')!
    expect(mini).not.toBeNull()
    expect(mini.querySelector('video')).not.toBeNull()
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(mini.classList.contains('br')).toBe(true)
    expect(room.setLayer).toHaveBeenLastCalledWith('U2', 'low')
  })

  it('click_returns_to_the_call_view_in_full_view_if_you_left_from_there', async () => {
    mountShell()
    goTo('V1')
    await streamApi.watch('V1', 'U2')
    openFull(SAM)
    await settleTask()
    expect(q('.full-view')).not.toBeNull()

    goTo('T1')
    await settleTask()
    expect(callView.full).toEqual(SAM)
    // away from the call, the mini-preview takes the low layer
    expect(room.setLayer).toHaveBeenLastCalledWith('U2', 'low')

    q('.mini-preview .open')!.click()
    await settleTask()
    expect(q('.mini-preview')).toBeNull()
    expect(q('.full-view .stage video')).not.toBeNull()
    expect(room.setLayer).toHaveBeenLastCalledWith('U2', 'high')
  })

  it('click_returns_to_the_grid_if_you_left_from_there', async () => {
    mountShell()
    goTo('V1')
    await streamApi.watch('V1', 'U2')
    await settleTask()
    goTo('T1')
    await settleTask()
    q('.mini-preview .open')!.click()
    await settleTask()
    expect(q('.full-view')).toBeNull()
    expect(q('[data-stream="U2"] video')).not.toBeNull()
  })
})

describe('a DM or group call stream in the shell (#51)', () => {
  const dmStream = { ...samStream, channel_id: 'D1', settings: { ...samStream.settings, allow_ghosts: false } }
  const DM_SAM = { channelId: 'D1', streamer: 'U2' }
  beforeEach(() => {
    app.state = applyReady(emptyState(), {
      ...ready,
      channels: [...ready.channels, { id: 'D1', server_id: null, kind: 'dm', name: null, position: 0 }],
      dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2'] }],
      voice: [{ channel_id: 'D1', members: [{ user_id: 'U1', flags }, { user_id: 'U2', flags }] }],
      streams: [dmStream],
      calls: [{ id: 'C1', channel_id: 'D1', started_by: 'U2', started_at: '2026-10-26T10:00:00Z', line_id: null }],
    } as Ready)
    voice.channelId = 'D1'
  })

  it('watch_opens_full_view_in_place_of_the_conversation_back_leaves_the_mini_preview_over_it', async () => {
    mountShell()
    goTo('D1')
    await settleTask()
    // the band's Watch: full view in place of the conversation, the one video there
    q('.band button[aria-label="Watch sam\'s stream"]')!.click()
    await settleTask()
    expect(callView.full).toEqual(DM_SAM)
    expect(q('.full-view .stage video')).not.toBeNull()
    expect(q('.band')).toBeNull()
    expect(q('.mini-preview')).toBeNull()
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(room.setLayer).toHaveBeenLastCalledWith('U2', 'high')

    // Back: the conversation and its call band, the stream still playing in the mini-preview
    ;[...document.querySelectorAll<HTMLButtonElement>('.full-view button')].find((b) => b.textContent?.trim() === 'Back')!.click()
    await settleTask()
    expect(q('.full-view')).toBeNull()
    expect(q('.band')).not.toBeNull()
    expect(q('.mini-preview video')).not.toBeNull()
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(q('.band button[aria-label="Watch sam\'s stream"]')!.textContent).toBe('Open')

    // the mini-preview takes you back to full view (a conversation has no grid to go back to)
    q('.mini-preview .open')!.click()
    await settleTask()
    expect(q('.full-view .stage video')).not.toBeNull()
    expect(q('.mini-preview')).toBeNull()
  })

  it('elsewhere_the_watch_is_the_mini_preview_and_it_brings_you_back_to_the_conversation', async () => {
    mountShell()
    goTo('D1')
    await streamApi.watch('D1', 'U2')
    openFull(DM_SAM)
    await settleTask()
    goTo('T1')
    await settleTask()
    expect(q('.full-view')).toBeNull()
    expect(q('.mini-preview video')).not.toBeNull()
    q('.mini-preview .open')!.click()
    await settleTask()
    expect(q('.full-view .stage video')).not.toBeNull()
    expect(q('.mini-preview')).toBeNull()
  })

  it('#62: two streams in the call: after Back the mini-preview shows the focused one over the conversation, +1', async () => {
    app.state = applyReady(emptyState(), {
      ...ready,
      channels: [...ready.channels, { id: 'D1', server_id: null, kind: 'group', name: null, position: 0 }],
      dm_members: [{ channel_id: 'D1', user_ids: ['U1', 'U2', 'U3'] }],
      members: [{ server_id: 'S1', members: [me, sam, { ...sam, id: 'U3', username: 'kim', display_name: 'kim' }].map((user) => ({ user, nickname: null })) }],
      voice: [{ channel_id: 'D1', members: ['U1', 'U2', 'U3'].map((user_id) => ({ user_id, flags })) }],
      streams: [dmStream, { ...dmStream, user_id: 'U3' }],
      calls: [{ id: 'C1', channel_id: 'D1', started_by: 'U2', started_at: '2026-10-26T10:00:00Z', line_id: null }],
    } as Ready)
    mountShell()
    goTo('D1')
    await streamApi.watch('D1', 'U3')
    await streamApi.watch('D1', 'U2')
    openFull({ channelId: 'D1', streamer: 'U3' })
    await settleTask()
    // the other stream plays in the bar
    expect(q('.full-view .strip [data-bar-stream="U2"] video')).not.toBeNull()
    ;[...document.querySelectorAll<HTMLButtonElement>('.full-view button')].find((b) => b.textContent?.trim() === 'Back')!.click()
    await settleTask()
    expect(q('.full-view')).toBeNull()
    expect(q('.mini-preview .more')!.textContent!.trim()).toBe('+1')
    expect(q('.mini-preview .host video')).not.toBeNull()
    expect(stream.watching).toHaveLength(2)
  })

  it('the_stream_ending_closes_full_view_and_shows_the_conversation', async () => {
    mountShell()
    goTo('D1')
    await streamApi.watch('D1', 'U2')
    openFull(DM_SAM)
    await settleTask()
    expect(q('.full-view')).not.toBeNull()
    await streamApi.unwatch('D1', 'U2')
    await settleTask()
    expect(q('.full-view')).toBeNull()
    expect(q('.band')).not.toBeNull()
    expect(callView.full).toBeNull()
  })
})

describe('mini-preview', () => {
  const mountMini = () => {
    cmp = mount(MiniPreview, { target: document.body, props: SAM })
    flushSync()
  }

  it('x_stops_watching', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    q('.mini-preview button[aria-label="Stop watching"]')!.click()
    await settleTask()
    expect(stream.watching).toEqual([])
    expect(invoke).toHaveBeenCalledWith('stream_unwatch', { channelId: 'V1', streamer: 'U2' })
    // the ✕ is not a click on the preview
    expect(callView.goTo).toBeNull()
  })

  it('its speaker mutes the stream it shows, and again brings it back, without opening it (#841)', async () => {
    await streamApi.watch('V1', 'U2')
    streamApi.setStreamVolume('U2', 80)
    mountMini()
    q('.mini-preview button[aria-label="Mute sam\'s stream"]')!.click()
    flushSync()
    expect(stream.volumes.U2).toBe(0)
    const unmute = q('.mini-preview button[aria-label="Unmute sam\'s stream"]')!
    expect(unmute.getAttribute('aria-pressed')).toBe('true')
    unmute.click()
    flushSync()
    expect(stream.volumes.U2).toBe(80)
    expect(callView.goTo).toBeNull()
  })

  /** A mouse click (detail 1); `el.click()` has detail 0, like a keyboard activation. */
  const mouseClick = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  /** A pointer event with the primary button held (`buttons` 1) until the release. */
  const ptr = (type: string, x: number, y: number) =>
    new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y })
  const area = () => vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect)
  /** The box under the pointer, with pointer capture (jsdom has none) recorded. */
  const box = () => {
    const mini = q('.mini-preview')!
    const capture = vi.fn()
    Object.assign(mini, { setPointerCapture: capture, releasePointerCapture: vi.fn(), hasPointerCapture: () => true })
    return { mini, open: mini.querySelector<HTMLElement>('.open')!, capture }
  }

  it('floats_over_the_side_panels_at_the_corners_of_the_area_it_belongs_to', async () => {
    // fixed (an ancestor's overflow:hidden doesn't clip it), above panel content (z 0-2) and below
    // every popup, menu and dialog (z 5+)
    const src = readFileSync(resolve(__dirname, 'MiniPreview.svelte'), 'utf8')
    const css = compile(src, { filename: 'MiniPreview.svelte', css: 'external', cssHash: () => 'svelte-test' }).css!.code
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    try {
      // the area's insets, as the component sets them inline; computed values resolve the calc():
      // 68px below the area's top or 96px above its bottom, 16px in from its side
      const insets = '--area-top: 10px; --area-left: 20px; --area-right: 30px; --area-bottom: 40px'
      const corners: Record<string, [string, string, string]> = {
        tl: ['top', 'left', '78px|36px'],
        tr: ['top', 'right', '78px|46px'],
        bl: ['bottom', 'left', '136px|36px'],
        br: ['bottom', 'right', '136px|46px'],
      }
      for (const [corner, [v, h, want]] of Object.entries(corners)) {
        document.body.innerHTML = `<div class="mini-preview ${corner} svelte-test" id="m" style="${insets}"></div>`
        const cs = getComputedStyle(document.getElementById('m')!)
        expect(cs.position, corner).toBe('fixed')
        expect(cs.zIndex, corner).toBe('4')
        expect(`${cs.getPropertyValue(v)}|${cs.getPropertyValue(h)}`, corner).toBe(want)
      }
    } finally {
      style.remove()
      document.body.innerHTML = ''
    }
    // the corners follow the area (the call or chat panel) as it changes size (full view hiding the
    // side panels, the member list coming and going): a ResizeObserver on that area
    const observers: { cb: () => void; observed: Element[]; disconnect: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal('ResizeObserver', class {
      observed: Element[] = []
      disconnect = vi.fn()
      constructor(public cb: () => void) { observers.push(this as never) }
      observe(el: Element) { this.observed.push(el) }
    })
    try {
      await streamApi.watch('V1', 'U2')
      let rect = { left: 280, top: 52, right: 1024, bottom: 792 }
      vi.spyOn(document.body, 'getBoundingClientRect').mockImplementation(() => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON() {} }) as DOMRect)
      vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280)
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
      mountMini()
      const mini = q('.mini-preview')!
      const v = (n: string) => mini.style.getPropertyValue(n)
      expect([v('--area-top'), v('--area-left'), v('--area-right'), v('--area-bottom')]).toEqual(['52px', '280px', '256px', '8px'])
      // the store's own on the watch's <video> (its size picks the layer, #582) aside
      const area = observers.filter((o) => !o.observed.some((el) => el instanceof HTMLVideoElement))
      expect(area).toHaveLength(1)
      expect(area[0].observed).toEqual([mini.parentElement])
      rect = { left: 8, top: 52, right: 1272, bottom: 792 } // full view hid the side panels
      area[0].cb()
      flushSync()
      expect([v('--area-left'), v('--area-right')]).toEqual(['8px', '8px'])
      unmount(cmp!)
      cmp = undefined
      expect(area[0].disconnect).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the_preview_is_a_plain_box_with_an_open_button_and_a_separate_x', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    const mini = q('.mini-preview')!
    expect(mini.getAttribute('role')).not.toBe('button')
    const open = mini.querySelector('button.open')!
    expect(open.getAttribute('aria-label')).toBe("Back to sam's stream")
    // no control inside another
    expect(open.querySelector('button, [role="button"]')).toBeNull()
    expect(mini.querySelector('button[aria-label="Stop watching"]')!.closest('.open')).toBeNull()
    ;(open as HTMLElement).click() // keyboard activation (Enter/Space on a button)
    expect(callView.goTo).toBe('V1')
  })

  it('drag_snaps_and_remembers_the_corner', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    const { mini, open, capture } = box()
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    // a press alone doesn't capture: capture would retarget a plain click away from the open button
    expect(capture).not.toHaveBeenCalled()
    mini.dispatchEvent(ptr('pointermove', 898, 551))
    expect(capture).not.toHaveBeenCalled()
    mini.dispatchEvent(ptr('pointermove', 400, 300))
    // past the threshold it's a drag: the box takes the pointer
    expect(capture).toHaveBeenCalledTimes(1)
    mini.dispatchEvent(ptr('pointermove', 120, 80))
    mini.dispatchEvent(ptr('pointerup', 120, 80))
    // the click that ends a drag isn't a click on the preview
    mouseClick(open)
    flushSync()
    expect(mini.classList.contains('tl')).toBe(true)
    expect(callView.goTo).toBeNull()
    expect(JSON.parse(localStorage.getItem('pulse.stream.minicorner')!)).toEqual({ corner: 'tl' })

    unmount(cmp!)
    mountMini()
    expect(q('.mini-preview')!.classList.contains('tl')).toBe(true)
  })

  it('the_drop_glides_from_where_it_was_let_go_into_its_corner', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    const { mini, open } = box()
    const animate = vi.fn()
    mini.animate = animate as never
    // drawn where the pointer left it (translated), then laid out in its new corner
    const rects = [{ left: 104, top: 50 }, { left: 16, top: 68 }]
    vi.spyOn(mini, 'getBoundingClientRect').mockImplementation(() => (rects.shift() ?? { left: 16, top: 68 }) as DOMRect)
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    mini.dispatchEvent(ptr('pointermove', 400, 300))
    mini.dispatchEvent(ptr('pointermove', 120, 80))
    mini.dispatchEvent(ptr('pointerup', 120, 80))
    flushSync()
    expect(mini.classList.contains('tl')).toBe(true)
    expect(mini.style.translate).toBe('')
    expect(animate).toHaveBeenCalledTimes(1)
    expect(animate.mock.calls[0][0]).toEqual([{ translate: '88px -18px' }, { translate: '0px 0px' }])
  })

  it('a_cancelled_drag_goes_back_and_saves_nothing', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    for (const end of ['pointercancel', 'lostpointercapture']) {
      const { mini, open } = box()
      open.dispatchEvent(ptr('pointerdown', 900, 550))
      mini.dispatchEvent(ptr('pointermove', 120, 80))
      flushSync()
      expect(mini.classList.contains('dragging')).toBe(true)
      mini.dispatchEvent(ptr(end, 120, 80))
      flushSync()
      expect(mini.classList.contains('dragging')).toBe(false)
      expect(mini.classList.contains('br')).toBe(true)
      // a later move or release does nothing
      mini.dispatchEvent(ptr('pointermove', 100, 60))
      mini.dispatchEvent(ptr('pointerup', 100, 60))
      flushSync()
      expect(mini.classList.contains('br')).toBe(true)
    }
    expect(localStorage.getItem('pulse.stream.minicorner')).toBeNull()
  })

  it('keyboard_open_works_right_after_a_drag', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    const { mini, open } = box()
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    mini.dispatchEvent(ptr('pointermove', 120, 80))
    mini.dispatchEvent(ptr('pointerup', 120, 80))
    // released off the preview: no click came to clear the drag
    open.click() // Enter on the focused button
    expect(callView.goTo).toBe('V1')
  })

  it('a_drag_released_off_the_preview_does_not_swallow_the_next_click', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    const { mini, open } = box()
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    mini.dispatchEvent(ptr('pointermove', 120, 80))
    mini.dispatchEvent(ptr('pointerup', 120, 80))
    await new Promise((r) => setTimeout(r, 0))
    mouseClick(open)
    expect(callView.goTo).toBe('V1')
  })

  it('a_plain_click_does_not_capture_and_goes_to_the_call', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    const { mini, open, capture } = box()
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    mini.dispatchEvent(ptr('pointermove', 901, 550))
    mini.dispatchEvent(ptr('pointerup', 901, 550))
    mouseClick(open)
    expect(capture).not.toHaveBeenCalled()
    expect(callView.goTo).toBe('V1')
  })

  it('a_press_released_off_the_box_does_not_start_a_drag_on_a_later_hover', async () => {
    await streamApi.watch('V1', 'U2')
    mountMini()
    area()
    const { mini, open, capture } = box()
    open.dispatchEvent(ptr('pointerdown', 900, 550))
    // released elsewhere (no capture yet, so the box never hears it); later the mouse passes over, no button held
    mini.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: 100, clientY: 60 }))
    flushSync()
    expect(mini.classList.contains('dragging')).toBe(false)
    expect(capture).not.toHaveBeenCalled()
  })
})

// #62: several streams watched: the mini-preview shows one (focused, else the one it showed, else the newest), says how
// many more there are, and its ✕ stops them all
describe('mini-preview with several streams (#62)', () => {
  const kim = { ...sam, id: 'U3', username: 'kim', display_name: 'kim' }
  beforeEach(() => {
    app.state = applyReady(emptyState(), {
      ...ready,
      members: [{ server_id: 'S1', members: [me, sam, kim].map((user) => ({ user, nickname: null })) }],
      voice: [{ channel_id: 'V1', members: ['U1', 'U2', 'U3'].map((user_id) => ({ user_id, flags })) }],
      streams: [samStream, { ...samStream, user_id: 'U3' }],
    })
  })

  it('shows "+N" for the other streams watched, and nothing with one', async () => {
    await streamApi.watch('V1', 'U2')
    cmp = mount(MiniPreview, { target: document.body, props: { ...SAM, more: 2 } })
    flushSync()
    expect(q('.mini-preview .more')!.textContent!.trim()).toBe('+2')
    unmount(cmp)
    cmp = mount(MiniPreview, { target: document.body, props: { ...SAM, more: 0 } })
    flushSync()
    expect(q('.mini-preview .more')).toBeNull()
  })

  it('✕ stops every watch', async () => {
    await streamApi.watch('V1', 'U2')
    await streamApi.watch('V1', 'U3')
    cmp = mount(MiniPreview, { target: document.body, props: { ...SAM, more: 1 } })
    flushSync()
    q('.mini-preview button[aria-label="Stop watching all"]')!.click()
    await settleTask()
    expect(stream.watching).toEqual([])
  })

  it('in the shell: away from the call, it shows the focused stream with +1', async () => {
    mountShell()
    await streamApi.watch('V1', 'U2')
    await streamApi.watch('V1', 'U3')
    openFull(SAM)
    goTo('T1')
    await settleTask()
    expect(q('.mini-preview')!.getAttribute('aria-label')).toBe("sam's stream")
    expect(q('.mini-preview .more')!.textContent!.trim()).toBe('+1')
    expect(document.querySelectorAll('.mini-preview')).toHaveLength(1)
  })

  it('in the shell: on the call grid nothing is kept for the mini-preview; leaving shows the newest', async () => {
    mountShell()
    goTo('V1')
    await streamApi.watch('V1', 'U2')
    await streamApi.watch('V1', 'U3')
    await settleTask()
    expect(callView.mini).toBeNull()
    goTo('T1')
    await settleTask()
    expect(q('.mini-preview')!.getAttribute('aria-label')).toBe("kim's stream")
  })

  it('in the shell: with no focus it sticks to the stream it showed when another starts', async () => {
    mountShell()
    goTo('T1')
    await streamApi.watch('V1', 'U2')
    await settleTask()
    expect(q('.mini-preview')!.getAttribute('aria-label')).toBe("sam's stream")
    await streamApi.watch('V1', 'U3')
    await settleTask()
    expect(q('.mini-preview')!.getAttribute('aria-label')).toBe("sam's stream")
    expect(callView.mini).toEqual(SAM)
  })
})

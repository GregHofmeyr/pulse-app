// @vitest-environment jsdom
// The live card says where the stream's sound comes from, and offers a switch when This app stays silent (#215).
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../lib/stream/room', () => ({ StreamRoom: { connect: async () => null, pick: async () => null }, STREAM_UNAVAILABLE: 'unavailable' }))

import LiveCard from './LiveCard.svelte'
import { stream } from '../lib/stream/stream.svelte'
import type { SoundStatus } from '../lib/stream/sound'
import { reloadSelfPreview } from '../lib/stream/selfTile.svelte'
import { flushMicrotasks } from '../lib/testSettle'

const live = (audio = true) => ({ channelId: 'V1', res: 720 as const, fps: 60 as const, audio, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true, sound: 'app' as const })
const status = (s: Partial<SoundStatus>): SoundStatus => ({ tier: 'app', app: 'Firefox', heard: false, ms: 1000, ...s })

let c: ReturnType<typeof mount> | null = null
const open = () => {
  c = mount(LiveCard, { target: document.body, props: { channelId: 'V1', serverId: null } })
  flushSync()
}
const meta = () => document.querySelector('.meta')!.textContent!.replace(/\s+/g, ' ').trim()
const note = () => document.querySelector('[data-note="no-sound"]')

describe('LiveCard sound', () => {
  beforeEach(() => {
    globalThis.MediaStream ??= class {} as never
    invoke.mockReset()
    invoke.mockResolvedValue(undefined)
    document.body.innerHTML = ''
  })
  afterEach(() => {
    if (c) unmount(c)
    c = null
    stream.live = null
    stream.sound = null
  })

  it('shows_the_source_in_use', () => {
    stream.live = live()
    stream.sound = status({})
    open()
    expect(meta()).toBe('720p60 · Sound: Firefox')
    stream.sound = status({ tier: 'everything', app: null })
    flushSync()
    expect(meta()).toBe('720p60 · Sound: everything except Pulse and Discord')
  })

  it('over_video_the_quality_is_a_chip_you_can_read_and_hover', () => {
    stream.live = live()
    stream.sound = status({})
    c = mount(LiveCard, { target: document.body, props: { channelId: 'V1', serverId: null, tile: true } })
    flushSync()
    // #826: a chip on the video (app.css .video-label), not faint text on the gradient
    expect(document.querySelector('.meta')!.classList.contains('video-label')).toBe(true)
  })

  it('on_the_card_the_quality_stays_plain_text', () => {
    stream.live = live()
    open()
    expect(document.querySelector('.meta')!.classList.contains('video-label')).toBe(false)
  })

  it('says_when_the_last_resort_is_in_use', () => {
    stream.live = live()
    stream.sound = status({ tier: 'lastResort', app: null })
    open()
    expect(meta()).toBe('720p60 · Sound: everything except Pulse, Discord and music apps')
    expect(document.querySelector('.meta [data-tip]')!.getAttribute('data-tip')).toContain("Couldn't tell which app owns this window")
  })

  it('says_no_sound_when_shared_without_it', () => {
    stream.live = live(false)
    open()
    expect(meta()).toBe('720p60 · No sound')
  })

  it('a_silent_app_gets_a_gentle_note_with_a_one_click_switch', async () => {
    stream.live = live()
    stream.sound = status({ ms: 19_999 })
    open()
    expect(note()).toBeNull()
    stream.sound = status({ ms: 20_000 })
    flushSync()
    expect(note()!.textContent).toContain('No sound from this app yet')
    const btn = note()!.querySelector('button')!
    expect(btn.textContent!.trim()).toBe('Use everything except Pulse and Discord')
    btn.click()
    await flushMicrotasks()
    expect(invoke).toHaveBeenCalledWith('stream_audio_sound', { sound: 'everything' })
    expect(stream.live!.sound).toBe('everything')
  })

  it('no_note_once_heard_or_for_everything', () => {
    stream.live = live()
    stream.sound = status({ ms: 30_000, heard: true })
    open()
    expect(note()).toBeNull()
    stream.sound = status({ ms: 30_000, tier: 'everything', app: null })
    flushSync()
    expect(note()).toBeNull()
  })
})

// In a DM or group call's band the card stays: hiding takes only the video (the grid's tile goes whole, #603).
describe('LiveCard hide preview in the call band', () => {
  beforeEach(() => {
    globalThis.MediaStream ??= class {} as never
    invoke.mockReset()
    invoke.mockResolvedValue(undefined)
    document.body.innerHTML = ''
    localStorage.clear()
    reloadSelfPreview()
  })
  afterEach(() => {
    if (c) unmount(c)
    c = null
    stream.live = null
  })

  it('hides_only_the_video_and_keeps_the_card', () => {
    stream.live = live(false)
    open()
    const hide = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Hide preview')!
    hide.click()
    flushSync()
    expect(document.querySelector('.card')).not.toBeNull()
    expect(document.querySelector('video')).toBeNull()
    expect(stream.live).not.toBeNull()
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'stream_stop')).toBe(false)
    ;[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Show preview')!.click()
    flushSync()
    expect(document.querySelector('video')).not.toBeNull()
  })
})

describe("LiveCard's viewers (#335)", () => {
  afterEach(() => {
    if (c) unmount(c)
    c = null
    stream.live = null
    document.body.innerHTML = ''
  })

  it("right-click a name in 'Watching:' opens that viewer's person menu", async () => {
    globalThis.MediaStream ??= class {} as never
    invoke.mockReset()
    invoke.mockResolvedValue(undefined)
    const { app } = await import('../lib/store.svelte')
    const { emptyState } = await import('../lib/state')
    const person = (id: string, name: string) => ({ user: { id, username: name, display_name: name, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, online: true, last_seen_at: null })
    app.state = { ...emptyState(), me: person('U1', 'alex').user, people: { U2: person('U2', 'sam'), U3: person('U3', 'kim') },
      streams: { V1: { U1: { viewers: ['U2', 'U3'], ghosts: 0 } } } } as never
    stream.live = live()
    open()
    expect(document.querySelector('.viewers')!.textContent).toContain('Watching: sam, kim')
    const names = [...document.querySelectorAll('.viewers .viewer')]
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    names[1].dispatchEvent(e)
    flushSync()
    expect(e.defaultPrevented).toBe(true)
    expect(document.querySelector('[role=menu]')?.getAttribute('aria-label')).toBe('Actions for kim')
  })
})

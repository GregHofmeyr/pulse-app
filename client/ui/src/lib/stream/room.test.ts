// @vitest-environment jsdom
// The viewer side of StreamRoom against a fake LiveKit room: watching survives the streamer's
// `#v` coming back with a new publication, and our own reconnect.
import type { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => [] as string[])
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: { line?: string }) => {
    if (cmd === 'stream_ticket') return { url: 'ws://lk', token: 't' }
    if (cmd === 'stream_log' && args?.line) logged.push(args.line)
    return undefined
  },
}))

const rooms = vi.hoisted(() => [] as unknown[])
/** What `pick` asked livekit-client's createScreenTracks for. */
const screenCalls = vi.hoisted(() => [] as unknown[])
vi.mock('livekit-client', async (importOriginal) => {
  const real = await importOriginal<typeof import('livekit-client')>()
  const { EventEmitter } = await import('node:events')
  class FakeRoom extends EventEmitter {
    state = real.ConnectionState.Connected
    remoteParticipants = new Map<string, unknown>()
    localParticipant = {
      createScreenTracks: async (opts: unknown) => {
        screenCalls.push(opts)
        const mediaStreamTrack = { label: 'Screen 1', getSettings: () => ({ displaySurface: 'monitor', width: 2560, height: 1440 }) }
        return [{ kind: real.Track.Kind.Video, mediaStreamTrack, stop: () => {} }]
      },
      publishTrack: vi.fn(async () => {}),
    }
    constructor() {
      super()
      rooms.push(this)
    }
    async connect() {}
    async disconnect() {}
  }
  return { ...real, Room: FakeRoom }
})

import { RoomEvent, Track, VideoQuality } from 'livekit-client'
import { isScreenOf, StreamRoom } from './room'

type FakeRoom = EventEmitter & { remoteParticipants: Map<string, unknown> }

function track() {
  return { attach: vi.fn(), detach: vi.fn(), getRTCStatsReport: async () => undefined }
}

function publication(t: ReturnType<typeof track> | null, source = Track.Source.ScreenShare) {
  const pub = {
    source,
    track: t,
    isSubscribed: false,
    setSubscribed: vi.fn((on: boolean) => void (pub.isSubscribed = on)),
    setVideoQuality: vi.fn(),
  }
  return pub
}

/** `identity` joins the fake room publishing `pub`; returns the participant. */
function join(room: FakeRoom, identity: string, pub: ReturnType<typeof publication>) {
  const p = { identity, getTrackPublication: (s: Track.Source) => (s === pub.source ? pub : undefined) }
  room.remoteParticipants.set(identity, p)
  return p
}

const videoEl = () =>
  Object.assign(document.createElement('video'), {
    requestVideoFrameCallback: (cb: () => void) => (setTimeout(cb, 0), 1),
    cancelVideoFrameCallback: () => {},
  })

/** Watching `other` in a fresh fake room. */
async function watching() {
  const sr = await StreamRoom.connect('c1')
  const room = rooms.at(-1) as FakeRoom
  const t1 = track()
  const pub1 = publication(t1)
  join(room, 'other#v', pub1)
  const el = videoEl()
  await sr.watch('other', el)
  return { sr, room, el, t1, pub1 }
}

beforeEach(() => {
  logged.length = 0
})

describe('isScreenOf', () => {
  it('only_the_streamers_v_screen_share', () => {
    expect(isScreenOf('alex#v', Track.Source.ScreenShare, 'alex')).toBe(true)
    expect(isScreenOf('alex#a', Track.Source.ScreenShare, 'alex')).toBe(false)
    expect(isScreenOf('alex#v', Track.Source.Camera, 'alex')).toBe(false)
    expect(isScreenOf('kim#v', Track.Source.ScreenShare, 'alex')).toBe(false)
  })
})

describe('StreamRoom.pick', () => {
  // Chromium captures a screen at 30 fps unless asked for more, and applyConstraints can't raise it
  // later: ask for 60 up front (publish caps it to the chosen fps), uncapped in size (#340)
  it('asks_the_capture_for_60_fps_and_lets_publish_scale_it_down', async () => {
    screenCalls.length = 0
    const picked = await StreamRoom.pick()
    expect(picked.height).toBe(1440)
    expect(screenCalls).toHaveLength(1)
    const opts = screenCalls[0] as { resolution: { width: number; height: number }; video: { frameRate: unknown; resizeMode: unknown } }
    expect(opts.resolution).toEqual({ width: 0, height: 0 })
    expect(opts.video.frameRate).toEqual({ ideal: 60 })
    expect(opts.video.resizeMode).toBe('crop-and-scale')
  })

  // Chromium raises the picked window over Pulse unless told not to, before Go Live is pressed (#581)
  it('opens_the_picker_with_a_controller_that_keeps_focus_on_pulse', async () => {
    const behaviours: string[] = []
    class FakeController {
      setFocusBehavior(b: string) {
        behaviours.push(b)
      }
    }
    vi.stubGlobal('CaptureController', FakeController)
    try {
      screenCalls.length = 0
      await StreamRoom.pick()
      const opts = screenCalls[0] as { controller: unknown }
      expect(opts.controller).toBeInstanceOf(FakeController)
      expect(behaviours).toEqual(['no-focus-change'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('still_picks_where_the_engine_has_no_capture_controller_or_refuses_the_early_focus_setting', async () => {
    screenCalls.length = 0
    await StreamRoom.pick()
    expect((screenCalls[0] as { controller: unknown }).controller).toBeUndefined()
    vi.stubGlobal('CaptureController', class {
      setFocusBehavior() {
        throw new DOMException('too early', 'InvalidStateError')
      }
    })
    try {
      await expect(StreamRoom.pick()).resolves.toMatchObject({ height: 1440 })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('StreamRoom watching', () => {
  it('resubscribes_when_the_streamer_republishes', async () => {
    const { sr, room, el, t1, pub1 } = await watching()
    expect(t1.attach).toHaveBeenCalledWith(el)
    sr.setLayer('other', 'high')

    // the streamer's `#v` reconnected in full: a new participant object and publication
    const t2 = track()
    const pub2 = publication(null)
    const p2 = join(room, 'other#v', pub2)
    room.emit(RoomEvent.TrackPublished, pub2, p2)
    expect(pub2.setSubscribed).toHaveBeenCalledWith(true)
    expect(pub2.setVideoQuality).toHaveBeenLastCalledWith(VideoQuality.HIGH) // the chosen layer carries over
    expect(t1.detach).toHaveBeenCalledWith(el)
    expect(pub1.setSubscribed).toHaveBeenLastCalledWith(false)
    expect(logged.some((l) => JSON.parse(l).ev === 'resubscribe')).toBe(true)

    room.emit(RoomEvent.TrackSubscribed, t2, pub2, p2)
    expect(t2.attach).toHaveBeenCalledWith(el) // same element
  })

  it('ignores_other_publications', async () => {
    const { room, pub1 } = await watching()
    const camera = publication(null, Track.Source.Camera)
    room.emit(RoomEvent.TrackPublished, camera, { identity: 'other#v' })
    const someoneElse = publication(null)
    room.emit(RoomEvent.TrackPublished, someoneElse, { identity: 'kim#v' })
    expect(camera.setSubscribed).not.toHaveBeenCalled()
    expect(someoneElse.setSubscribed).not.toHaveBeenCalled()
    expect(pub1.setSubscribed).toHaveBeenCalledTimes(1) // only the original subscribe
  })

  it('resubscribes_after_our_own_reconnect', async () => {
    const { room, pub1 } = await watching()
    pub1.isSubscribed = false // the subscription didn't survive
    room.emit(RoomEvent.Reconnected)
    expect(pub1.setSubscribed).toHaveBeenLastCalledWith(true)
    expect(pub1.setSubscribed).toHaveBeenCalledTimes(2)
  })

  it('watch_returns_its_first_frame_time_and_leaves_the_overlay_to_the_store', async () => {
    const { diag } = await import('./diag.svelte')
    diag.firstFrameMs = null
    const sr = await StreamRoom.connect('c1')
    const room = rooms.at(-1) as FakeRoom
    join(room, 'other#v', publication(track()))
    const ms = await sr.watch('other', videoEl())
    expect(typeof ms).toBe('number')
    expect(diag.firstFrameMs).toBeNull() // a preview coming up must not overwrite the full view's
  })

  it('a_new_watch_starts_on_the_low_layer', async () => {
    const { pub1 } = await watching()
    expect(pub1.setVideoQuality).toHaveBeenLastCalledWith(VideoQuality.LOW)
  })

  it('a_second_streamer_does_not_unwatch_the_first', async () => {
    const { sr, room, el, t1, pub1 } = await watching()
    const t2 = track()
    const pub2 = publication(t2)
    join(room, 'kim#v', pub2)
    const el2 = videoEl()
    await sr.watch('kim', el2)
    expect(pub1.setSubscribed).toHaveBeenLastCalledWith(true)
    expect(t1.detach).not.toHaveBeenCalled()
    sr.setLayer('kim', 'high')
    expect(pub2.setVideoQuality).toHaveBeenLastCalledWith(VideoQuality.HIGH)
    expect(pub1.setVideoQuality).toHaveBeenLastCalledWith(VideoQuality.LOW)
    sr.unwatch('kim')
    expect(t2.detach).toHaveBeenCalledWith(el2)
    expect(t1.detach).not.toHaveBeenCalled()
    sr.unwatch()
    expect(t1.detach).toHaveBeenCalledWith(el)
  })

  it('nothing_after_unwatch', async () => {
    const { sr, room } = await watching()
    sr.unwatch()
    const pub2 = publication(null)
    room.emit(RoomEvent.TrackPublished, pub2, join(room, 'other#v', pub2))
    expect(pub2.setSubscribed).not.toHaveBeenCalled()
  })
})

describe('StreamRoom.publish', () => {
  // the capture is narrowed to the chosen size and rate before publishing, and what it then delivers is logged (#766)
  it('narrows_the_capture_to_the_chosen_layer_and_logs_what_it_delivers', async () => {
    const sr = await StreamRoom.connect('c1')
    const applied: unknown[] = []
    const mediaStreamTrack = {
      contentHint: '',
      applyConstraints: async (c: unknown) => void applied.push(c),
      getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }),
    }
    await sr.publish({ mediaStreamTrack } as never, 1080, 30)
    expect(applied).toEqual([{ height: { max: 1080 }, frameRate: { max: 30 } }])
    expect(logged.map((l) => JSON.parse(l)).find((l) => l.ev === 'capture')).toEqual({ ev: 'capture', res: 1080, fps: 30, w: 1920, h: 1080, rate: 30 })
  })
})

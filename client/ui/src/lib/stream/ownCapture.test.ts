// @vitest-environment jsdom
// Our own capture locally (#766): the preview plays only while it can be seen, and a preview shot holds the capture
// for that one frame.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { frameOf, showOwnCapture } from './ownCapture'

let observers: { cb: IntersectionObserverCallback; disconnected: boolean }[] = []
let visibility: DocumentVisibilityState = 'visible'

beforeEach(() => {
  observers = []
  visibility = 'visible'
  globalThis.MediaStream ??= class {} as never
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: { cb: IntersectionObserverCallback; disconnected: boolean }
      constructor(cb: IntersectionObserverCallback) {
        this.entry = { cb, disconnected: false }
        observers.push(this.entry)
      }
      observe() {}
      disconnect() {
        this.entry.disconnected = true
      }
    },
  )
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A `<video>` whose play/pause flip `paused`, as a real one's do. */
function video() {
  const v = document.createElement('video')
  let paused = true
  Object.defineProperty(v, 'paused', { get: () => paused })
  const play = vi.spyOn(v, 'play').mockImplementation(async () => void (paused = false))
  const pause = vi.spyOn(v, 'pause').mockImplementation(() => void (paused = true))
  return { v, play, pause }
}

const seen = (on: boolean) => observers.at(-1)!.cb([{ isIntersecting: on } as IntersectionObserverEntry], {} as IntersectionObserver)

describe('showOwnCapture', () => {
  it('pauses_off_screen_and_plays_again_when_back', () => {
    const { v, play, pause } = video()
    const stop = showOwnCapture(v, {} as MediaStreamTrack)
    expect(v.srcObject).toBeInstanceOf(MediaStream)
    seen(true)
    expect(play).toHaveBeenCalledTimes(1)
    seen(false)
    expect(pause).toHaveBeenCalledTimes(1)
    seen(true)
    expect(play).toHaveBeenCalledTimes(2)
    stop()
    expect(v.srcObject).toBeNull()
    expect(observers.at(-1)!.disconnected).toBe(true)
  })

  it('pauses_while_the_window_is_hidden', () => {
    const { v, play, pause } = video()
    const stop = showOwnCapture(v, {} as MediaStreamTrack)
    seen(true)
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pause).toHaveBeenCalledTimes(1)
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(play).toHaveBeenCalledTimes(2)
    stop()
    // torn down: no longer follows the window
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('no_track_shows_nothing_and_watches_nothing', () => {
    const { v } = video()
    showOwnCapture(v, null)()
    expect(v.srcObject).toBeNull()
    expect(observers).toHaveLength(0)
  })
})

describe('frameOf', () => {
  function frameReady(v: HTMLVideoElement) {
    Object.defineProperty(v, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
    Object.defineProperty(v, 'videoWidth', { value: 2560 })
    Object.defineProperty(v, 'videoHeight', { value: 1440 })
    v.dispatchEvent(new Event('loadeddata'))
  }

  it('resolves_with_the_video_once_a_frame_is_ready', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    let made: HTMLVideoElement | null = null
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => (made = create(tag) as HTMLVideoElement)) as never)
    const p = frameOf({} as MediaStreamTrack, 2_000)
    expect(made!.srcObject).toBeInstanceOf(MediaStream)
    frameReady(made!)
    expect(await p).toBe(made)
  })

  it('gives_up_and_lets_the_capture_go_when_no_frame_comes', async () => {
    vi.useFakeTimers()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    let made: HTMLVideoElement | null = null
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => (made = create(tag) as HTMLVideoElement)) as never)
    const p = frameOf({} as MediaStreamTrack, 2_000)
    vi.advanceTimersByTime(2_000)
    expect(await p).toBeNull()
    expect(made!.srcObject).toBeNull()
  })
})

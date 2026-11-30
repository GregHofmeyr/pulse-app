// The `<uid>#v` connection to the stream room `<channel_id>~s`: publishes our screen share and
// subscribes to the ones we watch. Stream audio is the Rust `#a` connection, not this one.
import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  VideoQuality,
  type LocalTrack,
  type LocalVideoTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client'
import { streamCmd } from '../tauri'
import { diag } from './diag.svelte'
import { captureConstraintsFor, encodingFor, simulcastLayersFor, type Fps, type Res } from './encodings'
import { withDeadline } from './frames'
import { installRtxTime } from './sdp'
import { windowHandle } from './sound'
import type { Layer } from './viewer'

export const STREAM_UNAVAILABLE = "Streaming isn't available on this server"
const DEADLINE_MS = 15_000

/** `hwnd`: a window's own handle, from the capture source's id, where the webview gives one (stream sound, #215). */
export type Picked = { track: LocalVideoTrack; label: string; surface: string; width: number; height: number; hwnd?: number | null }

type Watched = {
  streamer: string
  pub: RemoteTrackPublication
  track: RemoteTrack | null
  el: HTMLVideoElement
  abort: AbortController
  /** The first track is attached: later ones (after a resubscribe) attach as they arrive. */
  settled: boolean
  layer: Layer
}

const QUALITY: Record<Layer, VideoQuality> = { low: VideoQuality.LOW, medium: VideoQuality.MEDIUM, high: VideoQuality.HIGH }
// a two-layer share (720p, or an older client) sends q and h: its top is the medium, which high and medium both get
const videoQuality = (layer: Layer) => QUALITY[layer]

/** A publication from stream-room participant `identity` with `source` is `streamer`'s screen share. */
export function isScreenOf(identity: string, source: Track.Source, streamer: string): boolean {
  return source === Track.Source.ScreenShare && identity === `${streamer}#v`
}

/** The capture's own constraints: the top frame rate Go Live offers, scaled down on publish. */
const MAX_FPS: Fps = 60
// `resizeMode` is in the spec and Chromium, not yet in TypeScript's DOM types
const CAPTURE_VIDEO: MediaTrackConstraints & { resizeMode: 'none' | 'crop-and-scale' } = { frameRate: { ideal: MAX_FPS }, resizeMode: 'crop-and-scale' }

// createScreenTracks lives on LocalParticipant but needs no connection: an unconnected Room's is enough.
let pickerRoom: Room | null = null

type FocusController = { setFocusBehavior(b: 'focus-captured-surface' | 'no-focus-change'): void }

/**
 * A CaptureController that leaves the focus where it is (#581). Chromium's picker (WebView2's on Windows) otherwise
 * brings the picked window or tab to the front the moment it's chosen ("conditional focus" defaults to focusing it),
 * which buries Pulse under it before Go Live has been pressed. Set before the picker opens, so no race with the pick's
 * resolution; undefined where the engine has no CaptureController (the picker then behaves as it always did).
 */
export function noFocusController(): unknown {
  const Ctor = (globalThis as { CaptureController?: new () => FocusController }).CaptureController
  if (!Ctor) return undefined
  const c = new Ctor()
  try {
    c.setFocusBehavior('no-focus-change')
  } catch {
    // an engine that won't take it this early: the picker behaves as it always did
  }
  return c
}

export class StreamRoom {
  private published: LocalVideoTrack | null = null
  private readonly watched = new Map<string, Watched>()
  private lost: (() => void) | null = null

  private constructor(private readonly room: Room) {
    // The streamer's `#v` came back with a new publication, or ours rejoined (a full reconnect
    // brings new publication objects): autoSubscribe is off, so subscribe to it again.
    room.on(RoomEvent.TrackPublished, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
      for (const w of this.watched.values()) {
        if (pub !== w.pub && isScreenOf(p.identity, pub.source, w.streamer)) this.resubscribe(w, pub)
      }
    })
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication) => {
      for (const w of this.watched.values()) {
        if (!w.settled || pub !== w.pub || w.track === track) continue
        w.track?.detach(w.el)
        w.track = track
        track.attach(w.el)
      }
    })
    // LiveKit gave up reconnecting (our own disconnect() lands here too: the store tells them apart)
    room.on(RoomEvent.Disconnected, () => this.lost?.())
    room.on(RoomEvent.Reconnected, () => {
      for (const w of this.watched.values()) {
        const pub = this.screenOf(w.streamer)
        if (pub && (pub !== w.pub || !pub.isSubscribed)) this.resubscribe(w, pub)
      }
    })
  }

  private screenOf(streamer: string): RemoteTrackPublication | undefined {
    return this.room.remoteParticipants.get(`${streamer}#v`)?.getTrackPublication(Track.Source.ScreenShare)
  }

  /** Moves the watched stream onto `pub` (same element, same layer); its track attaches when it arrives. */
  private resubscribe(w: Watched, pub: RemoteTrackPublication): void {
    streamCmd.log({ ev: 'resubscribe' })
    if (w.pub !== pub) w.pub.setSubscribed(false)
    w.track?.detach(w.el)
    w.track = null
    w.pub = pub
    pub.setSubscribed(true)
    pub.setVideoQuality(videoQuality(w.layer))
  }

  /** `ghost`: from outside the voice channel, as an anonymous subscribe-only `g_…#v`. */
  static async connect(channelId: string, ghost = false): Promise<StreamRoom> {
    const t0 = performance.now()
    installRtxTime()
    // stopLocalTrackOnUnpublish off: LiveKit giving up on the connection unpublishes the share without stopping its
    // capture, which the store republishes on a new connection (#343); our own unpublish says whether to stop it
    const room = new Room({ adaptiveStream: false, dynacast: true, stopLocalTrackOnUnpublish: false })
    // A LiveKit URL the CSP doesn't allow fails as a generic network error; the violation event says why.
    let blocked = false
    const onViolation = (e: SecurityPolicyViolationEvent) => {
      if (e.effectiveDirective === 'connect-src') blocked = true
    }
    document.addEventListener('securitypolicyviolation', onViolation)
    try {
      const t = await streamCmd.ticket(channelId, 'v', ghost)
      await room.connect(t.url, t.token, { autoSubscribe: false })
    } catch (e) {
      void room.disconnect()
      if (blocked || (e instanceof Error && e.name === 'SecurityError')) throw new Error(STREAM_UNAVAILABLE)
      throw e
    } finally {
      document.removeEventListener('securitypolicyviolation', onViolation)
    }
    const ms = Math.round(performance.now() - t0)
    diag.connectMs = ms
    streamCmd.log({ ev: 'connect', ms })
    return new StreamRoom(room)
  }

  /** The OS picker. Rejects with `NotAllowedError` when the person cancels. */
  static async pick(): Promise<Picked> {
    pickerRoom ??= new Room()
    await streamCmd.pickerWindow(true).catch(() => {})
    let tracks: LocalTrack[]
    try {
      // resolution 0×0 = uncapped: livekit-client otherwise asks for 1080p, and we offer up to the source size.
      // With it, livekit-client passes `video` through as is: Chromium captures a screen at 30 fps unless
      // asked for more, and applyConstraints can't raise it later, so ask for the most we offer up front;
      // publish caps it (and the size) to what Go Live chose, which crop-and-scale lets it do (#340)
      tracks = await pickerRoom.localParticipant.createScreenTracks({
        audio: false,
        selfBrowserSurface: 'exclude',
        controller: noFocusController(),
        resolution: { width: 0, height: 0 },
        video: CAPTURE_VIDEO as unknown as true, // livekit-client types only `displaySurface`
      })
    } finally {
      await streamCmd.pickerWindow(false).catch(() => {})
    }
    const video = tracks.find((t) => t.kind === Track.Kind.Video) as LocalVideoTrack | undefined
    for (const t of tracks) if (t !== video) t.stop()
    if (!video) throw new Error('The picker returned no video')
    const s = video.mediaStreamTrack.getSettings()
    return {
      track: video,
      label: video.mediaStreamTrack.label,
      surface: s.displaySurface ?? 'monitor',
      width: s.width ?? 0,
      height: s.height ?? 0,
      hwnd: s.displaySurface === 'window' ? windowHandle(s.deviceId) : null,
    }
  }

  /** `cb` when the connection is gone for good. */
  onLost(cb: () => void): void {
    this.lost = cb
  }

  get connected(): boolean {
    return this.room.state !== ConnectionState.Disconnected
  }

  async publish(track: LocalVideoTrack, res: Res, fps: Fps): Promise<void> {
    const e = encodingFor(res, fps)
    await track.mediaStreamTrack.applyConstraints(captureConstraintsFor(res, fps))
    // what the capture now delivers, against what was asked (a measurement reads it from the log, #766)
    const got = track.mediaStreamTrack.getSettings()
    streamCmd.log({ ev: 'capture', res, fps, w: got.width ?? null, h: got.height ?? null, rate: got.frameRate ?? null })
    track.mediaStreamTrack.contentHint = e.contentHint
    await this.room.localParticipant.publishTrack(track, {
      source: Track.Source.ScreenShare,
      videoCodec: 'h264',
      simulcast: true,
      screenShareEncoding: { maxBitrate: e.maxBitrate, maxFramerate: e.maxFramerate },
      screenShareSimulcastLayers: simulcastLayersFor(res, fps).map((l) => new VideoPreset(l.width, l.height, l.maxBitrate, l.maxFramerate)),
      degradationPreference: e.degradation,
    })
    this.published = track
  }

  /** Unpublishes; `stop` false keeps the capture running (a failed Go Live can retry with it). */
  async unpublish(stop = true): Promise<void> {
    const t = this.published
    this.published = null
    if (t) await this.room.localParticipant.unpublishTrack(t, stop)
  }

  /**
   * Subscribes (on the low layer) and waits for the first painted frame; resolves with the time
   * that took, in ms (the store shows it for the full view only). Other streamers' watches carry
   * on; `unwatch(streamer)` meanwhile rejects it with an `AbortError`.
   */
  async watch(streamer: string, el: HTMLVideoElement): Promise<number> {
    this.unwatch(streamer)
    const t0 = performance.now()
    const pub = this.screenOf(streamer)
    if (!pub) throw new Error('That stream has ended')
    const abort = new AbortController()
    const w: Watched = { streamer, pub, track: null, el, abort, settled: false, layer: 'low' }
    this.watched.set(streamer, w)
    const unwatched = new Promise<never>((_, reject) =>
      abort.signal.addEventListener('abort', () => reject(new DOMException('Stopped watching', 'AbortError')), { once: true }),
    )
    unwatched.catch(() => {}) // only ever raced
    pub.setSubscribed(true)
    pub.setVideoQuality(videoQuality(w.layer))
    let frameId: number | null = null
    try {
      // timers, not requestAnimationFrame: rAF stops while the window is hidden
      const track = await withDeadline(
        Promise.race([
          new Promise<RemoteTrack>((resolve) => {
            const check = () => {
              if (abort.signal.aborted) return
              // w.pub, not pub: a resubscribe meanwhile moves it
              if (w.pub.track) resolve(w.pub.track)
              else setTimeout(check, 50)
            }
            check()
          }),
          unwatched,
        ]),
        DEADLINE_MS,
        'No video 15 s after subscribing',
      )
      w.track = track
      track.attach(el)
      w.settled = true
      await withDeadline(
        Promise.race([new Promise<void>((resolve) => (frameId = el.requestVideoFrameCallback(() => resolve()))), unwatched]),
        DEADLINE_MS,
        'No picture 15 s after the video arrived',
      )
    } catch (e) {
      if (this.watched.get(streamer) === w) this.unwatch(streamer) // timed out: stop polling and subscribing
      throw e
    } finally {
      if (frameId !== null) el.cancelVideoFrameCallback(frameId)
    }
    if (this.watched.get(streamer) !== w) throw new DOMException('Stopped watching', 'AbortError')
    const ms = Math.round(performance.now() - t0)
    streamCmd.log({ ev: 'first_frame', ms })
    return ms
  }

  /** Stops watching `streamer`, or everyone when no streamer is given. */
  unwatch(streamer?: string): void {
    const ws = streamer === undefined ? [...this.watched.values()] : [this.watched.get(streamer)]
    for (const w of ws) {
      if (!w) continue
      this.watched.delete(w.streamer)
      w.abort.abort()
      w.track?.detach(w.el)
      w.pub.setSubscribed(false)
    }
  }

  /** Which simulcast layer `streamer`'s watch asks for (a resubscribe keeps it). */
  setLayer(streamer: string, layer: Layer): void {
    const w = this.watched.get(streamer)
    if (!w) return
    w.layer = layer
    w.pub.setVideoQuality(videoQuality(layer))
  }

  localStats(): Promise<RTCStatsReport | undefined> {
    return this.published?.getRTCStatsReport() ?? Promise.resolve(undefined)
  }

  remoteStats(streamer: string): Promise<RTCStatsReport | undefined> {
    return this.watched.get(streamer)?.track?.getRTCStatsReport() ?? Promise.resolve(undefined)
  }

  async disconnect(): Promise<void> {
    this.unwatch()
    await this.unpublish().catch(() => {})
    await this.room.disconnect()
  }
}

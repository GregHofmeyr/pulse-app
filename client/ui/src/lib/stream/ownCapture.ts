// Our own capture shown or sampled locally (#766). A `<video>` playing the capture takes every frame it sends (up to
// 60 a second at full size) and, when on screen, has the page composite each one: keep that to when it's needed.

/**
 * Shows `track` in `v` (your tile's preview, your own full view), playing only while it can be seen: off screen
 * (scrolled away, `display: none`) or with the window hidden it pauses on its last frame, so the renderer stops
 * taking and painting frames nobody sees. The share itself is not touched. Returns the teardown.
 */
export function showOwnCapture(v: HTMLVideoElement, track: MediaStreamTrack | null): () => void {
  v.srcObject = track ? new MediaStream([track]) : null
  if (!track) return () => {}
  // until the observer says otherwise (and always, where there's no IntersectionObserver)
  let onScreen = true
  const sync = () => {
    const show = onScreen && document.visibilityState !== 'hidden'
    if (show && v.paused) void v.play().catch(() => {})
    else if (!show && !v.paused) v.pause()
  }
  const io =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver((entries) => {
          const last = entries[entries.length - 1]
          if (last) onScreen = last.isIntersecting
          sync()
        })
  io?.observe(v)
  document.addEventListener('visibilitychange', sync)
  return () => {
    io?.disconnect()
    document.removeEventListener('visibilitychange', sync)
    v.srcObject = null
  }
}

/**
 * A `<video>` with `track`'s current frame ready to draw, or null when none comes within `ms`. It is attached for
 * this one frame only: the caller clears `srcObject` once drawn, so nothing keeps taking the capture between samples
 * (an element never put in the page keeps playing until then: removing it doesn't pause it).
 */
export function frameOf(track: MediaStreamTrack, ms: number): Promise<HTMLVideoElement | null> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  const ready = () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer)
      video.removeEventListener('loadeddata', check)
      video.removeEventListener('resize', check)
      if (!ok) video.srcObject = null
      resolve(ok ? video : null)
    }
    const check = () => {
      if (ready()) done(true)
    }
    const timer = setTimeout(() => done(false), ms)
    video.addEventListener('loadeddata', check)
    video.addEventListener('resize', check)
    void video.play().catch(() => {})
    check()
  })
}

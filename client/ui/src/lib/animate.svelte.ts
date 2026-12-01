// When an animated custom emoji plays: only in a focused window, only on-screen, only if the
// "Animate emoji" setting allows it, and never under the OS reduced-motion preference. Otherwise
// its stored first frame shows. Both images are immutable-cached, so swapping src is cheap.
import { untrack } from 'svelte'
import type { Attachment } from 'svelte/attachments'
import { isMediaHash, isMediaUrl, mediaUrl } from './emoji'
import { onWebKitGtk } from './engine'
import { watchWindowFocus, windowFocus } from './windowFocus.svelte'

export type AnimateMode = 'always' | 'hover' | 'never'
export const ANIMATE_MODES: AnimateMode[] = ['always', 'hover', 'never']

export function shouldAnimate(s: { mode: AnimateMode; focused: boolean; visible: boolean; hovered: boolean; reducedMotion: boolean; streaming: boolean }): boolean {
  if (s.streaming || !s.focused || !s.visible || s.reducedMotion) return false
  return s.mode === 'always' || (s.mode === 'hover' && s.hovered)
}

/** A one-off flourish (the badge toast's confetti, #139): off under reduced motion, while you are live, or with "Animate emoji" on never ("on hover" counts as on: there is nothing to point at). */
export function shouldCelebrate(s: { mode: AnimateMode; reducedMotion: boolean; streaming: boolean }): boolean {
  return !s.reducedMotion && !s.streaming && s.mode !== 'never'
}

const MODE_KEY = 'pulse.animateEmoji'

function savedMode(): AnimateMode {
  try {
    const v = localStorage.getItem(MODE_KEY)
    return ANIMATE_MODES.includes(v as AnimateMode) ? (v as AnimateMode) : 'always'
  } catch {
    return 'always'
  }
}

/** The setting, reduced motion and whether you are live (emoji hold their still frame then); with `windowFocus`, the shared source every animated emoji follows. */
export const motion = $state({ mode: savedMode(), reducedMotion: false, streaming: false })

/** The "Animate emoji" setting (this device only, like the skin tone). */
export function setAnimateMode(m: AnimateMode): void {
  motion.mode = m
  try {
    localStorage.setItem(MODE_KEY, m)
  } catch {
    /* ignore */
  }
}

let watching = false

/** Starts following window focus and reduced motion, once for the app's lifetime. */
export function watchMotion(): void {
  if (watching) return
  watching = true
  watchWindowFocus()
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  if (mq) {
    motion.reducedMotion = mq.matches
    mq.addEventListener('change', (e) => (motion.reducedMotion = e.matches))
  }
}

// One IntersectionObserver for every animated emoji on screen.
let io: IntersectionObserver | null | undefined
const onSeen = new Map<Element, (visible: boolean) => void>()

/** One shared IntersectionObserver: `cb` hears whether `el` is on screen (true at once where it can't tell). */
export function observe(el: Element, cb: (visible: boolean) => void): () => void {
  if (io === undefined) {
    io = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
          for (const e of entries) onSeen.get(e.target)?.(e.isIntersecting)
        })
      : null
  }
  if (!io) {
    cb(true) // can't tell: treat as on-screen
    return () => {}
  }
  onSeen.set(el, cb)
  io.observe(el)
  return () => {
    onSeen.delete(el)
    io?.unobserve(el)
  }
}

export type AnimateState = { focused: boolean; visible: boolean; hovered: boolean; reducedMotion: boolean; streaming: boolean }

/** Profile pictures (plan reconciliation 13): cards animate when focused and on-screen; lists only under the pointer. "Animate emoji" does not apply. */
export function shouldAnimateProfile(place: 'card' | 'list', s: AnimateState): boolean {
  if (s.streaming || !s.focused || !s.visible || s.reducedMotion) return false
  return place === 'card' || s.hovered
}

/** How long a card's animated picture plays on WebKitGTK before it rests on its still (#806). */
export const BRIEF_MS = 5000

/** A profile picture's or banner's brief play (#806): on WebKitGTK a card's animated picture (which would play for as
 *  long as the card is open) plays BRIEF_MS, then rests until hovered. Each frame of it re-composites the whole window
 *  there (a 20 fps banner measured at about +0.8 CPU-s in 6 s in WebKitGTK 2.54 at 2560x1600); WebView2 keeps it moving.
 *  0: no limit (lists animate only while hovered anyway). */
export function profileBrief(place: 'list' | 'card', webkitGtk: boolean = onWebKitGtk()): number {
  return place === 'card' && webkitGtk ? BRIEF_MS : 0
}

/**
 * Keeps `img`'s src on `anim` or `still` as `decide` says (it is read reactively). Hover counts
 * over the button holding the image (a reaction chip, picker cell or autocomplete row), else the
 * image itself; `hovered` overrides that. `brief` (ms, #806): once allowed to play it plays that long, then shows the
 * still while not hovered; when `decide` says no (off screen, unfocused) it starts over. Returns the cleanup.
 */
export function wireAnimated(img: HTMLImageElement, anim: string, still: string, decide: (s: AnimateState) => boolean, hovered?: () => boolean, brief = 0): () => void {
  return untrack(() => {
    watchMotion()
    let visible = $state(false)
    let pointer = $state(false)
    const target = img.closest('button') ?? img
    const enter = () => (pointer = true)
    const leave = () => (pointer = false)
    if (!hovered) {
      target.addEventListener('pointerenter', enter)
      target.addEventListener('pointerleave', leave)
    }
    const unobserve = observe(img, (v) => (visible = v))
    let rested = $state(false)
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = $effect.root(() => {
      const state = $derived({ focused: windowFocus.focused, visible, hovered: hovered ? hovered() : pointer, reducedMotion: motion.reducedMotion, streaming: motion.streaming })
      const may = $derived(decide(state))
      // the brief play's clock: runs from when it may play, and starts over once it may not
      $effect(() => {
        if (!brief) return
        if (!may) {
          clearTimeout(timer)
          timer = undefined
          rested = false
        } else if (timer === undefined && !untrack(() => rested)) {
          timer = setTimeout(() => (rested = true), brief)
        }
      })
      $effect(() => {
        const on = may && (!rested || state.hovered)
        const src = on ? anim : still
        if (img.getAttribute('src') !== src) img.setAttribute('src', src)
      })
    })
    return () => {
      clearTimeout(timer)
      stop()
      unobserve()
      target.removeEventListener('pointerenter', enter)
      target.removeEventListener('pointerleave', leave)
    }
  })
}

/** Emoji: the rule above, with the "Animate emoji" setting. */
export function wireEmoji(img: HTMLImageElement, anim: string, still: string, hovered?: () => boolean): () => void {
  return wireAnimated(img, anim, still, (s) => shouldAnimate({ ...s, mode: motion.mode }), hovered)
}

const isAnimated = (hash: string | null, still: string | null): still is string => !!hash && !!still && still !== hash

/** The src to render a custom emoji with: its still first frame if it has one. */
export function stillSrc(e: { hash: string | null; still_hash: string | null }): string {
  return mediaUrl(e.still_hash ?? e.hash!)
}

/** `{@attach}` for one custom emoji <img> rendered with `stillSrc`; a no-op for still emoji. */
export function animatedEmoji(e: { hash: string | null; still_hash: string | null }, hovered?: () => boolean): Attachment<HTMLImageElement> {
  const { hash, still_hash } = e
  return (img) => {
    if (isAnimated(hash, still_hash)) return wireEmoji(img, mediaUrl(hash!), mediaUrl(still_hash), hovered)
  }
}

/** `{@attach}` for rendered message HTML: wires each `img[data-anim]` in it. Pass the HTML so a
 * new render re-wires. Only a stored-media still and an exact hash are used (the sanitiser already
 * ensures both; this doesn't rely on it). */
export function animateEmojiIn(_html: string): Attachment<HTMLElement> {
  return (node) => {
    const stops: (() => void)[] = []
    for (const img of node.querySelectorAll<HTMLImageElement>('img[data-anim]')) {
      const still = img.getAttribute('src') ?? ''
      const anim = img.dataset.anim ?? ''
      if (isMediaUrl(still) && isMediaHash(anim)) stops.push(wireEmoji(img, mediaUrl(anim), still))
    }
    return () => stops.forEach((s) => s())
  }
}

/** A GIF (#58): plays while the window is focused and it is on screen (not while you are live). Under reduced motion it
 *  shows its still until pointed at or clicked (`toggled`); otherwise a click (`toggled`) pauses it. */
export function shouldPlayGif(s: AnimateState, toggled: boolean): boolean {
  if (s.streaming || !s.focused || !s.visible) return false
  return s.reducedMotion ? toggled || s.hovered : !toggled
}

/** `{@attach}` for a GIF <img> rendered with its `still`: the rule above, hover counted over the button holding it. */
export function animatedGif(anim: string, still: string, toggled: () => boolean = () => false): Attachment<HTMLImageElement> {
  return (img) => wireAnimated(img, anim, still, (s) => shouldPlayGif(s, toggled()))
}

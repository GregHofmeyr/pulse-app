// The motion pass (#845): things keep their place. Something that appears grows out of what opened it (a shared
// element: `growFrom` / `shrinkTo`) or moves in from where it lives (`slideEdge`, `rise`, `chipIn`, `fromOrigin`),
// instead of fading in from nowhere. Every timing is here and in app.css's motion tokens (motion.test.ts keeps them
// equal). Like exit.ts and flip.ts, nothing moves under reduced motion, while you're live or with the window in the
// background: the element just appears or goes (duration 0). Only transform, clip-path and a negative margin (the
// space a newcomer makes, so its neighbours move instead of jumping) animate; nothing loops (#806).
import { flip, type AnimationConfig } from 'svelte/animate'
import { backOut, cubicIn, cubicOut } from 'svelte/easing'
import type { TransitionConfig } from 'svelte/transition'
import { motion } from './animate.svelte'
import { windowFocus } from './windowFocus.svelte'
import { onWebKitGtk } from './engine'

/** app.css --dur-shared: a shared element growing out of its source. */
export const DUR_SHARED = 280
/** app.css --dur-slide: edge slides, rises, chips. */
export const DUR_SLIDE = 220
/** app.css --dur-exit-move: every exit of the above (quicker, accelerating away). */
export const DUR_EXIT_MOVE = 160
/** app.css --dur-bounce: a stacked reaction's bump. */
export const DUR_BOUNCE = 320
/** app.css --ease. */
export const EASE = 'cubic-bezier(.2, .8, .2, 1)'
/** app.css --ease-exit. */
export const EASE_EXIT = 'cubic-bezier(.4, 0, 1, 1)'
/** app.css --ease-bounce: runs past its end and settles back. */
export const EASE_BOUNCE = 'cubic-bezier(.34, 1.56, .64, 1)'

/** --ease near enough, for Svelte's per-frame css: a strong ease-out. Run backwards for an outro, it accelerates away. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

/** Bumps the element each time `count` goes up (one more on a reaction), never on first render or on going down. */
export function bumpOnRise(node: HTMLElement, count: number) {
  let last = count
  return {
    update(next: number) {
      if (next > last) bounce(node)
      last = next
    },
  }
}

type Dir = { direction?: 'in' | 'out' | 'both' }

/** Whether something may move now. */
export function mayMove(el?: Element | null): boolean {
  if (!el || typeof (el as HTMLElement).animate !== 'function') return false
  return !motion.reducedMotion && !motion.streaming && windowFocus.focused
}

type Box = { left: number; top: number; width: number; height: number }

/** Where `from` sits relative to `to`, and its size as a fraction of `to`'s: the transform that draws `to` at `from`. */
export function flipDelta(from: Box, to: Box): { dx: number; dy: number; sx: number; sy: number } {
  return { dx: from.left - to.left, dy: from.top - to.top, sx: to.width ? from.width / to.width : 1, sy: to.height ? from.height / to.height : 1 }
}

const usable = (r: Box | null | undefined): r is Box => !!r && r.width > 0 && r.height > 0

/** `el` (laid out where it ends) grows out of `from`, the source it stands for. Individual `translate` / `scale`
 *  properties, so an element's own `transform` (an image's zoom) composes with it. */
export function growFrom(el: HTMLElement, from: Box | null | undefined): void {
  if (!usable(from) || !mayMove(el)) return
  const to = el.getBoundingClientRect()
  if (!usable(to)) return
  const d = flipDelta(from, to)
  el.animate(
    [{ translate: `${d.dx}px ${d.dy}px`, scale: `${d.sx} ${d.sy}`, transformOrigin: '0 0' }, { translate: '0px 0px', scale: '1 1', transformOrigin: '0 0' }],
    { duration: DUR_SHARED, easing: EASE },
  )
}

/** `el` shrinks back into `to` (its source); resolves when it's there, at once if it can't move or `to` is unknown. */
export function shrinkTo(el: HTMLElement, to: Box | null | undefined): Promise<void> {
  if (!usable(to) || !mayMove(el)) return Promise.resolve()
  // still growing (closed straight away): turn back from where it has got to, and measure it without that move (#846)
  let start: Keyframe = { translate: '0px 0px', scale: '1 1', transformOrigin: '0 0' }
  const moving = typeof el.getAnimations === 'function' ? el.getAnimations() : []
  if (moving.length) {
    const cs = getComputedStyle(el)
    const or = (v: string, none: string) => (v && v !== 'none' ? v : none)
    start = { translate: or(cs.translate, '0px 0px'), scale: or(cs.scale, '1 1'), transformOrigin: '0 0' }
    for (const m of moving) m.cancel()
  }
  const from = el.getBoundingClientRect()
  if (!usable(from)) return Promise.resolve()
  const d = flipDelta(to, from)
  const a = el.animate(
    [start, { translate: `${d.dx}px ${d.dy}px`, scale: `${d.sx} ${d.sy}`, transformOrigin: '0 0' }],
    { duration: DUR_EXIT_MOVE, easing: EASE_EXIT, fill: 'forwards' },
  )
  return a.finished.then(() => undefined, () => undefined)
}

const bumps = new WeakMap<Element, Animation>()
/** One more on a stack (a reaction's count went up): a quick bump that settles. A second one restarts it. */
export function bounce(el: HTMLElement): void {
  if (!mayMove(el)) return
  bumps.get(el)?.cancel()
  const a = el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.22)', offset: 0.4 }, { transform: 'scale(1)' }], { duration: DUR_BOUNCE, easing: EASE_BOUNCE })
  bumps.set(el, a)
}

const timing = (o: Dir, enter = DUR_SLIDE) => ({ duration: o.direction === 'out' ? DUR_EXIT_MOVE : enter, easing: easeOut })
const NONE: TransitionConfig = { duration: 0 }

/** Slides in from its own edge, its full size, and back out the same way. `space`: it also makes (and gives back) its
 *  room gradually, so what's beside it eases over instead of jumping (a negative margin shrinking to 0: the element
 *  keeps its own size, so its content never squeezes). Off for a panel beside a playing stream. */
/** `past`: px beyond its own size, for something that sits off the edge by a margin (a toast), so it starts out of sight. */
export function slideEdge(node: Element, p: { side: 'left' | 'right' | 'top' | 'bottom'; space?: boolean; past?: number; delay?: number }, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  const el = node as HTMLElement
  const vertical = p.side === 'top' || p.side === 'bottom'
  const size = vertical ? el.offsetHeight : el.offsetWidth
  const axis = vertical ? 'Y' : 'X'
  const sign = p.side === 'left' || p.side === 'top' ? -1 : 1
  // the room is given back on the side away from its edge, so its far edge stays against what's beside it
  const shift = (u: number) => (p.past ? `calc(${sign * u * 100}% ${sign < 0 ? '-' : '+'} ${u * p.past}px)` : `${sign * u * 100}%`)
  const margin = { left: 'margin-right', right: 'margin-left', top: 'margin-bottom', bottom: 'margin-top' }[p.side]
  return {
    ...timing(o),
    delay: o.direction === 'out' ? 0 : (p.delay ?? 0),
    css: (_t, u) => `transform: translate${axis}(${shift(u)});${p.space && size ? ` ${margin}: ${-u * size}px;` : ''}`,
  }
}

type Reveal = { side: 'left' | 'right'; hidden: boolean; space?: boolean }
const awayMargin = (side: 'left' | 'right') => (side === 'left' ? 'marginRight' : 'marginLeft')

/** A panel shown and hidden in place (the shell's columns): the action owns its `hidden`, so it can slide in from its
 *  edge and slide back out before it goes. `space` as for slideEdge, and the gap beside it goes with it (no 8px pop at
 *  either end). A toggle mid-move turns back from where the panel is (#846). */
export function reveal(node: HTMLElement, p: Reveal) {
  let want = p.hidden
  let running: Animation | null = null
  node.hidden = want
  const gapBeside = () => {
    const parent = node.parentElement
    return (parent && parseFloat(getComputedStyle(parent).columnGap)) || 0
  }
  const frames = (q: Reveal): [Keyframe, Keyframe] => {
    const off: Keyframe = { translate: `${q.side === 'left' ? -100 : 100}% 0` }
    const on: Keyframe = { translate: '0% 0' }
    if (q.space !== false) {
      off[awayMargin(q.side)] = `${-(node.offsetWidth + gapBeside())}px`
      on[awayMargin(q.side)] = '0px'
    }
    return [off, on]
  }
  /** Where a running slide has it now, to start the next one from. */
  const here = (q: Reveal): Keyframe => {
    const cs = getComputedStyle(node)
    const k: Keyframe = { translate: cs.translate }
    if (q.space !== false) k[awayMargin(q.side)] = cs[awayMargin(q.side)]
    return k
  }
  return {
    update(q: Reveal) {
      if (q.hidden === want) return
      want = q.hidden
      const from = running && mayMove(node) ? here(q) : null
      running?.cancel()
      running = null
      if (!mayMove(node)) {
        node.hidden = want
        return
      }
      if (!want) {
        node.hidden = false
        const [off, on] = frames(q)
        running = node.animate([from ?? off, on], { duration: DUR_SLIDE, easing: EASE })
        return
      }
      const [off, on] = frames(q)
      const a = node.animate([from ?? on, off], { duration: DUR_EXIT_MOVE, easing: EASE_EXIT, fill: 'forwards' })
      running = a
      a.finished.then(() => {
        if (running !== a) return
        running = null
        node.hidden = true
        a.cancel()
      }, () => {})
    },
    destroy() {
      running?.cancel()
    },
  }
}

/** A new row in a list: the list makes room for it while it comes up from below into that room. */
export function rise(node: Element, p: { on?: boolean } = {}, o: Dir = {}): TransitionConfig {
  if (p.on === false || !mayMove(node)) return NONE
  const h = (node as HTMLElement).offsetHeight
  // the row's height opens, clipped: with the list held at its bottom, the row's top edge carries its content up
  // into view. Not a transform: that counts in the list's scroll height, so the list would scroll to it at once.
  return { ...timing(o), css: (t) => `height: ${t * h}px; overflow: hidden;` }
}

/** A new chip in a row (a reaction): it opens its own space and slides into it from the left. */
export function chipIn(node: Element, p: { on?: boolean } = {}, o: Dir = {}): TransitionConfig {
  if (p.on === false || !mayMove(node)) return NONE
  const w = (node as HTMLElement).offsetWidth
  const parent = node.parentElement
  const gap = (parent && parseFloat(getComputedStyle(parent).columnGap)) || 0
  // its own right margin too, so it ends where its CSS puts it instead of jumping out by that much (review)
  const own = parseFloat(getComputedStyle(node).marginRight) || 0
  return {
    ...timing(o),
    css: (_t, u) => `transform: translateX(${-14 * u}px); margin-right: ${own - u * (w + gap + own)}px; clip-path: inset(0 ${u * 100}% 0 0);`,
  }
}

/** A card unfolding out of what opened it (an avatar): from a small round dot at `x`,`y` (px, in its own box). */
export function fromOrigin(node: Element, p: { x: number; y: number }, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  return { ...timing(o, DUR_SHARED), css: (t, u) => `transform-origin: ${p.x}px ${p.y}px; transform: scale(${0.1 + 0.9 * t}); border-radius: ${12 + 28 * u}px;` }
}

/** A message from the last few seconds: one that arrived while you're looking, not one loaded from history. */
export function isFresh(createdAt: string, now: number, windowMs = 10_000): boolean {
  const t = Date.parse(createdAt)
  return Number.isFinite(t) && now - t < windowMs
}

/** Whether a message row rises in: it arrived in the last few seconds and isn't yours (your own rose as you sent it,
 *  in its pending row, which the confirmed one replaces). History, jumps and a channel opening never rise. */
export function shouldRise(m: { created_at: string; author_id: string | null }, meId: string | null | undefined, now: number): boolean {
  return m.author_id !== meId && isFresh(m.created_at, now)
}

/** The centre of `anchor` (what opened a card) in the card's own box, whose top-left is `box`: where it grows from. */
export function originIn(anchor: Box, box: { left: number; top: number }): { x: number; y: number } {
  return { x: Math.round(anchor.left + anchor.width / 2 - box.left), y: Math.round(anchor.top + anchor.height / 2 - box.top) }
}

// A shared element across components (a stream tile → full view): the source notes where it is as it's clicked, and
// what opens takes that once. A note nobody takes in a moment is stale (whatever opened didn't grow from it).
const notes = new Map<string, { rect: Box; at: number }>()
const NOTE_MS = 1000
export function noteSource(key: string, el: Element | null | undefined): void {
  if (!el) return
  const r = el.getBoundingClientRect()
  notes.set(key, { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, at: Date.now() })
}
/** As `noteSource`, from a box measured earlier: for an element that's already gone when it's noted (review). */
export function noteBox(key: string, rect: Box | null | undefined): void {
  if (rect && rect.width && rect.height) notes.set(key, { rect, at: Date.now() })
}
export function takeSource(key: string): Box | null {
  const n = notes.get(key)
  notes.delete(key)
  return n && Date.now() - n.at < NOTE_MS ? n.rect : null
}

// Part 2 (#845): builds, plans, polls and wheels.

// Only what this client just asked for moves in a list (a build it starred, archived or deleted): a filter change or
// a page loading also adds and drops cards, and those stay still. A mark lasts long enough for the server's event.
const marks = new Map<string, number>()
/** Marks `keys` (like `fav:<id>`, `gone:<id>`) as changing because of you, for `ms`. */
export function markMotion(keys: string[], ms = 3000): void {
  const until = Date.now() + ms
  for (const k of keys) marks.set(k, until)
}
/** Whether `key` was marked and the mark hasn't run out. */
export function hasMotion(key: string): boolean {
  const until = marks.get(key)
  if (until === undefined) return false
  if (Date.now() <= until) return true
  marks.delete(key)
  return false
}
const POP_FROM = 0.2
/** Where `from`'s centre sits in `node`'s own box (the transform origin a popover grows from), or its top centre. */
function popOrigin(node: Element, from: Element | null | undefined): string {
  const box = node.getBoundingClientRect()
  if (!from) return `${Math.round(box.width / 2)}px 0px`
  const { x, y } = originIn(from.getBoundingClientRect(), box)
  return `${x}px ${y}px`
}
const fadeOnly = () => onWebKitGtk()

/** A menu or popover in its own `{#if}`: grows out of what opened it (`from`) and shrinks back into it, quicker.
 *  WebKitGTK fades without the scale, as `.pop-in` does there (#103). */
export function popOut(node: Element, p: { from: Element | null | undefined }, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  const origin = popOrigin(node, p.from)
  const fade = (t: number) => `opacity: ${Math.min(1, t / 0.4)};`
  if (fadeOnly()) return { ...timing(o), css: (t) => fade(t) }
  return { ...timing(o), css: (t) => `transform-origin: ${origin}; transform: scale(${POP_FROM + (1 - POP_FROM) * t}); ${fade(t)}` }
}

function popFrames(node: Element, from: Element | null | undefined): Keyframe[] {
  if (fadeOnly()) return [{ opacity: 0, offset: 0 }, { opacity: 1, offset: 1 }]
  const transformOrigin = popOrigin(node, from)
  return [
    { opacity: 0, scale: `${POP_FROM}`, transformOrigin, offset: 0 },
    { opacity: 1, offset: 0.4 },
    { opacity: 1, scale: '1', transformOrigin, offset: 1 },
  ]
}

/** A popover that lives in a portal (a composer's plan, poll or wheel, a picker): grows out of `from` as it mounts.
 *  Its position is set once it's mounted, so it starts on the next frame, hidden until then (never a frame at full
 *  size first). Its close goes through `closeBack`; Svelte's transitions don't reach it there (#845 part 2). */
export function popFrom(node: HTMLElement, from: Element | null | undefined): void {
  if (!mayMove(node)) return
  node.style.opacity = '0'
  requestAnimationFrame(() => {
    node.style.opacity = ''
    if (!node.isConnected) return
    node.animate(popFrames(node, from), { duration: DUR_SLIDE, easing: EASE })
  })
}

/** The popover shrinks back into `from`; resolves when it's there, at once without motion. */
export function popBack(node: HTMLElement | null | undefined, from: Element | null | undefined): Promise<void> {
  if (!node || !mayMove(node)) return Promise.resolve()
  const target = from?.isConnected === false ? null : from
  const a = node.animate([...popFrames(node, target)].reverse().map((f) => ({ ...f, offset: 1 - ((f.offset as number | undefined) ?? 0) })), { duration: DUR_EXIT_MOVE, easing: EASE_EXIT, fill: 'forwards' })
  return a.finished.then(() => undefined, () => undefined)
}

/** A bar laid over a header (builds' selection bar): comes down from the header's top edge like a shutter. */
export function dropIn(node: Element, _p: unknown = {}, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  return { ...timing(o), css: (_t, u) => `transform: translateY(${-u * 100}%); clip-path: inset(${u * 100}% 0 0 0);` }
}

/** A card you archived or deleted: shrinks away, quickly, while its neighbours close the gap. */
export function shrinkAway(node: Element, _p: unknown = {}, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  // `scale`, not `transform`: a leaving keyed item is held in place by Svelte with an inline transform
  return { ...timing(o), css: (t) => `scale: ${0.8 + 0.2 * t}; opacity: ${t};` }
}

/** A star: bounces when it turns on here, and as it arrives on a card's new copy (`key` marked: it just moved into
 *  Favourites because you starred it). */
export function bumpWhen(node: HTMLElement, p: { on: boolean; key: string }) {
  let last = p.on
  if (p.on && hasMotion(p.key)) bounce(node)
  return {
    update(q: { on: boolean; key: string }) {
      if (q.on && !last) bounce(node)
      last = q.on
    },
  }
}

const closing = new WeakSet<Element>()
/** A portalled popover's every close path (sent, Cancel, Escape, a click outside): `done` runs at once, as without
 *  motion, so nothing can post twice or close a popover reopened meanwhile. A copy of it, drawn where it was and
 *  taking no input, shrinks back into `from` and goes (review). */
export function closeBack(node: HTMLElement | null | undefined, from: Element | null | undefined, done: () => void): void {
  if (node && closing.has(node)) return
  if (!node || !node.isConnected || !mayMove(node)) return done()
  closing.add(node)
  const ghost = standIn(node)
  if (node.parentElement === document.body) node.after(ghost)
  else {
    // not portalled: its parent's branch would take the copy with it, so it's drawn over the page where it was (review)
    const r = node.getBoundingClientRect()
    Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', right: 'auto', bottom: 'auto', zIndex: '1000' })
    document.body.append(ghost)
  }
  done()
  void popBack(ghost, from).then(() => ghost.remove())
}

/** Dialogs and cursor menus (#845, day 2): they open with the CSS `.pop-in`/`.fade-in` entrances, and Svelte has
 *  already taken them off the page by the time their action's cleanup runs, so they used to vanish. The element
 *  itself (not a copy: nothing to clone, and Svelte never touches a removed node again) goes back where it was,
 *  inert, hidden from assistive tech and without ids, plays its exit and goes. Not for one that played a Svelte
 *  outro already (Svelte makes it inert while it leaves) or that `closeBack` is closing. */
function putBack(el: HTMLElement, home: Element, before: Element | null): boolean {
  if (el.isConnected || !home.isConnected || el.inert || closing.has(el) || !mayMove(home)) return false
  for (const x of [el, ...el.querySelectorAll('[id]')]) x.removeAttribute('id')
  // its entrances mustn't replay as it goes back in
  for (const x of [el, ...el.querySelectorAll('.pop-in, .fade-in, .slide-in')]) x.classList.remove('pop-in', 'fade-in', 'slide-in')
  for (const m of el.querySelectorAll('video, audio')) (m as HTMLMediaElement).pause?.()
  // not a dialog or menu any more as far as the rest of the app asks (the composer won't take focus while one is
  // open, Ctrl+K checks for one): it's only a picture of one on its way out (review)
  for (const x of [el, ...el.querySelectorAll('[role], [aria-modal]')]) { x.removeAttribute('role'); x.removeAttribute('aria-modal') }
  // nothing in it replays its CSS animations as it goes back in (a pane's view-in, a spinner) (review)
  el.classList.add('leaving')
  el.inert = true
  el.setAttribute('aria-hidden', 'true')
  el.style.pointerEvents = 'none'
  home.insertBefore(el, before && before.parentNode === home ? before : null)
  return true
}
const exitTiming: KeyframeAnimationOptions = { duration: DUR_EXIT_MOVE, easing: EASE_EXIT, fill: 'forwards' }
/** A dialog closing: its overlay fades out and its box eases back down, beneath any dialog opened after it. */
export function dialogLeaves(overlay: HTMLElement, home: Element, box: HTMLElement, below: () => Element | null, scrolled?: Map<Element, number>): void {
  // a microtask on: a dialog opened in the same tick (Settings › Edit profile, a {#key} remount) has mounted by then,
  // so this one goes beneath it (review)
  queueMicrotask(() => {
    if (!putBack(overlay, home, below())) return
    for (const [el, top] of scrolled ?? []) if (overlay.contains(el)) el.scrollTop = top
    box.animate([{ transform: 'scale(1)' }, { transform: 'scale(.96)' }], exitTiming)
    const a = overlay.animate([{ opacity: 1 }, { opacity: 0 }], exitTiming)
    a.finished.then(() => overlay.remove(), () => overlay.remove())
  })
}
/** A cursor menu closing: it fades and eases back toward where it grew from (its `--pop-origin`). */
export function menuLeaves(menu: HTMLElement, home: Element): void {
  if (!menu.classList.contains('pop-in')) return
  // where it grew from (set inline by the menu; the .pop-in rule that applied it goes with the class) (review)
  const origin = menu.style.getPropertyValue('--pop-origin').trim()
  if (!putBack(menu, home, null)) return
  if (origin) menu.style.transformOrigin = origin
  const a = menu.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.96)' }], exitTiming)
  a.finished.then(() => menu.remove(), () => menu.remove())
}

/** A copy of `el` to animate in its place: what was typed and how far it was scrolled, no ids, no input, hidden from
 *  assistive tech. */
function standIn(el: HTMLElement): HTMLElement {
  const ghost = el.cloneNode(true) as HTMLElement
  const from = [el, ...el.querySelectorAll('*')]
  const to = [ghost, ...ghost.querySelectorAll('*')]
  from.forEach((f, i) => {
    const t = to[i]
    if (!t) return
    if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) (t as HTMLInputElement).value = f.value
    const { scrollTop, scrollLeft } = f
    // set once it's in place (a detached copy can't scroll)
    if (scrollTop || scrollLeft) queueMicrotask(() => { t.scrollTop = scrollTop; t.scrollLeft = scrollLeft })
    t.removeAttribute('id')
  })
  ghost.setAttribute('aria-hidden', 'true')
  ghost.inert = true
  ghost.style.pointerEvents = 'none'
  return ghost
}

/** Whether a list's change is only builds you acted on (each `prev`/`next` entry is `<section>:<id>`): then the cards
 *  around them slide into place. Anything else coming or going (a filter change, a page loading, someone else's new
 *  build) means nothing slides. */
export function onlyMarkedMoved(prev: Set<string>, next: Set<string>, marked: (id: string) => boolean): boolean {
  const changed = [...next].filter((k) => !prev.has(k)).concat([...prev].filter((k) => !next.has(k)))
  return changed.length > 0 && changed.every((k) => marked(k.slice(k.indexOf(':') + 1)))
}

/** A list where you remove items (pins, reminders, scheduled and saved messages): an item you just removed (marked
 *  `gone:<id>` as you asked) shrinks away (`out`), and the rest slide into its gap (`gap`, an `animate:`) when the
 *  change is only what you removed. Anything else coming or going (a reload, someone else's change) just happens.
 *  Call `see` with the ids in order from an `$effect.pre`, so it knows before the list redraws. */
export function removals() {
  let before = new Set<string>()
  let slides = false
  return {
    see(ids: string[]): void {
      const now = new Set(ids.map((id) => `x:${id}`))
      slides = onlyMarkedMoved(before, now, (id) => hasMotion(`gone:${id}`))
      before = now
    },
    out(node: Element, p: { key: string }, o: Dir = {}): TransitionConfig {
      return mayMove(node) && hasMotion(`gone:${p.key}`) ? shrinkAway(node, {}, o) : NONE
    },
    gap(node: Element, r: { from: DOMRect; to: DOMRect }): AnimationConfig {
      return slides && mayMove(node) ? flip(node, r, { duration: DUR_SLIDE, easing: cubicOut }) : NONE
    },
  }
}

/** A count (a mention pill) that appears where there was none: pops in past its size and settles. Local, so a list
 *  drawn with its counts already there doesn't pop; one going up after that bumps (`bumpOnRise`). */
/** A list only you change, here and now (a wheel's options, your showcase picks): the others glide to their new
 *  places as one comes, goes or moves (#851). Lists others change too use `removals()`'s gated `gap`. */
export function glide(node: Element, r: { from: DOMRect; to: DOMRect }): AnimationConfig {
  return mayMove(node) ? flip(node, r, { duration: DUR_SLIDE, easing: cubicOut }) : NONE
}

/** A bar that fills to its share (a poll's result): grows from nothing to `to` (0-1) as it first shows (#852). */
export function fillIn(node: Element, p: { to: number }, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  return { ...timing(o, DUR_SHARED), css: (t) => `transform: scaleX(${t * p.to});` }
}

/** A native `<details>` (patch notes' previous update): its body opens its height, and closes it before the details
 *  shuts (#852). The summary still works without motion, and the keyboard toggles it the same way. */
export function unfold(details: HTMLDetailsElement) {
  const body = () => details.querySelector<HTMLElement>(':scope > :not(summary)')
  // one run at a time, each cleaning up only after itself: a quick second click can't leave the body held shut (review)
  let run: Animation | null = null
  const stop = () => { const a = run; run = null; a?.cancel() }
  const onToggle = () => {
    const b = body()
    if (!details.open || !b || !mayMove(b) || run) return
    const h = b.offsetHeight
    const a = b.animate([{ height: '0px', overflow: 'hidden' }, { height: `${h}px`, overflow: 'hidden' }], { duration: DUR_SLIDE, easing: EASE })
    run = a
    a.onfinish = () => { if (run === a) run = null }
  }
  const onClick = (e: MouseEvent) => {
    const b = body()
    if (!details.open || !b || !mayMove(b) || !(e.target as Element).closest('summary')) return
    e.preventDefault()
    const from = b.offsetHeight // where it is now, mid-open too
    stop()
    const a = b.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: '0px', overflow: 'hidden' }], { duration: DUR_EXIT_MOVE, easing: EASE_EXIT, fill: 'forwards' })
    run = a
    a.onfinish = () => {
      if (run !== a) return
      run = null
      details.open = false
      a.cancel()
    }
  }
  details.addEventListener('toggle', onToggle)
  details.addEventListener('click', onClick)
  return { destroy() { details.removeEventListener('toggle', onToggle); details.removeEventListener('click', onClick); stop() } }
}

/** The way out for something that came in with the CSS `.pop-in` (a hover card, an in-place popover): it fades and
 *  eases back toward where it grew from (`--pop-origin`). `scale`, not `transform`, so it leaves positioning alone. */
export function popAway(node: Element, p: { on?: boolean } = {}): TransitionConfig {
  if (p.on === false || !mayMove(node)) return NONE
  return { duration: DUR_EXIT_MOVE, easing: cubicIn, css: (t) => `opacity: ${t}; scale: ${0.96 + 0.04 * t};` }
}

/** A segmented row or tab row picking another option (#845, day 2): the picked look slides from the old option to the
 *  new one instead of jumping. A stand-in carries the new option's background, radius and shadow across, under the
 *  labels, while the new option's own is held off; then it goes and the option's own look is back. Rows that scroll
 *  sideways work too: it lives in the row and moves with its scroll. */
const picking = new WeakMap<HTMLElement, { thumb: HTMLElement; finish: () => void }>()
export function slidePick(row: HTMLElement, from: HTMLElement | null | undefined, to: HTMLElement): void {
  // a pick while one is still sliding (quick clicks, a held arrow key): that one finishes here and now, and this one
  // starts from where its stand-in had got to, so styles never stack or stick (review)
  const prev = picking.get(row)
  const midway = prev?.thumb.isConnected ? prev.thumb.getBoundingClientRect() : null
  prev?.finish()
  if (!from || from === to || !from.isConnected || !mayMove(row)) return
  // buttons fade their background (app.css): read where it ends, and keep both from fading under the slide
  const trans = { to: to.style.transition, from: from.style.transition }
  to.style.transition = from.style.transition = 'none'
  const unhold = (): void => void requestAnimationFrame(() => { to.style.transition = trans.to; from.style.transition = trans.from })
  const look = getComputedStyle(to)
  const bg = look.backgroundColor
  // nothing to carry (a fully see-through pick): alpha 0 reads as `transparent` or a colour ending `, 0)`
  if (!bg || bg === 'transparent' || /,\s*0\)$/.test(bg)) return void unhold()
  const box = row.getBoundingClientRect()
  const place = (r: DOMRect) => ({ x: r.left - box.left + row.scrollLeft - row.clientLeft, y: r.top - box.top + row.scrollTop - row.clientTop, w: r.width, h: r.height })
  const a = place(midway ?? from.getBoundingClientRect())
  const b = place(to.getBoundingClientRect())
  const thumb = document.createElement('span')
  thumb.setAttribute('aria-hidden', 'true')
  Object.assign(thumb.style, {
    position: 'absolute', left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, zIndex: '-1',
    background: bg, borderRadius: look.borderRadius, boxShadow: look.boxShadow, pointerEvents: 'none', transformOrigin: '0 0',
  })
  // placed in the row and under its labels: the row is what it's placed against, and its own stacking context
  const rowHeld = { position: row.style.position, isolation: row.style.isolation }
  if (getComputedStyle(row).position === 'static') row.style.position = 'relative'
  row.style.isolation = 'isolate'
  row.prepend(thumb)
  const held = { background: to.style.background, boxShadow: to.style.boxShadow }
  to.style.background = 'transparent'
  to.style.boxShadow = 'none'
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    if (picking.get(row)?.thumb === thumb) picking.delete(row)
    run.onfinish = run.oncancel = null
    run.cancel()
    thumb.remove()
    Object.assign(row.style, rowHeld)
    // its own look back at once, not faded in from transparent by the buttons' transition (review): a style read in
    // between so the change lands before the transition comes back
    to.style.background = held.background
    to.style.boxShadow = held.boxShadow
    void to.offsetWidth
    unhold()
  }
  const run = thumb.animate(
    [{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${a.w / b.w}, ${a.h / b.h})` }, { transform: 'none' }],
    { duration: DUR_SLIDE, easing: EASE },
  )
  run.onfinish = run.oncancel = finish
  picking.set(row, { thumb, finish })
}

/** An image that decodes after it's drawn (an avatar scrolled to, a picture in a message): its pixels fade in instead
 *  of popping (#845, day 2). One already decoded (cached) shows as it is; a failed one isn't left hidden. An attachment
 *  (`{@attach fadeOnLoad}`) or an action. */
export function fadeOnLoad(img: HTMLImageElement) {
  if (img.complete || !mayMove(img)) return
  img.style.opacity = '0'
  const show = () => {
    img.style.opacity = ''
    if (img.isConnected && img.naturalWidth) img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DUR_SLIDE, easing: EASE })
  }
  const failed = () => (img.style.opacity = '')
  img.addEventListener('load', show, { once: true })
  img.addEventListener('error', failed, { once: true })
  return () => {
    img.removeEventListener('load', show)
    img.removeEventListener('error', failed)
  }
}

export function pillIn(node: Element, _p: unknown = {}, o: Dir = {}): TransitionConfig {
  if (!mayMove(node)) return NONE
  if (o.direction === 'out') return { duration: DUR_EXIT_MOVE, easing: easeOut, css: (t) => `scale: ${t};` }
  return { duration: DUR_BOUNCE, easing: backOut, css: (t) => `scale: ${t};` }
}

/** `el` grows out of `from` once its own box has settled (a grid placing its tiles over a frame or two: back from full
 *  view, the stream shrinks into its tile, #846). Hidden until then, so it never shows in place first; it gives up
 *  after a few frames and just shows. */
export function settleThenGrow(el: HTMLElement, from: Box | null | undefined): void {
  if (!usable(from) || !mayMove(el)) return
  el.style.opacity = '0'
  let last: DOMRect | null = null
  let frames = 0
  const step = () => {
    const now = el.getBoundingClientRect()
    const still = !!last && usable(now) && now.left === last.left && now.top === last.top && now.width === last.width && now.height === last.height
    last = now
    if (!still && ++frames < 8 && el.isConnected) return void requestAnimationFrame(step)
    el.style.opacity = ''
    if (still) growFrom(el, from)
  }
  requestAnimationFrame(step)
}

const tweening = new WeakMap<HTMLElement, Animation>()

/** `el` changed height in one go (a message's text swapped for its edit box, and back): it opens or closes from the
 *  height it had (`from`, measured before the change) to the one it has now, clipped meanwhile so nothing spills over
 *  the row below (#853). The list's bottom pinning follows each frame (it watches the rows' sizes). A run already
 *  going is cut short first, from where it had got to. */
export function tweenHeight(el: HTMLElement | null | undefined, from: number): void {
  if (!el || !mayMove(el) || !from) return
  const running = tweening.get(el)
  if (running) {
    running.cancel()
    tweening.delete(el)
  }
  const to = el.offsetHeight
  if (Math.abs(to - from) < 2) return
  const a = el.animate([{ height: `${from}px`, overflow: 'clip' }, { height: `${to}px`, overflow: 'clip' }], { duration: DUR_SLIDE, easing: EASE })
  tweening.set(el, a)
  const done = () => {
    if (tweening.get(el) === a) tweening.delete(el)
  }
  a.onfinish = done
  a.oncancel = done
}

/** A whole screen arriving in one go (boot or sign-in into the app, sign-out back to the sign-in page): it settles in
 *  from a little faded rather than cutting (#855). An attachment, played once on mount by the Web Animations API, so
 *  nothing lingers on the tree afterwards (no will-change on a whole shell). */
export function settleIn(el: HTMLElement): void {
  if (!mayMove(el)) return
  el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 140, easing: EASE })
}

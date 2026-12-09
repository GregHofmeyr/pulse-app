import { dialogLeaves, menuLeaves } from './motion'
// Svelte actions shared by popovers and menus.

/** The `[data-menu-toggle]` the current press or click is on (null when it's on none). A key press clears it, so a
 *  menu a key opens without a click (Shift+F10, ContextMenu) doesn't take the last clicked toggle as its own. */
let pressedToggle: Element | null = null
let tracking = false
function trackToggles() {
  if (tracking || typeof window === 'undefined') return
  tracking = true
  const on = (e: Event) => (pressedToggle = (e.target as Element | null)?.closest?.('[data-menu-toggle]') ?? null)
  window.addEventListener('pointerdown', on, true)
  window.addEventListener('click', on, true) // Enter / Space on a toggle clicks it with no press
  window.addEventListener('keydown', () => (pressedToggle = null), true)
}
trackToggles()

/** Popovers moved out to the page (`portal`), each with the button it hangs off. */
const owners = new WeakMap<Element, Element>()

/** Marks a popover moved out to the page (e.g. the DatePicker) as `anchor`'s: a press in it counts as a press on
 *  `anchor` for `clickOutside`, so picking a day doesn't close the form the day field sits in (#643). */
export function ownedBy(node: HTMLElement, anchor: Element) {
  owners.set(node, anchor)
  return {
    update(next: Element) {
      owners.set(node, next)
    },
    destroy() {
      owners.delete(node)
    },
  }
}

/** Whether `t` is in `node`, or in a popover owned by something in it (followed through nested popovers): a menu
 *  moved out to the page (`portal`) still counts as inside what it was opened in, for an outside press or focus leaving. */
export function containsOwned(node: Element, t: Node | null): boolean {
  return within(node, t instanceof Element ? t : (t?.parentElement ?? null))
}
function within(node: Element, t: Element | null): boolean {
  for (let hops = 0; t && hops < 8; hops++) {
    if (node.contains(t)) return true
    let p: Element | null = t
    while (p && !owners.has(p)) p = p.parentElement
    t = p ? owners.get(p)! : null
  }
  return false
}

/** Calls `onOutside` on any pointer press outside `node` (or Escape), with the event that did it.
 *  A press on the `[data-menu-toggle]` that opened it is ignored: that button toggles the menu itself. A press on any
 *  other toggle closes it like any outside press, so only one menu is open at a time (#192). */
export function clickOutside(node: HTMLElement, onOutside: (e: Event) => void) {
  let cb = onOutside
  const own = pressedToggle
  const down = (e: PointerEvent) => {
    // on its way out (Svelte makes a leaving element inert): it's closed already
    if (node.inert) return
    const t = e.target as Element
    if (within(node, t)) return
    if (own && own.contains(t)) return
    cb(e)
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || node.inert) return
    // handled: what sits under the menu (e.g. the full view) leaves it alone
    e.preventDefault()
    cb(e)
  }
  // Defer so the click that opened the menu doesn't immediately close it.
  const t = setTimeout(() => {
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key)
  })
  return {
    update(next: (e: Event) => void) {
      cb = next
    },
    destroy() {
      clearTimeout(t)
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key)
    },
  }
}

/** Open modals, oldest first: only the newest still on the page answers keys. */
const openModals: HTMLElement[] = []
/** When each modal opened, in order: a closing one's exit goes beneath any opened after it. */
const openedAt = new WeakMap<HTMLElement, number>()
let opened = 0
function topModal(): HTMLElement | undefined {
  for (let i = openModals.length - 1; i >= 0; i--) if (openModals[i].isConnected) return openModals[i]
}

const FOCUSABLE =
  'a[href], button, input:not([type=hidden]), select, textarea, [contenteditable]:not([contenteditable=false]), [tabindex]'

/** Whether `el` shows (no `display: none` / `visibility: hidden` on it or up to `root`). The browser's own check where
 *  there is one, a walk of the computed styles where there isn't (jsdom). */
function shown(el: HTMLElement, root: HTMLElement): boolean {
  if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true })
  if (getComputedStyle(el).visibility === 'hidden') return false
  for (let n: HTMLElement | null = el; n && n !== root.parentElement; n = n.parentElement) {
    if (getComputedStyle(n).display === 'none') return false
  }
  return true
}

/** The controls in `node` that plain Tab reaches, in order (#792): not `tabindex="-1"` (e.g. Segmented's unselected
 *  options), disabled, hidden or inert. */
function focusables(node: HTMLElement): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[hidden], [inert]') &&
      shown(el, node),
  )
}

/**
 * Dialog behaviour for a modal's root (give it tabindex="-1"): focus moves in on open, Tab wraps
 * inside, Escape calls `onClose` (unless an inner control already took it), and focus returns to
 * what had it before when the modal goes away. Everything beside the modal's ancestor chain is
 * `inert` while it's open, from just after its first frame (mark a click-to-close backdrop `data-backdrop` to
 * spare it); popovers rendered inside the modal stay usable. A modal opened over another (e.g. an image inside a dialog)
 * takes Escape and Tab until it goes.
 */
export function modal(node: HTMLElement, onClose: () => void) {
  let cb = onClose
  // where its overlay lives, for its exit (motion.ts `dialogLeaves`): gone from the page by the time destroy runs
  const overlay = node.closest<HTMLElement>('.modal-overlay')
  const home = overlay?.parentElement ?? null
  // ...and how far what's in it was scrolled: a node put back on the page starts at the top again
  const scrolled = new Map<Element, number>()
  const onScroll = (e: Event) => { if (e.target instanceof Element) scrolled.set(e.target, e.target.scrollTop) }
  node.addEventListener('scroll', onScroll, { capture: true, passive: true })
  const before = document.activeElement as HTMLElement | null
  const items = () => focusables(node)
  ;(items()[0] ?? node).focus()
  // Inert lands just after the modal's first frame (#238): it restyles everything behind it, a whole-app style
  // recalc that made the open frame long. Until then the focus is already inside and the backdrop takes the pointer.
  // Only what we set gets cleared: something already inert (e.g. another modal's) stays that way.
  // Spared: the modal's own `[data-backdrop]` (click to close), and the app-wide tooltip, which
  // lives on <body> and also serves the modal's own controls.
  const inerted: Element[] = []
  const makeInert = () => {
    for (let el: Element = node; el.parentElement && el !== document.body; el = el.parentElement) {
      for (const sib of el.parentElement.children) {
        if (sib === el || sib.hasAttribute('inert') || sib.hasAttribute('data-backdrop')) continue
        if (sib instanceof HTMLScriptElement || sib.getAttribute('role') === 'tooltip') continue
        sib.setAttribute('inert', '')
        inerted.push(sib)
      }
    }
  }
  let inertTimer: ReturnType<typeof setTimeout> | undefined
  const inertFrame = requestAnimationFrame(() => (inertTimer = setTimeout(makeInert)))
  // On window, in the bubble phase: Svelte delegates onkeydown to the mount root, so inner
  // handlers (an input's or Select's own Esc) have run, and can mark the event handled, by now.
  const key = (e: KeyboardEvent) => {
    if (topModal() !== node) return
    if (e.key === 'Escape') {
      if (!e.defaultPrevented) {
        e.preventDefault()
        cb()
      }
      return
    }
    if (e.key !== 'Tab') return
    const list = items()
    if (list.length === 0) return void e.preventDefault()
    const first = list[0]
    const last = list[list.length - 1]
    const at = document.activeElement
    if (!at || !node.contains(at)) {
      // focus fell out of the dialog (e.g. onto the page behind): bring it back
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    } else if (e.shiftKey && (at === first || at === node)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (at === last || at === node)) {
      e.preventDefault()
      first.focus()
    }
  }
  window.addEventListener('keydown', key)
  openModals.push(node)
  openedAt.set(node, ++opened)
  return {
    update(next: () => void) {
      cb = next
    },
    destroy() {
      window.removeEventListener('keydown', key)
      const i = openModals.indexOf(node)
      if (i >= 0) openModals.splice(i, 1)
      // a dialog opened after this one (Settings › Edit profile, even in the same tick) stays on top of its exit:
      // asked when the exit starts, by which time that one has mounted (review)
      const mine = openedAt.get(node) ?? 0
      const later = () => openModals.filter((m) => (openedAt.get(m) ?? 0) > mine).map((m) => m.closest('.modal-overlay')).find((o) => o?.parentElement === home) ?? null
      node.removeEventListener('scroll', onScroll, { capture: true })
      if (overlay && home) dialogLeaves(overlay, home, node, later, scrolled)
      cancelAnimationFrame(inertFrame)
      clearTimeout(inertTimer)
      for (const el of inerted) el.removeAttribute('inert')
      // After clearing inert: an inert element can't take focus.
      if (before?.isConnected) before.focus()
    },
  }
}

/**
 * Arrow keys (and Home / End) for a `role="radiogroup"` of `role="radio"` buttons: moves focus to the
 * next radio and picks it, wrapping, as native radio buttons do. Pair it with a roving tabindex (the
 * checked radio 0, the rest -1) so Tab enters the group once.
 */
export function radioKeys(e: KeyboardEvent & { currentTarget: EventTarget & HTMLElement }) {
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')]
  const i = radios.indexOf(document.activeElement as HTMLElement)
  if (i < 0 || radios.length === 0) return
  const n = radios.length
  const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key]
  if (to === undefined) return
  e.preventDefault()
  const next = radios[(to + n) % n]
  next.focus()
  next.click()
}

/** `use:narrowerThan={{ px, set }}`: tells `set` whether the element is narrower than `px`, at once and on every
 *  resize (#97: headers fold their search box and chips). Without ResizeObserver it never says narrow. */
export function narrowerThan(node: HTMLElement, opts: { px: number; set: (narrow: boolean) => void }) {
  let o = opts
  if (typeof ResizeObserver === 'undefined') {
    o.set(false)
    return { update: (n: typeof opts) => (o = n), destroy() {} }
  }
  // No synchronous clientWidth read here: it forced a layout on every channel switch (#173). A ResizeObserver reports
  // a newly observed element's size before the next paint, so the first frame is already right.
  const ro = new ResizeObserver((entries) => {
    const w = entries[entries.length - 1]?.contentRect.width ?? 0
    o.set(w > 0 && w < o.px)
  })
  ro.observe(node)
  return {
    update(n: typeof opts) {
      o = n
    },
    destroy() {
      ro.disconnect()
    },
  }
}

/** Moves a floating popover out to the page, so a `position: fixed` one escapes the clipping and stacking of what it
 *  sits in (an action bar's own layer would tuck it under the composer), and a transformed ancestor (a tile, a popover
 *  mid-entrance) can't become what it's placed against (#763): every cursor menu uses it. Inside an open modal it moves
 *  to that modal's root instead: everything outside the modal is inert (the quick switcher's person menu).
 *  Give it to the one element its block or component draws (as the menus are): Svelte takes a block away from its first
 *  node to its last, so a moved first node with siblings left behind would take the wrong ones with it. */
export function portal(node: HTMLElement, on = true) {
  // off (a menu that only floats in some of its forms): it stays where it is
  if (!on) return {}
  const from = node.parentElement
  const host = (from && [...openModals].reverse().find((m) => m.isConnected && m.contains(from))) || document.body
  // Still counts as inside where it was opened (#763): a press in a person menu opened on a profile card is not a press
  // outside the card. `ownedBy` (after this) names a closer owner where there is one.
  if (from && from !== host && !owners.has(node)) owners.set(node, from)
  // Moving an element takes the focus off it: what had it inside (a menu focuses its first item on mount) gets it back.
  const had = node.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
  if (node.parentElement !== host) host.appendChild(node)
  if (had && document.activeElement !== had) had.focus()
  return {
    destroy() {
      if (owners.get(node) === from) owners.delete(node)
      node.remove()
      // a cursor menu's exit (motion.ts `menuLeaves`): only one that opened with `.pop-in`
      menuLeaves(node, host)
    },
  }
}

/** Whether this Tab press would take the focus out of `node` (off its last control, or Shift+Tab off its first). A
 *  popover moved out to the page (`portal`) sits at the end of the page, so Tab off it would land nowhere near what it
 *  hangs off (#775): it closes back on its button, or (a form) keeps the focus in itself. */
export function tabLeaves(e: KeyboardEvent, node: HTMLElement): boolean {
  if (e.key !== 'Tab') return false
  const list = focusables(node)
  if (list.length === 0) return true
  const at = document.activeElement
  return e.shiftKey ? at === list[0] || at === node : at === list[list.length - 1]
}

/** Keeps a Tab press inside `node`, wrapping round its controls, as a modal's Tab does (a popover form moved out to
 *  the page, #775). Returns whether it took the press. */
export function tabWrap(e: KeyboardEvent, node: HTMLElement): boolean {
  if (!tabLeaves(e, node)) return false
  e.preventDefault()
  const list = focusables(node)
  ;(e.shiftKey ? list[list.length - 1] : list[0])?.focus()
  return true
}

// The launch screen (#722): plain HTML + CSS in index.html, so it paints before any JS loads. This is only its
// hide logic. It never adds wait time: ready means fade now, even mid-animation.
export const LAUNCH_ID = 'launch-screen'
export const FADE_MS = 200

const el = (doc: Document) => doc.getElementById(LAUNCH_ID)

/** Gone at once (build pop-out, click to skip). */
export function removeLaunchScreen(doc: Document = document): void {
  el(doc)?.remove()
}

/** Fade out over FADE_MS, then remove. Safe to call twice. */
export function hideLaunchScreen(doc: Document = document): void {
  const node = el(doc)
  if (!node || node.classList.contains('ls-out')) return
  node.classList.add('ls-out')
  setTimeout(() => node.remove(), FADE_MS)
}

/** A click on the splash skips it immediately. */
export function armLaunchScreen(doc: Document = document): void {
  el(doc)?.addEventListener('click', () => removeLaunchScreen(doc), { once: true })
}

/** Whether something the user must see (an update installing, a failed update, a boot error) needs the splash gone. */
export function launchScreenBlocksUi(v: { installing: boolean; failedUpdate: boolean; bootError: string }): boolean {
  return v.installing || v.failedUpdate || !!v.bootError
}

/** Page errors never leave the splash up over a frameless window. */
export function hideOnPageErrors(win: Window = window): void {
  const hide = () => hideLaunchScreen(win.document)
  win.addEventListener('error', hide)
  win.addEventListener('unhandledrejection', hide)
}

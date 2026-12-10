// Motion that follows a change Svelte makes in one go (#853, #854). Call these in a component's script: where things
// were is read in a pre effect, which runs ahead of the markup's update, and they're eased from there once the markup
// has changed. Nothing is measured on mount, nor unless `key()` changes.
import { untrack } from 'svelte'
import { EASE, mayMove, tweenHeight } from './motion'

/** app.css --dur-fast, in ms (view-in). */
const DUR_FAST = 100
import { glideFrom } from './flip'

/** Each time `key()` changes, `el()` goes from the height it had to the one it has now (a message's text swapped for
 *  its edit box). */
export function tweenHeightOn(el: () => HTMLElement | null | undefined, key: () => unknown): void {
  let from = 0
  $effect.pre(() => {
    key()
    untrack(() => (from = el()?.offsetHeight ?? 0))
  })
  $effect(() => {
    key()
    untrack(() => {
      tweenHeight(el(), from)
      from = 0
    })
  })
}

/** Each time `key()` changes (a list's order), the `rows` under `root()` that moved glide from where they were to
 *  where they are, each matched by its `id` attribute. Ones that came or went, and ones out of the root's sight both
 *  before and after, just land; so does everything while `off()` (a drag under way), and when `scope()` changed with
 *  it (another server's list drawn in the same place: the same person in both isn't a move). */
export function glideOn(root: () => HTMLElement | null | undefined, key: () => unknown, rows: string, id: string,
  o: { off?: () => boolean; scope?: () => unknown } = {}): void {
  const off = o.off ?? (() => false)
  const scope = o.scope ?? (() => null)
  let before: Map<string, { el: HTMLElement; box: DOMRect }> | null = null
  // the scope of what's on screen: state has already changed by the time the pre effect runs, so it's noted after
  // each draw instead
  let drawn: unknown = untrack(scope)
  $effect.pre(() => {
    key()
    untrack(() => {
      const r = root()
      before = r && !off() && mayMove(r) ? measure(r, rows, id) : null
    })
  })
  $effect(() => {
    key()
    const now = scope()
    untrack(() => {
      const r = root()
      const was = before
      const same = now === drawn
      before = null
      drawn = now
      if (!r || !was?.size || off() || !same) return
      const view = r.getBoundingClientRect()
      const seen = (b: DOMRect) => b.bottom > view.top && b.top < view.bottom
      for (const [k, { el, box: to }] of measure(r, rows, id)) {
        const from = was.get(k)?.box
        if (!from || (!seen(from) && !seen(to))) continue
        glideFrom(el, from, to)
      }
    })
  })
}

function measure(root: HTMLElement, rows: string, id: string): Map<string, { el: HTMLElement; box: DOMRect }> {
  const m = new Map<string, { el: HTMLElement; box: DOMRect }>()
  for (const el of root.querySelectorAll<HTMLElement>(`${rows}[${id}]`)) m.set(el.getAttribute(id)!, { el, box: el.getBoundingClientRect() })
  return m
}

/** Each time `key()` changes (the server whose channels a list shows), `el()` settles in from a little faded, as a pane
 *  does when what it shows is swapped (app.css view-in), without being drawn again (#855). */
export function fadeOn(el: () => HTMLElement | null | undefined, key: () => unknown): void {
  let first = true
  $effect(() => {
    key()
    untrack(() => {
      const e = el()
      if (first || !e || !mayMove(e)) return void (first = false)
      e.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: DUR_FAST, easing: EASE })
    })
  })
}

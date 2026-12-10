// Hooks `viewer.svelte` hands the stream store (#62). Their own module: the two import each other, so a `let` in
// either could be read before it's set.
import type { WatchKey } from './viewer'

export const watchHooks = {
  /** Which watches the cap must not drop (the focused one and the mini-preview's). */
  keep: (_w: WatchKey): boolean => false,
  /** Told after a watch ends, by any path (full view's focus moves on). `ending`: the others ending with it (stop all,
   *  leaving the call), which focus mustn't move to (#842). */
  ended: (_k: WatchKey, _ending: (w: WatchKey) => boolean): void => {},
}

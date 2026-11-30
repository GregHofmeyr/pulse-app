// Your conversation list's layout (#305), the pure part: which conversations are pinned to the top, your own
// categories (in your order, each folded open or shut) and which conversations sit in each. Pinned wins: a pinned
// conversation in a category shows under Pinned. Pinned ones go in your order (#185: the layout's `pinned_order`,
// then any you never moved, newest first); every other part is newest first (as the list always was). Your notes
// (#308) stay on top of everything and are never placed.
import type { DmLayout } from './protocol/DmLayout'
import type { DmCategory } from './protocol/DmCategory'
import type { DmPlacement } from './protocol/DmPlacement'
import { dm_layout_limits } from './protocol/limits'

export const DM_CATEGORY_CHARS = dm_layout_limits.NAME_CHARS

export type DmSections<T> = {
  notes: T[]
  pinned: T[]
  categories: { category: DmCategory; items: T[] }[]
  rest: T[]
}

/** Split the list (already newest first) into its parts. */
export function dmSections<T extends { channel: { id: string }; notes: boolean }>(list: T[], layout: DmLayout): DmSections<T> {
  const place = new Map(layout.placements.map((p) => [p.channel_id, p]))
  const known = new Set(layout.categories.map((c) => c.id))
  const out: DmSections<T> = { notes: [], pinned: [], categories: layout.categories.map((category) => ({ category, items: [] })), rest: [] }
  const byCat = new Map(out.categories.map((c) => [c.category.id, c.items]))
  for (const c of list) {
    const p = place.get(c.channel.id)
    if (c.notes) out.notes.push(c)
    else if (p?.pinned) out.pinned.push(c)
    else if (p?.category_id && known.has(p.category_id)) byCat.get(p.category_id)!.push(c)
    else out.rest.push(c)
  }
  const at = new Map((layout.pinned_order ?? []).map((id, i) => [id, i]))
  if (at.size) {
    // a stable sort: the ones you never moved keep newest first, after the placed ones
    const rank = (c: T) => at.get(c.channel.id) ?? Infinity
    out.pinned.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1))
  }
  return out
}

/** `ids` (your pinned conversations as your list shows them) with `id` put at `index` among them, kept within the
 *  ends; `id` may be new to them (a drop onto Pinned). */
export function movePinned(ids: string[], id: string, index: number): string[] {
  const rest = ids.filter((x) => x !== id)
  const to = Math.max(0, Math.min(index, rest.length))
  return [...rest.slice(0, to), id, ...rest.slice(to)]
}

/** A conversation's placement, or none. */
export const placementOf = (layout: DmLayout, channelId: string): DmPlacement | null =>
  layout.placements.find((p) => p.channel_id === channelId) ?? null

/** Names no category may have (ignoring case, and "..." for "…"): the Move to category flyout's own entries (#419).
 *  The server's `dm_layout_limits::RESERVED_NAMES` (generated, #415), which refuses them too. */
export const RESERVED_CATEGORY_NAMES: readonly string[] = dm_layout_limits.RESERVED_NAMES

/** Whether `name` is one of [RESERVED_CATEGORY_NAMES]. */
export function categoryNameReserved(name: string): boolean {
  const n = name.trim().replaceAll('...', '…').toLowerCase()
  return RESERVED_CATEGORY_NAMES.some((r) => r.toLowerCase() === n)
}

/** Name check for a category: 1-32 characters after trimming, and not a menu entry's name. */
export function categoryNameOk(name: string): boolean {
  const n = [...name.trim()].length
  return n > 0 && n <= DM_CATEGORY_CHARS && !categoryNameReserved(name)
}

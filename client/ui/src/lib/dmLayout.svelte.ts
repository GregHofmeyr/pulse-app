// Your conversation list's pins and categories (#305), the client side: each change asks the server, which answers
// with your whole layout (and tells your other devices with DmLayoutChanged); the answer replaces ours. Folding a
// category shows at once and is put back if the server refuses.
import type { DmLayout } from './protocol/DmLayout'
import { movePinned, placementOf } from './dmLayout'
import { app } from './store.svelte'
import { dmLayoutCmd } from './tauri'

const put = (layout: DmLayout): DmLayout => {
  app.state = { ...app.state, dmLayout: layout }
  return layout
}

const current = (channelId: string) => {
  const p = placementOf(app.state.dmLayout, channelId)
  return { pinned: p?.pinned ?? false, category_id: p?.category_id ?? null }
}

/** Pin a conversation to the top of your list, or unpin it (its category, if any, stays). */
export const pinConversation = async (channelId: string, pinned: boolean): Promise<DmLayout> =>
  put(await dmLayoutCmd.place(channelId, { ...current(channelId), pinned }))

/** Move a conversation into one of your categories, or out of any (`null`). Pinned stays as it was. */
export const moveConversation = async (channelId: string, categoryId: string | null): Promise<DmLayout> =>
  put(await dmLayoutCmd.place(channelId, { ...current(channelId), category_id: categoryId }))

/** Put a conversation where a drag dropped it (#419): pinned or not, and in which category, in one change. */
export const placeConversation = async (channelId: string, placement: { pinned: boolean; category_id: string | null }): Promise<DmLayout> =>
  put(await dmLayoutCmd.place(channelId, placement))

/** Put a conversation at `index` among your pinned ones (#185: a drag, Alt+Up / Alt+Down or Move up / Move down),
 *  pinning it first if it isn't (its category stays). `shown` is your pinned ones as your list shows them. Shown at
 *  once, saved to your account (your other devices follow), and put back if the save is refused. */
export async function pinAt(channelId: string, index: number, shown: string[]): Promise<void> {
  const was = app.state.dmLayout
  const order = movePinned(shown, channelId, index)
  const { pinned, category_id } = current(channelId)
  if (pinned && order.length === shown.length && order.every((x, i) => x === shown[i])) return
  const next = put({
    ...was,
    placements: [...was.placements.filter((p) => p.channel_id !== channelId), { channel_id: channelId, pinned: true, category_id }],
    pinned_order: order,
  })
  try {
    put(await dmLayoutCmd.place(channelId, { pinned: true, category_id, pin_order: order }))
  } catch (e) {
    // only if nothing newer (another move, or the echo from another device) has landed since
    if (app.state.dmLayout === next) put(was)
    throw e
  }
}

/** One place up (-1) or down (1) among your pinned conversations (#185). */
export function stepPinned(channelId: string, by: -1 | 1, shown: string[]): Promise<void> {
  const at = shown.indexOf(channelId)
  const to = at + by
  return at < 0 || to < 0 || to >= shown.length ? Promise.resolve() : pinAt(channelId, to, shown)
}

/** A new category, last; resolves with its id. */
export async function createCategory(name: string): Promise<string> {
  const before = new Set(app.state.dmLayout.categories.map((c) => c.id))
  const layout = put(await dmLayoutCmd.create(name.trim()))
  const made = layout.categories.filter((c) => !before.has(c.id))
  return (made.at(-1) ?? layout.categories.at(-1))!.id
}

/** A new category with a conversation moved straight into it. */
export async function moveToNewCategory(channelId: string, name: string): Promise<void> {
  const id = await createCategory(name)
  await moveConversation(channelId, id)
}

export const renameCategory = async (id: string, name: string): Promise<DmLayout> => put(await dmLayoutCmd.update(id, { name: name.trim() }))

/** Put a category at `to` among yours (#764: a drag of its heading): at once, saved to your account (your other devices
 *  follow), put back when refused unless something newer landed since. */
export async function placeCategory(id: string, to: number): Promise<void> {
  const was = app.state.dmLayout
  const from = was.categories.findIndex((c) => c.id === id)
  if (from < 0 || to < 0 || to >= was.categories.length || to === from) return
  const categories = [...was.categories]
  categories.splice(to, 0, ...categories.splice(from, 1))
  const next = put({ ...was, categories })
  try {
    put(await dmLayoutCmd.update(id, { position: to }))
  } catch (e) {
    if (app.state.dmLayout === next) put(was)
    throw e
  }
}

/** Move a category up (-1) or down (+1) among yours (#419). */
export function moveCategory(id: string, by: -1 | 1): Promise<void> {
  const from = app.state.dmLayout.categories.findIndex((c) => c.id === id)
  return from < 0 ? Promise.resolve() : placeCategory(id, from + by)
}

/** Delete a category: its conversations go back to the main list (pinned ones stay pinned). */
export const deleteCategory = async (id: string): Promise<DmLayout> => put(await dmLayoutCmd.remove(id))

/** Fold a category open or shut: at once, put back when refused. */
export async function setCategoryCollapsed(id: string, collapsed: boolean): Promise<void> {
  const was = app.state.dmLayout
  put({ ...was, categories: was.categories.map((c) => (c.id === id ? { ...c, collapsed } : c)) })
  try {
    put(await dmLayoutCmd.update(id, { collapsed }))
  } catch (e) {
    put(was)
    throw e
  }
}

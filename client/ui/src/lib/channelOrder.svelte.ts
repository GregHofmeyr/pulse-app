// Your own order of a server's channel list (#304), the client side. While you have one for a server, its list is
// drawn in your order (lib/layout.ts `applyOrder` over the server's layout) and your drags and moves change only
// yours: they never save the server's layout, so they can't be refused over (or get in the way of) anyone else's
// layout save. A move shows at once and is put back if the server refuses; the server's answer (and the
// ChannelOrderChanged it sends your other devices) replaces ours.
// The same order carries the channels you've hidden (#426): an order may hide some and name nothing else, and then
// the list keeps the server's order (and your moves still save the server's layout).
import { toPersonalRequest, type Order } from './layout'
import type { ChannelOrder } from './protocol/ChannelOrder'
import type { ChannelOrderRequest } from './protocol/ChannelOrderRequest'
import { app } from './store.svelte'
import { api } from './tauri'

const put = (serverId: string, order: ChannelOrder | null) => {
  const { [serverId]: _was, ...rest } = app.state.channelOrders
  app.state = { ...app.state, channelOrders: order ? { ...rest, [serverId]: order } : rest }
}

/** Save `req` (null: delete yours) for `serverId`: at once, put back when refused. */
async function send(serverId: string, req: ChannelOrderRequest | null): Promise<void> {
  const was = app.state.channelOrders[serverId] ?? null
  put(serverId, req && { server_id: serverId, ...req })
  try {
    const kept = await api.setChannelOrder(serverId, req)
    if (req) put(serverId, kept)
  } catch (e) {
    put(serverId, was)
    throw e
  }
}

/** The channels you've hidden in `serverId`'s list (#426). */
export const hiddenChannels = (serverId: string): string[] => app.state.channelOrders[serverId]?.hidden ?? []

/** Whether `o` arranges the list (names a channel or a category), rather than only hiding some (#426). */
export const arranges = (o: ChannelOrder | null | undefined): boolean => !!o && (o.uncategorised.length > 0 || o.categories.length > 0)

/** Save `order` as your own order of `serverId`'s list (starting one, or changing it), keeping what you've hidden:
 *  at once, put back when refused. */
export const savePersonalOrder = (serverId: string, order: Order): Promise<void> =>
  send(serverId, toPersonalRequest(order, hiddenChannels(serverId)))

/** Back to the server's order for `serverId` (what you've hidden stays hidden): at once, put back when refused. */
export function resetPersonalOrder(serverId: string): Promise<void> {
  const hidden = hiddenChannels(serverId)
  return send(serverId, hidden.length ? { uncategorised: [], categories: [], hidden } : null)
}

/** Hide `channelId` from `serverId`'s list (#426), or bring it back: synced through your order to every device, at
 *  once, put back when refused. Your order (if any) is kept, so a channel that comes back is where it was. */
export function setChannelHidden(serverId: string, channelId: string, hide: boolean): Promise<void> {
  const own = app.state.channelOrders[serverId]
  const hidden = [...hiddenChannels(serverId).filter((id) => id !== channelId), ...(hide ? [channelId] : [])]
  const req = { uncategorised: own?.uncategorised ?? [], categories: own?.categories ?? [], hidden }
  return send(serverId, arranges({ server_id: serverId, ...req }) || hidden.length ? req : null)
}

/** Whether you have your own order for `serverId` (not only hidden channels). */
export const hasPersonalOrder = (serverId: string): boolean => arranges(app.state.channelOrders[serverId])

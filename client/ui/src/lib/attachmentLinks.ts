// Links to a message's files (#57): one request signs all of a message's files, and each link is reused until shortly
// before it expires (linkCache), so an image re-rendered or a video replayed can come from the HTTP cache.
import type { AttachmentUrl } from './protocol/AttachmentUrl'
import { linkCache } from './linkCache'

/** The file is gone or (a temporary send) expired: it has no link. */
export class NoLink extends Error {}

const cache = linkCache()
const asking = new Map<string, Promise<AttachmentUrl[]>>()

const key = (messageId: string, attachmentId: string, display = false) => `${messageId}/${attachmentId}${display ? '#display' : ''}`

/** What a file is shown from (B1): an image's display copy (at most 864 px) when it has one, else the file itself. */
const shownUrl = (u: AttachmentUrl) => u.display_url ?? u.url

/** The link to file `attachmentId` of message `messageId`. `fetch` signs every file of the message; the others' links
 *  are kept for when they're asked for. Everything asked for one message at once shares one request. */
export function attachmentLink(
  messageId: string,
  attachmentId: string,
  fetch: (messageId: string) => Promise<AttachmentUrl[]>,
  opts: { fresh?: boolean } = {},
): Promise<string> {
  return link(messageId, attachmentId, fetch, false, opts)
}

/** The link to show image `attachmentId` from in the message (B1): its display copy, sized for the message's 432 px
 *  box, or the original where there is none (older messages, animations, small images). The viewer and saving use
 *  `attachmentLink`. Both come from the same request. */
export function displayLink(
  messageId: string,
  attachmentId: string,
  fetch: (messageId: string) => Promise<AttachmentUrl[]>,
  opts: { fresh?: boolean } = {},
): Promise<string> {
  return link(messageId, attachmentId, fetch, true, opts)
}

function link(
  messageId: string,
  attachmentId: string,
  fetch: (messageId: string) => Promise<AttachmentUrl[]>,
  display: boolean,
  opts: { fresh?: boolean },
): Promise<string> {
  return cache.get(
    key(messageId, attachmentId, display),
    async () => {
      const since = cache.era()
      let all = asking.get(messageId)
      if (!all) {
        all = fetch(messageId)
        asking.set(messageId, all)
        void all.finally(() => asking.get(messageId) === all && asking.delete(messageId)).catch(() => {})
      }
      const askedAt = Date.now()
      const urls = await all
      for (const u of urls) {
        if (!u.url || !u.expires_at) continue
        // both of every file are kept: one request serves the message's images and, later, the viewer
        for (const d of [false, true]) {
          if (u.id === attachmentId && d === display) continue
          cache.put(key(messageId, u.id, d), { url: d ? shownUrl(u)! : u.url, expires_at: u.expires_at }, askedAt, since)
        }
      }
      const mine = urls.find((u) => u.id === attachmentId)
      const url = mine && (display ? shownUrl(mine) : mine.url)
      if (!mine?.url || !url) throw new NoLink()
      return { url, expires_at: mine.expires_at ?? '' }
    },
    opts,
  )
}

/** Sign-out or account switch. */
export function forgetAttachmentLinks(): void {
  cache.forget()
  asking.clear()
}

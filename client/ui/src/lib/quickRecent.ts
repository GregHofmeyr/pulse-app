// `recent:` in the quick switcher (#835): the newest messages meant for you (your inbox's mentions and replies, read or
// not) and the newest messages others sent anywhere you are, newest first. For when a server was marked read too
// eagerly and you can't remember which channel had something new. The words after `recent:` narrow both lists by the
// message's text, its author, or where it is. The inbox comes from the server (one page); the rest is what this
// client already holds (every chat's loaded messages and each DM's newest), so it needs no route of its own.
import { conversationName } from './conversations'
import { isBlocked } from './blocks'
import { shownText } from './poll'
import { displayName } from './selectors'
import type { AppState } from './state'
import type { HighlightRange } from './protocol/HighlightRange'
import type { InboxItem } from './protocol/InboxItem'
import type { Message } from './protocol/Message'
import type { SearchHit } from './protocol/SearchHit'

const PREFIX = 'recent:'

/** Whether `raw` asks for recent messages only (`recent:` first, any case). Places, actions, builds and message
 *  search are then left out. */
export const isRecentOnly = (raw: string): boolean => raw.trimStart().toLowerCase().startsWith(PREFIX)

/** The words after `recent:`, lower-cased (none: every recent message). */
export function recentWords(raw: string): string[] {
  return raw.trimStart().slice(PREFIX.length).toLowerCase().split(/\s+/).filter(Boolean)
}

/** At most this many inbox items, and this many other recent messages, are listed. */
export const RECENT_INBOX_SHOWN = 8
export const RECENT_MESSAGES_SHOWN = 20

/** Where a message is, as words to match: its server and channel, or its DM or group. */
function whereWords(s: AppState, m: Message): string {
  const ch = s.channels[m.channel_id]
  if (!ch) return ''
  if (ch.server_id) return `${s.servers.find((x) => x.id === ch.server_id)?.name ?? ''} ${ch.name ?? ''}`
  return conversationName(s, ch.id)
}

/** Each word's first place in `text` (any case), merged and in order: what the row marks. */
export function highlightsOf(text: string, words: readonly string[]): HighlightRange[] {
  const lower = text.toLowerCase()
  const ranges: HighlightRange[] = []
  for (const w of words) {
    const at = lower.indexOf(w)
    if (at >= 0) ranges.push({ start: at, end: at + w.length })
  }
  ranges.sort((a, b) => a.start - b.start)
  const out: HighlightRange[] = []
  for (const r of ranges) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}

/** `m` as a switcher message row's hit (the same shape message search answers with), the typed words marked. */
export function recentHit(m: Message, words: readonly string[]): SearchHit {
  const text = shownText(m)
  return { message: m, text, highlights: highlightsOf(text, words), root: null }
}

/** Whether every typed word is in `m`'s text, its author's name, or where it is. */
function matches(s: AppState, m: Message, words: readonly string[]): boolean {
  if (!words.length) return true
  const server = s.channels[m.channel_id]?.server_id ?? null
  const hay = `${shownText(m)} ${m.author_id ? displayName(s, server, m.author_id) : ''} ${whereWords(s, m)}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** Whether `m` belongs in the recent list: someone else's normal message, not deleted, from no one you blocked, in a
 *  chat you still have (a closed DM or group is out of your list, so out of this one too). */
function listable(s: AppState, m: Message): boolean {
  const ch = s.channels[m.channel_id]
  return !!ch && !s.hidden[ch.id] && m.kind === 'normal' && !m.deleted && !!m.author_id && m.author_id !== s.me?.id && !isBlocked(s, m.author_id)
}

/** The inbox items to list for `words`, newest first (the server's order), at most RECENT_INBOX_SHOWN. */
export function recentInbox(s: AppState, items: readonly InboxItem[], words: readonly string[]): InboxItem[] {
  return items.filter((i) => !i.message.deleted && !!s.channels[i.message.channel_id] && !isBlocked(s, i.message.author_id) && matches(s, i.message, words)).slice(0, RECENT_INBOX_SHOWN)
}

/** The newest messages others sent anywhere this client holds them (every chat's loaded messages, each DM's newest),
 *  newest first (ids are ULIDs: they sort by time), less `skip` (already listed from the inbox), at most
 *  RECENT_MESSAGES_SHOWN. */
export function recentMessages(s: AppState, words: readonly string[], skip: ReadonlySet<string> = new Set()): Message[] {
  const byId = new Map<string, Message>()
  for (const list of Object.values(s.messages)) for (const m of list) byId.set(m.id, m)
  for (const m of Object.values(s.latest)) if (!byId.has(m.id)) byId.set(m.id, m)
  const out: Message[] = []
  for (const m of [...byId.values()].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))) {
    if (skip.has(m.id) || !listable(s, m) || !matches(s, m, words)) continue
    out.push(m)
    if (out.length >= RECENT_MESSAGES_SHOWN) break
  }
  return out
}

// A build's link (#621): `pulse://build/<channel>/<message>`. It only opens in Pulse: from another app the core passes
// it on (src-tauri invite_links.rs); pasted in a chat, MessageItem shows the build's card. Who can open one is who can
// see the build: anyone in its server (the server answers no one else).

export type BuildRef = { channelId: string; messageId: string }

const ID = '[A-Za-z0-9]{1,32}'
const ONE = new RegExp(`^(${ID})/(${ID})$`)
const IN_TEXT = new RegExp(`pulse://build/(${ID})/(${ID})(?![A-Za-z0-9/])`, 'g')

/** The link to `messageId`, a build in `channelId`. */
export const buildLink = (channelId: string, messageId: string): string => `pulse://build/${channelId}/${messageId}`

/** What the core hands over (`<channel>/<message>`) as a build, or null. */
export function parseBuildRef(s: string | null | undefined): BuildRef | null {
  const m = s ? ONE.exec(s) : null
  return m ? { channelId: m[1], messageId: m[2] } : null
}

/** The build links in a message's text, each once, in order: at most `max` (cards under one message). */
export function buildLinksIn(text: string | null | undefined, max = 3): BuildRef[] {
  if (!text?.includes('pulse://build/')) return []
  const seen = new Set<string>()
  const out: BuildRef[] = []
  for (const m of text.matchAll(IN_TEXT)) {
    const k = `${m[1]}/${m[2]}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ channelId: m[1], messageId: m[2] })
    if (out.length >= max) break
  }
  return out
}

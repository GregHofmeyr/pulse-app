// The profile editor's working copy (spec §4.1): everything is staged here until Save sends it whole.
import { shownStats } from './cardStats'
import { lightenForName } from './nameStyle'
import { ringColorOf, ringStyleOf, type RingColor, type RingStyle } from './speakingRing'
import type { CardProfile } from './protocol/CardProfile'
import type { Profile } from './protocol/Profile'
import type { ProfileStats } from './protocol/ProfileStats'
import type { UpdateProfileRequest } from './protocol/UpdateProfileRequest'
import type { User } from './protocol/User'

export type Draft = {
  avatarHash: string | null
  avatarStill: string | null
  bannerHash: string | null
  bannerStill: string | null
  themeTop: string
  themeBottom: string
  font: string | null
  /** As picked: the server lightens them on Save, the preview the same way. */
  colors: string[]
  /** The name effect (#468), or none. */
  effect: string | null
  pronouns: string
  bio: string
  /** How your name looks everywhere (#47), as typed: trimmed on Save. */
  displayName: string
  /** Your card glows in its colours (#156). */
  glow: boolean
  /** What follows "<your name> is" while you type (#652), as typed: trimmed on Save, blank for "is typing". */
  typingText: string
  /** The speaking ring others see (#651): Classic and green by default. */
  ringStyle: RingStyle
  ringColor: RingColor
  /** The stats your card shows (#727), keys in order; null when none is saved (every stat shows). */
  cardStats: string[] | null
}

export function draftFrom(p: Profile): Draft {
  return {
    avatarHash: p.user.avatar_hash,
    avatarStill: p.user.avatar_still,
    bannerHash: p.card.banner_hash,
    bannerStill: p.card.banner_still,
    themeTop: p.card.theme_top,
    themeBottom: p.card.theme_bottom,
    font: p.user.style.font,
    colors: [...p.user.style.colors],
    effect: p.user.style.effect ?? null,
    pronouns: p.card.pronouns ?? '',
    bio: p.card.bio ?? '',
    // an older server sends none: start from the username, as the migration does
    displayName: p.user.display_name || p.user.username,
    // an older server sends none: on, as every card was
    glow: p.card.glow !== false,
    // none (or an older server): the plain "is typing"
    typingText: p.user.typing_text ?? '',
    // none, unknown (a newer server's key) or an older server: Classic green
    ringStyle: ringStyleOf(p.user),
    ringColor: ringColorOf(p.user),
    // an older server, or no choice saved: null
    cardStats: p.stats?.shown ? [...new Set(p.stats.shown)] : null,
  }
}

/** Whether two card-stat lists show the same stats in the same order (null is the default list). */
const sameStats = (a: string[] | null, b: string[] | null) => shownStats(a).join() === shownStats(b).join()

export function isDirty(d: Draft, saved: Draft): boolean {
  const keys = Object.keys(saved) as (keyof Draft)[]
  return keys.some((k) => (k === 'colors' ? d.colors.join() !== saved.colors.join() : k === 'cardStats' ? !sameStats(d.cardStats, saved.cardStats) : d[k] !== saved[k]))
}

const orNull = (s: string) => (s.trim() === '' ? null : s)

/** `saved` is what the server has: the card stats are sent only when they differ from it (absent keeps the setting).
 *  Without it, only a chosen list is sent. */
export function toRequest(d: Draft, saved?: Draft): UpdateProfileRequest {
  const stats = d.cardStats && (saved ? !sameStats(d.cardStats, saved.cardStats) : true) ? { card_stats: [...d.cardStats] } : {}
  return {
    avatar_hash: d.avatarHash,
    banner_hash: d.bannerHash,
    theme_top: d.themeTop,
    theme_bottom: d.themeBottom,
    style: { font: d.font, colors: [...d.colors], effect: d.effect },
    pronouns: orNull(d.pronouns),
    bio: orNull(d.bio),
    display_name: d.displayName.trim(),
    glow: d.glow,
    // always sent: blank clears it (absent would keep it)
    typing_text: d.typingText.trim(),
    // always sent: "classic"/"green" store the default (absent would keep it)
    ring_style: d.ringStyle,
    ring_color: d.ringColor,
    ...stats,
  }
}

/** You as the draft would make you, name colours lightened as Save will store them. The ring fields are left out
 * when they're the default, as the server sends them. */
export function previewUser(me: User, d: Draft): User {
  const typing = d.typingText.trim()
  const { typing_text: _saved, ring_style: _style, ring_color: _color, ...rest } = me
  return {
    ...rest,
    display_name: d.displayName.trim() || me.username,
    avatar_hash: d.avatarHash,
    avatar_still: d.avatarStill,
    style: { font: d.font, colors: d.colors.map(lightenForName), effect: d.effect },
    ...(typing ? { typing_text: typing } : {}),
    ...(d.ringStyle !== 'classic' ? { ring_style: d.ringStyle } : {}),
    ...(d.ringColor !== 'green' ? { ring_color: d.ringColor } : {}),
  }
}

/** The card as the draft would make it. A custom theme pair is kept as picked (spec §4.3). */
export function previewCard(d: Draft): CardProfile {
  return {
    banner_hash: d.bannerHash,
    banner_still: d.bannerStill,
    theme_top: d.themeTop.toLowerCase(),
    theme_bottom: d.themeBottom.toLowerCase(),
    pronouns: orNull(d.pronouns)?.trim() ?? null,
    bio: orNull(d.bio),
    glow: d.glow,
  }
}

/** The stats as the draft would show them: `shown` is the draft's list (nothing changes while it is the default). */
export function previewStats(stats: ProfileStats | null, d: Draft): ProfileStats | null {
  if (!stats || !d.cardStats) return stats
  return { ...stats, shown: [...d.cardStats] }
}

/** Most characters in a name (display name or nickname; the server's limit). */
export const NAME_MAX = 32

/** Why a display name can't be saved, or null if it can (the server's rules, #47). */
export function nameProblem(name: string): string | null {
  const n = name.trim()
  if (!n || charCount(n) > NAME_MAX) return 'Names can be 1 to 32 characters.'
  // control characters, Unicode line/paragraph separators, direction embeddings/overrides/isolates
  if (/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(n)) return "Names can't contain line breaks or control characters."
  // something must draw: not only zero-width characters, joiners, marks, the BOM, Hangul fillers, the soft hyphen,
  // the braille blank or the Mongolian variation selectors (names.rs `invisible`)
  if (/^[\s\u00ad\u034f\u115f\u1160\u180b-\u180f\u200b-\u200f\u2060-\u2064\u2800\u3164\ufeff\uffa0]*$/u.test(n)) return 'Names need at least one character you can see.'
  return null
}

/** Combining marks stacked on one character that make a name Zalgo (#209, #210). */
export const ZALGO_MARKS = 3

/** Whether a name is Zalgo: some character carries ZALGO_MARKS or more combining marks (variation selectors,
 *  an emoji's text or picture form, aren't counted). The server's `is_zalgo` (server/src/profiles/names.rs) is the
 *  same rule: here it's the "Zalgo? Really?" hint while typing; there, on save, it earns the hidden badge. */
export function isZalgo(name: string): boolean {
  let run = 0
  for (const c of name) {
    if (/[\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u.test(c)) continue
    run = /\p{M}/u.test(c) ? run + 1 : 0
    if (run >= ZALGO_MARKS) return true
  }
  return false
}

/** Most characters in pronouns and a bio, and most line breaks in a bio (the server's limits). */
export const PRONOUNS_MAX = 40
export const BIO_MAX = 190
export const BIO_LINE_BREAKS_MAX = 4

/** A bio as the server stores it: line endings as `\n`, blank leading lines dropped (the first text
 * line keeps its leading space), the end trimmed. Its characters and line breaks are what count. */
export function normalBio(s: string): string {
  const t = s.replace(/\r\n?/g, '\n')
  const first = t.search(/\S/)
  if (first < 0) return ''
  return t.slice(t.lastIndexOf('\n', first) + 1).trimEnd()
}

/** Characters as the server counts them (Unicode code points, not UTF-16 units). */
export const charCount = (s: string) => [...s].length

/** The fields of `now` that differ from `before` (edits made since `before` was taken). */
export function editsSince(before: Draft, now: Draft): Partial<Draft> {
  const out: Partial<Draft> = {}
  for (const k of Object.keys(before) as (keyof Draft)[]) {
    if (k === 'colors') {
      if (now.colors.join() !== before.colors.join()) out.colors = [...now.colors]
    } else if (k === 'cardStats') {
      if (!sameStats(now.cardStats, before.cardStats)) out.cardStats = now.cardStats && [...now.cardStats]
    } else if (now[k] !== before[k]) (out as Record<string, unknown>)[k] = now[k]
  }
  return out
}

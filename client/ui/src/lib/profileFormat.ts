import { formatRate, hoursText } from './achievements'
import { CARD_STATS, CARD_STAT_LABELS } from './cardStats'
import type { ProfileStats } from './protocol/ProfileStats'

/** Voice time: "N min" under an hour (never "60 min"), one decimal under 10 h ("2.5 h"), then whole
 * hours (plan reconciliation 16). */
export function formatVoice(seconds: number): string {
  if (seconds < 3600) return `${Math.min(59, Math.round(seconds / 60))} min`
  const h = seconds / 3600
  return h < 9.95 ? `${h.toFixed(1)} h` : `${Math.round(h)} h`
}

/** "Oct 3, 2026". */
export function formatMemberSince(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** One line of a stats panel: a label, its value and, under the value, an optional smaller second line. */
export type StatLine = { key: string; label: string; value: string; sub?: string }

/** The card's stats lines (#727), in order: the owner's `shown` keys when the server sends them, else every one. A
 *  Steam line shows only with data. Steam completion is the rate, with the perfect games as its second line (one value
 *  per line, so nothing wraps mid-phrase); the card and the full profile's Stats board both draw these. */
export function cardStatLines(stats: ProfileStats | null): StatLine[] {
  if (!stats) return []
  const out: StatLine[] = []
  for (const key of stats.shown ?? CARD_STATS) {
    if (key === 'member_since') out.push({ key, label: CARD_STAT_LABELS.member_since, value: formatMemberSince(stats.member_since) })
    else if (key === 'voice') out.push({ key, label: CARD_STAT_LABELS.voice, value: formatVoice(stats.voice_seconds) })
    else if (key === 'steam_completion' && stats.steam_completion != null) {
      const p = stats.steam_perfect_games ?? 0
      out.push({ key, label: CARD_STAT_LABELS.steam_completion, value: formatRate(stats.steam_completion), ...(p > 0 ? { sub: `${p} perfect game${p === 1 ? '' : 's'}` } : {}) })
    } else if (key === 'steam_recent' && stats.steam_recent_minutes) out.push({ key, label: CARD_STAT_LABELS.steam_recent, value: hoursText(stats.steam_recent_minutes) })
  }
  return out
}

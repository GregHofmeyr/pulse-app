// Which volume mixer sections are collapsed (#164), on this device. Until the first toggle here, everything but Calls
// starts closed (#755): Calls is the one people reach for mid-call. Once someone has folded or opened a section, the
// whole saved list is their choice and the default no longer applies.
import { MIXER_SECTIONS } from './mixer'

const KEY = 'pulse.mixerCollapsed'

const DEFAULT_SHUT: readonly string[] = MIXER_SECTIONS.filter((s) => s.id !== 'calls').map((s) => s.id)

function saved(): string[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) return [...DEFAULT_SHUT]
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [...DEFAULT_SHUT]
  } catch {
    return [...DEFAULT_SHUT]
  }
}

export const mixerCollapsed = $state({ ids: saved() })

export function toggleMixerSection(id: string): void {
  mixerCollapsed.ids = mixerCollapsed.ids.includes(id) ? mixerCollapsed.ids.filter((x) => x !== id) : [...mixerCollapsed.ids, id]
  try {
    localStorage.setItem(KEY, JSON.stringify(mixerCollapsed.ids))
  } catch {
    /* ignore */
  }
}

/** Read back from storage (tests: as after a restart). */
export function reloadMixerCollapsed(): void {
  mixerCollapsed.ids = saved()
}

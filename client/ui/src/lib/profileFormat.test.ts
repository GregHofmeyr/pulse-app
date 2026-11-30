import { describe, expect, it } from 'vitest'
import { cardStatLines, formatMemberSince, formatVoice } from './profileFormat'

describe('profileFormat', () => {
  it('formats voice time', () => {
    expect(formatVoice(0)).toBe('0 min')
    expect(formatVoice(1800)).toBe('30 min')
    expect(formatVoice(3570)).toBe('59 min')
    expect(formatVoice(3599)).toBe('59 min')
    expect(formatVoice(3600)).toBe('1.0 h')
    expect(formatVoice(9000)).toBe('2.5 h')
    expect(formatVoice(514800)).toBe('143 h')
  })
  it('formats member since', () => {
    expect(formatMemberSince('2026-10-03T12:00:00Z')).toBe('Oct 3, 2026')
  })
  it('card stat lines: one value per line, Steam completion with the perfect games under it (#727)', () => {
    const stats = { voice_seconds: 9000, member_since: '2026-10-03T00:00:00Z', top_reaction: null, times_renamed: 0, steam_completion: 39.24, steam_perfect_games: 4, steam_recent_minutes: 1290 }
    expect(cardStatLines(stats)).toEqual([
      { key: 'member_since', label: 'Member since', value: 'Oct 3, 2026' },
      { key: 'voice', label: 'Voice', value: '2.5 h' },
      { key: 'steam_completion', label: 'Steam completion', value: '39.2 %', sub: '4 perfect games' },
      { key: 'steam_recent', label: 'Steam, 2 weeks', value: '21.5 h' },
    ])
    expect(cardStatLines({ ...stats, steam_perfect_games: 1 })[2].sub).toBe('1 perfect game')
    expect(cardStatLines({ ...stats, steam_perfect_games: 0 })[2]).not.toHaveProperty('sub')
    // the owner's order; Steam only with data
    expect(cardStatLines({ ...stats, steam_recent_minutes: undefined, shown: ['steam_recent', 'voice'] }).map((l) => l.key)).toEqual(['voice'])
    expect(cardStatLines(null)).toEqual([])
  })
})

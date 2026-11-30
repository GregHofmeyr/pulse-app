import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CARD_STATS, statOrder } from './cardStats'

describe('card stats (#727)', () => {
  it('the keys and their order are the server\'s CARD_STATS', () => {
    const src = readFileSync(new URL('../../../../server/src/profiles/mod.rs', import.meta.url), 'utf8')
    const m = src.match(/pub const CARD_STATS: \[&str; \d+\] = \[([^\]]*)\]/)
    expect(m, 'CARD_STATS not found in server/src/profiles/mod.rs').not.toBeNull()
    expect([...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1])).toEqual([...CARD_STATS])
  })

  it('stat_order_keeps_off_rows_in_their_slots_while_it_agrees_with_the_shown_ones', () => {
    // no order yet: the shown ones, then the rest in the server's order
    expect(statOrder(null, ['voice'])).toEqual(['voice', 'member_since', 'steam_completion', 'steam_recent'])
    // an order on screen that still agrees: kept, off rows where they are
    expect(statOrder(['member_since', 'voice', 'steam_completion', 'steam_recent'], ['member_since', 'steam_recent'])).toEqual(['member_since', 'voice', 'steam_completion', 'steam_recent'])
    // the shown ones changed order elsewhere (a Save's answer, a draft set directly): rebuilt
    expect(statOrder(['member_since', 'voice', 'steam_completion', 'steam_recent'], ['steam_recent', 'member_since'])).toEqual(['steam_recent', 'member_since', 'voice', 'steam_completion'])
    // an order missing a stat or holding a stranger: rebuilt
    expect(statOrder(['voice', 'member_since'], ['voice'])).toEqual(['voice', 'member_since', 'steam_completion', 'steam_recent'])
    // the right length but a stat twice (and so one missing): rebuilt
    expect(statOrder(['voice', 'voice', 'member_since', 'steam_recent'], ['member_since'])).toEqual(['member_since', 'voice', 'steam_completion', 'steam_recent'])
  })
})

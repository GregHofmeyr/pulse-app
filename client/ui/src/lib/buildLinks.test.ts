import { describe, expect, it } from 'vitest'
import { buildLink, buildLinksIn, parseBuildRef } from './buildLinks'

describe('build links (#621)', () => {
  it('a link is pulse://build/<channel>/<message>', () => {
    expect(buildLink('B1', '01JABC')).toBe('pulse://build/B1/01JABC')
  })
  it('the core passes "channel/message"', () => {
    expect(parseBuildRef('B1/M1')).toEqual({ channelId: 'B1', messageId: 'M1' })
    expect(parseBuildRef('B1')).toBeNull()
    expect(parseBuildRef(null)).toBeNull()
  })
  it('finds links in a message, once each, at most three', () => {
    const t = 'see pulse://build/B1/M1 and pulse://build/B1/M1, pulse://build/B2/M2 pulse://build/B3/M3 pulse://build/B4/M4'
    expect(buildLinksIn(t)).toEqual([
      { channelId: 'B1', messageId: 'M1' },
      { channelId: 'B2', messageId: 'M2' },
      { channelId: 'B3', messageId: 'M3' },
    ])
  })
  it('a link with more after it, or something else, is not one', () => {
    expect(buildLinksIn('pulse://build/B1/M1/extra pulse://build/B1 https://x/build/B1/M1')).toEqual([])
  })
})

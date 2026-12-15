// Ctrl+K's builds (#619): `builds:` limits the switcher to builds, and a game named by the start of its name or its
// initials filters them.
import { describe, expect, it } from 'vitest'
import { buildsQuery, parseBuildsQuery, sortBuildHits } from './quickBuilds'
import type { Game } from './protocol/Game'
import type { Message } from './protocol/Message'

const game = (id: string, name: string, server = 'S1'): Game => ({ id, server_id: server, name, created_by: null, created_at: '2026-10-01T00:00:00Z' })
const games = [
  game('G1', 'The First Descendant'),
  game('G2', 'The First Descendant', 'S2'), // the same game in another server: one key
  game('G3', 'Warframe'),
  game('G4', 'The Division'),
  game('G5', 'Deadlock'),
  game('G6', 'Destiny'),
  game('G7', 'Destiny 2'),
]

describe('parseBuildsQuery', () => {
  it('a plain query searches builds as text', () => {
    expect(parseBuildsQuery('raven', games)).toEqual({ only: false, gameKey: null, text: 'raven' })
  })

  it('`>` (actions) never searches builds', () => {
    expect(parseBuildsQuery('> mute', games)).toBeNull()
  })

  it('`builds:` alone limits to builds, nothing to search yet', () => {
    expect(parseBuildsQuery('builds:', games)).toEqual({ only: true, gameKey: null, text: '' })
    expect(parseBuildsQuery('  Builds:  ', games)).toEqual({ only: true, gameKey: null, text: '' })
  })

  it('a game by its initials, the rest as text', () => {
    expect(parseBuildsQuery('builds: tfd', games)).toEqual({ only: true, gameKey: 'the first descendant', text: '' })
    expect(parseBuildsQuery('builds: tfd raven', games)).toEqual({ only: true, gameKey: 'the first descendant', text: 'raven' })
  })

  it('a game by the start of its name, the longest that picks one', () => {
    expect(parseBuildsQuery('builds: the first raven', games)).toEqual({ only: true, gameKey: 'the first descendant', text: 'raven' })
    expect(parseBuildsQuery('builds:war', games)).toEqual({ only: true, gameKey: 'warframe', text: '' })
  })

  // #636 review
  it('a full name wins over the longer names it starts', () => {
    expect(parseBuildsQuery('builds: destiny hunter', games)).toEqual({ only: true, gameKey: 'destiny', text: 'hunter' })
    expect(parseBuildsQuery('builds: destiny 2 hunter', games)).toEqual({ only: true, gameKey: 'destiny 2', text: 'hunter' })
  })

  it('initials match whole, never a start of them', () => {
    expect(parseBuildsQuery('builds: tf raven', games)).toEqual({ only: true, gameKey: null, text: 'tf raven' })
  })

  it('an ambiguous prefix is searched as text', () => {
    expect(parseBuildsQuery('builds: the raven', games)).toEqual({ only: true, gameKey: null, text: 'the raven' })
  })

  // #624
  it('a `#tag` filters by its key, with or without a game and text', () => {
    expect(parseBuildsQuery('builds: #Boss', games)).toEqual({ only: true, gameKey: null, text: '', tagKey: 'boss' })
    expect(parseBuildsQuery('builds: tfd #boss raven', games)).toEqual({ only: true, gameKey: 'the first descendant', text: 'raven', tagKey: 'boss' })
    expect(parseBuildsQuery('builds: # raven', games)).toEqual({ only: true, gameKey: null, text: 'raven' })
    // a plain query never reads tags
    expect(parseBuildsQuery('#boss', games)).toEqual({ only: false, gameKey: null, text: '#boss' })
  })

  it('no game matching: all text', () => {
    expect(parseBuildsQuery('builds: raven bunny', games)).toEqual({ only: true, gameKey: null, text: 'raven bunny' })
  })
})

describe('buildsQuery', () => {
  it('what to ask the search route, or null', () => {
    expect(buildsQuery({ only: false, gameKey: null, text: 'r' })).toBeNull()
    // a plain query shares the search rate limit with messages: three characters before builds are asked (#636 review)
    expect(buildsQuery({ only: false, gameKey: null, text: 'ra' })).toBeNull()
    expect(buildsQuery({ only: true, gameKey: null, text: 'ra' })).toEqual({ q: 'ra', game: null })
    expect(buildsQuery({ only: false, gameKey: null, text: '!!' })).toBeNull()
    expect(buildsQuery({ only: true, gameKey: null, text: '' })).toBeNull()
    expect(buildsQuery({ only: true, gameKey: 'warframe', text: '' })).toEqual({ q: '', game: 'warframe' })
    expect(buildsQuery({ only: false, gameKey: null, text: 'raven' })).toEqual({ q: 'raven', game: null })
    // a tag alone is enough (#624)
    expect(buildsQuery({ only: true, gameKey: null, text: '', tagKey: 'boss' })).toEqual({ q: '', game: null, tag: 'boss' })
    expect(buildsQuery({ only: true, gameKey: 'warframe', text: 'x', tagKey: 'boss' })).toEqual({ q: '', game: 'warframe', tag: 'boss' })
  })
})

describe('sortBuildHits', () => {
  it('archived builds come last, each group in the order the server gave', () => {
    const m = (id: string, archived = false) => ({ id, build: { archived_at: archived ? '2026-10-05T00:00:00Z' : null } }) as unknown as Message
    expect(sortBuildHits([m('a', true), m('b'), m('c', true), m('d')]).map((x) => x.id)).toEqual(['b', 'd', 'a', 'c'])
  })
})

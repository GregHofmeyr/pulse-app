import { describe, expect, it } from 'vitest'
import { dropPlacement, parseDrop, pinnedSlot } from './dmDrag'
import { movePinned } from './dmLayout'

describe('dropping a conversation on a section (#419)', () => {
  it('reads the drop sections', () => {
    expect(parseDrop('pinned')).toEqual({ kind: 'pinned' })
    expect(parseDrop('rest')).toEqual({ kind: 'rest' })
    expect(parseDrop('category:K1')).toEqual({ kind: 'category', id: 'K1' })
    expect(parseDrop('category:')).toBeNull()
    expect(parseDrop(undefined)).toBeNull()
    expect(parseDrop('other')).toBeNull()
  })

  it('into a category: shown there, so unpinned; onto Pinned: pinned, category kept; onto the list: out of both', () => {
    const loose = { pinned: false, category_id: null }
    expect(dropPlacement(loose, { kind: 'category', id: 'K1' })).toEqual({ pinned: false, category_id: 'K1' })
    expect(dropPlacement({ pinned: true, category_id: null }, { kind: 'category', id: 'K1' })).toEqual({ pinned: false, category_id: 'K1' })
    expect(dropPlacement({ pinned: false, category_id: 'K1' }, { kind: 'pinned' })).toEqual({ pinned: true, category_id: 'K1' })
    expect(dropPlacement({ pinned: true, category_id: 'K1' }, { kind: 'rest' })).toEqual(loose)
  })

  it('a drop where it already is changes nothing', () => {
    expect(dropPlacement({ pinned: false, category_id: 'K1' }, { kind: 'category', id: 'K1' })).toBeNull()
    expect(dropPlacement({ pinned: true, category_id: null }, { kind: 'pinned' })).toBeNull()
    expect(dropPlacement({ pinned: false, category_id: null }, { kind: 'rest' })).toBeNull()
  })
})

describe('pinned order (#185)', () => {
  it('a pointer drops before the first pinned row whose middle is below it, else last', () => {
    const rows = [{ top: 0, height: 40 }, { top: 40, height: 40 }]
    expect(pinnedSlot(rows, 5)).toBe(0)
    expect(pinnedSlot(rows, 25)).toBe(1)
    expect(pinnedSlot(rows, 79)).toBe(2)
    expect(pinnedSlot([], 10)).toBe(0)
  })

  it('moves one to a place among the pinned, or puts a new one there, kept within the ends', () => {
    expect(movePinned(['A', 'B', 'C'], 'C', 0)).toEqual(['C', 'A', 'B'])
    expect(movePinned(['A', 'B', 'C'], 'A', 9)).toEqual(['B', 'C', 'A'])
    expect(movePinned(['A', 'B'], 'N', 1)).toEqual(['A', 'N', 'B'])
    expect(movePinned([], 'N', -1)).toEqual(['N'])
  })
})

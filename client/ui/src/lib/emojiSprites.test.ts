// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { byShortcode, groups, standard } from './emoji'
import { CELL, installSpriteCss, SHEET_COLS, sheetNames, spriteCss, spriteOf } from './emojiSprites'

describe('emoji sprite sheets (B3)', () => {
  it('every standard emoji and skin tone has a cell, in emoji-data order', () => {
    for (const e of standard) {
      expect(spriteOf(e.u), e.n).toBeDefined()
      for (const u of e.s ?? []) expect(spriteOf(u), e.n).toBeDefined()
    }
    // the first of each group is the sheet's top left
    const first = standard.find((e) => e.g === 0)!
    expect(spriteOf(first.u)).toEqual({ sheet: '0-0', x: 0, y: 0 })
    // the 33rd of a group starts the second row
    const g0 = standard.filter((e) => e.g === 0)
    expect(spriteOf(g0[SHEET_COLS].u)).toEqual({ sheet: '0-0', x: 0, y: CELL })
    expect(spriteOf(g0[SHEET_COLS + 1].u)).toEqual({ sheet: '0-0', x: CELL, y: CELL })
  })

  it('finds an emoji however it is spelled, and a tone on its own sheet', () => {
    expect(spriteOf('❤️')).toEqual(spriteOf('❤'))
    const thumbs = byShortcode('thumbsup')!
    expect(spriteOf(thumbs.s![2])!.sheet).toBe(`${thumbs.g}-3`)
    expect(spriteOf('not an emoji')).toBeUndefined()
  })

  it('has a sheet per group, plus tone sheets, with 1x and 2x in its CSS', () => {
    const names = sheetNames()
    for (let g = 0; g < groups.length; g++) expect(names).toContain(`${g}-0`)
    const css = spriteCss()
    expect(css).toContain('.es-0-0{background-image:url("/emoji/sheets/0-0@1x.png")')
    expect(css).toContain('image-set(url("/emoji/sheets/0-0@1x.png") 1x, url("/emoji/sheets/0-0@2x.png") 2x)')
  })

  it('installs its CSS once', () => {
    installSpriteCss()
    installSpriteCss()
    expect(document.querySelectorAll('style[data-emoji-sprites]')).toHaveLength(1)
  })

  it('gen:emoji wrote every sheet it names (when it has run)', () => {
    const dir = new URL('../../public/emoji/sheets/', import.meta.url)
    if (!existsSync(dir)) return // a checkout that hasn't run gen:emoji yet
    for (const n of sheetNames()) for (const s of [1, 2]) expect(existsSync(new URL(`${n}@${s}x.png`, dir)), `${n}@${s}x`).toBe(true)
  })
})

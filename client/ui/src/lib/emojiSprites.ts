// The emoji picker's sprite sheets (B3): scripts/gen-emoji.mjs rasterises every standard emoji into one PNG per group
// and skin tone, at 24 px (1x) and 48 px (2x) cells, so the open picker decodes a handful of images instead of ~2,000
// SVG documents (about 135 MB while open). This reads the same layout back: sheet `<group>-<tone>` holds, in
// emoji-data order, every emoji of that group (tone 0) or that tone's variant of each one with skin tones (1-5),
// SHEET_COLS to a row. Messages still draw emoji from the SVGs (twemojiUrl).
import { canonicalKey, standard } from './emoji'

/** Cells per sheet row, as gen-emoji.mjs lays them out. */
export const SHEET_COLS = 32
/** A cell's size in css px: the picker draws emoji at 24 px; the 2x sheet has 48 px cells. */
export const CELL = 24

export type Sprite = { sheet: string; x: number; y: number }

const bySpelling = new Map<string, Sprite>()
{
  const counts = new Map<string, number>()
  const place = (sheet: string, u: string) => {
    const i = counts.get(sheet) ?? 0
    counts.set(sheet, i + 1)
    bySpelling.set(canonicalKey(u), { sheet, x: (i % SHEET_COLS) * CELL, y: Math.floor(i / SHEET_COLS) * CELL })
  }
  for (const e of standard) {
    place(`${e.g}-0`, e.u)
    e.s?.forEach((u, t) => place(`${e.g}-${t + 1}`, u))
  }
}

/** Where emoji `u` (any spelling, with or without FE0F) is drawn in the sheets; `undefined` for one they don't hold. */
export function spriteOf(u: string): Sprite | undefined {
  return bySpelling.get(canonicalKey(u))
}

/** The sheets' names, for their CSS. */
export const sheetNames = (): string[] => [...new Set([...bySpelling.values()].map((s) => s.sheet))]

const sheetUrl = (sheet: string, scale: 1 | 2) => `/emoji/sheets/${sheet}@${scale}x.png`

/** The CSS for sheet classes (`.es-<sheet>`): the 1x sheet, then the right one for the screen where `image-set`
 *  is known (unprefixed, or WebKit's prefixed form): a 1.5x or 2x screen downsamples the 48 px cells, staying crisp. */
export function spriteCss(): string {
  return sheetNames()
    .map((s) => {
      const set = `url("${sheetUrl(s, 1)}") 1x, url("${sheetUrl(s, 2)}") 2x`
      return `.es-${s}{background-image:url("${sheetUrl(s, 1)}");background-image:-webkit-image-set(${set});background-image:image-set(${set})}`
    })
    .join('\n')
}

let installed: HTMLStyleElement | null = null

/** Add the sheet classes to the page once (the first time a picker opens). */
export function installSpriteCss(doc: Document = document): void {
  if (installed?.isConnected) return
  installed = doc.createElement('style')
  installed.dataset.emojiSprites = ''
  installed.textContent = spriteCss()
  doc.head.append(installed)
}

// Builds src/lib/emoji-data.json (committed) from emojibase-data and copies the Twemoji SVGs the
// picker can show into public/emoji/ (gitignored). Entries without a Twemoji SVG are dropped, so
// the picker never offers an emoji it can't draw. Run by predev/prebuild.
//
// It also rasterises the picker's sprite sheets (B3) into public/emoji/sheets/: one per emoji group and skin tone, at
// 24 px (1x) and 48 px (2x) cells, so the open picker decodes a handful of PNGs instead of ~2,000 SVG documents (about
// 135 MB). The layout is the order of emoji-data.json, which lib/emojiSprites.ts reads back the same way.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svgDir = dirname(require.resolve('@twemoji/svg/package.json'))
const data = require('emojibase-data/en/data.json')
const shortcodes = require('emojibase-data/en/shortcodes/emojibase.json')
const groupMeta = require('emojibase-data/meta/groups.json').groups

const have = new Set(readdirSync(svgDir).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)))

// Twemoji's file rule: lowercase code points (no leading zeros) joined by '-', FE0F dropped unless the sequence is a ZWJ one.
const fileFor = (hexcode) => {
  const cps = hexcode.toLowerCase().split('-').map((c) => c.replace(/^0+/, ''))
  return (cps.includes('200d') ? cps : cps.filter((c) => c !== 'fe0f')).join('-')
}

const LABELS = {
  'smileys-emotion': 'Smileys & Emotion',
  'people-body': 'People & Body',
  'animals-nature': 'Animals & Nature',
  'food-drink': 'Food & Drink',
  'travel-places': 'Travel & Places',
  activities: 'Activities',
  objects: 'Objects',
  symbols: 'Symbols',
  flags: 'Flags',
}
// Emojibase group 2 is skin-tone/hair components, not something to pick.
const groups = Object.entries(groupMeta)
  .filter(([, key]) => key in LABELS)
  .map(([id, key]) => ({ id: Number(id), key, label: LABELS[key] }))
const groupIndex = new Map(groups.map((g, i) => [g.id, i]))

// Emojibase's `emoji` string carries a stray FE0F after emoji-by-default characters (👍 + FE0F), but
// keyboards and other apps send them bare. Match those, so a stored reaction is the same string.
const norm = (str) => str.replace(/(\p{Emoji_Presentation})\uFE0F/gu, '$1')

const codes = (hexcode) => {
  const v = shortcodes[hexcode]
  return v === undefined ? [] : Array.isArray(v) ? v : [v]
}

const used = new Set()
const emoji = []
// each kept entry's Twemoji file, and its five skin tones' when it has them (same order as `emoji`)
const files = []
let dropped = 0
for (const e of data) {
  if (e.group === undefined || !groupIndex.has(e.group)) continue
  const file = fileFor(e.hexcode)
  if (!have.has(file)) {
    dropped++
    continue
  }
  used.add(file)
  // The first plain-word shortcode is the name; the rest (and the CLDR tags) are search keywords.
  const names = codes(e.hexcode)
  const n = names.find((c) => /^[a-z0-9_]+$/.test(c)) ?? e.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
  const k = [...new Set([...names.filter((c) => c !== n), ...(e.tags ?? [])])]
  const entry = { u: norm(e.emoji), n, k, g: groupIndex.get(e.group) }
  const tones = (e.skins ?? []).filter((s) => typeof s.tone === 'number')
  let toneFiles = null
  if (tones.length === 5 && tones.every((s) => have.has(fileFor(s.hexcode)))) {
    entry.s = tones.map((s) => norm(s.emoji))
    toneFiles = tones.map((s) => fileFor(s.hexcode))
    for (const f of toneFiles) used.add(f)
  }
  emoji.push(entry)
  files.push({ g: entry.g, base: file, tones: toneFiles })
}

writeFileSync(
  join(root, 'src/lib/emoji-data.json'),
  JSON.stringify({ groups: groups.map(({ key, label }) => ({ key, label })), emoji }),
)

const out = join(root, 'public/emoji')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const f of used) copyFileSync(join(svgDir, `${f}.svg`), join(out, `${f}.svg`))

// Sprite sheets (B3), mirrored by lib/emojiSprites.ts: sheet `<group>-<tone>` holds, in emoji-data order, every
// emoji of that group (tone 0) or the tone's variant of each one that has skin tones (tones 1-5), SHEET_COLS a row.
const SHEET_COLS = 32
const CELL = { 1: 24, 2: 48 }
const inner = (f) => {
  const svg = readFileSync(join(svgDir, `${f}.svg`), 'utf8')
  // a few Twemoji files name their gradients and clips: keep each file's ids its own inside a shared sheet
  const body = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  return body.replace(/id="([^"]+)"/g, `id="${f}-$1"`).replace(/url\(#([^)]+)\)/g, `url(#${f}-$1)`).replace(/href="#([^"]+)"/g, `href="#${f}-$1"`)
}
const sheets = new Map()
for (const { g, base, tones } of files) {
  const add = (key, f) => (sheets.get(key) ?? sheets.set(key, []).get(key)).push(f)
  add(`${g}-0`, base)
  if (tones) tones.forEach((f, i) => add(`${g}-${i + 1}`, f))
}
const sheetDir = join(out, 'sheets')
mkdirSync(sheetDir, { recursive: true })
let sheetBytes = 0
for (const [key, list] of sheets) {
  for (const [scale, cell] of Object.entries(CELL)) {
    const rows = Math.ceil(list.length / SHEET_COLS)
    const cells = list.map((f, i) =>
      `<svg x="${(i % SHEET_COLS) * cell}" y="${Math.floor(i / SHEET_COLS) * cell}" width="${cell}" height="${cell}" viewBox="0 0 36 36">${inner(f)}</svg>`)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${SHEET_COLS * cell}" height="${rows * cell}">${cells.join('')}</svg>`
    const png = new Resvg(svg, { fitTo: { mode: 'original' }, background: 'rgba(0,0,0,0)' }).render().asPng()
    writeFileSync(join(sheetDir, `${key}@${scale}x.png`), png)
    sheetBytes += png.length
  }
}
console.log(`emoji: ${sheets.size} sprite sheets at 1x and 2x, ${(sheetBytes / 1024).toFixed(0)} KB`)

const size = statSync(join(root, 'src/lib/emoji-data.json')).size
console.log(`emoji: ${emoji.length} kept, ${dropped} dropped (no Twemoji SVG), ${used.size} SVGs copied, data ${(size / 1024).toFixed(0)} KB`)
if (size > 600 * 1024) {
  console.error('emoji-data.json is over the 600 KB budget')
  process.exit(1)
}

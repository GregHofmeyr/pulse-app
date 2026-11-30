// Styled names never clip (#727): every Name gets vertical room inside its own clipping box, tall fonts get more,
// and the rows that hold a name grow (min-height) instead of pinning a height that cuts it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HOOK_NAME_PAD_X, NAME_FONTS, SLANT_NAME_PAD_X, TALL_NAME_PAD_X } from '../lib/nameFonts'
import { nameCss, resolveNameStyle } from '../lib/nameStyle'
import type { User } from '../lib/protocol/User'

const style = (file: string) => readFileSync(resolve(__dirname, file), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/)![1]
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sels: m[1].split(',').map((s) => s.trim()), body: m[2] }))
const body = (css: string, sel: string) => rules(css).find((r) => r.sels.includes(sel))?.body ?? ''

describe('Name CSS', () => {
  const css = style('Name.svelte')

  it('every_name_gets_vertical_room', () => {
    const b = body(css, '.name')
    const m = b.match(/padding-block:\s*calc\(var\(--name-pad,\s*([\d.]+)em\) \+ var\(--name-py\)\)/)
    expect(m, '.name padding-block').not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(0.12)
    expect(b).toMatch(/overflow:\s*clip/)
    expect(b).toMatch(/overflow-clip-margin:/)
    expect(body(css, ".name[data-fx]")).not.toMatch(/overflow/)
  })

  it('interactive_names_keep_their_vertical_room', () => {
    const b = body(css, 'button.name')
    expect(b).not.toMatch(/(^|[;\s])padding:/)
    expect(b).not.toMatch(/(^|[;\s])margin:/)
    expect(b).not.toMatch(/padding-block/)
    expect(b).not.toMatch(/margin-block/)
    // and their side room (#727): the button resets nothing on the inline axis, so .name's padding applies
    expect(b).not.toMatch(/padding-inline|margin-inline/)
  })

  it('names_get_side_room_given_back_by_margins_so_webkit_never_cuts_a_glow (#727)', () => {
    const b = body(css, '.name')
    // the font's room and the effect's add up: a slanted letter's overhang and the shadow drawn round it both reach out
    expect(b).toMatch(/--name-px:\s*calc\(var\(--name-pad-x, \.08em\) \+ var\(--fx-pad-x, 0em\)\)/)
    expect(b).toMatch(/padding-inline:\s*var\(--name-px\)/)
    expect(b).toMatch(/margin-inline:\s*calc\(-1 \* var\(--name-px\)\)/)
    expect(b).toMatch(/max-width:\s*calc\(100% \+ 2 \* var\(--name-px\)\)/)
    // an effect's room above and below is given back too: it never grows the row
    expect(b).toMatch(/margin-block:\s*calc\(-1 \* var\(--name-py\)\)/)
    for (const fx of ['neon', 'ember', 'glitch', 'toon', 'pop', 'gummy']) expect(body(css, `.name[data-fx='${fx}']`), fx).toMatch(/--fx-pad-(x|y):/)
    // Pop's letters are inline-blocks: a space among them must not collapse
    expect(body(css, '.fx-l')).toMatch(/white-space:\s*pre/)
  })

  it('tall_fonts_get_more_room', () => {
    const tall = NAME_FONTS.filter((f) => f.tall)
    expect(tall.map((f) => f.key)).toEqual(expect.arrayContaining(['pacifico', 'kaushan-script', 'caveat', 'cormorant-garamond']))
    for (const f of tall) {
      const u = { id: 'u', style: { font: f.key, colors: [], effect: null } } as unknown as User
      const pad = nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true).match(/--name-pad:\s*([\d.]+)em/)
      expect(pad, f.key).not.toBeNull()
      expect(Number(pad![1])).toBeGreaterThanOrEqual(0.2)
      // and side room for swashes and slant (#727)
      expect(Number(nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true).match(/--name-pad-x:\s*([\d.]+)em/)?.[1]), f.key).toBeGreaterThanOrEqual(0.12)
    }
  })

  // Brush's last `f` reaches .31em past its advance, Script's `j` .23em before it (measured in the visual harness):
  // the leaning fonts get side room past both, not the tall fonts' smaller swash room (#727)
  it('slanted_fonts_get_side_room_for_their_lean (#727)', () => {
    const slant = NAME_FONTS.filter((f) => f.slant)
    expect(slant.map((f) => f.key).sort()).toEqual(['caveat', 'kaushan-script', 'pacifico'])
    expect(SLANT_NAME_PAD_X).toBeGreaterThanOrEqual(0.32)
    expect(SLANT_NAME_PAD_X).toBeGreaterThan(TALL_NAME_PAD_X)
    for (const f of slant) {
      for (const fx of [null, 'pop', 'neon']) {
        const u = { id: 'u', style: { font: f.key, colors: ['#ff5f6d', '#4fa8ff'], effect: fx } } as unknown as User
        const out = nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true)
        expect(Number(out.match(/--name-pad-x:\s*([\d.]+)em/)?.[1]), `${f.key} ${fx}`).toBe(SLANT_NAME_PAD_X)
      }
    }
    // a font whose j hooks back past its start gets room for the hook
    for (const key of ['orbitron', 'audiowide', 'righteous']) {
      const u = { id: 'u', style: { font: key, colors: [], effect: 'pop' } } as unknown as User
      expect(nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true), key).toContain(`--name-pad-x: ${HOOK_NAME_PAD_X}em`)
    }
    expect(HOOK_NAME_PAD_X).toBeGreaterThanOrEqual(0.24)
    // a straight font keeps the default room
    const plain = { id: 'u', style: { font: 'bungee', colors: [], effect: null } } as unknown as User
    expect(nameCss(resolveNameStyle(plain, { roleColor: null, showStyles: true }), true)).not.toContain('--name-pad-x')
  })

  // A gradient is clipped to the text but drawn over the padding box (background-origin's default): a name's side room
  // never cuts its colour off at the edges. No rule may shrink the gradient to the content box.
  it('a_gradient_covers_the_padded_box (#727)', () => {
    expect(css).not.toMatch(/background-(origin|clip):\s*content-box/)
    const u = { id: 'u', style: { font: 'kaushan-script', colors: ['#ff5f6d', '#4fa8ff'], effect: null } } as unknown as User
    expect(nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true)).not.toMatch(/background-(origin|size)/)
  })

  // Neon (#727): its glow went over a gradient name's letters as a text-shadow, so the name blurred as the glow pulsed.
  // The glow is a drop-shadow under the letters; playing, only that glow changes, never the letters' place or scale.
  it('neon_glows_under_the_letters_and_only_the_glow_flickers (#727)', () => {
    const still = rules(css).filter((r) => r.sels.includes(".name[data-fx='neon']")).map((r) => r.body).join(';')
    expect(still).toMatch(/filter:\s*drop-shadow\(/)
    expect(still).not.toMatch(/text-shadow/)
    const frames = css.match(/@keyframes fx-neon \{([\s\S]*?)\n {2}\}/)![1]
    expect(frames).toMatch(/filter:\s*drop-shadow/)
    expect(frames).not.toMatch(/text-shadow|transform|opacity|scale|blur\(/)
    expect(css).not.toMatch(/will-change/)
  })

  // Neon's glow has a drop-shadow for each colour of a gradient (#739): the second colour glows too. Still and playing,
  // the same number of shadows (so the flicker interpolates), and a solid name gets transparent ones.
  it('neon_glows_in_both_colours_of_a_gradient (#739)', () => {
    const still = rules(css).filter((r) => r.sels.includes(".name[data-fx='neon']")).map((r) => r.body).join(';')
    const frames = css.match(/@keyframes fx-neon \{([\s\S]*?)\n {2}\}/)![1]
    for (const f of [still, ...frames.split(/\n/).filter((l) => /filter:/.test(l))]) {
      expect(f).toContain('var(--fx-neon-b')
      expect((f.match(/drop-shadow\(/g) ?? []).length).toBe(4)
    }
    expect(still).toContain('var(--fx-glow-b')
    const u = { id: 'u', style: { font: null, colors: ['#ff5f6d', '#4fa8ff'], effect: 'neon' } } as unknown as User
    const out = nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true)
    expect(out).toMatch(/--fx-b: (#[0-9a-f]{6}); .*--fx-neon-b: \1;/)
    expect(out).not.toContain('--fx-glow-b: transparent')
  })

  // A slanted font with Neon has .79em of room each side; on the whole box it covered the avatar, time or words beside
  // it (#727). The room takes no pointer: only the letters do, and a click on them still bubbles to the button.
  it('a_names_room_takes_no_clicks_only_its_letters_do (#727)', () => {
    expect(body(css, '.name')).toMatch(/pointer-events:\s*none/)
    const letters = rules(css).find((r) => r.sels.includes('.fx-t') && r.sels.includes('.fx-letters'))
    expect(letters?.body).toMatch(/pointer-events:\s*auto/)
    // the letters' box spans the line, not just the font's ascent + descent (#739), and only vertically: the sides
    // stay click-free. Not inline-block: an atomic inline loses its ellipsis.
    expect(letters?.body).toMatch(/padding-block:\s*[\d.]+em/)
    expect(letters?.body).not.toMatch(/padding(-inline|-left|-right)?:/)
    expect(letters?.body).not.toMatch(/margin|display:\s*inline-block/)
    const src = readFileSync(resolve(__dirname, 'Name.svelte'), 'utf8')
    expect(src).toMatch(/\{:else\}<span class="fx-t">\{label\}<\/span>\{\/if\}/)
    expect(src).toMatch(/<span class="fx-letters" aria-hidden="true">/)
    // the box itself stays the focusable button, so keyboard focus and its ring are unchanged
    expect(src).toMatch(/<button type="button" class="name"[^>]*onclick=/)
  })

  // A box that clips round a Name for its own ellipsis (a voice row, a stage tile, a DM header) cut the name's room
  // again (#727): each one carries .name-room, room on every side given back by margins (app.css).
  it('every_clipping_box_round_a_name_gives_it_room (#727)', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name))
        else if (e.name.endsWith('.svelte') && e.name !== 'Name.svelte') files.push(join(dir, e.name))
      }
    }
    walk(resolve(__dirname, '..'))
    const bad: string[] = []
    let found = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      const own = src.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
      const clips = (cls: string) => rules(own).some((r) => r.sels.some((sel) => new RegExp(`\\.${cls}$`).test(sel)) && /overflow(-x)?:\s*(hidden|clip)/.test(r.body))
      // an element with a Name among its own children, not in a child element (that one is the Name's box): before
      // the Name there are only {#if}/{:else} blocks, components, text and childless elements (a Name behind an {#if}/{:else}, or after
      // other components counts too: #739)
      for (const m of src.matchAll(/<(span|div)\s+class="([^"{}]*)"[^>]*>(?=(?:<([a-z]+)\b[^>]*>[^<]*<\/\3>|(?!<\/\1>|<[a-z])[\s\S])*?<Name\b)/g)) {
        const classes = m[2].split(/\s+/)
        if (!classes.some(clips)) continue
        found++
        if (!classes.includes('name-room')) bad.push(`${f.slice(f.indexOf('src/'))}: ${m[2]}`)
      }
    }
    expect(found).toBeGreaterThanOrEqual(10)
    expect(bad).toEqual([])
    const app = readFileSync(resolve(__dirname, '../app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const room = app.match(/\.name-room \{([^}]*)\}/)![1]
    const [ys, xs] = room.match(/padding:\s*([\d.]+)em ([\d.]+)em/)!.slice(1)
    expect(room).toContain(`margin: -${ys}em -${xs}em`)
    const px = Number(xs)
    // the widest room a name draws past its box (a slant and Neon's glow) at the largest font scale
    expect(px).toBeGreaterThanOrEqual((SLANT_NAME_PAD_X + 0.45) * 1.2)
    expect(room).toMatch(/pointer-events:\s*none/)
    expect(app).toMatch(/\.name-room > \* \{ pointer-events: auto; \}/)
  })

  // every `<Name ...>` tag in a source, over several lines and with `>` inside an attribute's braces (`=>`) (#729)
  const nameTags = (src: string) => src.match(/<Name\b(?:[^>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/g) ?? []

  it('the_tag_finder_reads_multi_line_tags_and_arrows', () => {
    const src = '<Name userId={a} flow />\n<Name\n  userId={b}\n  onpick={(x) => go(x)}\n  text="a > b"\n/>\n<NameTag foo />\n<p>x</p>'
    const tags = nameTags(src)
    expect(tags).toHaveLength(2)
    expect(tags[1]).toContain('onpick={(x) => go(x)}')
    expect(tags[1].endsWith('/>')).toBe(true)
  })

  it('inline_names_dont_grow_the_line', () => {
    expect(body(css, '.name.flow')).toMatch(/margin-block:\s*calc\(-1 \* \(var\(--name-pad, \.14em\) \+ var\(--name-py\)\)\)/)
    // every Name mid-sentence ("X is spinning ...", "X spun ..."); the other sites are labels on a row of their own
    // (message meta, reply, quote speaker, clip person zone, composer option) and keep their padding
    for (const f of ['WheelLine.svelte', 'QuietSpinCard.svelte']) {
      const names = nameTags(readFileSync(resolve(__dirname, f), 'utf8'))
      expect(names.length, f).toBeGreaterThan(0)
      for (const n of names) expect(n, f).toMatch(/\bflow\b/)
    }
  })

  it('a font keeps its own scale', () => {
    const u = { id: 'u', style: { font: 'press-start-2p', colors: [], effect: null } } as unknown as User
    const out = nameCss(resolveNameStyle(u, { roleColor: null, showStyles: true }), true)
    expect(out).toContain('--name-scale: 0.68')
    expect(out).not.toContain('--name-scale: 1')
  })

  it('rows_holding_names_dont_pin_height', () => {
    const rows: [string, string[]][] = [
      ['ChannelList.svelte', ['.row', '.occupant']],
      ['MemberList.svelte', ['.row']],
      ['ConversationList.svelte', ['.row', '.name']],
      ['UserTile.svelte', ['.name', '.text']],
      ['CallBand.svelte', ['.people', '.who']],
    ]
    for (const [file, sels] of rows) {
      const c = style(file)
      for (const sel of sels) {
        const b = body(c, sel)
        const pinned = /(^|[;\s])height:/.test(b) && /overflow:\s*hidden/.test(b)
        expect(pinned, `${file} ${sel}`).toBe(false)
        if (sel === '.row' || sel === '.occupant') expect(b, `${file} ${sel}`).not.toMatch(/(^|[;\s])height:/)
      }
    }
  })

  // Name's padding and its negative margins are one pair (#727): an override elsewhere that zeroes the padding but leaves
  // the margins pulls the name into its neighbour, overflows the other side and squashes an effect to a sliver (the
  // leaderboard's podium did). An override may set both on an axis, or neither.
  it('no_override_zeroes_a_names_padding_and_keeps_its_margins (#727)', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name))
        else if (e.name.endsWith('.svelte') && e.name !== 'Name.svelte') files.push(join(dir, e.name))
      }
    }
    walk(resolve(__dirname, '..'))
    expect(files.length).toBeGreaterThan(50)
    const bad: string[] = []
    for (const f of files) {
      const css = readFileSync(f, 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1]
      if (!css) continue
      for (const r of rules(css)) {
        if (!r.sels.some((sel) => /:global\([^)]*\.name\b/.test(sel))) continue
        const has = (re: RegExp) => re.test(r.body)
        const padAll = has(/(^|[;\s])padding\s*:/)
        const marAll = has(/(^|[;\s])margin\s*:/)
        for (const axis of ['inline', 'block']) {
          const pad = padAll || has(new RegExp(`(^|[;\\s])padding-${axis}(-start|-end)?\\s*:`)) || (axis === 'block' ? has(/padding-(top|bottom)\s*:/) : has(/padding-(left|right)\s*:/))
          const mar = marAll || has(new RegExp(`(^|[;\\s])margin-${axis}(-start|-end)?\\s*:`)) || (axis === 'block' ? has(/margin-(top|bottom)\s*:/) : has(/margin-(left|right)\s*:/))
          if (pad && !mar) bad.push(`${f.slice(f.indexOf('src/'))} ${r.sels.join(', ')} (${axis})`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('the_override_check_catches_the_leaderboards_old_rule', () => {
    const old = rules('.who-col :global(.name) { border: 0; padding: 0; background: none; }')[0]
    expect(/(^|[;\s])padding\s*:/.test(old.body) && !/(^|[;\s])margin/.test(old.body)).toBe(true)
  })
})


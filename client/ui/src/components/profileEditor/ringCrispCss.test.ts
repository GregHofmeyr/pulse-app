// The speaking ring draws crisp in the editor (#727): every ring inset, width and border lands on whole px, a
// still Halo or Liquid (drawn behind the avatar) shows in front of its tile, Classic's gap ring is the tile's own
// surface, and the colour swatches are one flat disc with whole-px rings. jsdom does no layout, so these read the CSS.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(resolve(__dirname, f), 'utf8')
const style = (f: string) => read(f).split('<style>')[1].replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n|\\})\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('crisp speaking rings (#727)', () => {
  it('every_fractional_ring_size_is_rounded_inside_a_supports_block_with_the_unrounded_line_as_the_fallback', () => {
    const css = style('../SpeakingRing.svelte')
    const at = css.indexOf('@supports (width: round(1.5px, 1px))')
    expect(at, 'the round() @supports block').toBeGreaterThan(0)
    const outside = css.slice(0, at)
    const inside = css.slice(at)
    // never outside it: an engine without round() would drop a var() line it can't compute and leave the property unset
    expect(outside).not.toMatch(/round\(/)
    const fractional = [...outside.matchAll(/(?:^|\n|\})\s*([^{}]+?)\s*\{([^}]*)\}/g)].flatMap((r) =>
      [...r[2].matchAll(/(inset|width|height|top|border(?:-\w+)?-width|border): ([^;]*calc\(var\(--d\) \* -?\.\d+\)[^;]*)/g)].map((m) => ({ sel: r[1].trim(), prop: m[1] === 'border' ? 'border-width' : m[1] })))
    expect(fractional.length).toBeGreaterThan(10)
    for (const { sel, prop } of fractional) {
      const rule = inside.match(new RegExp(`(?:\\{|\\}|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))
      expect(rule?.[1] ?? '', `${sel} ${prop} is rounded in the @supports block`).toMatch(new RegExp(`(^|;|\\s)${prop}: round\\(`))
    }
    // Ripple's thinnest border is a whole px (1.5px drew as a half-alpha blur at 1x)
    expect(css).not.toMatch(/max\(1\.5px/)
  })

  it('tiles_isolate_the_face_so_halo_and_liquid_show_and_classic_gaps_match_the_tile', () => {
    const ring = style('RingPopover.svelte')
    expect(rule(ring, '.face')).toMatch(/isolation:\s*isolate/)
    expect(rule(ring, '.face')).toMatch(/margin:\s*var\(--room\)/)
    expect(read('RingPopover.svelte')).toMatch(/const TILE_ROOM = Math\.round\(TILE_D \* 0\.16\)/)
    expect(rule(ring, '.tile')).toMatch(/--ring:\s*var\(--bg-3\)/)
    expect(rule(ring, '.tile:hover')).toMatch(/--ring:\s*var\(--bg-4\)/)
    const looks = style('LooksTiles.svelte')
    expect(rule(looks, '.ring-stage')).toMatch(/isolation:\s*isolate/)
    expect(rule(looks, '.tile')).toMatch(/--ring:\s*var\(--bg-3\)/)
  })

  it('swatches_are_a_flat_disc_with_whole_px_rings', () => {
    for (const f of ['RingPopover.svelte', 'NameStylePopover.svelte']) {
      const css = style(f)
      const sw = rule(css, '.swatch')
      expect(sw, f).toMatch(/border:\s*0/)
      expect(sw, f).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--line-strong\)/)
      expect(sw, f).not.toMatch(/outline-offset:\s*-/)
      expect(rule(css, ".swatch[aria-checked='true']"), f).toMatch(/outline:\s*2px solid var\(--text\);\s*outline-offset:\s*2px/)
    }
  })
})

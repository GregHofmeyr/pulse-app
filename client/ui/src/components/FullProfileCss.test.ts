// @vitest-environment jsdom
// The full profile's right column, from its own compiled CSS (#131): its boards (the trophy case is the
// tall one) scroll under the column's edge, and that edge is cut with the boards' own round corners, so
// a board scrolled half out of view keeps rounded corners instead of a square cut.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'

const scope = 'svelte-test'
let css = ''
beforeAll(() => {
  const src = readFileSync(resolve(__dirname, 'FullProfile.svelte'), 'utf8')
  css = compile(src, { filename: 'FullProfile.svelte', css: 'external', cssHash: () => scope }).css!.code
})
/** The declarations of the first top-level rule for `sel`. */
const rule = (sel: string) => {
  const m = css.match(new RegExp(`(?:^|\\}|\\*/)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))
  return m?.[1] ?? null
}

describe('the full profile right column', () => {
  it('rounds the scroll edge with the board radius, at the boards, not past the scrollbar', () => {
    const board = rule(`.board.${scope}`)!
    // the radius token (#173), whose value the mask's corners repeat (a mask's gradient can't take a var() radius here)
    const token = board.match(/border-radius:\s*var\((--radius-\w+)\)/)![1]
    const radius = new RegExp(`${token}: (\\d+px);`).exec(readFileSync(resolve(__dirname, '../app.css'), 'utf8'))![1]
    expect(rule(`.right.${scope}`)).toMatch(/overflow-y:\s*auto/)
    // only where the gutter can be kept (older WebKit: no mask, rather than a cut past the boards)
    const supports = css.slice(css.indexOf('@supports (scrollbar-gutter: stable)'))
    expect(supports.length).toBeLessThan(css.length)
    const right = supports.match(new RegExp(`\\.right\\.${scope}\\s*\\{([^}]*)\\}`))![1]
    // the scrollbar's room is always there, so the boards' right edge sits at a fixed place
    expect(right).toMatch(/scrollbar-gutter:\s*stable/)
    // a mask: a round corner of the board radius in each corner of the boards' area, plus the scrollbar strip
    expect(right).toMatch(/\bmask:/)
    const corners = right.match(/radial-gradient\(circle (\d+px)/g) ?? []
    expect(corners).toHaveLength(4)
    expect(corners.every((c) => c.endsWith(radius))).toBe(true)
  })

  it('drops the mask where the column stops scrolling (narrow: the whole dialog scrolls)', () => {
    const narrow = css.slice(css.indexOf('@media (max-width: 760px)'))
    expect(narrow).toMatch(/\.right\.svelte-test\s*\{[^}]*mask:\s*none/)
  })

  it('the_close_button_has_its_own_lane_so_the_scrollbar_never_runs_under_it (#727)', () => {
    const modal = rule(`.modal.${scope}`)!
    const pad = Number(modal.match(/padding:\s*16px (\d+)px 16px 16px/)![1])
    const close = rule(`.close.${scope}`)!
    const right = Number(close.match(/right:\s*(\d+)px/)![1])
    // the button (36px round icon button) and its right offset fit inside the lane, with room to spare
    expect(pad).toBeGreaterThanOrEqual(right + 36 + 4)
    expect(rule(`.right.${scope}`)).not.toBeNull()
    // the card column scrolls without a bar: its bar would sit in the glow's room, over the boards' edge
    const src = readFileSync(resolve(__dirname, 'FullProfile.svelte'), 'utf8')
    expect(src).toMatch(/<div class="left scroll-quiet"[ >]/)
    const app = readFileSync(resolve(__dirname, '../app.css'), 'utf8')
    expect(app).toMatch(/@supports not selector\(::-webkit-scrollbar\) \{[^}]*\}\s*\.scroll-quiet \{ scrollbar-width: none; \}/)
    expect(app).toMatch(/\.scroll-quiet::-webkit-scrollbar \{ display: none; \}/)
  })

  it('the_quiet_card_column_fades_its_foot_with_an_alpha_mask_while_more_lies_below (#727)', () => {
    const r = rule(`.left[data-more].${scope}`) ?? rule(`.left.${scope}[data-more]`)!
    expect(r).toMatch(/-webkit-mask:\s*linear-gradient\(#000 calc\(100% - \d+px\), transparent\)/)
    expect(r).toMatch(/(^|;)\s*mask:\s*linear-gradient\(#000 calc\(100% - \d+px\), transparent\)/)
    // a focused card action scrolls clear of the fade (so focus reaches the end and the fade drops)
    const fade = Number(r.match(/calc\(100% - (\d+)px\)/)![1])
    expect(Number(rule(`.left.${scope}`)!.match(/scroll-padding-bottom:\s*(\d+)px/)![1])).toBeGreaterThanOrEqual(fade)
  })

  it('name_archive_rows_are_a_clean_grid_name_and_date_then_muted_meta (#727)', () => {
    const li = rule(`.archive.${scope} li:where(.${scope})`) ?? rule(`.archive.${scope} li`)!
    expect(li).toMatch(/display:\s*grid/)
    expect(li).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/)
    expect(li).toMatch(/grid-template-areas:\s*'was at' 'meta meta'/)
    expect(li).toMatch(/min-height:\s*\d+px/)
    const was = rule(`.was.${scope}`)!
    expect(was).toMatch(/min-width:\s*0/)
    // the name's own box clips it, with room inside (Name.svelte): its slot never does
    expect(was).not.toMatch(/overflow/)
    expect(rule(`.meta.${scope}`)).toMatch(/color:\s*var\(--card-text-2\)/)
    expect(rule(`.archive.${scope} time`) ?? css).toMatch(/white-space:\s*nowrap/)
  })

  it('stats_rows_put_the_label_left_and_the_value_right_on_one_line (#727)', () => {
    expect(rule(`.stat.${scope}`)).toMatch(/justify-content:\s*space-between/)
    expect(rule(`dt.${scope}`)).toMatch(/white-space:\s*nowrap/)
    expect(rule(`dd.${scope}`)).toMatch(/white-space:\s*nowrap/)
  })
})

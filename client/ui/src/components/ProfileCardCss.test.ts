// @vitest-environment jsdom
// The profile card's own CSS, compiled (jsdom applies the cascade but doesn't lay out) (#131).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'

const scope = 'svelte-test'
let css = ''
beforeAll(() => {
  const src = readFileSync(resolve(__dirname, 'ProfileCard.svelte'), 'utf8')
  css = compile(src, { filename: 'ProfileCard.svelte', css: 'external', cssHash: () => scope }).css!.code
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
})

const el = (html: string) => {
  document.body.innerHTML = html.replaceAll('$s', scope)
  return document.body.querySelector<HTMLElement>('[data-probe]')!
}
/** The declarations of the first rule whose selector matches `sel` exactly. */
const rule = (sel: RegExp) => {
  const m = css.match(new RegExp(`(?:^|\\}|\\*/)\\s*${sel.source}\\s*\\{([^}]*)\\}`))
  return m?.[1] ?? null
}

describe('the actions box on your own card', () => {
  it('has no light edge on top of the status row: no box-shadow border between the rows', () => {
    // the same as an element with no shadow at all: jsdom 31 computes that initial value as
    // `currentcolor none` (browsers say `none`), so compare with it rather than the literal
    const unstyled = getComputedStyle(el('<div data-probe></div>')).boxShadow
    const second = el('<div class="actions $s"><button class="$s"></button><button data-probe class="$s"></button></div>')
    expect(getComputedStyle(second).boxShadow).toBe(unstyled)
  })

  it('separates the rows with a faint 1px line inset from both sides, not full width', () => {
    const before = rule(/\.actions\.svelte-test button:where\(\.svelte-test\) \+ button:where\(\.svelte-test\)::before/)
    expect(before).not.toBeNull()
    expect(before).toMatch(/height:\s*1px/)
    expect(before).toMatch(/top:\s*0/)
    expect(before).toMatch(/left:\s*10px/)
    expect(before).toMatch(/right:\s*10px/)
    // the card's own line colour (lib/cardTheme.ts: the island grey on dark themes, a dark one on light, #139)
    expect(before).toMatch(/background:\s*var\(--card-line\)/)
    const second = el('<div class="actions $s"><button class="$s"></button><button data-probe class="$s"></button></div>')
    expect(getComputedStyle(second).position).toBe('relative')
  })
})

describe('the card follows the app theme (#139)', () => {
  it('has no colour of its own in its CSS: every one comes from cardVars or a theme token', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '').match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? []).toEqual([])
  })
  it('a light card is lifted off the page by the theme shadow', () => {
    expect(rule(/\.card\.svelte-test/)).toMatch(/box-shadow:[^;]*var\(--card-lift\)/)
  })
})

describe('the showcase badges on the card', () => {
  it('are a little smaller than the shared showcase size (about 6%), every part scaled alike', () => {
    const decl = rule(/\.badges\.svelte-test \.badge-icon\.show/)
    expect(decl).not.toBeNull()
    const zoom = Number(decl!.match(/zoom:\s*([\d.]+)/)?.[1])
    expect(zoom).toBeGreaterThanOrEqual(0.9)
    expect(zoom).toBeLessThanOrEqual(0.97)
  })
})

describe('#156: the glow is a choice, the quick card a little bigger', () => {
  it('the glow shadow is only on a card that glows; the lift is on every card', () => {
    const base = rule(/\.card\.svelte-test/)!
    expect(base).not.toMatch(/glow-top-a/)
    expect(base).toMatch(/box-shadow:\s*var\(--card-lift\)/)
    expect(rule(/\.card\.glow\.svelte-test/)).toMatch(/box-shadow:[^;]*var\(--glow-top-a\)[^;]*var\(--glow-bottom-a\)[^;]*var\(--card-lift\)/)
  })
  it('the card is 10–15% bigger than the old 300px quick card, every size from one scale; the full profile draws it the same (#330)', () => {
    const base = rule(/\.card\.svelte-test/)!
    const tokens = readFileSync(resolve(__dirname, '../app.css'), 'utf8')
    const k = Number(tokens.match(/--card-k:\s*([\d.]+)/)?.[1])
    expect(k).toBeGreaterThanOrEqual(1.1)
    expect(k).toBeLessThanOrEqual(1.15)
    expect(tokens).toMatch(/@property --card-w\s*\{[^}]*syntax:\s*'<length>'[^}]*initial-value:\s*336px/)
    expect(tokens).toMatch(/--card-w:\s*calc\(300px \* var\(--card-k\)\)/)
    expect(base).toMatch(/--k:\s*var\(--card-k\)/)
    expect(base).toMatch(/width:\s*var\(--card-w\)/)
    expect(css).not.toMatch(/\.card\.full/)
  })
  it('nothing else repeats the card width literal (#729)', () => {
    for (const f of ['FullProfile.svelte', 'ProfileCardPopover.svelte', 'profileEditor/CardEditor.svelte', 'profileEditor/ShowUp.svelte', 'ProfileCard.svelte']) {
      const text = readFileSync(resolve(__dirname, f), 'utf8')
      // a bare 336 anywhere is a copy of the token; the popover's FALLBACK_WIDTH is the one allowed
      const bare = text.replace(/const FALLBACK_WIDTH = 336/, '')
      expect(bare, f).not.toMatch(/300px\s*\*\s*1\.12|\b336\b/)
    }
  })
  it('the gradient is drawn in OKLab (no grey, dark middle between saturated ends), after a plain one for an older engine (#330)', () => {
    const base = rule(/\.card\.svelte-test/)!
    const plain = base.indexOf('background: linear-gradient(var(--card-top), var(--card-bottom)) padding-box')
    const oklab = base.indexOf('background: linear-gradient(in oklab, var(--card-top), var(--card-bottom)) padding-box, linear-gradient(in oklab, var(--card-border-top), var(--card-border-bottom)) border-box')
    expect(plain).toBeGreaterThanOrEqual(0)
    expect(oklab).toBeGreaterThan(plain)
  })
  it('the border is the card\'s own stronger shade; panels and the message box are translucent', () => {
    expect(rule(/\.card\.svelte-test/)).toMatch(/linear-gradient\(var\(--card-border-top\), var\(--card-border-bottom\)\) border-box/)
    expect(rule(/\.panel\.svelte-test/)).toMatch(/background:\s*var\(--card-panel\)/)
    expect(rule(/\.msg\.svelte-test/)).toMatch(/background:\s*var\(--card-field\)/)
  })
})

describe('the editable card (#727)', () => {
  it('the handle row wraps, so a problem line under the pronouns field stays inside the card', () => {
    const r = rule(/\.handle\.edit\.svelte-test/)
    expect(r).toMatch(/display:\s*flex/)
    expect(r).toMatch(/flex-wrap:\s*wrap/)
    expect(r).toMatch(/min-width:\s*0/)
  })
})

describe('the profile card stats panel (#727)', () => {
  it('each line is label left, value right, neither wrapping; a value\'s second line sits under it', () => {
    expect(rule(/\.info\.svelte-test \.stat:where\(\.svelte-test\)/)).toMatch(/justify-content:\s*space-between/)
    const dt = rule(/dt\.svelte-test/)!
    expect(dt).toMatch(/white-space:\s*nowrap/)
    expect(dt).toMatch(/text-overflow:\s*ellipsis/)
    const dd = rule(/dd\.svelte-test/)!
    expect(dd).toMatch(/white-space:\s*nowrap/)
    expect(dd).toMatch(/flex-direction:\s*column/)
    expect(dd).toMatch(/align-items:\s*flex-end/)
    expect(rule(/dd\.svelte-test small:where\(\.svelte-test\)/)).toMatch(/color:\s*var\(--card-text-2\)/)
  })
})


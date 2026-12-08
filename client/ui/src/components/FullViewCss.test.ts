// @vitest-environment jsdom
// The full view's bar, from its own compiled CSS (jsdom applies the cascade but doesn't lay out).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'

const scope = 'svelte-test'
let src = ''
beforeAll(() => {
  src = readFileSync(resolve(__dirname, 'FullView.svelte'), 'utf8')
  const css = compile(src, { filename: 'FullView.svelte', css: 'external', cssHash: () => scope }).css!.code
  const style = document.createElement('style')
  style.textContent = css
  // the colour tokens, from app.css: computed values resolve var(), so they must be defined
  const app = document.createElement('style')
  app.textContent = readFileSync(resolve(__dirname, '../app.css'), 'utf8')
  document.head.append(app, style)
})

const el = (html: string) => {
  document.body.innerHTML = html.replaceAll('$s', scope)
  return document.body.querySelector<HTMLElement>('[data-probe]')!
}

describe('the full view bar', () => {
  it('wraps what sits between the corner toggles (both side panels open leave little room), never the toggles', () => {
    const controls = el('<div class="bar $s"><div data-probe class="controls $s"></div></div>')
    expect(getComputedStyle(controls).flexWrap).toBe('wrap')
    expect(getComputedStyle(controls).minWidth).toBe('0px')
    const bar = el('<div data-probe class="bar $s"></div>')
    // one row is the height it always was; more rows grow it
    expect(getComputedStyle(bar).minHeight).toBe('52px')
    expect(getComputedStyle(bar).alignItems).toBe('flex-start')
    for (const sel of ['back', 'stop', 'panel-toggle']) {
      const s = getComputedStyle(el(`<div class="bar $s"><button data-probe class="${sel} $s"></button></div>`))
      expect(s.flexShrink, sel).toBe('0')
    }
    expect(getComputedStyle(el('<button data-probe class="stop $s"></button>')).whiteSpace).toBe('nowrap')
  })

  // #63
  it('full screen covers the whole window, over the app but under its dialogs (z 20 and up)', () => {
    const s = getComputedStyle(el('<div data-probe class="full-view screen $s"></div>'))
    expect(s.position).toBe('fixed')
    expect(s.zIndex).toBe('19')
    expect(getComputedStyle(el('<div data-probe class="full-view $s"></div>')).position).not.toBe('fixed')
  })

  it("the chat and full screen buttons are the corner toggles' size and look, and the strip is a panel", () => {
    const tool = getComputedStyle(el('<div class="bar $s"><button data-probe class="tool $s"></button></div>'))
    expect([tool.width, tool.height, tool.flexShrink]).toEqual(['32px', '32px', '0'])
    // read each value at once: a computed style is live, and empty once its element leaves the document
    const on = getComputedStyle(el('<button data-probe class="tool $s" aria-pressed="true"></button>')).backgroundColor
    const toggleOn = getComputedStyle(el('<button data-probe class="panel-toggle $s" aria-pressed="true"></button>')).backgroundColor
    const off = getComputedStyle(el('<button data-probe class="tool $s" aria-pressed="false"></button>')).backgroundColor
    expect(on).toBe(toggleOn)
    expect(on).not.toBe(off)
    const strip = getComputedStyle(el('<aside data-probe class="side-chat $s"></aside>'))
    expect(strip.flexShrink).toBe('0')
    expect(src).toMatch(/\.side-chat \{[^}]*background: var\(--bg-1\)[^}]*border-left: 1px solid var\(--bg-3\)/)
  })

  it('a pressed toggle looks pressed, and still answers a hover', () => {
    const on = getComputedStyle(el('<button data-probe class="panel-toggle $s" aria-pressed="true"></button>')).color
    const off = getComputedStyle(el('<button data-probe class="panel-toggle $s" aria-pressed="false"></button>')).color
    expect(on).not.toBe('')
    expect(on).not.toBe(off)
    // jsdom can't hover: the pressed hover rule exists and changes the pressed background
    expect(src).toMatch(/\.panel-toggle\[aria-pressed='true'\]:hover, \.tool\[aria-pressed='true'\]:hover \{ background: var\(--accent-strong\)/)
  })
})

// #62: the bar under the stream holds the other streams then the people: it scrolls sideways, never wraps or squeezes
describe('the bar under the stream (#62)', () => {
  it('scrolls sideways instead of wrapping, and hides when asked', () => {
    const strip = getComputedStyle(el('<div data-probe class="strip $s"></div>'))
    expect([strip.overflowX, strip.flexWrap, strip.flexShrink]).toEqual(['auto', 'nowrap', '0'])
    expect(getComputedStyle(el('<div data-probe class="strip $s" hidden></div>')).display).toBe('none')
  })

  it("a bar stream is a fixed 16:9 tile that doesn't shrink", () => {
    const tileSrc = readFileSync(resolve(__dirname, 'BarStreamTile.svelte'), 'utf8')
    const css = compile(tileSrc, { filename: 'BarStreamTile.svelte', css: 'external', cssHash: () => scope }).css!.code
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    const s = getComputedStyle(el('<div data-probe class="bar-stream $s"></div>'))
    expect([s.flexGrow, s.flexShrink, s.flexBasis, s.overflow]).toEqual(['0', '0', '160px', 'hidden'])
    expect(tileSrc).toMatch(/\.bar-stream \{[^}]*aspect-ratio: 16 \/ 9/)
    const name = getComputedStyle(el('<span data-probe class="name $s"></span>'))
    expect([name.overflow, name.textOverflow, name.whiteSpace]).toEqual(['hidden', 'ellipsis', 'nowrap'])
  })
})

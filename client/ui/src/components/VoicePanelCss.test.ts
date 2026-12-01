// @vitest-environment jsdom
// The voice stage's controls and header fit a narrow stage, from the compiled CSS (jsdom applies the cascade but
// neither lays out nor evaluates container queries, so those are read from the CSS text). In a browser,
// visual/hit-targets.py checks the click areas themselves at several widths.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'

const scope = 'svelte-test'
let css = ''
beforeAll(() => {
  const src = readFileSync(resolve(__dirname, 'VoicePanel.svelte'), 'utf8')
  css = compile(src, { filename: 'VoicePanel.svelte', css: 'external', cssHash: () => scope }).css!.code
  const style = document.createElement('style')
  style.textContent = css
  const app = document.createElement('style')
  app.textContent = readFileSync(resolve(__dirname, '../app.css'), 'utf8')
  document.head.append(app, style)
})

const el = (html: string) => {
  document.body.innerHTML = html.replaceAll('$s', scope)
  return document.body.querySelector<HTMLElement>('[data-probe]')!
}

describe('the call controls', () => {
  it('never get wider than the stage: the row and its buttons may shrink', () => {
    const controls = el('<div class="bar-wrap $s"><div data-probe class="controls $s"></div></div>')
    expect(getComputedStyle(controls).maxWidth).toBe('100%')
    expect(getComputedStyle(controls).minWidth).toBe('0px')
    expect(getComputedStyle(controls).boxSizing).toBe('border-box')
    for (const cls of ['ctl', 'golive', 'leave']) {
      const s = getComputedStyle(el(`<div class="controls $s"><button data-probe class="${cls} $s"></button></div>`))
      expect(s.flexShrink, cls).toBe('1')
      expect(s.minWidth, cls).toBe('28px')
    }
  })

  it('follow the stage width: the bar is a size container', () => {
    expect(getComputedStyle(el('<div data-probe class="bar-wrap $s"></div>')).containerType).toBe('inline-size')
  })

  it('keep Go Live on one line, and drop its words for its icon when the stage is narrow', () => {
    expect(getComputedStyle(el('<button data-probe class="golive $s"></button>')).whiteSpace).toBe('nowrap')
    const narrow = css.match(/@container \(max-width: 400px\)\s*{([^@]*)}/)?.[1] ?? ''
    expect(narrow).toMatch(/\.golive-label\.svelte-test\s*{\s*display: none/)
    expect(narrow).toMatch(/\.golive\.svelte-test svg\s*{\s*display: block/)
  })
})

describe('the stage header', () => {
  it('lets the name and the status give way (ellipsis) so its buttons stay in the column', () => {
    for (const cls of ['title', 'status']) {
      const s = getComputedStyle(el(`<div class="head $s"><span data-probe class="${cls} $s"></span></div>`))
      expect(s.minWidth, cls).toBe('0px')
      expect(s.textOverflow, cls).toBe('ellipsis')
      expect(s.whiteSpace, cls).toBe('nowrap')
    }
  })
})

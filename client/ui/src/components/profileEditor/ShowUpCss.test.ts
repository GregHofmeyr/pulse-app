// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'

let css = ''
let src = ''
beforeAll(() => {
  src = readFileSync(resolve(__dirname, 'ShowUp.svelte'), 'utf8')
  css = compile(src, { filename: 'ShowUp.svelte', css: 'external' }).css!.code
})
const rule = (sel: string) => css.match(new RegExp(`(?:^|\\}|\\*/)\\s*${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? null

describe('the where-you-show-up CSS', () => {
  it('a_framed_window_exactly_the_cards_width_with_no_headings', () => {
    const r = rule('\\.show-up\\.svelte-\\w+')!
    expect(r).toMatch(/width:\s*min\(100%,\s*var\(--card-w\)\)/)
    expect(r).toMatch(/--k:\s*var\(--card-k\)/)
    expect(r).toMatch(/border:\s*1px solid var\(--line-soft\)/)
    const markup = src.split('<style>')[0]
    expect(markup).not.toMatch(/<h[1-6][\s>]/)
  })
  it('the_sidebar_and_the_chat_have_their_own_surfaces_and_a_line_between (#727)', () => {
    const voice = rule('\\.voice\\.svelte-\\w+')!
    const chat = rule('\\.chat\\.svelte-\\w+')!
    expect(voice).toMatch(/background:\s*var\(--bg-1\)/)
    expect(voice).toMatch(/border-right:\s*1px solid var\(--line-soft\)/)
    expect(chat).toMatch(/background:\s*var\(--bg-2\)/)
  })
  it('names_are_never_wrapped_in_a_clipping_box_and_nothing_animates (#727)', () => {
    // each Name clips itself with room for its font and effect inside its own box; its slot only shrinks
    const who = rule('\\.who\\.svelte-\\w+')!
    expect(who).toMatch(/min-width:\s*0/)
    expect(who).not.toMatch(/overflow/)
    const markup = src.split('<style>')[0]
    for (const tag of markup.match(/<Name\b[^>]*>/g)!) expect(markup.slice(markup.lastIndexOf('<', markup.indexOf(tag) - 1), markup.indexOf(tag))).toMatch(/class="who"/)
    // plain text still ends in an ellipsis
    expect(rule('\\.text\\.svelte-\\w+')).toMatch(/text-overflow:\s*ellipsis/)
    expect(css).not.toMatch(/overflow-clip-margin/)
    expect(css).not.toMatch(/animation|transition/)
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i)
  })
})

// @vitest-environment jsdom
// One scrollbar look for the whole app, from app.css: every scrollable area (lists, the message list,
// settings pages, menus, the emoji picker, modals, the message box, code blocks) gets it, so no
// component styles its own.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

let sheet: CSSStyleSheet
beforeAll(() => {
  // a path, not new URL(…, import.meta.url): under the jsdom environment that URL isn't file:
  const style = document.createElement('style')
  style.textContent = readFileSync(resolve(__dirname, 'app.css'), 'utf8')
  document.head.append(style)
  sheet = style.sheet!
})

const styleRules = (rules: CSSRuleList) => [...rules].filter((r): r is CSSStyleRule => r instanceof CSSStyleRule)
const rule = (selector: string) => {
  const found = styleRules(sheet.cssRules).find((r) => r.selectorText.split(',').map((s) => s.trim()).includes(selector))
  expect(found, `a rule for ${selector}`).toBeDefined()
  return found!.style
}

describe('the global scrollbar', () => {
  it('has its colours as tokens: a translucent thumb (it reads on every surface), brighter on hover', () => {
    const root = rule(':root')
    // --text-3 (#8e92a0) at two opacities, as plain rgb(): no color-mix() for an engine to drop
    expect(root.getPropertyValue('--text-3')).toBe('#8e92a0')
    const alpha = (v: string) => Number(/^rgb\(142 146 160 ?\/ ?(\.\d+)\)$/.exec(v.trim())?.[1])
    const [rest, hover] = [alpha(root.getPropertyValue('--scrollbar-thumb')), alpha(root.getPropertyValue('--scrollbar-thumb-hover'))]
    expect(rest).toBeGreaterThan(0)
    expect(hover).toBeGreaterThan(rest)
    expect(hover).toBeLessThan(1)
  })

  it('WebView2 (Chromium) and WebKitGTK: thin, transparent track, rounded thumb, the same size on hover', () => {
    const bar = rule('::-webkit-scrollbar')
    expect(bar.getPropertyValue('width')).toBe('10px')
    expect(bar.getPropertyValue('height')).toBe('10px') // horizontal ones (code blocks, the full view strip) match
    // the `background` shorthand serializes to its shortest form (`none`), so read the longhands
    for (const sel of ['::-webkit-scrollbar-track', '::-webkit-scrollbar-corner']) {
      expect(rule(sel).getPropertyValue('background-color'), sel).toBe('transparent')
      expect(rule(sel).getPropertyValue('background-image'), sel).toBe('none')
    }
    const thumb = rule('::-webkit-scrollbar-thumb')
    expect(thumb.getPropertyValue('background-color')).toBe('var(--scrollbar-thumb)')
    expect(thumb.getPropertyValue('border-radius')).not.toBe('')
    // a transparent border insets the thumb in its track
    expect(thumb.getPropertyValue('background-clip')).toBe('padding-box')
    const hover = rule('::-webkit-scrollbar-thumb:hover')
    expect(hover.getPropertyValue('background-color')).toBe('var(--scrollbar-thumb-hover)')
    // hover only recolours: no layout shift
    for (const p of ['width', 'height', 'border', 'border-width']) expect(hover.getPropertyValue(p)).toBe('')
    // no arrow buttons
    expect(rule('::-webkit-scrollbar-button').getPropertyValue('display')).toBe('none')
  })

  it('the standard properties only where the -webkit- ones are not supported (Chromium ignores those once these are set)', () => {
    const supports = [...sheet.cssRules].find((r): r is CSSSupportsRule => r instanceof CSSSupportsRule)
    expect(supports?.conditionText.replace(/\s+/g, ' ').trim()).toBe('not selector(::-webkit-scrollbar)')
    const all = styleRules(supports!.cssRules).find((r) => r.selectorText === '*')!.style
    expect(all.getPropertyValue('scrollbar-width')).toBe('thin')
    expect(all.getPropertyValue('scrollbar-color')).toBe('var(--scrollbar-thumb) transparent')
    // and not outside it
    expect(styleRules(sheet.cssRules).some((r) => r.style.getPropertyValue('scrollbar-width') || r.style.getPropertyValue('scrollbar-color'))).toBe(false)
  })

  it('no component styles its own scrollbar', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name))
        else if (/\.(svelte|css)$/.test(e.name) && e.name !== 'app.css') files.push(join(dir, e.name))
      }
    }
    walk(__dirname)
    expect(files.length).toBeGreaterThan(10)
    expect(files.filter((f) => /::-webkit-scrollbar|scrollbar-(width|color)/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(__dirname.length + 1))).toEqual([])
  })
})

describe('motion', () => {
  it('buttons ease colours, opacity and filter only, never a property that moves layout', () => {
    const button = styleRules(sheet.cssRules).filter((r) => r.selectorText.split(',').map((s) => s.trim()).includes('button')).map((r) => r.style.getPropertyValue('transition')).find(Boolean)
    expect(button).toBeDefined()
    const props = button!.split(',').map((t) => t.trim().split(/\s+/)[0])
    expect(props.sort()).toEqual(['background-color', 'border-color', 'color', 'filter', 'opacity'])
  })

  it('reduced motion finishes animations and transitions at once, but leaves the spinners to slow down', () => {
    const media = [...sheet.cssRules].find((r): r is CSSMediaRule => r instanceof CSSMediaRule && /prefers-reduced-motion: ?reduce/.test(r.conditionText))
    expect(media).toBeDefined()
    const all = styleRules(media!.cssRules)[0]
    // serialized as a browser does: the implied `*` is dropped, so `*:not(.spinner)` reads `:not(.spinner)`
    expect(all.selectorText.split(',').map((s) => s.trim())).toContain(':not(.spinner)')
    expect(all.style.getPropertyValue('animation-duration')).toBe('0.01ms')
    expect(all.style.getPropertyPriority('animation-duration')).toBe('important')
    expect(all.style.getPropertyValue('transition-duration')).toBe('0.01ms')
  })

  it('while streaming or unfocused, transitions snap (nothing can be left mid-fade)', () => {
    const pause = styleRules(sheet.cssRules).find((r) => r.selectorText.includes('.streaming *'))!
    expect(pause.selectorText).toContain('.unfocused *')
    expect(pause.style.getPropertyValue('transition')).toBe('none')
    expect(pause.style.getPropertyPriority('transition')).toBe('important')
  })

  it('entrances are switched off, not paused, while streaming or unfocused (paused, they would stay invisible)', () => {
    expect(rule('.pop-in').getPropertyValue('animation')).toMatch(/^pop-in /)
    expect(rule('.fade-in').getPropertyValue('animation')).toMatch(/^fade-in /)
    // …except one that has finished (#156 follow-up): switched back on, it would replay when focus comes back
    for (const sel of ['.streaming .pop-in:not(.entered)', '.streaming .fade-in:not(.entered)', '.unfocused .pop-in:not(.entered)', '.unfocused .fade-in:not(.entered)']) {
      const off = rule(sel)
      expect(off.getPropertyValue('animation'), sel).toBe('none')
      expect(off.getPropertyPriority('animation'), sel).toBe('important')
    }
    // more specific than the `.streaming *` pause, so it wins over it
    const pause = styleRules(sheet.cssRules).find((r) => r.selectorText.includes('.streaming *'))!
    expect(pause.selectorText.split(',').map((s) => s.trim())).toContain('.streaming *')
  })

  it('entrances are off under reduced motion', () => {
    const media = [...sheet.cssRules].filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && /prefers-reduced-motion: ?reduce/.test(r.conditionText))
    const off = media.flatMap((m) => styleRules(m.cssRules)).find((r) => r.selectorText.split(',').map((s) => s.trim()).includes('.pop-in'))
    expect(off?.selectorText).toContain('.fade-in')
    expect(off!.style.getPropertyValue('animation')).toBe('none')
    expect(off!.style.getPropertyPriority('animation')).toBe('important')
  })

  // #845 review: the profile card's grow and the image viewer's dim are CSS animations too: paused on their first
  // frame while you're live they'd leave a 10% card and an undimmed viewer, so they're off then (and under reduced motion)
  it('the card grow and the viewer dim are off, not paused, while live or in the background, and under reduced motion', () => {
    const css = readFileSync(resolve(__dirname, 'app.css'), 'utf8')
    for (const c of ['grow-in', 'scrim-in']) {
      expect(css).toContain(`.streaming .${c}:not(.entered)`)
      expect(css).toContain(`.unfocused .${c}:not(.entered)`)
    }
    expect(css).toMatch(/\.pop-in, \.fade-in, \.grow-in, \.scrim-in \{ animation: none !important; \}/)
  })

  // #845: it slides with lib/motion's slideEdge, which checks "you're live" itself and just shows it then: a CSS
  // animation would be frozen by the .streaming pause, leaving it out of sight
  it('the stream toast, which shows while you are in a game, slides in by script, never a CSS animation', () => {
    const toast = readFileSync(resolve(__dirname, 'components/StreamToast.svelte'), 'utf8')
    expect(toast.match(/class="toast( notice)?"[^>]*in:slideEdge=/g)).toHaveLength(2)
    expect(toast).not.toMatch(/animation:|fade-in|pop-in/)
  })
})

describe('error text', () => {
  it('is --danger-text (readable on every surface); --danger is for fills, borders and the red NEW divider and hang-up icon', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name))
        else if (e.name.endsWith('.svelte')) files.push(join(dir, e.name))
      }
    }
    walk(__dirname)
    const allowed = /^\s*\.(newline|vc-leave) /
    const offenders = files.flatMap((f) =>
      readFileSync(f, 'utf8').split('\n')
        .filter((l) => /(^|[\s;{])color: var\(--danger\)/.test(l) && !allowed.test(l))
        .map((l) => `${f.slice(__dirname.length + 1)}: ${l.trim()}`),
    )
    expect(offenders).toEqual([])
  })
})

describe('shared surfaces', () => {
  it('menus are the raised family-A surface, and an item lightens on hover (a darker hover read as a hole)', () => {
    const surface = rule('.menu-surface')
    expect(surface.getPropertyValue('background')).toBe('var(--surface-menu)')
    expect(surface.getPropertyValue('box-shadow')).toBe('var(--shadow-3)')
    expect(rule('.menu-item:hover:not(:disabled)').getPropertyValue('background')).toBe('var(--bg-4)')
  })

  it('one switch: the checkbox form (Appearance) is the same 44x24 switch as the button form', () => {
    expect(rule('.switch').getPropertyValue('width')).toBe('44px')
    expect(rule('input.switch').getPropertyValue('appearance')).toBe('none')
    expect(rule('input.switch:checked').getPropertyValue('background')).toBe('var(--accent)')
    expect(rule('input.switch:checked::after').getPropertyValue('background')).toBe('var(--on-accent)')
    const appearance = readFileSync(resolve(__dirname, 'components/AppearanceSettings.svelte'), 'utf8')
    expect(appearance).toContain('<input type="checkbox" role="switch" class="switch"')
    expect(appearance).not.toMatch(/input\[role='switch'\]/)
  })

  it('no settings pane shows a native tick box: every checkbox there is the switch (#167)', () => {
    const dir = resolve(__dirname, 'components')
    const panes = readdirSync(dir).filter((f) => /Settings\.svelte$/.test(f))
    expect(panes).toContain('AdvancedSettings.svelte')
    for (const f of panes) {
      const src = readFileSync(resolve(dir, f), 'utf8')
      for (const tag of src.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [])
        expect(tag, `${f}: ${tag}`).toMatch(/role="switch" class="switch"/)
    }
    // a switch that can't be changed yet looks it, and doesn't offer a pointer
    expect(rule('.switch:disabled').getPropertyValue('opacity')).toBe('0.5')
    expect(rule('input.switch:disabled').getPropertyValue('cursor')).toBe('default')
  })

  it('dialogs are a bg-2 panel with a drop shadow', () => {
    const modal = rule('.modal')
    expect(modal.getPropertyValue('background')).toBe('var(--bg-2)')
    expect(modal.getPropertyValue('box-shadow')).toBe('var(--shadow-3)')
  })
})

// #220: one mark for "the call you're in", on a server tab, Home and a conversation row
describe('the call-here mark', () => {
  const css = readFileSync(resolve(__dirname, 'app.css'), 'utf8')
  it('is an accent ring with a speaker badge, on tokens', () => {
    expect(css).toMatch(/\.call-here \{[^}]*box-shadow: 0 0 0 2px var\(--call-gap, var\(--ring\)\), 0 0 0 4px var\(--focus-ring\)/)
    expect(css).toMatch(/\.call-badge \{[^}]*background: var\(--accent\);[^}]*color: var\(--on-accent\)/)
  })
})

describe('the slide-in entrance (quick add, Builds #618)', () => {
  const mediaRules = (cond: string) => [...sheet.cssRules].filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.conditionText.includes(cond)).flatMap((m) => styleRules(m.cssRules))
  it('slides down and fades in over --dur-slow with a slight overshoot, transform and opacity only', () => {
    const s = rule('.slide-in')
    expect(s.getPropertyValue('animation')).toBe('slide-in var(--dur-slow) var(--ease-overshoot)')
    expect(s.getPropertyValue('will-change')).toBe('opacity')
    // the overshoot: a bezier whose second control point passes 1
    const [, y1, , y2] = /--ease-overshoot: cubic-bezier\(([^)]*)\)/.exec(readFileSync(resolve(__dirname, 'app.css'), 'utf8'))![1].split(',').map(Number)
    expect(y1).toBeGreaterThan(1)
    expect(y2).toBe(1)
    const kf = [...sheet.cssRules].find((r): r is CSSKeyframesRule => r instanceof CSSKeyframesRule && r.name === 'slide-in')!
    const from = kf.cssRules[0] as CSSKeyframeRule
    expect([...from.style].sort()).toEqual(['opacity', 'transform'])
    expect(from.style.getPropertyValue('transform')).toMatch(/^translateY\(-\d+px\)$/)
  })

  it('reduced motion: no movement, a fade only (long enough to see, past the global .01ms)', () => {
    const r = mediaRules('prefers-reduced-motion').find((x) => x.selectorText.split(',').map((t) => t.trim()).includes('.slide-in'))!
    expect(r.style.getPropertyValue('animation')).toBe('fade-in var(--dur) var(--ease)')
    expect(r.style.getPropertyPriority('animation')).toBe('important')
  })

  it('off while streaming or unfocused, unless already entered (like pop-in and fade-in)', () => {
    const off = styleRules(sheet.cssRules).find((x) => x.selectorText.includes('.streaming .pop-in:not(.entered)'))!
    expect(off.selectorText).toContain('.streaming .slide-in:not(.entered)')
    expect(off.selectorText).toContain('.unfocused .slide-in:not(.entered)')
  })
})

describe('menu groups and settings groups', () => {
  it("a menu's group lines collapse: never two together, never one at an edge (an item that shows only sometimes)", () => {
    for (const s of ['.menu-surface > .menu-sep:first-child', '.menu-surface > .menu-sep:last-child', '.menu-surface > .menu-sep:has(+ .menu-sep)']) {
      expect(rule(s).display).toBe('none')
    }
  })

  it('a settings group stacks its heading and fields, the heading without its own margin', () => {
    expect(rule('.settings-group').display).toBe('flex')
    expect(rule('.settings-group > .settings-section-title').margin).toBe('0px')
  })
})

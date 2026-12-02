// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armLaunchScreen, FADE_MS, hideLaunchScreen, hideOnPageErrors, LAUNCH_ID, launchScreenBlocksUi, removeLaunchScreen } from './launchScreen'

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8')

describe('launch screen markup (index.html)', () => {
  it('is in the page, hidden from the a11y tree, before the app root', () => {
    expect(html).toMatch(/<div id="launch-screen" aria-hidden="true"/)
    expect(html.indexOf('id="launch-screen"')).toBeLessThan(html.indexOf('id="app"'))
  })
  it('has no background of its own and no inline script', () => {
    const rule = html.match(/#launch-screen \{([^}]*)\}/)![1]
    expect(rule).not.toMatch(/background/)
    expect(rule).toMatch(/position: fixed/)
    expect(html).not.toMatch(/<script(?![^>]*src=)/)
  })
  it('is a window drag region and takes the pointer itself, not its children', () => {
    expect(html).toMatch(/<div id="launch-screen" aria-hidden="true" data-tauri-drag-region>/)
    expect(html).toMatch(/#launch-screen \* \{ pointer-events: none; \}/)
  })
  it('stops taking pointer events once fading (.ls-out)', () => {
    expect(html.match(/#launch-screen\.ls-out \{([^}]*)\}/)![1]).toMatch(/pointer-events: none/)
  })
  it('gives up after 20s in pure CSS, hiding and releasing the pointer', () => {
    expect(html.match(/#launch-screen \{([^}]*)\}/)![1]).toMatch(/animation: ls-giveup 0s linear 20s forwards/)
    const kf = html.match(/@keyframes ls-giveup \{([^}]*\}[^}]*)\}/)![1]
    expect(kf).toMatch(/opacity: 0/)
    expect(kf).toMatch(/visibility: hidden/)
    expect(kf).toMatch(/pointer-events: none/)
  })
  it("hides the app's own boot screen while the splash is up, and the splash comes before #app", () => {
    expect(html).toMatch(/#launch-screen:not\(\.ls-out\) ~ #app \.boot \{ visibility: hidden; animation: ls-boot-hide 20s linear forwards; \}/)
    // ...and the hiding ends at the 20s give-up (CSS only), ending visible
    const kf = html.match(/@keyframes ls-boot-hide \{([^}]*\}[^}]*)\}/)![1]
    expect(kf).toMatch(/0%, 99\.9% \{ visibility: hidden/)
    expect(kf).toMatch(/100% \{ visibility: visible/)
    expect(html.indexOf('id="launch-screen"')).toBeLessThan(html.indexOf('id="app"'))
    // sibling selector matches in the real DOM order, and stops matching once the splash is removed (click-skip)
    document.body.innerHTML = '<div id="launch-screen"></div><div id="app"><div class="boot"></div></div>'
    expect(document.querySelector('#launch-screen:not(.ls-out) ~ #app .boot')).not.toBeNull()
    removeLaunchScreen()
    expect(document.querySelector('#launch-screen:not(.ls-out) ~ #app .boot')).toBeNull()
  })
  it('the logo reveal is done by 0.5s (#750), so a fast start does not cut it off', () => {
    // every reveal animation (not the idle pulse or the give-up), with its per-bar delay: delay + duration <= 0.5s
    const secs = (v: string) => parseFloat(v)
    const rule = (sel: string) => html.match(new RegExp(`#launch-screen ${sel} \\{([^}]*)\\}`))![1]
    const anims = (sel: string) => rule(sel).match(/animation: ([^;]*);/)![1].split(/, (?=ls-)/).map((a) => a.split(' '))
    const end = (a: string[], delay: string) => secs(a[1]) + secs(delay)
    for (const sel of ['\\.ls-bg', '\\.ls-word']) {
      for (const a of anims(sel)) expect(end(a, a.find((x, i) => i > 1 && /^[\d.]+s$/.test(x)) ?? '0s'), sel).toBeLessThanOrEqual(0.5)
    }
    const bar = anims('\\.ls-bar')
    const delays = [...html.matchAll(/animation-delay: ([^;]*);/g)].map((m) => m[1].split(', '))
    expect(delays).toHaveLength(3)
    for (const d of delays) {
      bar.forEach((a, i) => {
        if (a[0] === 'ls-pulse') expect(secs(d[i]), 'pulse waits for the reveal').toBeGreaterThanOrEqual(0.5)
        else expect(end(a, d[i]), a[0]).toBeLessThanOrEqual(0.5)
      })
    }
  })
  it('shows a static logo under prefers-reduced-motion', () => {
    const block = html.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n      \}/)![1]
    expect(block).toMatch(/\.ls-bar/)
    expect(block).toMatch(/animation: none/)
  })
})

describe('hide logic', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = `<div id="${LAUNCH_ID}"></div><div id="app"></div>`
  })
  afterEach(() => vi.useRealTimers())
  const splash = () => document.getElementById(LAUNCH_ID)

  it('fades at once when ready (no waiting for the animation), then removes', () => {
    hideLaunchScreen()
    expect(splash()!.classList.contains('ls-out')).toBe(true)
    vi.advanceTimersByTime(FADE_MS - 1)
    expect(splash()).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(splash()).toBeNull()
  })
  it('a second hide is a no-op', () => {
    hideLaunchScreen()
    hideLaunchScreen()
    vi.advanceTimersByTime(FADE_MS)
    expect(splash()).toBeNull()
  })
  it('a click skips it immediately', () => {
    armLaunchScreen()
    splash()!.click()
    expect(splash()).toBeNull()
  })
  it('the build window removes it at once', () => {
    removeLaunchScreen()
    expect(splash()).toBeNull()
  })
  it('does nothing when there is no splash', () => {
    document.body.innerHTML = ''
    expect(() => {
      hideLaunchScreen()
      removeLaunchScreen()
      armLaunchScreen()
    }).not.toThrow()
  })
})

describe('safety nets', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = `<div id="${LAUNCH_ID}"></div>`
  })
  afterEach(() => vi.useRealTimers())

  it('hides on a page error and on an unhandled rejection', () => {
    hideOnPageErrors()
    window.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(FADE_MS)
    expect(document.getElementById(LAUNCH_ID)).toBeNull()
    document.body.innerHTML = `<div id="${LAUNCH_ID}"></div>`
    window.dispatchEvent(new Event('unhandledrejection'))
    vi.advanceTimersByTime(FADE_MS)
    expect(document.getElementById(LAUNCH_ID)).toBeNull()
  })
  it('hides when an update is installing, an update failed, or boot failed', () => {
    const none = { installing: false, failedUpdate: false, bootError: '' }
    expect(launchScreenBlocksUi(none)).toBe(false)
    expect(launchScreenBlocksUi({ ...none, installing: true })).toBe(true)
    expect(launchScreenBlocksUi({ ...none, failedUpdate: true })).toBe(true)
    expect(launchScreenBlocksUi({ ...none, bootError: 'boom' })).toBe(true)
  })
  it('the early module arms click-skip and error hiding for the main window, removes the splash for the pop-out', async () => {
    vi.resetModules()
    document.body.innerHTML = `<div id="${LAUNCH_ID}"></div>`
    await import('./launchScreenEarly')
    document.getElementById(LAUNCH_ID)!.click()
    expect(document.getElementById(LAUNCH_ID)).toBeNull()

    vi.resetModules()
    document.body.innerHTML = `<div id="${LAUNCH_ID}"></div>`
    window.history.pushState({}, '', '/index.html?window=build')
    await import('./launchScreenEarly')
    expect(document.getElementById(LAUNCH_ID)).toBeNull()
    window.history.pushState({}, '', '/')
  })
})

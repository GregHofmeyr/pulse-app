// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armLaunchScreen, FADE_MS, hideLaunchScreen, LAUNCH_ID, removeLaunchScreen } from './launchScreen'

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8')

describe('launch screen markup (index.html)', () => {
  it('is in the page, hidden from the a11y tree, before the app root', () => {
    expect(html).toMatch(/<div id="launch-screen" aria-hidden="true">/)
    expect(html.indexOf('id="launch-screen"')).toBeLessThan(html.indexOf('id="app"'))
  })
  it('has no background of its own and no inline script', () => {
    const rule = html.match(/#launch-screen \{([^}]*)\}/)![1]
    expect(rule).not.toMatch(/background/)
    expect(rule).toMatch(/position: fixed/)
    expect(html).not.toMatch(/<script(?![^>]*src=)/)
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

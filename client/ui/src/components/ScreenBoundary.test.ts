// @vitest-environment jsdom
import { createRawSnippet, flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const uiLog = vi.fn()
// strict: a function the fallback (or its dialog) starts calling must be mocked here, or the test fails naming it
vi.mock('../lib/tauri', async () => {
  const { strictApi } = await import('../lib/testTauri')
  return { api: strictApi({
    uiLog: (...a: unknown[]) => uiLog(...a),
    // ReportBug asks for a saved mic sample on mount (#584)
    micSampleSaved: () => Promise.resolve(null),
  }), errorText: String }
})

// #795: a test can make the fallback's Report a bug dialog throw from an effect after it mounts
const trap = vi.hoisted(() => ({ reportBug: false }))
vi.mock('./ReportBug.svelte', async (importOriginal) => {
  const real = (await importOriginal<typeof import('./ReportBug.svelte')>()).default
  const Trap = (await import('./ReportBugTrapHarness.test.svelte')).default as unknown as typeof real
  // a Svelte 5 component is a function of (anchor, props)
  return { default: (...a: Parameters<typeof real>) => (trap.reportBug ? Trap : real)(...a) }
})

import ScreenBoundary from './ScreenBoundary.svelte'
import Harness from './ScreenBoundaryHarness.test.svelte'

const alert = () => document.querySelector('[role="alert"]')
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!

// #132: a throw while showing a screen, or while switching screens (a sign-out tearing the Shell down left the
// window half-dead until a restart), shows "Something went wrong" with a Reload, and the error reaches the log.
describe('ScreenBoundary', () => {
  let cmp: ReturnType<typeof mount> | undefined
  const reload = vi.fn()
  const realLocation = window.location
  beforeEach(() => {
    document.body.innerHTML = '<div id="launch-screen"></div>'
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, reload } })
  })
  afterEach(() => {
    if (cmp) unmount(cmp)
    cmp = undefined
    uiLog.mockClear()
    reload.mockClear()
    trap.reportBug = false
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
    document.body.innerHTML = ''
  })

  function failingChild() {
    const children = createRawSnippet(() => ({
      render: () => {
        throw new TypeError('activeChannel is undefined')
      },
    }))
    cmp = mount(ScreenBoundary, { target: document.body, props: { children } })
    flushSync()
  }

  it('shows the fallback for a child that throws, logs it, hides the launch screen, and Reload reloads the page', () => {
    failingChild()

    expect(alert()?.querySelector('h1')?.textContent).toBe('Something went wrong')
    expect(uiLog).toHaveBeenCalledTimes(1)
    expect(uiLog.mock.calls[0][0]).toMatch(/^boundary screen: TypeError: activeChannel is undefined/)
    expect(uiLog.mock.calls[0][1]).toBe('warn')
    expect(document.getElementById('launch-screen')?.classList.contains('ls-out')).toBe(true)

    // a full reload, never a re-mount: a half-run teardown may have left the Shell's listeners running
    button('Reload').click()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('opens Report a bug from the fallback (save-only when signed out)', () => {
    failingChild()
    button('Report a bug').click()
    flushSync()
    expect(document.querySelector('[role="dialog"][aria-label="Report a bug"]')).not.toBeNull()
    expect(document.querySelector('[role="radiogroup"], [aria-label="Report type"]')).toBeNull()
  })

  // #795: errors from inside a boundary's own `failed` snippet go back to that boundary, which re-renders the
  // fallback, which throws again: a microtask loop that froze the window. A broken dialog closes and leaves Reload.
  it('a Report a bug dialog that throws closes and leaves Reload, not a frozen window', async () => {
    failingChild()
    trap.reportBug = true
    button('Report a bug').click()
    flushSync()
    await new Promise((r) => setTimeout(r, 0)) // a microtask loop never lets this macrotask run

    expect(alert()?.querySelector('h1')?.textContent).toBe('Something went wrong')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(button('Report a bug')).toBeUndefined()
    button('Reload').click()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(uiLog.mock.calls[1][0]).toMatch(/^boundary report: TypeError: api.micSampleSaved is not a function/)
  })

  it('shows the screen untouched when nothing throws', () => {
    const children = createRawSnippet(() => ({ render: () => '<p class="shell-ok">Shell</p>' }))
    cmp = mount(ScreenBoundary, { target: document.body, props: { children } })
    flushSync()
    expect(document.querySelector('.shell-ok')).not.toBeNull()
    expect(uiLog).not.toHaveBeenCalled()
  })

  describe('around the screen switch, as in App', () => {
    type H = { signOut: () => Promise<void>; signIn: () => void }
    function app(trap: { render: boolean; teardown: boolean }) {
      cmp = mount(Harness, { target: document.body, props: { trap } })
      flushSync()
      expect(document.querySelector('.shell')?.textContent).toBe('C1')
      return cmp as unknown as H
    }

    // A boundary inside the Shell's own branch is torn down with it and skipped (the #132 hole); this one outlives it.
    it('catches a throw from the Shell tearing down at sign-out, and Reload reloads the page', async () => {
      const h = app({ render: false, teardown: true })
      await h.signOut()
      flushSync()
      expect(alert()?.querySelector('h1')?.textContent).toBe('Something went wrong')
      expect(uiLog.mock.calls[0][0]).toMatch(/^boundary screen: TypeError: teardown failed/)
      expect(document.getElementById('launch-screen')?.classList.contains('ls-out')).toBe(true)

      expect(document.querySelector('.shell')).toBeNull()

      button('Reload').click()
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('signs out cleanly when nothing throws', async () => {
      const h = app({ render: false, teardown: false })
      await h.signOut()
      flushSync()
      expect(alert()).toBeNull()
      expect(uiLog).not.toHaveBeenCalled()
      expect(document.querySelector('.login')).not.toBeNull()
    })

    it("catches a throw in the Shell's first render after signing in", async () => {
      const trap = { render: false, teardown: false }
      const h = app(trap)
      await h.signOut()
      flushSync()
      trap.render = true
      h.signIn()
      flushSync()
      expect(alert()).not.toBeNull()
      expect(uiLog.mock.calls[0][0]).toMatch(/^boundary screen: TypeError: first render failed/)
      expect(document.querySelector('.shell')).toBeNull()
    })
  })
})

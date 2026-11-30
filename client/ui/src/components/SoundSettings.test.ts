// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }))

import SoundSettings from './SoundSettings.svelte'
import { RINGTONES, SOUND_SETS } from '../lib/voiceui'

const LABELS = ['Classic', 'Two-step · Bright', 'Two-step · Warm', 'Two-step · Deep', 'Minimal · Soft', 'Minimal · Wood', 'Minimal · Glass', 'Goofy']
let cmp: ReturnType<typeof mount> | undefined
const show = () => {
  cmp = mount(SoundSettings, { target: document.body })
  flushSync()
}
const radios = () => [...document.querySelectorAll<HTMLElement>('[role=radiogroup][aria-label="Sound set"] [role=radio]')]
const radio = (label: string) => radios().find((r) => r.textContent?.includes(label))!
const stored = () => JSON.parse(localStorage.getItem('pulse.sounds') ?? 'null')
const plays = () => invoke.mock.calls.filter(([c]) => c === 'play_sound').map(([, a]) => a as Record<string, unknown>)

beforeEach(() => {
  vi.useFakeTimers()
  invoke.mockClear()
  localStorage.clear()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('SoundSettings', () => {
  it('renders the 8 sets with Classic checked by default', () => {
    show()
    expect(radios().length).toBe(8)
    expect(radios().map((r, i) => r.textContent?.includes(LABELS[i]))).toEqual(Array(8).fill(true))
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', ...Array(7).fill('false')])
    expect(document.querySelector('h3')?.textContent).toBe('Sounds')
  })

  it('clicking a row selects and saves it', () => {
    show()
    radio('Two-step · Warm').click()
    flushSync()
    expect(radio('Two-step · Warm').getAttribute('aria-checked')).toBe('true')
    expect(radio('Classic').getAttribute('aria-checked')).toBe('false')
    expect(stored().set).toBe('twostep-warm')
  })

  it('Space and Enter on a row select it', () => {
    show()
    radio('Minimal · Wood').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    flushSync()
    expect(stored().set).toBe('minimal-wood')
    radio('Goofy').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    flushSync()
    expect(stored().set).toBe('goofy')
  })

  it('the preview button plays the set at once and leaves the selection alone', () => {
    show()
    document.querySelector<HTMLButtonElement>('button[aria-label="Preview Goofy"]')!.click()
    expect(plays()[0]).toMatchObject({ set: 'goofy', name: 'join' })
    flushSync()
    expect(radio('Classic').getAttribute('aria-checked')).toBe('true')
    expect(stored()).toBeNull()
  })

  it('leaves volumes to the Volume mixer: no sound volume slider or per-sound switches here', () => {
    show()
    expect(document.querySelector('input[type=range]')).toBeNull()
    expect(document.querySelector('button.switch')).toBeNull()
    // the pointer to the mixer is the heading's tooltip (#756), not a footer line
    expect(document.querySelector('button[aria-label="About sound volumes"]')?.getAttribute('data-tip')).toContain('Volume mixer')
    expect(document.querySelector('.hint')).toBeNull()
  })

  it('unmounting stops a running preview', () => {
    show()
    document.querySelector<HTMLButtonElement>('button[aria-label="Preview Classic"]')!.click()
    expect(plays().length).toBe(1)
    unmount(cmp!)
    cmp = undefined
    vi.advanceTimersByTime(5000)
    expect(plays().length).toBe(1)
  })

  it('is a roving-tabindex radiogroup: one tab stop, arrows select, save, focus and wrap', () => {
    show()
    expect(radios().filter((r) => r.tabIndex === 0).length).toBe(1)
    expect(radio('Classic').tabIndex).toBe(0)
    const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
    key(radio('Classic'), 'ArrowDown')
    flushSync()
    expect(radio('Two-step · Bright').getAttribute('aria-checked')).toBe('true')
    expect(stored().set).toBe('twostep-bright')
    expect(document.activeElement).toBe(radio('Two-step · Bright'))
    expect(radios().filter((r) => r.tabIndex === 0)).toEqual([radio('Two-step · Bright')])
    key(radio('Two-step · Bright'), 'ArrowUp')
    flushSync()
    key(radio('Classic'), 'ArrowUp')
    flushSync()
    expect(stored().set).toBe('goofy')
    expect(document.activeElement).toBe(radio('Goofy'))
    key(radio('Goofy'), 'ArrowRight')
    flushSync()
    expect(stored().set).toBe('classic')
  })

  it('ArrowLeft from Classic wraps to Goofy: selected, saved and focused', () => {
    show()
    radio('Classic').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    flushSync()
    expect(radio('Goofy').getAttribute('aria-checked')).toBe('true')
    expect(radio('Classic').getAttribute('aria-checked')).toBe('false')
    expect(stored().set).toBe('goofy')
    expect(document.activeElement).toBe(radio('Goofy'))
  })

  it('a key named like an Object.prototype member does nothing and does not throw', () => {
    show()
    const errors: unknown[] = []
    const onError = (e: ErrorEvent) => {
      errors.push(e.error)
      e.preventDefault()
    }
    window.addEventListener('error', onError)
    try {
      for (const k of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
        const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
        radio('Classic').dispatchEvent(ev)
        flushSync()
        expect(ev.defaultPrevented, k).toBe(false)
      }
    } finally {
      window.removeEventListener('error', onError)
    }
    expect(errors).toEqual([])
    expect(stored()).toBeNull()
    expect(radio('Classic').getAttribute('aria-checked')).toBe('true')
  })

  it('names each radio by its label and describes it with the blurb', () => {
    show()
    const r = radio('Goofy')
    expect(r.getAttribute('aria-label')).toBe('Goofy')
    const desc = document.getElementById(r.getAttribute('aria-describedby')!)
    expect(desc?.textContent).toBe(SOUND_SETS.find((s) => s.id === 'goofy')!.blurb)
    expect(new Set(radios().map((x) => x.getAttribute('aria-describedby'))).size).toBe(8)
    // one line each (#754): the blurb is read out, and on hover it's the pick's tooltip, not a second line
    expect(desc?.classList.contains('sr-only')).toBe(true)
    expect(r.getAttribute('data-tip')).toBe(desc?.textContent)
  })
})

describe('SoundSettings: ringtone (#174)', () => {
  const tones = () => [...document.querySelectorAll<HTMLElement>('[role=radiogroup][aria-label="Ringtone"] [role=radio]')]
  const tone = (label: string) => tones().find((r) => r.getAttribute('aria-label') === label)!

  it('lists the four ringtones under their own heading, Classic checked by default', () => {
    show()
    expect(tones().map((r) => r.getAttribute('aria-label'))).toEqual(RINGTONES.map((r) => r.label))
    expect(tones().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect([...document.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Sounds', 'Ringtone'])
    expect(radios()).toHaveLength(8)
  })

  it('choosing one saves it on this device and leaves the sound set alone', () => {
    show()
    radio('Goofy').click()
    flushSync()
    tone('Chiptune').click()
    flushSync()
    expect(tone('Chiptune').getAttribute('aria-checked')).toBe('true')
    expect(stored()).toMatchObject({ set: 'goofy', ringtone: 'chiptune' })
    expect(radio('Goofy').getAttribute('aria-checked')).toBe('true')
  })

  it('arrow keys move through the ringtones, wrapping, with one tab stop', () => {
    show()
    expect(tones().filter((r) => r.tabIndex === 0)).toEqual([tone('Classic')])
    tone('Classic').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    flushSync()
    expect(stored().ringtone).toBe('phone')
    expect(document.activeElement).toBe(tone('Classic phone'))
  })

  it('▶ plays one ring of that ringtone without choosing it', () => {
    show()
    document.querySelector<HTMLButtonElement>('button[aria-label="Preview ringtone Marimba"]')!.click()
    expect(plays()).toEqual([expect.objectContaining({ name: 'ringing', ringtone: 'marimba' })])
    flushSync()
    expect(tone('Classic').getAttribute('aria-checked')).toBe('true')
    expect(stored()).toBeNull()
  })

  it('a ringtone saved before stays checked', () => {
    localStorage.setItem('pulse.sounds', JSON.stringify({ set: 'classic', ringtone: 'marimba' }))
    show()
    expect(tone('Marimba').getAttribute('aria-checked')).toBe('true')
  })
})

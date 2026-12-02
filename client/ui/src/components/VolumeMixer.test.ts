// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sound } from '../lib/protocol/Sound'

const invoke = vi.hoisted(() => vi.fn(async (_c: string, _a?: unknown): Promise<unknown> => undefined))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import VolumeMixer from './VolumeMixer.svelte'
import { defaultMixer, mixGain } from '../lib/mixer'
import { mixer, reloadMixer } from '../lib/mixer.svelte'
import { reloadMixerCollapsed } from '../lib/mixerCollapsed.svelte'
import { setSoundboardVolume } from '../lib/soundboard.svelte'
import { app } from '../lib/store.svelte'
import { emptyState, type AppState } from '../lib/state'

const me = { id: 'ME', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const snd = (id: string, name: string): Sound => ({
  id, server_id: 'S1', name, emoji: null, emoji_id: null, media_hash: 'h' + id, volume: 120, duration_ms: 1000, added_by: null,
  created_at: '2026-10-01T00:00:00.000Z', plays: 0,
})
function withSounds(sounds: Sound[]) {
  app.state = {
    ...emptyState(), me,
    servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
    members: { S1: [{ user: me }] } as unknown as AppState['members'],
    sounds: Object.fromEntries(sounds.map((s) => [s.id, s])),
  } as AppState
}

let cmp: ReturnType<typeof mount> | undefined
const show = () => {
  cmp = mount(VolumeMixer, { target: document.body })
  flushSync()
}
const slider = (label: string) => document.querySelector<HTMLInputElement>(`input[type=range][aria-label="${label}"]`)!
const move = (label: string, v: number) => {
  const r = slider(label)
  r.value = String(v)
  r.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const calls = (c: string) => invoke.mock.calls.filter((x) => x[0] === c).map((x) => x[1])
const stored = () => JSON.parse(localStorage.getItem('pulse.mixer')!)
const section = (title: string) => [...document.querySelectorAll<HTMLElement>('.mix-section')].find((s) => s.querySelector('h4')?.textContent === title)!

beforeEach(() => {
  localStorage.clear()
  reloadMixer()
  reloadMixerCollapsed()
  invoke.mockClear()
  withSounds([])
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

describe('VolumeMixer', () => {
  it('shows the sections in order under one heading', () => {
    show()
    expect(document.querySelector('h3')?.textContent).toBe('Volume mixer')
    expect([...document.querySelectorAll('.mix-section h4')].map((h) => h.textContent)).toEqual(
      ['Calls', 'Call sounds', 'Stream sounds', 'Notifications', 'Media'])
  })

  it('every notch is a labelled slider showing its percent; masters for all but Media', () => {
    show()
    for (const l of ['Calls', 'Call sounds', 'Stream sounds', 'Notifications']) {
      const r = slider(`${l} volume`)
      expect([r.min, r.max, r.value]).toEqual(['0', '200', '100'])
    }
    expect(slider('Media volume')).toBeNull()
    for (const l of ['Voices', 'Streams', 'Soundboard', 'Join', 'Leave', 'Mute', 'Unmute', 'Deafen', 'Undeafen', 'Talking while muted',
      'Someone goes live', 'A stream ends', 'Message ding', 'Badge unlocked']) {
      expect(slider(l).max, l).toBe('200')
    }
    expect(slider('Clips').max).toBe('100')
    expect(slider('Join').getAttribute('aria-valuetext')).toBe('100%')
  })

  it('moving a slider saves it and shows the new percent; 0 reads as off', () => {
    show()
    move('Call sounds volume', 35)
    expect(stored().callSounds.master).toBe(35)
    expect(section('Call sounds').textContent).toContain('35%')
    move('Message ding', 0)
    expect(stored().notifications.message).toBe(0)
    expect(slider('Message ding').getAttribute('aria-valuetext')).toBe('Off')
  })

  it('Calls sliders reach the core', () => {
    show()
    move('Voices', 60)
    expect(calls('set_call_mix')).toEqual([{ callsPercent: 100, voicesPercent: 60, streamsPercent: 100 }])
  })

  it('▶ plays a sound at its section × its own level', () => {
    show()
    move('Call sounds volume', 50)
    move('Join', 150)
    button('Test Join').click()
    expect(calls('play_sound')).toEqual([{ name: 'join', set: 'classic', volume: mixGain(50, 150), output: null }])
  })

  it('Talking while muted (#252) sits with the call sounds, after Undeafen, and ▶ plays its double ding', () => {
    show()
    const names = [...section('Call sounds').querySelectorAll('.row .name')].map((e) => e.textContent)
    expect(names).toEqual(['Join', 'Leave', 'Mute', 'Unmute', 'Deafen', 'Undeafen', 'Talking while muted', 'Ringing'])
    move('Call sounds volume', 50)
    move('Talking while muted', 150)
    button('Test Talking while muted').click()
    expect(calls('play_sound')).toEqual([{ name: 'muted_talk', set: 'classic', volume: mixGain(50, 150), output: null }])
    move('Talking while muted', 0)
    expect(stored().callSounds.muted_talk).toBe(0)
    expect(slider('Talking while muted').getAttribute('aria-valuetext')).toBe('Off')
  })

  it('Picker wheel result (#271) sits in Notifications after the tick, and ▶ plays its chime', () => {
    show()
    const names = [...section('Notifications').querySelectorAll('.row .name')].map((e) => e.textContent)
    expect(names).toEqual(['Message ding', 'Badge unlocked', 'Picker wheel tick', 'Picker wheel result'])
    move('Notifications volume', 50)
    move('Picker wheel result', 150)
    button('Test Picker wheel result').click()
    expect(calls('play_sound')).toEqual([{ name: 'wheel_result', set: 'classic', volume: mixGain(50, 150), output: null }])
    move('Picker wheel result', 0)
    expect(stored().notifications.wheel_result).toBe(0)
  })

  it('▶ on Ringing plays one ring at Call sounds × Ringing (#50)', () => {
    show()
    move('Call sounds volume', 50)
    move('Ringing', 120)
    button('Test Ringing').click()
    expect(calls('play_sound')).toEqual([{ name: 'ringing', set: 'classic', volume: mixGain(50, 120), output: null, ringtone: 'classic' }])
  })

  it('a test button is disabled while its level is off', () => {
    withSounds([snd('a', 'Airhorn')])
    show()
    move('Badge unlocked', 0)
    expect(button('Test Badge unlocked').disabled).toBe(true)
    expect(button('Test Badge unlocked').dataset.tip).toBe('Off')
    expect(button('Test Message ding').disabled).toBe(false)
    move('Notifications volume', 0)
    expect(button('Test Message ding').disabled).toBe(true)
    expect(button('Test Soundboard').disabled).toBe(false)
    move('Calls volume', 0)
    expect(button('Test Soundboard').disabled).toBe(true)
  })

  it('only sound notches and Soundboard have a test button', () => {
    show()
    expect(button('Test Voices')).toBeNull()
    expect(button('Test Streams')).toBeNull()
    expect(button('Test Clips')).toBeNull()
    expect(button('Test Someone goes live')).not.toBeNull()
  })

  it('▶ Soundboard plays the first sound at Calls × Soundboard, and is disabled with no sounds', () => {
    show()
    expect(button('Test Soundboard').disabled).toBe(true)
    unmount(cmp!)
    withSounds([snd('b', 'Bruh'), snd('a', 'Airhorn')])
    show()
    move('Calls volume', 80)
    move('Soundboard', 140)
    button('Test Soundboard').click()
    expect(calls('soundboard_play')).toEqual([{ hash: 'ha', callsPercent: 80, soundboardPercent: 140, soundPercent: 120, output: null, soundId: null, player: null }])
  })

  it('Join sounds (#121) sits in Calls after Soundboard; ▶ plays your own join sound at Calls × Join sounds', () => {
    withSounds([snd('b', 'Bruh'), snd('a', 'Airhorn')])
    app.state = { ...app.state, members: { S1: [{ user: me, nickname: null, join_sound: 'b' }] } } as AppState
    show()
    const rows = [...section('Calls').querySelectorAll('.row .name')].map((n) => n.textContent)
    expect(rows).toEqual(['Voices', 'Streams', 'Soundboard', 'Join sounds'])
    move('Calls volume', 80)
    move('Join sounds', 150)
    expect(stored().calls.join_sounds).toBe(150)
    button('Test Join sounds').click()
    expect(calls('soundboard_play')).toEqual([{ hash: 'hb', callsPercent: 80, soundboardPercent: 150, soundPercent: 120, output: null, soundId: null, player: null }])
    move('Join sounds', 0)
    expect(slider('Join sounds').getAttribute('aria-valuetext')).toBe('Off')
    expect(button('Test Join sounds').disabled).toBe(true)
    expect(calls('set_call_mix').every((c) => !JSON.stringify(c).includes('150')), 'not a core level').toBe(true)
  })

  it('Reset to defaults puts back only that section', () => {
    show()
    move('Voices', 10)
    move('Leave', 0)
    move('Clips', 30)
    section('Call sounds').querySelector<HTMLButtonElement>('button.reset')!.click()
    flushSync()
    expect(stored().callSounds).toEqual(defaultMixer().callSounds)
    expect(slider('Leave').value).toBe('100')
    expect(stored().calls.voices).toBe(10)
    expect(stored().media.clips).toBe(30)
    section('Media').querySelector<HTMLButtonElement>('button.reset')!.click()
    flushSync()
    expect(slider('Clips').value).toBe('100')
  })

  it('the Reset buttons say which section they reset', () => {
    show()
    expect(button('Reset Calls to defaults')).not.toBeNull()
    expect(button('Reset Media to defaults')).not.toBeNull()
  })

  it('stays in step with the soundboard popover’s slider', () => {
    show()
    setSoundboardVolume(45)
    flushSync()
    expect(slider('Soundboard').value).toBe('45')
    move('Soundboard', 170)
    expect(mixer.calls.soundboard).toBe(170)
  })
})

describe('VolumeMixer collapsible sections (#164)', () => {
  const toggle = (title: string) => section(title).querySelector<HTMLButtonElement>('h4 button')!
  const body = (title: string) => document.getElementById(toggle(title).getAttribute('aria-controls')!)!

  const others = ['Call sounds', 'Stream sounds', 'Notifications', 'Media']

  it('only Calls starts open (#755), every section with a chevron toggle in its heading', () => {
    show()
    expect(toggle('Calls').getAttribute('aria-expanded')).toBe('true')
    expect(body('Calls').inert).toBe(false)
    for (const t of others) {
      expect(toggle(t).getAttribute('aria-expanded'), t).toBe('false')
      expect(body(t).inert, t).toBe(true)
    }
    for (const t of ['Calls', ...others]) expect(toggle(t).querySelector('svg'), t).not.toBeNull()
  })

  it('a saved choice beats the default (#755): someone who had everything open keeps it open', () => {
    localStorage.setItem('pulse.mixerCollapsed', '[]')
    reloadMixerCollapsed()
    show()
    for (const t of ['Calls', ...others]) expect(body(t).inert, t).toBe(false)
  })

  it('collapsing hides only its rows; the master slider and Reset stay in the header', () => {
    show()
    toggle('Calls').click()
    flushSync()
    expect(toggle('Calls').getAttribute('aria-expanded')).toBe('false')
    expect(body('Calls').inert).toBe(true)
    expect(body('Calls').contains(slider('Voices'))).toBe(true)
    expect(slider('Calls volume').closest('[inert]')).toBeNull()
    expect(button('Reset Calls to defaults').closest('[inert]')).toBeNull()
    expect(body('Call sounds').inert).toBe(true)
    toggle('Calls').click()
    flushSync()
    expect(body('Calls').inert).toBe(false)
  })

  it('a section folds with a height animation (#181): its rows close to nothing, then hide from everyone', () => {
    const css = readFileSync(resolve(__dirname, 'VolumeMixer.svelte'), 'utf8')
    expect(css).toMatch(/\.rows \{[^}]*display: grid;[^}]*grid-template-rows: 1fr;[^}]*transition: grid-template-rows var\(--dur\) var\(--ease\)/)
    expect(css).toMatch(/\.rows\.shut \{[^}]*grid-template-rows: 0fr;[^}]*visibility: hidden;[^}]*visibility var\(--dur\) step-end/)
    expect(css).toMatch(/\.fold-inner \{[^}]*min-height: 0;[^}]*overflow: hidden;/)
    show()
    toggle('Calls').click()
    flushSync()
    expect(body('Calls').classList.contains('shut')).toBe(true)
  })

  it('a section title gets its whole column (#755): the fold button may bleed into its own negative margins', () => {
    const css = readFileSync(resolve(__dirname, 'VolumeMixer.svelte'), 'utf8')
    // margin -6px each side: capped at 100% the padding ate 12px of the title and "Stream sounds" read "Stream soun…"
    expect(css).toMatch(/\.fold \{[^}]*max-width: calc\(100% \+ 12px\);[^}]*margin: -4px -6px;/)
    // the head's and the rows' name columns stay the same width, so the master slider lines up with the ones below it
    const col = (sel: string) => css.match(new RegExp(`\\.${sel} \\{[^}]*grid-template-columns: (minmax\\(0, [\\d.]+rem\\))`))?.[1]
    expect(col('head')).toBe('minmax(0, 10rem)')
    expect(col('row')).toBe(col('head'))
  })

  it('remembers which sections are open and closed on this device', () => {
    show()
    toggle('Media').click()
    toggle('Calls').click()
    flushSync()
    unmount(cmp!)
    cmp = undefined
    reloadMixerCollapsed()
    show()
    expect(body('Media').inert).toBe(false)
    expect(body('Calls').inert).toBe(true)
    expect(body('Stream sounds').inert).toBe(true)
  })

  it('a garbled saved value falls back to the default', () => {
    localStorage.setItem('pulse.mixerCollapsed', '{nope')
    reloadMixerCollapsed()
    show()
    expect(body('Calls').inert).toBe(false)
    expect(body('Media').inert).toBe(true)
  })
})

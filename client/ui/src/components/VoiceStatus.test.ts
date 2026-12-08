// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
let emit: (e: unknown) => void = () => {}
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_: string, cb: (e: { payload: unknown }) => void) => {
    emit = (payload) => cb({ payload })
    return () => {}
  },
}))

import VoiceStatus from './VoiceStatus.svelte'
import { app } from '../lib/store.svelte'
import { applyReady, emptyState } from '../lib/state'
import { startVoiceListening, voice, voiceApi } from '../lib/voice.svelte'
import { windowFocus } from '../lib/windowFocus.svelte'
import type { Ready } from '../lib/protocol/Ready'

const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const ready: Ready = {
  me,
  servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
  channels: [
    { id: 'V1', server_id: 'S1', kind: 'voice', name: 'Lounge', position: 0 },
    { id: 'V2', server_id: 'S1', kind: 'voice', name: 'Games', position: 1 },
  ],
  members: [{ server_id: 'S1', members: [{ user: me, nickname: null }] }],
  dm_members: [], voice: [], people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [],
}
const link = { kind: 'link', rtt_ms: 150, jitter_ms: 4, loss_pct: 0, transport: 'udp', server: 'voice.example.test', version: '1.0.0', history: [[1000, 150]] }

let cmp: ReturnType<typeof mount> | undefined
const watchCalls = () => invoke.mock.calls.filter((c) => c[0] === 'watch_voice_link').map((c) => c[1])

function connect() {
  emit({ kind: 'state', channel_id: 'V1', connection: 'connected', controls: { muted: false, deafened: false } })
  emit({ kind: 'stage', stage: 'connected', attempt: null })
  flushSync()
}

beforeEach(async () => {
  await startVoiceListening()
  invoke.mockReset()
  invoke.mockResolvedValue(undefined)
  app.state = applyReady(emptyState(), ready)
  voice.channelId = null
  voice.joining = null
  voice.leaving = null
  voice.joinFailed = null
  voice.stage = { stage: 'disconnected', attempt: null }
  voice.link = null
  voice.connection = 'disconnected'
  voice.micSilent = false
  voice.echoDetected = false
  voice.echoHintDismissed = false
  voice.micQuiet = false
  voice.quietHintDismissed = false
  voice.healGaveUp = false
  voice.healHintDismissed = false
  localStorage.removeItem('pulse.audio')
  voice.deviceGaps = { input: null, output: null }
  voice.micError = null
  voice.ended = null
  voice.disconnectedBy = null
  windowFocus.focused = true
  cmp = mount(VoiceStatus, { target: document.body })
  flushSync()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const trigger = () => document.querySelector<HTMLButtonElement>('button[data-voice-status-trigger]')

async function open() {
  connect()
  trigger()!.click()
  flushSync()
  await tick()
  await new Promise((r) => setTimeout(r)) // clickOutside arms its listeners a macrotask after mount
}

describe('VoiceStatus', () => {
  it('shows_nothing_when_not_in_voice', () => {
    expect(document.querySelector('.vc')).toBeNull()
  })

  it('shows_the_stage_while_joining', () => {
    voice.joining = 'V1'
    voice.stage = { stage: 'connecting', attempt: null }
    flushSync()
    expect(document.body.textContent).toContain('Connecting to voice')
    expect(document.body.textContent).toContain('Lounge')
    expect(trigger()).toBeNull()
    expect(document.querySelector('.vc-text strong.warn')).not.toBeNull()
  })

  it('connected_becomes_a_button_that_opens_the_panel', async () => {
    connect()
    expect(trigger()).not.toBeNull()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    trigger()!.click()
    flushSync()
    await tick()
    expect(document.querySelector('[role=dialog][aria-label="Connection details"]')).not.toBeNull()
    expect(invoke).toHaveBeenCalledWith('watch_voice_link', { on: true })
  })

  it('closing_the_panel_stops_link_polling', async () => {
    await open()
    invoke.mockClear()
    document.querySelector('[role=dialog]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    flushSync()
    await tick()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(watchCalls()).toEqual([{ on: false }])
  })

  it('unfocused_window_stops_link_polling', async () => {
    await open()
    invoke.mockClear()
    windowFocus.focused = false
    flushSync()
    expect(watchCalls()).toEqual([{ on: false }])
    windowFocus.focused = true
    flushSync()
    expect(watchCalls()).toEqual([{ on: false }, { on: true }])
  })

  it('failed_join_shows_retry', async () => {
    voice.joinFailed = { channelId: 'V1', error: "couldn't connect to voice: x" }
    flushSync()
    expect(document.body.textContent).toContain("couldn't connect to voice: x")
    const retry = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Retry'))!
    retry.click()
    flushSync()
    expect(invoke).toHaveBeenCalledWith('join_voice', expect.objectContaining({ channelId: 'V1' }))
  })

  it('values_are_coloured_by_level', async () => {
    await open()
    emit(link)
    flushSync()
    expect(document.querySelector('.ping')?.classList.contains('warn')).toBe(true)
    expect(document.querySelector('.ping')?.textContent).toContain('150')
    expect(document.querySelector('.jitter')?.classList.contains('good')).toBe(true)
  })

  it('copy_details_writes_the_report_text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await open()
    emit(link)
    flushSync()
    ;[...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Copy details'))!.click()
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Ping: 150 ms'))
  })
})

const esc = (el: Element, init: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }))

describe('VoiceStatus panel behaviour', () => {
  it('opening_moves_focus_into_the_panel_and_escape_returns_it_to_the_trigger', async () => {
    await open()
    const dlg = document.querySelector<HTMLElement>('[role=dialog]')!
    expect(dlg.contains(document.activeElement)).toBe(true)
    esc(document.activeElement!)
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('escape_meant_for_something_else_does_not_close_the_panel', async () => {
    await open()
    esc(document.body)
    flushSync()
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
    const dlg = document.querySelector('[role=dialog]')!
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    const input = document.createElement('input')
    dlg.appendChild(input)
    input.addEventListener('keydown', (e) => e.preventDefault())
    input.dispatchEvent(ev)
    flushSync()
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
  })

  it('clicking_the_trigger_again_closes_the_panel', async () => {
    await open()
    invoke.mockClear()
    trigger()!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    trigger()!.click()
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(watchCalls()).toEqual([{ on: false }])
  })

  it('closing_while_unfocused_emits_no_extra_false', async () => {
    await open()
    windowFocus.focused = false
    flushSync()
    invoke.mockClear()
    trigger()!.click()
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(watchCalls()).toEqual([])
  })

  it('reconnecting_while_open_closes_the_panel_and_stops_polling', async () => {
    await open()
    invoke.mockClear()
    emit({ kind: 'stage', stage: 'reconnecting', attempt: 2 })
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(trigger()).toBeNull()
    expect(document.body.textContent).toContain('Reconnecting… (attempt 2)')
    expect(watchCalls()).toEqual([{ on: false }])
  })

  it('reconnecting_with_focus_in_the_panel_keeps_focus_on_the_status', async () => {
    await open()
    expect(document.querySelector('[role=dialog]')!.contains(document.activeElement)).toBe(true)
    emit({ kind: 'stage', stage: 'reconnecting', attempt: 2 })
    flushSync()
    const status = document.querySelector<HTMLElement>('span.vc-main')!
    expect(status.tabIndex).toBe(-1)
    expect(document.activeElement).toBe(status)
  })

  it('focus_on_leave_survives_reconnecting', () => {
    connect()
    const leave = document.querySelector<HTMLButtonElement>('button.vc-leave')!
    leave.focus()
    emit({ kind: 'stage', stage: 'reconnecting', attempt: 2 })
    flushSync()
    expect(document.activeElement).toBe(leave)
  })

  it('reconnecting_does_not_take_focus_from_elsewhere', async () => {
    await open()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    emit({ kind: 'stage', stage: 'reconnecting', attempt: 2 })
    flushSync()
    expect(document.activeElement).toBe(input)
  })

  it('leaving_clears_the_report_so_the_next_call_starts_empty', async () => {
    await open()
    emit(link)
    flushSync()
    expect(document.querySelector('.ping')?.textContent).toContain('150')
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    flushSync()
    expect(voice.link).toBeNull()
    await open()
    expect(document.querySelector('.ping')?.textContent).toBe('—')
    expect(document.querySelector('.copy')?.hasAttribute('disabled')).toBe(true)
    expect(document.body.textContent).not.toContain('voice.example.test')
  })

  it('a_failed_watch_command_is_not_an_unhandled_rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    invoke.mockImplementation((c: string) => (c === 'watch_voice_link' ? Promise.reject('boom') : Promise.resolve()))
    await open()
    await new Promise((r) => setTimeout(r, 10))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('switching_channel_names_the_channel_being_joined', () => {
    connect()
    voice.joining = 'V2'
    voice.stage = { stage: 'connecting', attempt: null }
    flushSync()
    expect(document.querySelector('.vc-text small')?.textContent).toBe('Games')
  })

  it('an_unmuted_mic_sending_nothing_is_flagged', () => {
    connect()
    expect(document.querySelector('.vc-mic')).toBeNull()
    emit({ kind: 'mic_silent', silent: true })
    flushSync()
    const hint = document.querySelector('.vc-mic')
    expect(hint?.getAttribute('role')).toBe('status')
    expect(hint?.textContent).toContain('No sound from your mic')
    emit({ kind: 'mic_silent', silent: false })
    flushSync()
    expect(document.querySelector('.vc-mic')).toBeNull()
  })

  it('mic_clipping_follows_the_core_and_ends_with_the_call', () => {
    // #591: Voice settings reads it for the "input too hot" hint
    connect()
    emit({ kind: 'mic_clipping', clipping: true })
    expect(voice.micClipping).toBe(true)
    emit({ kind: 'mic_clipping', clipping: false })
    expect(voice.micClipping).toBe(false)
    emit({ kind: 'mic_clipping', clipping: true })
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    expect(voice.micClipping).toBe(false)
  })

  it('mic_clipping_is_judged_afresh_in_each_channel', () => {
    // review of #674: a switch (or a join with the mic test's hint still up) starts from off
    connect()
    emit({ kind: 'mic_clipping', clipping: true })
    emit({ kind: 'state', channel_id: 'V2', connection: 'connected', controls: { muted: false, deafened: false } })
    expect(voice.micClipping).toBe(false)
    voice.micClipping = true
    emit({ kind: 'state', channel_id: 'V2', connection: 'connected', controls: { muted: true, deafened: false } })
    expect(voice.micClipping, 'the same channel keeps it').toBe(true)
    voice.micClipping = false
  })

  it('echo_detected_shows_a_dismissible_hint_for_the_call', () => {
    // #565: the core's debounced AEC3 judgement
    connect()
    expect(document.querySelector('.vc-echo')).toBeNull()
    emit({ kind: 'echo_detected', detected: true })
    flushSync()
    const hint = document.querySelector('.vc-echo')
    expect(hint?.getAttribute('role')).toBe('status')
    expect(hint?.textContent).toContain('Echo detected')
    expect(hint?.textContent).toContain('headphones')
    emit({ kind: 'echo_detected', detected: false })
    flushSync()
    expect(document.querySelector('.vc-echo')).toBeNull()
    // dismissed, it stays away while the call lasts, even if echo comes back
    emit({ kind: 'echo_detected', detected: true })
    flushSync()
    ;(document.querySelector('.vc-echo [aria-label="Dismiss"]') as HTMLButtonElement).click()
    flushSync()
    expect(document.querySelector('.vc-echo')).toBeNull()
    emit({ kind: 'echo_detected', detected: false })
    emit({ kind: 'echo_detected', detected: true })
    flushSync()
    expect(document.querySelector('.vc-echo')).toBeNull()
  })

  it('echo_hint_is_judged_afresh_in_each_call', () => {
    connect()
    emit({ kind: 'echo_detected', detected: true })
    voiceApi.dismissEchoHint()
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    expect(voice.echoDetected).toBe(false)
    expect(voice.echoHintDismissed, 'the next call can show it again').toBe(false)
  })

  it('mic_quiet_offers_to_turn_on_auto_gain_and_saves_it', async () => {
    // #783: the button turns the Automatic gain control setting on, saved and applied live as Settings does
    localStorage.setItem('pulse.audio', JSON.stringify({ input_gain_pct: 150, auto_gain: false, auto_gain_v2: true }))
    connect()
    expect(document.querySelector('.vc-quiet')).toBeNull()
    emit({ kind: 'mic_quiet', quiet: true })
    flushSync()
    const hint = document.querySelector('.vc-quiet')
    expect(hint?.getAttribute('role')).toBe('status')
    expect(hint?.textContent).toContain('You sound quiet')
    const rev = voice.audioConfigRev
    ;(hint?.querySelector('.vc-agc') as HTMLButtonElement).click()
    await tick()
    flushSync()
    expect(document.querySelector('.vc-quiet'), 'gone once AGC is on').toBeNull()
    const saved = JSON.parse(localStorage.getItem('pulse.audio')!)
    expect(saved.auto_gain).toBe(true)
    expect(saved.input_gain_pct, 'the rest of the config is kept').toBe(150)
    const applied = invoke.mock.calls.find((c) => c[0] === 'set_audio_config')?.[1] as { config: { auto_gain: boolean } }
    expect(applied.config.auto_gain).toBe(true)
    expect(voice.audioConfigRev, 'an open Settings page re-reads it').toBe(rev + 1)
    // the core never sends it again with AGC on; even a stale event doesn't bring it back
    emit({ kind: 'mic_quiet', quiet: true })
    flushSync()
    expect(document.querySelector('.vc-quiet')).toBeNull()
  })

  it('heal_gave_up_offers_a_rejoin_of_the_same_channel', async () => {
    // #793: the self-heal won't fix a stalled peer; the button leaves and joins the same channel again
    connect()
    expect(document.querySelector('.vc-heal')).toBeNull()
    emit({ kind: 'heal_gave_up' })
    flushSync()
    const hint = document.querySelector('.vc-heal')
    expect(hint?.getAttribute('role')).toBe('status')
    expect(hint?.textContent).toContain("Can't hear someone?")
    invoke.mockClear()
    ;(hint?.querySelector('.vc-rejoin') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'join_voice')).toBe(true))
    const cmds = invoke.mock.calls.map((c) => c[0])
    expect(cmds.indexOf('leave_voice'), 'leaves first').toBeGreaterThanOrEqual(0)
    expect(cmds.indexOf('leave_voice')).toBeLessThan(cmds.indexOf('join_voice'))
    expect((invoke.mock.calls.find((c) => c[0] === 'join_voice')![1] as { channelId: string }).channelId).toBe('V1')
    flushSync()
    expect(document.querySelector('.vc-heal'), 'gone once rejoining').toBeNull()
  })

  it('heal_gave_up_hint_dismisses_for_the_call', () => {
    connect()
    emit({ kind: 'heal_gave_up' })
    flushSync()
    ;(document.querySelector('.vc-heal [aria-label="Dismiss"]') as HTMLButtonElement).click()
    flushSync()
    expect(document.querySelector('.vc-heal')).toBeNull()
    expect(invoke.mock.calls.some((c) => c[0] === 'leave_voice'), 'dismissing leaves nothing').toBe(false)
    emit({ kind: 'heal_gave_up' })
    flushSync()
    expect(document.querySelector('.vc-heal')).toBeNull()
    // the next call starts without it
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    expect(voice.healGaveUp).toBe(false)
    expect(voice.healHintDismissed).toBe(false)
  })

  it('the rejoin hint fits a narrow sidebar: the button wraps under the line and ellipsises', () => {
    const css = readFileSync(resolve(__dirname, 'VoiceStatus.svelte'), 'utf8')
    expect(css).toMatch(/\.vc-quiet, \.vc-heal \{ display: grid; grid-template-columns: minmax\(0, 1fr\) auto;/)
    expect(css).toMatch(/\.vc-heal \.vc-rejoin \{[^}]*grid-row: 2;[^}]*max-width: 100%;[^}]*text-overflow: ellipsis;/)
  })

  it('mic_quiet_hint_is_hidden_when_auto_gain_is_already_on', () => {
    localStorage.setItem('pulse.audio', JSON.stringify({ auto_gain: true }))
    connect()
    emit({ kind: 'mic_quiet', quiet: true })
    flushSync()
    expect(document.querySelector('.vc-quiet')).toBeNull()
  })

  it('mic_quiet_hint_dismisses_for_the_call', () => {
    localStorage.setItem('pulse.audio', JSON.stringify({ auto_gain: false, auto_gain_v2: true }))
    connect()
    emit({ kind: 'mic_quiet', quiet: true })
    flushSync()
    ;(document.querySelector('.vc-quiet [aria-label="Dismiss"]') as HTMLButtonElement).click()
    flushSync()
    expect(document.querySelector('.vc-quiet')).toBeNull()
    expect(invoke.mock.calls.some((c) => c[0] === 'set_audio_config'), 'dismissing changes no setting').toBe(false)
    emit({ kind: 'mic_quiet', quiet: false })
    emit({ kind: 'mic_quiet', quiet: true })
    flushSync()
    expect(document.querySelector('.vc-quiet')).toBeNull()
    // the next call judges afresh
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    expect(voice.micQuiet).toBe(false)
    expect(voice.quietHintDismissed).toBe(false)
  })

  it('the_mic_warning_sits_above_the_call_row', () => {
    // #139: it grows upward, so the connected row and the hang-up button stay put
    connect()
    emit({ kind: 'mic_silent', silent: true })
    flushSync()
    const hint = document.querySelector('.vc-mic')!
    const row = document.querySelector('.vc')!
    expect(hint.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('leaving_the_call_drops_the_mic_warning', () => {
    connect()
    emit({ kind: 'mic_silent', silent: true })
    emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
    flushSync()
    expect(voice.micSilent).toBe(false)
    expect(document.querySelector('.vc-mic')).toBeNull()
  })

  describe('server mute, deafen and disconnect (#140)', () => {
    const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
    const by = (muted_by: string | null, deafened_by: string | null) => {
      app.state = {
        ...app.state,
        members: { S1: [{ user: me, nickname: null }, { user: sam, nickname: null }] },
        serverVoice: muted_by || deafened_by ? { S1: { U1: { server_id: 'S1', user_id: 'U1', muted_by, deafened_by } } } : {},
      }
      flushSync()
    }
    const notice = () => document.querySelector('.vc-server')?.textContent ?? ''

    it('tells_you_who_server_muted_you', () => {
      connect()
      by('U2', null)
      expect(notice()).toContain('You were server muted by sam')
      by(null, null)
      expect(document.querySelector('.vc-server')).toBeNull()
    })

    it('a_deafen_says_deafened', () => {
      connect()
      by('U2', 'U2')
      expect(notice()).toContain('You were server deafened by sam')
      expect(notice()).not.toContain('muted')
    })

    it('says_who_disconnected_you_until_dismissed', () => {
      app.state = { ...app.state, members: { S1: [{ user: me, nickname: null }, { user: sam, nickname: null }] } }
      voice.disconnectedBy = { by: 'U2', channelId: 'V1' }
      flushSync()
      expect(document.querySelector('.vc-kicked')?.textContent).toContain('sam disconnected you from Lounge')
      document.querySelector<HTMLButtonElement>('.vc-kicked button')!.click()
      flushSync()
      expect(voice.disconnectedBy).toBeNull()
      expect(document.querySelector('.vc-kicked')).toBeNull()
    })

    it('right-click the notice or the note opens the menu of who did it (#335)', () => {
      const rightClick = (el: Element) => {
        const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
        el.dispatchEvent(e)
        flushSync()
        return e
      }
      connect()
      by('U2', null)
      expect(rightClick(document.querySelector('.vc-server strong')!).defaultPrevented).toBe(true)
      expect(document.querySelector('[role=menu]')?.getAttribute('aria-label')).toBe('Actions for sam')
      document.querySelector('[role=menu]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      flushSync()
      voice.channelId = null
      voice.disconnectedBy = { by: 'U2', channelId: 'V1' }
      flushSync()
      expect(rightClick(document.querySelector('.vc-kicked span')!).defaultPrevented).toBe(true)
      expect(document.querySelector('[role=menu]')?.getAttribute('aria-label')).toBe('Actions for sam')
    })
  })

  // #351: joined without a working mic (listen-only): a chip says so, its tooltip says why
  describe('the No mic chip', () => {
    const chip = (text: string) => [...document.querySelectorAll<HTMLElement>('.vc-chip')].find((c) => c.textContent?.includes(text)) ?? null
    const gaps = (input: string | null, output: string | null) => {
      emit({ kind: 'device_gaps', input, output })
      flushSync()
    }

    it('shows_why_and_clears_once_a_mic_opens', () => {
      connect()
      expect(chip('No mic')).toBeNull()
      gaps('no input device available', null)
      const tip = chip('No mic')?.getAttribute('data-tip') ?? ''
      expect(tip).toContain('no input device available')
      expect(tip).toContain('You can still listen')
      gaps(null, null)
      expect(chip('No mic')).toBeNull()
    })

    it('a_mic_that_could_not_be_sent_shows_it_until_it_goes_live', () => {
      connect()
      emit({ kind: 'mic', live: false, error: "Couldn't send your mic: timed out" })
      flushSync()
      expect(chip('No mic')?.getAttribute('data-tip')).toContain("Couldn't send your mic: timed out")
      emit({ kind: 'mic', live: true, error: null })
      flushSync()
      expect(chip('No mic')).toBeNull()
    })

    it('speakers_that_did_not_open_get_their_own_chip', () => {
      connect()
      gaps(null, 'device in use')
      expect(chip('No mic')).toBeNull()
      expect(chip('No sound')?.getAttribute('data-tip')).toContain('device in use')
      // the speaker struck through (#362), not the deafen headphones
      const d = chip('No sound')?.querySelector('path')?.getAttribute('d') ?? ''
      expect(d.startsWith('M11 5 6 9H3v6h3l5 4V5z') && d.endsWith('M3 3l18 18')).toBe(true)
    })

    it('leaving_the_call_forgets_it', () => {
      connect()
      gaps('no input device available', null)
      emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false } })
      flushSync()
      expect(voice.deviceGaps).toEqual({ input: null, output: null })
      expect(voice.micError).toBeNull()
    })
  })

  // #352: a call that ended by itself says why
  describe('why the call ended', () => {
    const notice = () => document.querySelector('.vc-ended')
    const end = (reason: string | null) => {
      emit({ kind: 'state', channel_id: null, connection: 'disconnected', controls: { muted: false, deafened: false }, reason })
      flushSync()
    }

    it.each([
      ['other_device', 'You joined from another device.'],
      ['removed', 'You were removed from the call.'],
      ['channel_deleted', 'The channel was deleted.'],
    ])('%s_says_so_until_dismissed', (reason, text) => {
      connect()
      end(reason)
      expect(notice()?.textContent).toContain(text)
      expect(notice()?.querySelector('.btn')).toBeNull()
      notice()!.querySelector<HTMLButtonElement>('button[aria-label=Dismiss]')!.click()
      flushSync()
      expect(notice()).toBeNull()
    })

    it('a_lost_connection_offers_to_rejoin', async () => {
      connect()
      end('connection_lost')
      expect(notice()?.textContent).toContain('Lost connection.')
      const rejoin = [...notice()!.querySelectorAll('button')].find((b) => b.textContent === 'Rejoin')!
      rejoin.click()
      await tick()
      expect(invoke).toHaveBeenCalledWith('join_voice', expect.objectContaining({ channelId: 'V1' }))
      expect(voice.ended).toBeNull()
    })

    it('a_leave_of_your_own_shows_nothing', () => {
      connect()
      end(null)
      expect(notice()).toBeNull()
    })

    it('someone_disconnecting_you_is_said_once_by_that_notice', () => {
      connect()
      voice.disconnectedBy = { by: 'U1', channelId: 'V1' }
      end('removed')
      expect(document.querySelector('.vc-kicked')).not.toBeNull()
      expect(notice()).toBeNull()
    })
  })

  it('the_failed_state_can_be_dismissed', () => {
    voice.joinFailed = { channelId: 'V1', error: 'nope' }
    flushSync()
    document.querySelector<HTMLButtonElement>('button[aria-label=Dismiss]')!.click()
    flushSync()
    expect(voice.joinFailed).toBeNull()
    expect(document.querySelector('.vc')).toBeNull()
  })
})

// #221: Go Live and Soundboard as a row in the voice panel, between the connection details and mute / deafen (the
// account row under this block)
describe('the action row', () => {
  it('is in the panel once you are in a call, under the connection details', () => {
    expect(document.querySelector('.call-actions')).toBeNull()
    connect()
    const card = document.querySelector('.vc-card')!
    const [details, actions] = [...card.children]
    expect(details.classList.contains('vc')).toBe(true)
    expect(actions.classList.contains('call-actions')).toBe(true)
    expect([...actions.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Go Live', 'Soundboard'])
  })

  it('a failed join has no actions', () => {
    voice.joinFailed = { channelId: 'V1', error: 'x' }
    flushSync()
    expect(document.querySelector('.vc')).not.toBeNull()
    expect(document.querySelector('.call-actions')).toBeNull()
  })
})

describe('LinkStatsPanel dismissal', () => {
  it('a_click_outside_closes_the_panel', async () => {
    await open()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    flushSync()
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })
})

import { invoke } from '@tauri-apps/api/core'
import { loadMixer, ringtoneGain, soundGain, soundMasterGain } from './mixer'
import type { Event as AppEvent } from './protocol/Event'
import type { ModelStatus } from './tauri'
// Pure helpers for the voice UI (tested in voiceui.test.ts).

/** Your own mute / deafen, and (from the core) the server's of you (#140), which the core adds. */
export type Flags = { muted: boolean; deafened: boolean; server_muted?: boolean; server_deafened?: boolean }
export type SoundName =
  | 'join' | 'leave' | 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'muted_talk' | 'message' | 'live' | 'live_end' | 'badge' | 'wheel_tick'
  | 'wheel_result'

/** The events, in display order. */
export const SOUND_NAMES: readonly SoundName[] = [
  'join', 'leave', 'mute', 'unmute', 'deafen', 'undeafen', 'muted_talk', 'message', 'live', 'live_end', 'badge', 'wheel_tick', 'wheel_result',
]

export type SoundSetId =
  | 'classic' | 'twostep-bright' | 'twostep-warm' | 'twostep-deep'
  | 'minimal-soft' | 'minimal-wood' | 'minimal-glass' | 'goofy'
export const SOUND_SETS: readonly { id: SoundSetId; label: string; blurb: string }[] = [
  { id: 'classic', label: 'Classic', blurb: 'Soft sine chirps, the original sounds.' },
  { id: 'twostep-bright', label: 'Two-step · Bright', blurb: 'Two quick high notes, rising for on and falling for off.' },
  { id: 'twostep-warm', label: 'Two-step · Warm', blurb: 'The same two-note shape, mid register with a rounder tone.' },
  { id: 'twostep-deep', label: 'Two-step · Deep', blurb: 'The same two-note shape, low and full.' },
  { id: 'minimal-soft', label: 'Minimal · Soft', blurb: 'One short, soft note per event.' },
  { id: 'minimal-wood', label: 'Minimal · Wood', blurb: 'One short plucked, woody note.' },
  { id: 'minimal-glass', label: 'Minimal · Glass', blurb: 'One short, bell-like note.' },
  { id: 'goofy', label: 'Goofy', blurb: "Playful bleeps and zaps from Kenney's free packs." },
]

/** The incoming-call ringtones (#174), one wav each in `src-tauri/ringtone` (Classic is `ring.wav`). Not part of a
 * sound set: the one you pick rings whatever the set. */
export type RingtoneId = 'classic' | 'marimba' | 'chiptune' | 'phone'
export const RINGTONES: readonly { id: RingtoneId; label: string; blurb: string }[] = [
  { id: 'classic', label: 'Classic', blurb: 'Two soft rising trills, the original ring.' },
  { id: 'marimba', label: 'Marimba', blurb: 'A gentle wooden mallet figure, up and back down.' },
  { id: 'chiptune', label: 'Chiptune', blurb: 'A quick retro arpeggio, like an old handheld.' },
  { id: 'phone', label: 'Classic phone', blurb: 'The two-tone ring-ring of an old desk phone.' },
]

/** `ringtone` is the one incoming calls ring with (#174), on this device. Volumes live in the mixer (lib/mixer.ts). */
export type SoundPrefs = { set: SoundSetId; ringtone: RingtoneId }
export const defaultSoundPrefs: SoundPrefs = { set: 'classic', ringtone: 'classic' }

/** Clean whatever is in storage: anything unexpected falls back to the default for that field, and any other key
 * (such as `volume_pct`/`off` from before 0.2.17) is dropped. */
export function normalizeSoundPrefs(raw: unknown): SoundPrefs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...defaultSoundPrefs }
  const r = raw as Record<string, unknown>
  const set = SOUND_SETS.find((s) => s.id === r.set)?.id ?? defaultSoundPrefs.set
  const ringtone = RINGTONES.find((t) => t.id === r.ringtone)?.id ?? defaultSoundPrefs.ringtone
  return { set, ringtone }
}
export function loadSoundPrefs(): SoundPrefs {
  try {
    const raw = localStorage.getItem('pulse.sounds')
    return normalizeSoundPrefs(raw ? JSON.parse(raw) : null)
  } catch {
    return normalizeSoundPrefs(null)
  }
}
export const saveSoundPrefs = (p: SoundPrefs) => save('pulse.sounds', p)

export type Connection = 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
/** `strong_low_delay` (#77): DeepFilterNet3's low-delay model, downloaded on first use (Strong runs until it's there).
 *  `light` (#601): Strong's model held to a gentle 12 dB cut, for mics that already clean up their own sound; it costs
 *  Strong's CPU and steps down to Standard like Strong, so it sits between the two. */
export type NsLevel = 'off' | 'standard' | 'light' | 'strong' | 'strong_low_delay'
export const NS_LEVELS: readonly NsLevel[] = ['off', 'standard', 'light', 'strong', 'strong_low_delay']

/** Where Strong (low delay)'s model is, in a line for Settings; `null` once it's ready. */
export function modelLine(s: ModelStatus): string | null {
  switch (s.state) {
    case 'missing':
      return 'Not downloaded yet'
    case 'downloading':
      if (s.total) return `Downloading… ${Math.floor((s.downloaded * 100) / s.total)}%`
      return s.downloaded > 0 ? `Downloading… ${Math.floor(s.downloaded / 1048576)} MB` : 'Downloading…'
    case 'failed':
      return `Couldn't download it: ${s.error}`
    case 'ready':
      return null
  }
}

/** One report from the core's link sampler (`LinkReport` in voice/linkstats.rs). Hand-written: the
 * client's events are not part of the generated protocol bindings. */
export type LinkReport = {
  rtt_ms: number | null
  jitter_ms: number | null
  loss_pct: number | null
  transport: 'udp' | 'tcp' | 'turn' | null
  server: string | null
  version: string
  /** [ms ago, rtt ms], oldest first. */
  history: [number, number][]
}

/** The core's join progress; the UI folds these into a `StageState` (voicestage.ts). */
export type StageName = 'requesting_access' | 'connecting' | 'starting_audio' | 'connected' | 'reconnecting'

export type VoiceEvent =
  /** `reason`: why the call ended by itself (#352); null for a leave of your own and while still in a call. */
  | { kind: 'state'; channel_id: string | null; connection: Connection; controls: Flags; reason?: EndReason | null }
  | { kind: 'stage'; stage: StageName; attempt: number | null }
  | ({ kind: 'link' } & LinkReport)
  | { kind: 'speaking'; user_ids: string[] }
  /** Per-speaker loudness 0..1 for the reactive rings (#651), ~14 Hz: only people speaking, only while a ring watches;
   * one `{}` when the last one stops. Emitted after the tick's `speaking`. */
  | { kind: 'speaking_levels'; levels: Record<string, number> }
  | { kind: 'quality'; user_id: string; quality: string }
  | { kind: 'levels'; mic: number; speaker: number; gate_open: boolean }
  | { kind: 'noise_suppression'; active: NsLevel; note: string | null }
  /** What echo cancellation is doing for the output now (#172). */
  | ({ kind: 'echo' } & EchoReport)
  | { kind: 'device_stalled' }
  | { kind: 'device_recovered' }
  /** The devices that aren't open, and why (#351): no mic = listen-only, no speakers = nothing plays. */
  | ({ kind: 'device_gaps' } & DeviceGaps)
  | { kind: 'mic_silent'; silent: boolean }
  /** The raw mic input keeps clipping, or has stopped (#591): debounced by the core, sent on each change. */
  | { kind: 'mic_clipping'; clipping: boolean }
  /** AEC3 keeps hearing a strong echo of your speakers while others talk, or has stopped (#565): debounced by the
   * core, sent on each change. */
  | { kind: 'echo_detected'; detected: boolean }
  /** What you send stays well below normal speech while you talk, with Automatic gain control off, or has stopped
   * (#783): debounced by the core, sent on each change. */
  | { kind: 'mic_quiet'; quiet: boolean }
  /** Someone's audio stalled and the self-heal won't fix it (it didn't help, or ran too recently: #793). Sent each
   * time a stall is left unhealed. */
  | { kind: 'heal_gave_up' }
  /** `retrying`: the core keeps trying to get the mic back by itself (false once only a rejoin helps). */
  | { kind: 'mic'; live: boolean; error: string | null; retrying?: boolean }
  /** You've been talking into a muted mic (reported for The Doos badge). */
  | { kind: 'muted_talk' }
  /** You're talking into your own muted mic: play the "you're muted" double ding (#252). The core paces it (every
   * 12 s while you keep talking, again at once after a re-mute) and never sends it while you're deafened. */
  | { kind: 'muted_cue' }

/** Why a call ended by itself (#352): `EndReason` in voice/rejoin.rs. */
export type EndReason = 'other_device' | 'connection_lost' | 'removed' | 'channel_deleted'

/** The notice for a call that ended by itself (#352). */
export const END_TEXT: Record<EndReason, string> = {
  other_device: 'You joined from another device.',
  connection_lost: 'Lost connection.',
  removed: 'You were removed from the call.',
  channel_deleted: 'The channel was deleted.',
}

/** Why each side isn't open (null = it is), from the core (#351). */
export type DeviceGaps = { input: string | null; output: string | null }

/** The No mic chip's tooltip (#351): a mic that didn't open, or one that couldn't be sent to the call; null = no chip.
 *  `retrying`: Pulse is still trying to get the mic back; false once it has given up (only a rejoin helps). */
export function noMicTip(gap: string | null, sendError: string | null, retrying = true): string | null {
  if (gap) return `Your mic didn't open (${gap}). You can still listen, and your mic switches on by itself once it's available.`
  if (sendError) return retrying ? `${sendError}. You can still listen while Pulse keeps trying.` : `${sendError}. You can still listen.`
  return null
}

/** The No sound chip's tooltip (#351): speakers that didn't open; null = no chip. */
export function noSoundTip(gap: string | null): string | null {
  return gap ? `Your speakers didn't open (${gap}). You won't hear anyone until they do; Pulse keeps trying.` : null
}

export const clampVolume = (pct: number) => Math.round(Math.min(200, Math.max(0, pct)))

export function volumeLabel(pct: number): string {
  const v = clampVolume(pct)
  // 0%, not "Muted": that reads as the person's own mute (Mute for me has its own mark)
  return `${v}%`
}

/** Which sound a mute/deafen transition plays (deafen wins over mute). */
export function soundFor(prev: Flags, next: Flags): SoundName | null {
  if (prev.deafened !== next.deafened) return next.deafened ? 'deafen' : 'undeafen'
  if (prev.muted !== next.muted) return next.muted ? 'mute' : 'unmute'
  return null
}

/** The cue for a server mute / deafen of you (or its undo) landing mid-call (#147): the same sounds as your own
 *  toggles, judged on what you send and hear (yours or the server's), so a change that alters neither plays nothing. */
export function serverVoiceSound(c: Flags, next: { muted: boolean; deafened: boolean }): SoundName | null {
  // what you send and hear, given the server's hold: deafen implies mute
  const effective = (serverMuted: boolean, serverDeafened: boolean): Flags => {
    const deafened = c.deafened || serverDeafened
    return { deafened, muted: deafened || c.muted || serverMuted }
  }
  return soundFor(effective(!!c.server_muted, !!c.server_deafened), effective(next.muted, next.deafened))
}

export type EchoReport = { mode: EchoMode; running: boolean; output: 'headphones' | 'other' | 'unknown' }

/** The line under echo cancellation's Auto (#172), from the core. Auto runs it for every output since #354 (a
 * headphone jack, a virtual device or a mislabelled headset all say "headphones"), and the help text already says
 * so: a line only if the core ever reports it off under Auto. */
export function echoDecision(e: EchoReport | null, chosen: EchoMode): string | null {
  if (chosen !== 'auto' || !e || e.mode !== 'auto' || e.running) return null
  return 'Off for now. Hearing echo complaints? Choose On'
}

type VoiceSnap = { channelId: string | null; connection: string; controls: Flags }

/** Sounds for a voice state change. "Joined" = became connected to a channel we weren't already connected to. */
export function transitionSounds(prev: VoiceSnap, next: VoiceSnap): SoundName[] {
  const out: SoundName[] = []
  const wasIn = prev.connection === 'connected' || prev.connection === 'reconnecting'
  if (next.connection === 'connected' && next.channelId && (!wasIn || prev.channelId !== next.channelId)) out.push('join')
  if (prev.connection === 'connected' && !next.channelId) out.push('leave')
  const c = soundFor(prev.controls, next.controls)
  if (c) out.push(c)
  return out
}

/** Someone else joining or leaving the call you're in (#219): the same join and leave chirps (and mixer notches) as
 * your own. Yours come from the connection (`transitionSounds`), so your own events are left out here; mid-join or
 * reconnecting you hear nothing, as the roster settles. */
export function peerCallSound(e: AppEvent, me: { myId: string | undefined; channelId: string | null; connection: Connection }): SoundName | null {
  if (e.t !== 'VoiceJoined' && e.t !== 'VoiceLeft') return null
  if (!me.channelId || me.connection !== 'connected' || e.d.channel_id !== me.channelId || e.d.user_id === me.myId) return null
  return e.t === 'VoiceJoined' ? 'join' : 'leave'
}

function invokeSound(name: SoundName, set: SoundSetId, gain: number) {
  if (!(gain > 0)) return
  // on the output chosen in settings, like voice (null = system default); the core caps and soft-limits the gain
  void invoke('play_sound', { name, set, volume: gain, output: loadAudioConfig().output }).catch(() => {})
}

/** Played by the Rust core (never an <audio> element: WebKitGTK + missing GStreamer sink aborts the renderer), at its
 * volume mixer level (section × sound; 0 % plays nothing). */
export function playSound(name: SoundName, set: SoundSetId = loadSoundPrefs().set) {
  invokeSound(name, set, soundGain(loadMixer(), name))
}

/** One sound at a given linear gain (the mixer's ▶ test buttons), from the set picked in Settings unless `set` says. */
export function playSoundAt(name: SoundName, gain: number, set: SoundSetId = loadSoundPrefs().set) {
  invokeSound(name, set, gain)
}

function invokeRinging(ringtone: RingtoneId, gain: number) {
  if (!(gain > 0)) return
  const { set } = loadSoundPrefs()
  void invoke('play_sound', { name: 'ringing', set, volume: gain, output: loadAudioConfig().output, ringtone }).catch(() => {})
}

/** One ring of the chosen ringtone at a given linear gain (the mixer's Ringing ▶, #50). The core plays the looping
 * ringtone itself while a call rings (`start_ringtone`); this is a single cycle of it. */
export function playRingingAt(gain: number) {
  invokeRinging(loadSoundPrefs().ringtone, gain)
}

/** The ringtone picker's ▶ (#174): one ring of `id` at Call sounds × Ringing, without choosing it. */
export function previewRingtone(id: RingtoneId) {
  invokeRinging(id, ringtoneGain(loadMixer()))
}

/** What "Preview" plays: a few events, in a row. */
export const PREVIEW: readonly SoundName[] = ['join', 'mute', 'unmute', 'live', 'leave']
export const PREVIEW_GAP_MS = 450
let previewTimers: ReturnType<typeof setTimeout>[] = []

export function stopPreview() {
  previewTimers.forEach(clearTimeout)
  previewTimers = []
}

/** Plays PREVIEW in `set`, each at its section's master (the per-sound notches don't apply). Replaces a running preview. */
export function previewSet(set: SoundSetId) {
  stopPreview()
  const mix = loadMixer()
  PREVIEW.forEach((name, i) => {
    const play = () => invokeSound(name, set, soundMasterGain(mix, name))
    if (i === 0) play()
    else previewTimers.push(setTimeout(play, i * PREVIEW_GAP_MS))
  })
}

// Per-machine preferences (not shared state): safe in localStorage, guarded for private modes.
function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback
  } catch {
    return fallback
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

/** Echo cancellation (#76): Auto keeps it on for every output, headsets included (#354: the form factor lies). */
export type EchoMode = 'auto' | 'on' | 'off'
export type AudioConfig = {
  input: string | null
  output: string | null
  input_gain_pct: number
  sensitivity: number
  echo_mode: EchoMode
  noise_suppression: NsLevel
  auto_sensitivity: boolean
  auto_gain: boolean
  /** #838: AGC was switched on once for configs saved before it became the default; set from then on, so turning it
   *  off afterwards sticks. The core ignores it. */
  auto_gain_v2?: true
  /** #355 (3): level each remote voice towards one loudness (the core's leveller); on by default. */
  even_out_voices: boolean
  /** #590: the mic's tone stage after noise suppression (low-cut, low-mid trim, presence); on by default. */
  voice_clarity_eq: boolean
  /** #659: the mic test's loopback through the receive side first (Opus round trip, the leveller); off by default. */
  mic_test_as_others_hear: boolean
}
export const defaultAudioConfig: AudioConfig = {
  input: null, output: null, input_gain_pct: 100, sensitivity: 0.02, echo_mode: 'auto',
  noise_suppression: 'strong', auto_sensitivity: true, auto_gain: true, even_out_voices: true,
  voice_clarity_eq: true, mic_test_as_others_hear: false,
}
/** The stored config over the defaults. A key the core doesn't know (the pre-0.2.17 `noise_suppress`/`echo_cancel`
 *  toggles, say) is carried along and ignored there (#703). */
export function migrateAudioConfig(raw: Record<string, unknown>): AudioConfig {
  const c = { ...defaultAudioConfig, ...raw } as AudioConfig
  // a level this version doesn't know (a newer one's, after a downgrade) would be refused by the core: the default instead
  if (!NS_LEVELS.includes(c.noise_suppression)) c.noise_suppression = defaultAudioConfig.noise_suppression
  // #838: automatic gain control became the default; switch it on once for a config saved before that
  if (c.auto_gain_v2 !== true) {
    c.auto_gain = true
    c.auto_gain_v2 = true
  }
  return c
}
/** An audio device as the core lists it. `processed_by` (inputs only, #588): a virtual mic that already runs its own
 *  noise suppression (SteelSeries Sonar, NVIDIA Broadcast, Krisp…), named for the person. */
export type AudioDevice = { name: string; is_default: boolean; processed_by?: string }

/** #588: the one-line hint under noise suppression when the mic in use already cleans up its sound and Strong would
 *  suppress on top of that; it suggests Light (#601), made for such mics. Only a suggestion: the level is never
 *  changed for them. */
export function processedMicHint(inputs: AudioDevice[], input: string | null, level: NsLevel): string | null {
  if (level !== 'strong' && level !== 'strong_low_delay') return null
  const dev = input === null ? inputs.find((d) => d.is_default) : inputs.find((d) => d.name === input)
  if (!dev?.processed_by) return null
  return `Your mic already cleans up its sound (${dev.processed_by}). Light noise suppression may sound more natural.`
}

/** The stored config, migrated; a migration that changed something (#838's one-time AGC switch) is saved at once, so
 *  it happens exactly once even if nothing else is changed. */
export function loadAudioConfig(): AudioConfig {
  const raw = load<Record<string, unknown>>('pulse.audio', {})
  const c = migrateAudioConfig(raw)
  if (raw.auto_gain_v2 !== true) save('pulse.audio', c)
  return c
}
export const saveAudioConfig = (c: AudioConfig) => save('pulse.audio', c)

export const loadVolumes = () => load<Record<string, number>>('pulse.volumes', {})
export const saveVolumes = (v: Record<string, number>) => save('pulse.volumes', v)

/** People muted just for you ("Mute for me"): local only, remembered like volumes. */
export const loadLocalMutes = () => load<Record<string, true>>('pulse.localmutes', {})
export const saveLocalMutes = (m: Record<string, true>) => save('pulse.localmutes', m)

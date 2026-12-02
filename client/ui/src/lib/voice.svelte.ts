// Voice state from the Rust VoiceManager (voice://event).
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Event as AppEvent } from './protocol/Event'
import type { Channel } from './protocol/Channel'
import { streamApi } from './stream/stream.svelte'
import { displayName, type SelfVoice } from './selectors'
import { app, onAppEvent, onAppReady } from './store.svelte'
import { api } from './tauri'
import { pushCallMixQuietly } from './mixer.svelte'
import { loadAudioConfig, saveAudioConfig, loadLocalMutes, loadVolumes, peerCallSound, playSound, saveLocalMutes, saveVolumes, serverVoiceSound, transitionSounds, type AudioConfig, type AudioDevice, type Connection, type DeviceGaps, type EchoReport, type EndReason, type Flags, type LinkReport, type NsLevel, type VoiceEvent } from './voiceui'
import { isJoining, reduceStage, type StageState } from './voicestage'
import { holdOwnCue, ownJoin, peerJoin } from './joinSounds'
import { joinSounds, playJoin } from './joinSounds.svelte'
import { isBlocked } from './blocks'
import { apply as applyRingLevels } from './ringLevels.svelte'

export const voice = $state({
  channelId: null as string | null,
  connection: 'disconnected' as Connection,
  controls: { muted: false, deafened: false } as Flags,
  speaking: new Set<string>(),
  quality: {} as Record<string, string>,
  levels: { mic: 0, speaker: 0 },
  /** Whether the voice gate is letting the mic through. */
  gateOpen: false,
  /** Suppression actually running (Strong can be loading or have fallen back) and why. */
  ns: { active: null as NsLevel | null, note: null as string | null },
  /** What echo cancellation is doing for the output last opened, and why (#172); null until the core says. */
  echo: null as EchoReport | null,
  stalled: false,
  /** Unmuted, yet the mic delivers only digital silence (privacy switch, hardware mute, dead mic). */
  micSilent: false,
  /** The raw mic input keeps clipping (#591): Voice settings asks for a lower level at the source. */
  micClipping: false,
  /** AEC3 keeps hearing a strong echo of your speakers (#565): the call status suggests headphones. */
  echoDetected: false,
  /** The echo hint was dismissed: it stays away for the rest of this call. */
  echoHintDismissed: false,
  /** You sound quiet to others, with Automatic gain control off (#783): the call status offers to turn it on. */
  micQuiet: false,
  /** The quiet hint was dismissed: it stays away for the rest of this call. */
  quietHintDismissed: false,
  /** The self-heal left someone's stalled audio unhealed (#793): the call status offers a rejoin. */
  healGaveUp: false,
  /** The rejoin hint was dismissed: it stays away for the rest of this call. */
  healHintDismissed: false,
  /** Bumped when the audio config is changed outside Voice settings (the quiet hint's button): an open Settings
   *  page re-reads it, so its next save doesn't put the old value back. */
  audioConfigRev: 0,
  /** Devices that didn't open, and why (#351): the call goes on without them (No mic / No sound chips). */
  deviceGaps: { input: null, output: null } as DeviceGaps,
  /** Why the mic couldn't be sent to the call (#351): listen-only while the core tries again. */
  micError: null as string | null,
  /** Whether the core is still trying to send the mic (false once it gave up: only a rejoin helps). */
  micRetrying: true,
  error: '',
  /** Join progress, folded from the core's stage and state events. */
  stage: { stage: 'disconnected', attempt: null } as StageState,
  /** The channel being joined: set on click, cleared once audio starts or the join fails. */
  joining: null as string | null,
  /** The channel just left, until the server's list drops you. */
  leaving: null as string | null,
  joinFailed: null as { channelId: string; error: string } | null,
  /** Latest link report (ping, jitter, loss...). */
  link: null as LinkReport | null,
  volumes: loadVolumes() as Record<string, number>,
  /** People muted just for you: heard at 0 while the remembered volume is kept. */
  localMutes: loadLocalMutes() as Record<string, true>,
  /** Who disconnected you from which call (#140), until you join again or dismiss the notice. */
  disconnectedBy: null as { by: string; channelId: string } | null,
  /** Why the last call ended by itself and where (#352), until you join, leave or dismiss the notice. */
  ended: null as { reason: EndReason; channelId: string } | null,
})

function myHold(ch: string | null) {
  const server = (ch && app.state.channels[ch]?.server_id) || null
  const me = app.state.me?.id
  return { server, m: server && me ? app.state.serverVoice?.[server]?.[me] : undefined }
}

/** The server's mute / deafen of you in the call you're in (none in DM and group calls). */
export function myServerVoice(): { muted: boolean; deafened: boolean } {
  const { m } = myHold(voice.channelId)
  return { muted: !!m?.muted_by, deafened: !!m?.deafened_by }
}

/** Why your own mute / deafen buttons can't open the mic (#140): "Server muted by sam", or null. */
export function myServerTips(): { mute: string | null; deafen: string | null } {
  const { server, m } = myHold(voice.joining ?? voice.channelId)
  const deafen = m?.deafened_by ? `Server deafened by ${displayName(app.state, server, m.deafened_by)}` : null
  const mute = m?.muted_by ? `Server muted by ${displayName(app.state, server, m.muted_by)}` : deafen
  return { mute, deafen }
}

/** You, for a roster: the channel being joined counts as yours from the click, the one being left stops at once. */
export const selfVoice = (): SelfVoice => ({
  channelId: voice.joining ?? (voice.channelId === voice.leaving ? null : voice.channelId),
  joining: voice.joining !== null,
  leaving: voice.leaving,
})

// Forget `leaving` once the server's list no longer has you in that channel. The one settle path:
// it follows app state wherever the update lands, whether or not any component is mounted.
$effect.root(() => {
  $effect(() => {
    const ch = voice.leaving
    if (ch && !(app.state.voice[ch] ?? []).some((m) => m.user_id === app.state.me?.id)) voice.leaving = null
  })
  // The server's mute / deafen of you (#140) closes the mic and stops playout in the core: hand it over
  // whenever it differs from what the core last said it holds.
  $effect(() => {
    // Mid-join, wait: its token already can't publish, and the core's answer would read as a
    // disconnect to the join's progress. No call and nothing held: nothing to say (and the store
    // may not be loaded yet at startup).
    if (voice.joining) return
    if (!voice.channelId && !voice.controls.server_muted && !voice.controls.server_deafened) return
    const want = myServerVoice()
    if (want.muted !== !!voice.controls.server_muted || want.deafened !== !!voice.controls.server_deafened) {
      void invoke('set_server_voice', want).catch(() => {})
    }
  })
})

/** How long after "X disconnected you" a call still up in that channel means the removal didn't happen (LiveKit
 *  down, #147): well past the server's LiveKit budget (2 s) and the drop reaching the core. */
export const DISCONNECT_SETTLE_MS = 15_000

/** Disconnected by someone in the server (#140): keep who, for the notice. If the call carries on anyway (the
 *  removal failed), the notice goes, or it would greet them the next time they leave by themselves (#147). */
function noteDisconnect(e: AppEvent) {
  if (e.t !== 'VoiceDisconnected' || e.d.user_id !== app.state.me?.id) return
  voice.disconnectedBy = { by: e.d.by, channelId: e.d.channel_id }
  // the store's own (proxied) object: a later disconnect replaces it, and this timer then leaves that one alone
  const note = voice.disconnectedBy
  setTimeout(() => {
    if (voice.disconnectedBy === note && voice.channelId === note.channelId) voice.disconnectedBy = null
  }, DISCONNECT_SETTLE_MS)
}

/** Someone server muting or deafening you (or undoing it) mid-call: the same cue as your own toggle (#147). Hooks
 *  run once the event is applied, while `voice.controls` still holds what the core was last told. */
function cueServerVoice(e: AppEvent) {
  if (e.t !== 'ServerVoiceChanged' || e.d.state.user_id !== app.state.me?.id || voice.connection !== 'connected') return
  if (!voice.channelId || app.state.channels[voice.channelId]?.server_id !== e.d.state.server_id) return
  const snd = serverVoiceSound(voice.controls, { muted: !!e.d.state.muted_by, deafened: !!e.d.state.deafened_by })
  if (snd) playSound(snd)
}

/** The newest join; an older one's result is stale. */
let joinSeq = 0

/** Each voice channel's bitrate as last handed to the core (#75; null = Default). */
const bitrateSent = new Map<string, number | null>()

/** A voice channel's bitrate changed (#75): the call in it, or the join to it, changes to it at once (the core
 *  retargets the mic in place). Anything else about the channel (a rename) is left alone. */
function sendBitrate(c: Channel | undefined) {
  if (!c || (c.id !== voice.channelId && c.id !== voice.joining)) return
  const bitrate = c.bitrate ?? null
  if (bitrateSent.get(c.id) === bitrate) return
  bitrateSent.set(c.id, bitrate)
  // not sent: the next change (or join) tries again
  invoke('set_voice_bitrate', { channelId: c.id, bitrate }).catch(() => bitrateSent.delete(c.id))
}
const followBitrate = (e: AppEvent) => {
  if (e.t === 'ChannelUpdated') sendBitrate(e.d.channel)
}
/** A change made while the gateway was away arrives in the next Ready, not as a ChannelUpdated. */
const followBitrateOnReady = () => {
  for (const id of new Set([voice.channelId, voice.joining])) if (id) sendBitrate(app.state.channels[id])
}

/** Removed from a DM or group (or left it from another device), or the voice channel was deleted:
 *  leave its call, or call off the join to it, through the normal leave so the core disconnects too
 *  (the server has already taken us out of the call). A call already being left for another join is
 *  left alone. */
function leaveIfRemoved(e: AppEvent) {
  const gone = e.t === 'ChannelDeleted' || (e.t === 'ChannelRemoved' && e.d.user_id === app.state.me?.id)
  if (!gone) return
  const c = e.d.channel_id
  const inCall = voice.channelId === c && voice.leaving !== c
  if (voice.joining === c || inCall) {
    voiceApi.leave().catch((err: unknown) => (voice.error = errText(err)))
  }
  // say why the call ended (#352): our own leave got there before LiveKit's "room deleted"
  if (inCall && e.t === 'ChannelDeleted') voice.ended = { reason: 'channel_deleted', channelId: c }
}

/** What someone is heard at for you, given who's blocked (#474): 0 when blocked or muted for you, else your volume. */
function peerPercent(userId: string, blocked: ReadonlySet<string>): number {
  return blocked.has(userId) || voice.localMutes[userId] ? 0 : (voice.volumes[userId] ?? 100)
}

export async function startVoiceListening() {
  const offApp = onAppEvent(leaveIfRemoved)
  const offBitrate = onAppEvent(followBitrate)
  const offBitrateReady = onAppReady(followBitrateOnReady)
  const offDisconnect = onAppEvent(noteDisconnect)
  const offServerCue = onAppEvent(cueServerVoice)
  // your own join sounds once, when both your connection and the server's announcement of it are in (#121)
  const own = ownJoin((a, channel) => playJoin(a, app.state.me?.id ?? '', () => voice.channelId === channel))
  // someone else joining or leaving your call (#219): a join may carry their join sound (#121)
  const offPeers = onAppEvent((e) => {
    const myId = app.state.me?.id
    if (e.t === 'VoiceJoined' && myId && e.d.user_id === myId) own.announced(e.d.channel_id, e.d.join_sound ?? null)
    const ctx = { myId, channelId: voice.channelId, connection: voice.connection }
    // someone you've blocked (#474): no join sound of theirs
    const join = e.t === 'VoiceJoined' && isBlocked(app.state, e.d.user_id) ? null : peerJoin(e, { ...ctx, level: joinSounds.level, mutes: joinSounds.mutes })
    if (join && e.t === 'VoiceJoined') {
      const channel = e.d.channel_id
      playJoin(join, e.d.user_id, () => voice.channelId === channel)
      return
    }
    const snd = peerCallSound(e, ctx)
    if (snd) playSound(snd)
  })
  // You can't hear someone you've blocked (#474): silent for you while blocked, back to your own setting after.
  let blockedBefore = new Set(app.state.blocks.map((b) => b.user_id))
  const offBlocks = onAppEvent((e) => {
    if (e.t !== 'BlocksChanged' || e.d.user_id !== app.state.me?.id) return
    const now = new Set(e.d.list.map((b) => b.user_id))
    for (const u of now) if (!blockedBefore.has(u)) void invoke('set_peer_volume', { userId: u, percent: 0 }).catch(() => {})
    for (const u of blockedBefore) if (!now.has(u)) void invoke('set_peer_volume', { userId: u, percent: peerPercent(u, now) }).catch(() => {})
    blockedBefore = now
  })
  const offBlocksReady = onAppReady(() => (blockedBefore = new Set(app.state.blocks.map((b) => b.user_id))))
  const offVoice = await listen<VoiceEvent>('voice://event', ({ payload: e }) => {
    // ring levels (#651) go straight onto the ring elements: never through $state, 14 times a second
    if (e.kind === 'speaking_levels') {
      applyRingLevels(e.levels)
      return
    }
    voice.stage = reduceStage(voice.stage, e)
    switch (e.kind) {
      case 'state': {
        const prev = { channelId: voice.channelId, connection: voice.connection, controls: voice.controls }
        if (prev.channelId !== e.channel_id) own.moved(e.channel_id)
        for (const snd of transitionSounds(prev, { channelId: e.channel_id, connection: e.connection, controls: e.controls })) {
          // your Join cue may wait for your join sound (#121)
          if (snd === 'join' && e.channel_id && own.connected(e.channel_id, holdOwnCue(app.state, e.channel_id, app.state.me?.id, joinSounds.level))) continue
          playSound(snd)
        }
        // a report belongs to one call: the next one starts empty
        if (prev.channelId !== e.channel_id) voice.link = null
        // clipping (#591) is judged afresh for each call; the core's new hint starts from off too
        if (prev.channelId !== e.channel_id) voice.micClipping = false
        // so is echo (#565), and a dismissed hint comes back in the next call
        if (prev.channelId !== e.channel_id) {
          voice.echoDetected = false
          voice.echoHintDismissed = false
          voice.micQuiet = false
          voice.quietHintDismissed = false
          voice.healGaveUp = false
          voice.healHintDismissed = false
        }
        voice.channelId = e.channel_id
        voice.connection = e.connection
        voice.controls = e.controls
        // a stream never outlives your voice channel: leaving or switching ends yours and what you watch
        if (prev.channelId !== e.channel_id) void streamApi.onVoiceChanged(e.channel_id)
        if (!e.channel_id) voice.speaking = new Set()
        if (!e.channel_id) voice.micSilent = false
        if (!e.channel_id) voice.micClipping = false
        if (!e.channel_id) voice.deviceGaps = { input: null, output: null }
        if (!e.channel_id) voice.micError = null
        if (!e.channel_id) voice.micRetrying = true
        // ended by itself (#352): kept for the notice (a leave of your own has no reason)
        if (!e.channel_id && e.reason) {
          const where = prev.channelId ?? voice.ended?.channelId
          if (where) voice.ended = { reason: e.reason, channelId: where }
        }
        break
      }
      case 'link':
        // a late sample after leaving must not bring the old call's figures back
        if (voice.channelId || voice.joining) voice.link = e
        break
      case 'speaking':
        voice.speaking = new Set(e.user_ids)
        break
      case 'quality':
        voice.quality = { ...voice.quality, [e.user_id]: e.quality }
        break
      case 'levels':
        voice.levels = { mic: e.mic, speaker: e.speaker }
        voice.gateOpen = e.gate_open
        break
      case 'noise_suppression':
        voice.ns = { active: e.active, note: e.note }
        break
      case 'echo':
        voice.echo = { mode: e.mode, running: e.running, output: e.output }
        break
      case 'device_stalled':
        voice.stalled = true
        break
      case 'device_recovered':
        voice.stalled = false
        break
      case 'device_gaps':
        voice.deviceGaps = { input: e.input, output: e.output }
        break
      case 'mic_silent':
        voice.micSilent = e.silent
        break
      case 'mic_clipping':
        voice.micClipping = e.clipping
        break
      case 'echo_detected':
        voice.echoDetected = e.detected
        break
      case 'mic_quiet':
        voice.micQuiet = e.quiet
        break
      case 'heal_gave_up':
        voice.healGaveUp = true
        break
      case 'mic':
        // a failure keeps the call listen-only (#351): the No mic chip says why until the mic goes out
        voice.micError = e.error
        voice.micRetrying = e.retrying ?? true
        break
      case 'muted_talk':
        // The Doos (#49): the server counts it, rate-limited; nothing to show here
        void api.reportMutedTalk().catch(() => {})
        break
      case 'muted_cue':
        // "you're muted" (#252), at Call sounds × Talking while muted (0 % is off)
        playSound('muted_talk')
        break
    }
    // the optimistic join ends once audio is starting in the channel being joined: not on the audio stage
    // alone, since a cancelled join's disconnect can land after it and leave channelId unset for a moment
    if (voice.joining && voice.channelId === voice.joining && voice.stage.stage !== 'disconnected' && !isJoining(voice.stage.stage)) voice.joining = null
  })
  return () => {
    offApp()
    offBitrate()
    offBitrateReady()
    offDisconnect()
    offServerCue()
    offPeers()
    offBlocks()
    offBlocksReady()
    own.reset()
    offVoice()
  }
}

const errText = (e: unknown) => (typeof e === 'string' ? e : 'Voice error')

export const voiceApi = {
  async join(channelId: string) {
    // a second click on the channel already being joined: that join carries on (restarting it flashes Disconnected)
    if (voice.joining === channelId) return
    voice.error = ''
    voice.stalled = false
    voice.disconnectedBy = null
    voice.ended = null
    // show the join at once, before the core has answered
    voice.joinFailed = null
    voice.leaving = voice.channelId ?? voice.leaving
    voice.joining = channelId
    voice.link = null
    const seq = ++joinSeq
    voice.stage = { stage: 'requesting_access', attempt: null }
    // the volume mixer's Voices and Streams levels: the core keeps them and applies them whenever they land
    pushCallMixQuietly()
    try {
      // remembered per-user volumes and local mutes go first: the core keeps them with or without a session,
      // so nobody muted for you is heard on arrival (and they go straight to 0: no blip at their remembered volume)
      for (const [userId, percent] of Object.entries(voice.volumes)) if (!voice.localMutes[userId] && !isBlocked(app.state, userId)) await invoke('set_peer_volume', { userId, percent })
      for (const userId of Object.keys(voice.localMutes)) await invoke('set_peer_volume', { userId, percent: 0 })
      // nor anyone you've blocked (#474)
      for (const b of app.state.blocks) await invoke('set_peer_volume', { userId: b.user_id, percent: 0 })
    } catch (e) {
      voice.error = errText(e)
    }
    // a newer join, or a leave, came in meanwhile
    if (seq !== joinSeq) return
    try {
      // the channel's bitrate (#75): a change while in the call follows with set_voice_bitrate
      const bitrate = app.state.channels[channelId]?.bitrate ?? null
      bitrateSent.set(channelId, bitrate)
      await invoke('join_voice', { channelId, config: loadAudioConfig(), bitrate })
    } catch (e) {
      // a newer join (or a leave) replaced this one: that one owns the state now
      if (seq !== joinSeq) return
      // the core called it off by itself (e.g. signed out): not a failure, but the channel is free again
      if (e === 'cancelled') {
        voice.joining = null
        voice.link = null
        voice.stage = { stage: 'disconnected', attempt: null }
        return
      }
      // the status block shows it (with Retry and Dismiss): not voice.error too
      voice.joinFailed = { channelId, error: errText(e) }
      voice.joining = null
      voice.link = null
      voice.stage = { stage: 'disconnected', attempt: null }
    }
  },
  retry: async () => {
    if (voice.joinFailed) await voiceApi.join(voice.joinFailed.channelId)
  },
  /** Hovering a voice channel: the core fetches its join token ahead of the click. Resolves once
   *  the core has taken the request (it fetches in the background and keeps the token). */
  prefetch: (channelId: string): Promise<void> => invoke('prefetch_voice', { channelId }),
  leave() {
    // your row goes at once, not when the server's list catches up
    voice.leaving = voice.channelId ?? voice.joining ?? voice.leaving
    voice.joining = null
    // leaving by yourself is never "X disconnected you" (a disconnect that didn't take, #147)
    voice.disconnectedBy = null
    voice.ended = null
    ++joinSeq
    return invoke('leave_voice')
  },
  toggleMute: () => invoke('toggle_mute'),
  toggleDeafen: () => invoke('toggle_deafen'),
  async setVolume(userId: string, percent: number) {
    voice.volumes = { ...voice.volumes, [userId]: percent }
    saveVolumes(voice.volumes)
    // moving the slider is unmuting them
    if (voice.localMutes[userId]) {
      const { [userId]: _, ...rest } = voice.localMutes
      voice.localMutes = rest
      saveLocalMutes(rest)
    }
    await invoke('set_peer_volume', { userId, percent: isBlocked(app.state, userId) ? 0 : percent })
  },
  /** "Mute for me": silent for you only, and remembered. Off brings back the volume you'd set (default 100). */
  async setLocalMute(userId: string, on: boolean) {
    if (on) voice.localMutes = { ...voice.localMutes, [userId]: true }
    else {
      const { [userId]: _, ...rest } = voice.localMutes
      voice.localMutes = rest
    }
    saveLocalMutes(voice.localMutes)
    await invoke('set_peer_volume', { userId, percent: on || isBlocked(app.state, userId) ? 0 : (voice.volumes[userId] ?? 100) })
  },
  setAudioConfig: (config: AudioConfig) => invoke('set_audio_config', { config }),
  listDevices: () => invoke<{ inputs: AudioDevice[]; outputs: AudioDevice[] }>('list_audio_devices'),
  startMicTest: (config: AudioConfig) => invoke('start_mic_test', { config }),
  stopMicTest: () => invoke('stop_mic_test'),
  /** ~15 s of the mic, raw and as sent, saved as two WAVs in the log folder (#583). Resolves when saved. */
  recordMicSample: () => invoke<{ raw: string; sent: string; folder: string; seconds: number }>('record_mic_sample'),
  /** Link stats tick every second only while the connection panel is open and the window focused. */
  async watchLink(on: boolean) {
    try {
      await invoke('watch_voice_link', { on })
    } catch (e) {
      console.warn('could not change link watching', e)
    }
  },
  dismissFailure() {
    voice.joinFailed = null
  },
  dismissDisconnected() {
    voice.disconnectedBy = null
  },
  dismissEnded() {
    voice.ended = null
  },
  /** The "echo detected" hint (#565), for the rest of this call. */
  dismissEchoHint() {
    voice.echoHintDismissed = true
  },
  /** The "you sound quiet" hint (#783), for the rest of this call. */
  dismissQuietHint() {
    voice.quietHintDismissed = true
  },
  /** The "can't hear someone?" hint (#793), for the rest of this call. */
  dismissHealHint() {
    voice.healHintDismissed = true
  },
  /** The rejoin hint's button (#793): leave the call and join the same channel again, as by hand. */
  async rejoin() {
    const channelId = voice.channelId
    if (!channelId) return
    voice.healGaveUp = false
    await voiceApi.leave()
    await voiceApi.join(channelId)
  },
  /** The quiet hint's button (#783): Automatic gain control on, saved and applied live as the Settings switch does. */
  async turnOnAutoGain() {
    const config = { ...loadAudioConfig(), auto_gain: true }
    saveAudioConfig(config)
    voice.micQuiet = false
    voice.audioConfigRev++
    await invoke('set_audio_config', { config })
  },
  /** Levels are only sent while something shows them: call with true when a meter appears, false when it goes. */
  watchMeters(on: boolean) {
    // a meter that appears starts from zero, not from the last level seen before the previous one closed
    if (on) {
      voice.levels = { mic: 0, speaker: 0 }
      voice.gateOpen = false
    }
    return invoke('watch_voice_meters', { on })
  },
}

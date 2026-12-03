<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import Icon from './Icon.svelte'
  import Segmented from './Segmented.svelte'
  import Select, { type SelectOption } from './Select.svelte'
  import { modal } from '../lib/actions'
  import type { Picked } from '../lib/stream/room'
  import { resolutionsFor, type Fps } from '../lib/stream/encodings'
  import { clampGoLive, loadGoLive, saveGoLive } from '../lib/stream/prefs'
  import { errorText, streamCmd } from '../lib/tauri'
  import { stream, streamApi } from '../lib/stream/stream.svelte'
  import { app } from '../lib/store.svelte'
  import { CHOICE_LABEL, defaultChoice, soundChoices, UNIDENTIFIED_TIP, type Sound, type SoundChoice, type SoundProbe } from '../lib/stream/sound'

  let { channelId, picked = $bindable(), onClose }: { channelId: string; picked: Picked; onClose: () => void } = $props()

  const FPS: Fps[] = [15, 30, 60]
  /** How often the live "is it playing" hint is asked for while choosing. */
  const PROBE_EVERY_MS = 1500
  const initial = clampGoLive(loadGoLive(), picked.height)
  let res = $state(initial.res)
  let fps = $state(initial.fps)
  let allowGhosts = $state(initial.allowGhosts)
  // a DM or group call has no ghost viewers (#51): no choice there, and the saved one is left for server channels
  const inServer = $derived(!!app.state.channels[channelId]?.server_id)
  /** The source last chosen by hand for a window, remembered for the next share. */
  let preferred: Sound = initial.sound
  let sound = $state<SoundChoice>(defaultChoice(initial, picked.surface, null))
  let probe = $state<SoundProbe | null>(null)
  const choices = $derived(soundChoices(picked.surface))
  // greyed out only when the app can't be told apart; never because it is silent right now
  const appUnknown = $derived(probe?.identified === false)
  // the Pulse dropdown's rows (#458): the app by its own name and icon, then everything, then none
  const soundOptions = $derived<SelectOption[]>(choices.map((c) => c === 'app'
    ? { value: c, label: probe?.identified && probe.app ? probe.app : CHOICE_LABEL.app, disabled: appUnknown, tip: appUnknown ? UNIDENTIFIED_TIP : undefined }
    : { value: c, label: CHOICE_LABEL[c] }))
  function pickSound(v: string | null) {
    sound = v as SoundChoice
    choose(sound)
  }

  $effect(() => {
    if (picked.surface !== 'window') return
    const window = { hwnd: picked.hwnd ?? null, title: picked.label }
    probe = null
    let gone = false
    let t: ReturnType<typeof setTimeout> | undefined
    // one probe at a time (each walks every process): the next is asked for once this one answers
    const ask = async () => {
      const p = await streamCmd.audioProbe(window).catch(() => null)
      if (gone) return
      if (p) {
        probe = p
        if (!p.identified && sound === 'app') sound = 'everything'
      }
      t = setTimeout(ask, PROBE_EVERY_MS)
    }
    void ask()
    return () => {
      gone = true
      clearTimeout(t)
    }
  })

  function choose(c: SoundChoice) {
    if (c !== 'off' && picked.surface === 'window') preferred = c
  }
  let busy = $state(false)
  let pickError = $state('')
  let video = $state<HTMLVideoElement>()
  // The capture belongs to this dialog until Go Live hands it to the stream.
  let track = picked.track
  let handedOff = false
  let destroyed = false

  onDestroy(() => {
    destroyed = true
    if (!handedOff) track.stop()
  })

  const resolutions = $derived(resolutionsFor(picked.height))

  onMount(() => {
    stream.error = ''
  })

  $effect(() => {
    const v = video
    if (!v) return
    v.srcObject = new MediaStream([picked.track.mediaStreamTrack])
    // the capture outlives the dialog (Go Live hands it over): don't leave this element holding it (#766)
    return () => {
      v.srcObject = null
    }
  })

  async function changeSource() {
    try {
      const { StreamRoom } = await import('../lib/stream/room')
      const next = await StreamRoom.pick()
      if (destroyed) return void next.track.stop()
      track.stop()
      picked = next
      track = next.track
      const c = clampGoLive({ res, fps, audio: sound !== 'off', allowGhosts, sound: preferred }, next.height)
      res = c.res
      fps = c.fps
      sound = defaultChoice(c, next.surface, null)
      pickError = ''
    } catch (e) {
      // cancelled: keep the current source
      if ((e as Error)?.name !== 'NotAllowedError') pickError = errorText(e)
    }
  }

  /** `confirmed`: a clash with a ghost watch elsewhere was answered "Stop & go live". */
  async function goLive(confirmed = false) {
    if (busy || destroyed) return
    // a ghost watch started elsewhere since the picker opened (#360): going live would end it, so that's asked first
    if (!confirmed && streamApi.goLiveClashes(channelId, () => goLive(true))) return
    busy = true
    const settings = { res, fps, audio: sound !== 'off', allowGhosts, sound: sound === 'off' ? preferred : sound }
    // a screen share's Everything is not a choice against This app next time
    saveGoLive({ ...settings, sound: preferred })
    handedOff = true
    try {
      await streamApi.goLive(channelId, track, picked.label, { ...settings, allowGhosts: inServer && allowGhosts })
      onClose() // the track now belongs to the live stream
    } catch {
      // kept for Retry, unless the dialog is already gone (its onDestroy left the capture to us)
      if (destroyed) track.stop()
      else handedOff = false
    } finally {
      busy = false
    }
  }

  function cancel() {
    if (busy) return
    onClose() // onDestroy stops the capture
  }
</script>

{#snippet soundRow(o: SelectOption, at: { button: boolean; selected: boolean })}
  <span class="sound-opt">
    {#if o.value === 'app'}
      {#if probe?.icon}<img class="app-icon" src={probe.icon} alt="" draggable="false" />{:else}<Icon name="screen" size={16} />{/if}
    {:else if o.value === 'everything'}<Icon name="speaker" size={16} />
    {:else}<Icon name="speakerOff" size={16} />{/if}
    <span class="opt-label">{o.label}</span>
    {#if o.value === 'app' && at.selected && probe?.identified}
      <!-- the app's level when last asked (#229), live while choosing: scaled, not sized, so it moves without a layout -->
      <span class="level" data-sound-level role="meter" aria-label={probe.playing ? 'Playing sound' : 'Not playing sound right now'}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={probe.playing ? probe.level : 0}>
        <span class="fill" style:transform="scaleX({probe.playing ? Math.min(1, Math.max(0, probe.level / 100)) : 0})"></span></span>
    {/if}
  </span>
{/snippet}

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={cancel}></div>
  <div class="modal pop-in" role="dialog" aria-modal="true" aria-label="Go Live" tabindex="-1" use:modal={cancel}>
    <div class="top">
      <h1 class="modal-title">Go Live</h1>
      <button type="button" class="icon-btn round modal-close" aria-label="Cancel" disabled={busy} onclick={cancel}><Icon name="x" size={16} /></button>
    </div>
    <video bind:this={video} muted autoplay playsinline></video>
    <div class="source">
      <span class="label" data-tip={picked.label}>{picked.label}</span>
      <button type="button" class="btn btn-secondary" disabled={busy} onclick={changeSource}>Change source</button>
    </div>

    <!-- the fieldsets disable their pickers while starting -->
    <fieldset disabled={busy}>
      <legend>Resolution</legend>
      <Segmented label="Resolution" size="sm" options={resolutions.map((r) => ({ value: r, label: `${r}p` }))} value={res} onchange={(v) => (res = v)} />
    </fieldset>
    <fieldset disabled={busy}>
      <legend>Frame rate</legend>
      <Segmented label="Frame rate" size="sm" options={FPS.map((f) => ({ value: f, label: `${f} fps` }))} value={fps} onchange={(v) => (fps = v)} />
    </fieldset>
    <div class="sound-row">
      <span class="legend">Sound</span>
      <div class="sound-select"><Select label="Sound" value={sound} options={soundOptions} onchange={pickSound} disabled={busy} row={soundRow} /></div>
    </div>
    {#if inServer}<label class="check" data-tip="People in the server who aren't in this call can watch without showing up; you see how many (👻)"><input type="checkbox" bind:checked={allowGhosts} disabled={busy} /> Allow ghost viewers</label>{/if}

    {#if pickError || stream.error}<p class="err" role="alert">{pickError || stream.error}</p>{/if}
    <div class="actions">
      <button type="button" class="btn btn-lg btn-secondary" disabled={busy} onclick={cancel}>Cancel</button>
      <button type="button" class="btn btn-lg btn-primary" disabled={busy} onclick={() => goLive()}>{busy ? 'Starting…' : stream.error ? 'Retry' : 'Go Live'}</button>
    </div>
  </div>
</div>

<style>
  .overlay { position: fixed; inset: 0; z-index: 30; }
  .modal { width: min(480px, 100%); }
  .top { display: flex; align-items: center; justify-content: space-between; }
  video { width: 100%; aspect-ratio: 16 / 9; background: #000; border-radius: var(--radius-md); object-fit: contain; }
  .source { display: flex; align-items: center; gap: 10px; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); font-size: 13px; }
  fieldset { margin: 0; padding: 0; border: 0; min-width: 0; display: flex; align-items: center; }
  legend { float: left; width: 96px; flex-shrink: 0; padding: 0; color: var(--text-2); font-size: 12px; font-weight: 600; }
  fieldset:disabled :global(.seg) { opacity: .5; }
  label { display: flex; align-items: center; gap: 6px; font-size: 14px; }
  input { accent-color: var(--accent); }
  /* the sound dropdown (#458), level with the picker rows' legends */
  .sound-row { display: flex; align-items: center; }
  .sound-row .legend { width: 96px; flex-shrink: 0; color: var(--text-2); font-size: 12px; font-weight: 600; }
  .sound-select { flex: 1; min-width: 0; }
  .sound-opt { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .sound-opt > :global(svg) { flex-shrink: 0; color: var(--text-3); }
  .app-icon { width: 16px; height: 16px; flex-shrink: 0; object-fit: contain; }
  .opt-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .level { flex-shrink: 0; display: inline-block; width: 36px; height: 6px; border-radius: var(--radius-xs); background: var(--line); overflow: hidden; }
  .level .fill { display: block; width: 100%; height: 100%; background: var(--accent); transform-origin: left; transition: transform var(--dur); }
  .err { margin: 0; font-size: 13px; color: var(--danger-text); }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>

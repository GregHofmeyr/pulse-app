<script lang="ts">
  import { ringPrefs, setClassicRings } from '../lib/speakingRing.svelte'
  import { onDestroy, onMount } from 'svelte'
  import Select from './Select.svelte'
  import Segmented from './Segmented.svelte'
  import SoundSettings from './SoundSettings.svelte'
  import InfoTip from './InfoTip.svelte'
  import VolumeMixer from './VolumeMixer.svelte'
  import { voice, voiceApi } from '../lib/voice.svelte'
  import { api } from '../lib/tauri'
  import { downloadModel, listenModel, lowDelayModel, refreshModel } from '../lib/models.svelte'
  import { echoDecision, loadAudioConfig, modelLine, processedMicHint, saveAudioConfig, type AudioConfig, type AudioDevice, type EchoMode, type NsLevel } from '../lib/voiceui'
  import { rise } from '../lib/motion'

  let cfg = $state<AudioConfig>(loadAudioConfig())
  // a change made elsewhere (the call's "turn on auto gain", #783) shows here, and isn't undone by the next save
  $effect(() => {
    if (voice.audioConfigRev) cfg.auto_gain = loadAudioConfig().auto_gain
  })
  let inputs = $state<AudioDevice[]>([])
  let outputs = $state<AudioDevice[]>([])
  let testing = $state(false)
  // In a call (or joining one) the devices are the call's: a test would open them twice (the core refuses it too).
  const inCall = $derived(!!voice.channelId || !!voice.joining)
  // joining stops a running test (core-side): the button goes back to "Let's check", and the test's clipping hint
  // goes with it (the call judges its own mic, #591)
  $effect(() => {
    if (inCall && testing) {
      testing = false
      voice.micClipping = false
    }
  })
  const SENS_MAX = 0.2
  // how long the mic has been completely silent (drives the "no sound" hint)
  let lastSound = Date.now()
  let silentFor = $state(0)
  $effect(() => {
    if (voice.levels.mic > 0.0005) lastSound = Date.now()
    silentFor = Date.now() - lastSound
  })
  $effect(() => {
    if (testing) lastSound = Date.now()
  })
  let error = $state('')
  const linux = navigator.userAgent.includes('Linux')
  // Linux lists real devices through the sound server; only ALSA's fallback has nothing but "default"
  let listed = $state(false)
  const noSoundServer = $derived(linux && listed && [...inputs, ...outputs].every((d) => d.name === 'default'))

  // The in-call meter: the core only sends levels while this page is open.
  onMount(() => {
    void voiceApi.watchMeters(true).catch(() => {})
    return () => void voiceApi.watchMeters(false).catch(() => {})
  })
  onMount(async () => {
    try {
      const d = await voiceApi.listDevices()
      inputs = d.inputs
      outputs = d.outputs
      // only a real list says anything about the sound server (a timed-out one is empty, #353)
      listed = true
    } catch {
      /* device list is optional */
    }
  })
  // Strong (low delay)'s model (#77): where it is, and its download's progress while the page is open
  onMount(() => {
    void refreshModel()
    let off: (() => void) | null = null
    let gone = false
    listenModel()
      .then((f) => (gone ? f() : (off = f)))
      .catch(() => {})
    return () => {
      gone = true
      off?.()
    }
  })
  onDestroy(() => {
    if (testing) void voiceApi.stopMicTest()
  })

  async function apply() {
    saveAudioConfig(cfg)
    try {
      await voiceApi.setAudioConfig(cfg)
      if (testing) {
        await voiceApi.stopMicTest()
        // the restarted test judges clipping afresh (#591)
        voice.micClipping = false
        await voiceApi.startMicTest(cfg)
      }
    } catch (e) {
      error = typeof e === 'string' ? e : 'Could not apply settings'
    }
  }

  async function toggleTest() {
    error = ''
    try {
      if (testing) await voiceApi.stopMicTest()
      else await voiceApi.startMicTest(cfg)
      testing = !testing
      // each test judges clipping afresh (the core's hint starts over); out of a call nothing else clears it
      if (!inCall) voice.micClipping = false
    } catch (e) {
      error = typeof e === 'string' ? e : 'Mic test failed'
    }
  }

  // "Record a mic sample" (#583): needs the mic running, in a call or in the test
  let recording = $state(false)
  let sample = $state<{ raw: string; folder: string; seconds: number } | null>(null)
  async function recordSample() {
    error = ''
    sample = null
    recording = true
    try {
      sample = await voiceApi.recordMicSample()
    } catch (e) {
      error = typeof e === 'string' ? e : 'Could not record a mic sample'
    } finally {
      recording = false
    }
  }

  // `mic`: it changes your mic's sound (Your mic), else what you hear (What you hear)
  const toggles: { key: 'voice_clarity_eq' | 'auto_gain' | 'even_out_voices'; label: string; help: string; mic: boolean }[] = [
    { key: 'voice_clarity_eq', label: 'Voice clarity EQ', help: 'Cuts boominess, adds a little clarity and softens harsh "s" sounds.', mic: true },
    { key: 'auto_gain', label: 'Automatic gain control', help: 'Brings a quiet mic up to a good level by itself.', mic: true },
    { key: 'even_out_voices', label: 'Even out voice volumes', help: "Brings quiet and loud people closer to the same volume. Each person's own volume still applies on top.", mic: false },
  ]
  // what Auto decided for the output open now (#172)
  const echoLine = $derived(echoDecision(voice.echo, cfg.echo_mode))
  const echoModes: { value: EchoMode; label: string }[] = [
    { value: 'auto', label: 'Auto' },
    { value: 'on', label: 'On' },
    { value: 'off', label: 'Off' },
  ]
  const levels: { value: NsLevel; label: string }[] = [
    { value: 'off', label: 'Off' },
    { value: 'standard', label: 'Standard' },
    { value: 'light', label: 'Light' },
    { value: 'strong', label: 'Strong' },
    { value: 'strong_low_delay', label: 'Strong (low delay)' },
  ]
  // Picking low delay starts its model's download (Strong runs until it's ready; the core switches by itself).
  function pickLevel(v: NsLevel) {
    cfg.noise_suppression = v
    void apply()
    if (v === 'strong_low_delay') void downloadModel()
  }
  const modelText = $derived(modelLine(lowDelayModel.status))
  // a virtual mic that already suppresses noise, under Strong (#588)
  const processedHint = $derived(processedMicHint(inputs, cfg.input, cfg.noise_suppression))
</script>

<section class="settings-pane">
<h2>Voice &amp; Audio</h2>
<!-- in short groups: your devices, your mic's processing, the mic check, what you hear; a long helper's detail is
     its line's tooltip -->
<div class="settings-group">
  <h3 class="settings-section-title">Devices</h3>
  <div class="two">
  <div class="settings-field"><span class="settings-label">INPUT DEVICE</span>
    <Select label="Input device" bind:value={cfg.input} onchange={apply}
      options={[{ value: null, label: 'System default' }, ...inputs.filter((d) => d.name !== 'default').map((d) => ({ value: d.name, label: d.name }))]} />
  </div>
  <div class="settings-field"><span class="settings-label">OUTPUT DEVICE</span>
    <Select label="Output device" bind:value={cfg.output} onchange={apply}
      options={[{ value: null, label: 'System default' }, ...outputs.filter((d) => d.name !== 'default').map((d) => ({ value: d.name, label: d.name }))]} />
  </div>
</div>
{#if noSoundServer}<p class="hint">No sound server found: pick devices in your system sound settings.</p>{/if}

<div class="two">
  <label class="settings-label">INPUT GAIN <strong>{(cfg.input_gain_pct / 100).toFixed(1)}×</strong>
    <input type="range" min="50" max="400" step="10" bind:value={cfg.input_gain_pct} onchange={apply} />
    <span class="hint gain-hint">Pulse sets how loud you're sent. This only trims a very quiet or very loud mic.</span>
  </label>
  <div class="settings-field"><span class="settings-label">INPUT SENSITIVITY</span>
    <!-- the slider sits ON the level meter, so its thumb is the threshold marker -->
    <div class="row auto">
      <div><strong>Automatically determine sensitivity</strong></div>
      <button class="switch" aria-label="Automatically determine sensitivity" aria-pressed={cfg.auto_sensitivity} class:on={cfg.auto_sensitivity}
        onclick={() => { cfg.auto_sensitivity = !cfg.auto_sensitivity; apply() }}><span></span></button>
    </div>
    <!-- the slider sits ON the level meter, so its thumb is the threshold marker -->
    <div class="sens">
      <div class="meter" aria-hidden="true"><div class="fill" class:over={cfg.auto_sensitivity ? voice.gateOpen : voice.levels.mic >= cfg.sensitivity} style:transform="scaleX({Math.min(1, voice.levels.mic / SENS_MAX)})"></div></div>
      {#if !cfg.auto_sensitivity}
        <input type="range" min="0" max={SENS_MAX} step="0.002" bind:value={cfg.sensitivity} onchange={apply} aria-label="Sensitivity threshold" />
      {/if}
    </div>
  </div>
</div>

</div>

<div class="settings-group">
<h3 class="settings-section-title">Your mic</h3>
<div class="settings-field"><span class="settings-label">NOISE SUPPRESSION</span>
  <Segmented label="Noise suppression" options={levels} value={cfg.noise_suppression} onchange={pickLevel} />
  {#if cfg.noise_suppression === 'light'}
    <small in:rise out:rise data-ns-light data-tip="Like SteelSeries Sonar or NVIDIA Broadcast.">For mics that already clean up their own sound.</small>
  {/if}
  {#if cfg.noise_suppression === 'strong_low_delay'}
    <small in:rise out:rise>Less delay, uses more CPU and memory.</small>
    {#if modelText}
      <div class="model" in:rise out:rise data-model-state={lowDelayModel.status.state}>
        <small role="status">{modelText}</small>
        {#if lowDelayModel.status.state === 'failed' || lowDelayModel.status.state === 'missing'}
          <button class="btn btn-secondary" onclick={() => void downloadModel()}>{lowDelayModel.status.state === 'failed' ? 'Retry' : 'Download'}</button>
        {/if}
      </div>
    {/if}
  {/if}
  {#if processedHint}<small data-processed-mic-hint role="status">{processedHint}</small>{/if}
  {#if voice.ns.note}<p class="warn" role="status">{voice.ns.note}</p>{/if}
</div>

<div class="settings-field"><span class="settings-label">ECHO CANCELLATION<InfoTip inline label="About echo cancellation" tip="Stops your speakers leaking into your mic. Auto keeps it on for every output, headsets included. Choose Off if headphones make your voice choppy." /></span>
  <Segmented label="Echo cancellation" options={echoModes} value={cfg.echo_mode} onchange={(v) => { cfg.echo_mode = v; apply() }} />
  {#if echoLine}<small data-echo-decision role="status">{echoLine}</small>{/if}
</div>

<div class="toggles">
  {#each toggles.filter((t) => t.mic) as t (t.key)}{@render toggle(t)}{/each}
</div>
</div>

<div class="settings-group">
<h3 class="settings-section-title">Mic check</h3>
<div class="check">
  <button class="btn btn-lg btn-primary" onclick={toggleTest} disabled={inCall && !testing}>{testing ? 'Stop' : "Let's check"}</button>
  {#if testing || inCall}<small data-mic-test-hint>{testing ? 'You should hear yourself shortly. Use headphones.' : 'Leave the call to test your mic.'}</small>{/if}
</div>
<div class="row as-others">
  <div>
    <strong>Hear yourself as others do<InfoTip inline label="About hearing yourself as others do" tip="Plays your mic back through the voice codec and levelling a friend's Pulse uses. Adds about 25 ms of delay." /></strong>
  </div>
  <button class="switch" aria-label="Hear yourself as others do" aria-pressed={cfg.mic_test_as_others_hear} class:on={cfg.mic_test_as_others_hear}
    onclick={() => { cfg.mic_test_as_others_hear = !cfg.mic_test_as_others_hear; apply() }}><span></span></button>
</div>
<div class="sample">
  <button class="btn btn-secondary" onclick={() => void recordSample()} disabled={recording || (!inCall && !testing)}>{recording ? 'Recording…' : 'Record a mic sample'}</button>
  <small data-mic-sample-hint>{recording ? 'Speak normally for 15 seconds.' : inCall || testing ? '15 seconds of your mic, for a bug report.' : 'Join a call or start “Let\'s check” first.'}</small>
</div>
{#if sample}
  <div class="sample" data-mic-sample-saved role="status">
    <small data-tip="mic-sample-raw.wav and mic-sample-sent.wav: your mic before and after processing.">Saved to <code>{sample.folder}</code>. Attach both files to your bug report.</small>
    <button class="btn btn-secondary" onclick={() => sample && void api.revealPath(sample.raw).catch(() => {})}>Show in folder</button>
  </div>
{/if}
{#if voice.micClipping && (testing || inCall)}
  <p class="warn" in:rise out:rise data-mic-clipping role="status">Your mic is clipping. Turn it down in {linux ? 'your system sound settings' : 'Windows'} or your mic's app.</p>
{/if}
{#if testing && silentFor > 3000}
  <p class="warn" in:rise out:rise role="status" data-tip="Some Bluetooth headsets need a different headset codec.">No sound from your mic. Check it isn't muted, or pick another input.</p>
{/if}
{#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
</div>

{#snippet toggle(t: (typeof toggles)[number])}
  <div class="switch-row">
    <div><strong>{t.label}<InfoTip inline label="About {t.label}" tip={t.help} /></strong></div>
    <button class="switch" aria-label={t.label} aria-pressed={cfg[t.key]} class:on={cfg[t.key]}
      onclick={() => { cfg[t.key] = !cfg[t.key]; apply() }}><span></span></button>
  </div>
{/snippet}

<div class="settings-group">
<h3 class="settings-section-title">What you hear</h3>
<div class="toggles">
  {#each toggles.filter((t) => !t.mic) as t (t.key)}{@render toggle(t)}{/each}
  <!-- this device only, and never sent to the core (#651) -->
  <div class="switch-row">
    <div><strong>Show everyone's rings as Classic<InfoTip inline label="About Classic rings" tip="Every speaking ring as the plain ring: lighter on slower PCs, and calmer if motion distracts you." /></strong></div>
    <button class="switch" aria-label="Show everyone's rings as Classic" aria-pressed={ringPrefs.classic} class:on={ringPrefs.classic}
      onclick={() => setClassicRings(!ringPrefs.classic)}><span></span></button>
  </div>
</div>
</div>

<SoundSettings />
<VolumeMixer />
</section>

<style>
  .two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
  label { display: flex; flex-direction: column; gap: 8px; }
  label strong { color: var(--text); letter-spacing: 0; }
  input[type='range'] { accent-color: var(--accent); }
  .hint { margin: -8px 0 0; font-size: 12px; color: var(--text-3); }
  .gain-hint { display: block; margin: 6px 0 0; font-weight: 400; text-transform: none; letter-spacing: normal; overflow-wrap: anywhere; }
  .sens { position: relative; height: 22px; display: flex; align-items: center; }
  .meter { position: absolute; left: 0; right: 0; height: 12px; border-radius: var(--radius-xs); background: var(--line); overflow: hidden; }
  /* scaled, not sized, and not eased: a level event moves it at once without a layout (#173) */
  .fill { width: 100%; height: 100%; background: var(--ok-deep); transform-origin: left; }
  .fill.over { background: var(--ok); }
  .sens input[type='range'] { position: relative; width: 100%; margin: 0; background: transparent; -webkit-appearance: none; appearance: none; height: 22px; }
  .sens input[type='range']::-webkit-slider-runnable-track { background: transparent; height: 22px; }
  .sens input[type='range']::-webkit-slider-thumb { -webkit-appearance: none; width: 6px; height: 22px; border-radius: 3px; background: var(--text); box-shadow: 0 0 0 2px var(--ring); }
  .warn { margin: -8px 0 0; padding: 10px 12px; border-radius: var(--radius-md); background: var(--warn-soft); color: var(--warn-text); font-size: 13px; overflow-wrap: anywhere; }
  .check { display: flex; align-items: center; gap: 12px; padding: 16px; background: var(--bg-2); border-radius: var(--radius); }
  .toggles { display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
  .row > div { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .row .switch { flex-shrink: 0; }
  .row.as-others { margin-top: -8px; padding: 12px 16px; border: 0; border-radius: var(--radius); background: var(--bg-2); }
  .row.auto { padding: 0; border: 0; }
  .sample { display: flex; align-items: center; gap: 12px; margin-top: -8px; }
  .sample code { word-break: break-all; }
  .model { display: flex; align-items: center; gap: 12px; }
</style>

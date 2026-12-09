<script lang="ts">
  import PersonZone from './PersonZone.svelte'
  import Icon from './Icon.svelte'
  import LinkStatsPanel from './LinkStatsPanel.svelte'
  import CallActions from './CallActions.svelte'
  import { app } from '../lib/store.svelte'
  import { displayName } from '../lib/selectors'
  import { conversationName } from '../lib/conversations'
  import { voice, voiceApi } from '../lib/voice.svelte'
  import { stageLabel } from '../lib/voicestage'
  import { END_TEXT, loadAudioConfig, noMicTip, noSoundTip } from '../lib/voiceui'
  import { isWindows } from '../lib/stream/platform'
  import { rise } from '../lib/motion'

  // during a switch, the channel being joined
  const channelId = $derived(voice.joining ?? voice.channelId ?? voice.joinFailed?.channelId ?? null)
  // a DM or group call (#50) is named like the conversation
  const channelName = $derived(!channelId ? '' : app.state.channels[channelId]?.server_id === null ? conversationName(app.state, channelId) : (app.state.channels[channelId]?.name ?? ''))
  const visible = $derived(!!(voice.channelId || voice.joining || voice.joinFailed))
  const failed = $derived(voice.joinFailed && !voice.joining && !voice.channelId ? voice.joinFailed : null)
  const clickable = $derived(!failed && (voice.stage.stage === 'connected' || voice.stage.stage === 'starting_audio'))
  const warn = $derived(!clickable)
  // Server muted or deafened in this call's server (#140): who did it stays in view while it holds.
  const callServer = $derived((voice.channelId && app.state.channels[voice.channelId]?.server_id) || null)
  const held = $derived(callServer && app.state.me ? app.state.serverVoice[callServer]?.[app.state.me.id] : undefined)
  const serverNotice = $derived(
    held?.deafened_by ? `You were server deafened by ${displayName(app.state, callServer, held.deafened_by)}.`
    : held?.muted_by ? `You were server muted by ${displayName(app.state, callServer, held.muted_by)}.`
    : null,
  )
  const kicked = $derived(voice.disconnectedBy && !voice.channelId && !voice.joining ? voice.disconnectedBy : null)
  const kickedText = $derived.by(() => {
    if (!kicked) return ''
    const server = app.state.channels[kicked.channelId]?.server_id ?? null
    const where = app.state.channels[kicked.channelId]?.name
    return `${displayName(app.state, server, kicked.by)} disconnected you${where ? ` from ${where}` : ''}.`
  })
  // #352: why the last call ended by itself; "X disconnected you" already says it when that's why
  const ended = $derived(voice.ended && !kicked && !voice.channelId && !voice.joining ? voice.ended : null)
  // #351: in the call without a working mic or speakers
  const micTip = $derived(voice.channelId ? noMicTip(voice.deviceGaps.input, voice.micError, voice.micRetrying) : null)
  const soundTip = $derived(voice.channelId ? noSoundTip(voice.deviceGaps.output) : null)
  let open = $state(false)
  let trigger = $state<HTMLButtonElement>()
  const TRIGGER = '[data-voice-status-trigger]'

  function close(refocus: boolean) {
    open = false
    if (refocus) trigger?.focus()
  }

  let box = $state<HTMLDivElement>()
  let status = $state<HTMLSpanElement>()
  let refocus = false
  // before the trigger and panel go: was focus on them? (afterwards it has already dropped to the body)
  // Focus elsewhere in the block (Leave) stays where it is.
  $effect.pre(() => {
    if (clickable) return
    const at = document.activeElement
    if (at && (trigger?.contains(at) || box?.querySelector('[role=dialog]')?.contains(at))) refocus = true
  })
  // the panel only exists while there is a connection to describe
  $effect(() => {
    if (clickable) return
    open = false
    if (refocus && status) status.focus()
    refocus = false
  })
</script>

{#if kicked}
  <p class="vc-note vc-kicked" in:rise out:rise role="status">
    <PersonZone userId={kicked.by} channelId={kicked.channelId}><span>{kickedText} You can join again.</span></PersonZone>
    <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissDisconnected()}><Icon name="x" size={16} /></button>
  </p>
{/if}
{#if ended}
  <p class="vc-note vc-ended" in:rise out:rise role="status">
    <span>{END_TEXT[ended.reason]}</span>
    {#if ended.reason === 'connection_lost'}<button class="btn btn-primary" onclick={() => voiceApi.join(ended.channelId)}>Rejoin</button>{/if}
    <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissEnded()}><Icon name="x" size={16} /></button>
  </p>
{/if}
{#if visible}
  <!-- above the call row (#139): the notice grows upward, so the row and hang-up button don't move -->
  {#if serverNotice && voice.channelId}
    <p class="vc-note vc-server" in:rise out:rise role="status">
      <Icon name={held?.deafened_by ? 'headphonesOff' : 'micOff'} size={14} />
      <PersonZone userId={held?.deafened_by ?? held?.muted_by} serverId={callServer}><span><strong>{serverNotice}</strong> Someone else in the server can undo it.</span></PersonZone>
    </p>
  {/if}
  {#if voice.micSilent && voice.channelId}
    <p class="vc-mic" in:rise out:rise role="status">
      <strong>No sound from your mic.</strong>
      Check it isn't muted on the headset{isWindows() ? ", and that Windows lets apps use the microphone (Settings → Privacy → Microphone)" : ''}.
    </p>
  {/if}
  {#if voice.echoDetected && !voice.echoHintDismissed && voice.channelId}
    <p class="vc-mic vc-echo" in:rise out:rise role="status">
      <span>Echo detected — try headphones or lower your speaker volume.</span>
      <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissEchoHint()}><Icon name="x" size={16} /></button>
    </p>
  {/if}
  {#if voice.micQuiet && !voice.quietHintDismissed && voice.channelId && !loadAudioConfig().auto_gain}
    <p class="vc-mic vc-echo vc-quiet" in:rise out:rise role="status">
      <span>You sound quiet.</span>
      <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissQuietHint()}><Icon name="x" size={16} /></button>
      <button class="btn btn-secondary vc-agc" data-tip="Turn on Automatic gain control" onclick={() => void voiceApi.turnOnAutoGain().catch(() => {})}>Turn on auto gain</button>
    </p>
  {/if}
  {#if voice.healGaveUp && !voice.healHintDismissed && voice.channelId}
    <!-- #793: the self-heal won't fix someone's stalled audio; a rejoin of your own may -->
    <p class="vc-mic vc-echo vc-heal" in:rise out:rise role="status">
      <span>Can't hear someone?</span>
      <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissHealHint()}><Icon name="x" size={16} /></button>
      <button class="btn btn-secondary vc-rejoin" data-tip="Leave and join this channel again" onclick={() => void voiceApi.rejoin().catch(() => {})}>Rejoin</button>
    </p>
  {/if}
  <!-- the call card: its connection details, then (in a call) Go Live and Soundboard (#221), right above the account
       row's mute and deafen -->
  <div class="vc-card" in:rise out:rise>
  <div class="vc" bind:this={box}>
    {#if failed}
      <span class="vc-bars warn"><span></span><span></span><span></span></span>
      <span class="vc-text"><strong class="bad">Couldn't connect</strong><small data-tip={failed.error}>{failed.error}</small></span>
      <button class="btn btn-primary" onclick={() => voiceApi.retry()}>Retry</button>
      <button class="icon-btn icon-btn-sm" aria-label="Dismiss" onclick={() => voiceApi.dismissFailure()}><Icon name="x" size={16} /></button>
    {:else}
      {#if clickable}
        <button class="vc-main" aria-haspopup="dialog" aria-expanded={open} data-voice-status-trigger bind:this={trigger} onkeydown={(e) => { if (open && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(true) } }} onclick={() => (open = !open)}>
          <span class="vc-bars"><span></span><span></span><span></span></span>
          <span class="vc-text"><strong>{stageLabel(voice.stage)}</strong><small>{channelName}</small></span>
        </button>
      {:else}
        <span class="vc-main" tabindex="-1" bind:this={status}>
          <span class="vc-bars warn"><span></span><span></span><span></span></span>
          <span class="vc-text"><strong class:warn>{stageLabel(voice.stage)}</strong><small>{channelName}</small></span>
        </span>
      {/if}
      {#if micTip}<span class="vc-chip" role="status" aria-label={micTip} data-tip={micTip}><Icon name="micOff" size={12} />No mic</span>{/if}
      {#if soundTip}<span class="vc-chip" role="status" aria-label={soundTip} data-tip={soundTip}><Icon name="soundOff" size={12} />No sound</span>{/if}
      <button class="vc-leave" aria-label="Leave voice" onclick={() => voiceApi.leave()}><Icon name="hangup" size={17} /></button>
    {/if}
    {#if open && clickable}<LinkStatsPanel {channelName} onClose={close} triggerSelector={TRIGGER} />{/if}
  </div>
  {#if voice.channelId && !failed}<CallActions channelId={voice.channelId} />{/if}
  </div>
{/if}

<style>
  .vc-card { margin: 0 8px 8px; background: var(--bg-2); border-radius: var(--radius-lg); }
  .vc { position: relative; padding: 10px 10px 10px 14px; display: flex; align-items: center; gap: 10px; }
  .vc-card > :global(.call-actions) { padding: 0 10px 10px; }
  .vc-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; }
  button.vc-main { cursor: pointer; }
  .vc-bars { display: flex; align-items: flex-end; gap: 2px; height: 14px; }
  .vc-bars span { width: 3px; border-radius: 1px; background: var(--ok); }
  .vc-bars span:nth-child(1) { height: 5px; } .vc-bars span:nth-child(2) { height: 9px; } .vc-bars span:nth-child(3) { height: 14px; }
  .vc-bars.warn span { background: var(--warn); }
  .vc-text { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .vc-text strong { font-size: 13px; color: var(--ok-text); }
  .vc-text strong.warn { color: var(--warn-text); }
  .vc-text strong.bad { color: var(--danger-text); }
  .vc-text small { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vc-chip { flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; background: var(--warn-soft); color: var(--warn-text); font-size: 11px; font-weight: 600; white-space: nowrap; cursor: default; }
  .vc-leave { width: 34px; height: 34px; border: 0; border-radius: var(--radius-sm); background: var(--surface-menu); color: var(--danger); display: grid; place-items: center; }
  .vc-leave:hover { background: var(--bg-4); }
  .vc-note { margin: 0 8px 6px; padding: 8px 12px; border-radius: var(--radius-md); background: var(--danger-soft); font-size: 12px; line-height: 1.4; color: var(--danger-text); display: flex; align-items: flex-start; gap: 8px; }
  .vc-note span { flex: 1; min-width: 0; }
  .vc-note :global(svg) { flex-shrink: 0; margin-top: 2px; }
  .vc-kicked, .vc-ended { align-items: center; }
  .vc-mic { margin: 0 8px 6px; padding: 8px 12px; border-radius: var(--radius-md); background: var(--warn-soft); font-size: 12px; line-height: 1.4; color: var(--warn-text); }
  .vc-echo { display: flex; align-items: center; gap: 8px; }
  .vc-echo span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  /* the button under the line, so the text keeps its width in the narrowest sidebar */
  .vc-quiet, .vc-heal { display: grid; grid-template-columns: minmax(0, 1fr) auto; row-gap: 6px; }
  .vc-quiet .vc-agc, .vc-heal .vc-rejoin { grid-row: 2; justify-self: start; display: block; padding: 2px 8px; border: 1px solid var(--warn-text); background: transparent; color: var(--warn-text); font-size: 12px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>

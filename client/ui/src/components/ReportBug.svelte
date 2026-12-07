<script lang="ts">
  import Icon from './Icon.svelte'
  import Segmented from './Segmented.svelte'
  import { modal } from '../lib/actions'
  import { api } from '../lib/tauri'
  import { audioUi, pageUi, reportUi, saveFlow, submitFlow, type ReportState } from '../lib/report'
  import { loadAudioConfig } from '../lib/voiceui'
  import { liveMediaTrack, stream } from '../lib/stream/stream.svelte'

  /** `saveOnly`: not signed in (login screen) — the report can only be saved to a file. */
  let { onClose, saveOnly = false, serverUrl = null }: { onClose: () => void; saveOnly?: boolean; serverUrl?: string | null } = $props()

  // #218: Bug or Idea. An idea is just the words (no log or diagnostics) and has to be sent, so the login screen's
  // save-only dialog stays a bug report.
  type Kind = 'bug' | 'idea'
  const KINDS: { value: Kind; label: string }[] = [{ value: 'bug', label: 'Bug' }, { value: 'idea', label: 'Idea' }]
  let kind = $state<Kind>('bug')
  const idea = $derived(kind === 'idea')
  const title = $derived(idea ? 'Suggest an idea' : 'Report a bug')

  // #584: the last mic sample can go with a bug report, only when ticked (it's the person's voice)
  let hasSample = $state(false)
  let withSample = $state(false)
  $effect(() => {
    void api.micSampleSaved().then((at) => (hasSample = at != null))
  })

  let text = $state('')
  let st = $state<ReportState>({ step: 'edit', message: '' })
  const busy = $derived(st.step === 'sending' || st.step === 'saving')
  const done = $derived(st.step === 'sent' || st.step === 'saved')

  function setKind(k: Kind) {
    if (busy || done) return
    kind = k
    if (st.step === 'failed') st = { step: 'edit', message: '' }
  }

  // #605: the stream state goes with a bug report (live resolution/fps/source kind, how many watched)
  function ui() {
    let surface: string | undefined
    try {
      surface = (liveMediaTrack()?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface
    } catch {
      surface = undefined
    }
    // #607: and the page's memory; and the devices Settings selects (out of a call no device is open to report)
    return { ...reportUi(stream.live, stream.watching, surface), page: pageUi(), audio: audioUi(loadAudioConfig()) }
  }

  async function send(e: SubmitEvent) {
    e.preventDefault()
    if (saveOnly) return save()
    st = idea
      ? await submitFlow(text, { submit: api.submitIdea, onStep: (s) => (st = s), noun: 'Idea' })
      : await submitFlow(text, { submit: (t) => api.submitReport(t, ui(), hasSample && withSample), onStep: (s) => (st = s) })
    // a note to read (#782) keeps the dialog up until Done
    if (st.step === 'sent' && !st.note) setTimeout(onClose, 1500)
  }

  async function save() {
    st = { step: 'saving', message: '' }
    st = await saveFlow(text, { save: (t) => api.saveReport(t, serverUrl, ui(), hasSample && withSample) })
  }
</script>

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={onClose}></div>
  <div class="modal pop-in" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" use:modal={onClose}><form onsubmit={send}>
    <div class="top">
      <h1 class="modal-title">{title}</h1>
      <button type="button" class="icon-btn round modal-close" aria-label="Close" onclick={onClose}><Icon name="x" size={16} /></button>
    </div>
    {#if !saveOnly}
      <div class="kind" class:locked={busy || done}><Segmented label="Report type" options={KINDS} value={kind} onchange={setKind} /></div>
    {/if}
    <textarea class="input" class:idea bind:value={text} maxlength="4000" rows={idea ? 12 : 6} required
      placeholder={idea ? 'What would make Pulse better for you?' : 'What happened? What were you doing?'} disabled={busy || done}></textarea>
    <p class="note">{idea ? 'No logs or system info, just what you write.' : 'Sends your app version, system info and recent app log.'}</p>
    {#if hasSample && !idea}
      <label class="sample" data-tip="15 s of your voice, from Voice settings. Only used to fix this."><input type="checkbox" bind:checked={withSample} disabled={busy || done} /><span>Attach my mic sample</span></label>
    {/if}
    {#if st.message}<p class:ok={done} class:error-text={st.step === 'failed'} role="status">{st.message}</p>{/if}
    {#if st.note}<p class="note">{st.note}</p>{/if}
    <div class="actions">
      {#if st.step === 'failed' && !saveOnly && !idea}
        <button type="button" class="btn btn-lg btn-primary" onclick={save}>Save report</button>
      {:else if done}
        <button type="button" class="btn btn-lg btn-secondary" onclick={onClose}>Done</button>
      {:else}
        <button class="btn btn-lg btn-primary" disabled={busy || !text.trim()}>{busy ? (st.step === 'saving' ? 'Saving…' : 'Sending…') : saveOnly ? 'Save report' : 'Send'}</button>
      {/if}
    </div>
  </form></div>
</div>

<style>
  .overlay { position: fixed; inset: 0; z-index: 30; }
  .modal { width: min(460px, 100%); }
  form { display: contents; }
  .top { display: flex; align-items: center; justify-content: space-between; }
  .kind { display: flex; }
  /* mid-send or sent: the kind can't change under it */
  .kind.locked { pointer-events: none; opacity: .6; }
  textarea { resize: vertical; min-height: 120px; padding: 10px 12px; }
  textarea.idea { min-height: 220px; }
  .sample { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; color: var(--text-2); cursor: pointer; }
  .sample span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .note { margin: 0; font-size: 12px; color: var(--text-3); }
  .ok { margin: 0; font-size: 13px; color: var(--ok-text); word-break: break-all; }
  .actions { display: flex; justify-content: flex-end; }
</style>

<script lang="ts">
  import { diagUi, setDiagOverlay } from '../lib/stream/diag.svelte'
  import InfoTip from './InfoTip.svelte'
  import { onMount } from 'svelte'
  import { api, errorText } from '../lib/tauri'
  import TwoFactorSettings from './TwoFactorSettings.svelte'
  import ChangePassword from './ChangePassword.svelte'
  import { rise } from '../lib/motion'

  // null until the saved value is known: the box can't be changed before then
  let autoSend = $state<boolean | null>(null)
  let reportError = $state('')
  onMount(async () => {
    try {
      autoSend = (await api.getReportSettings()).auto_send_crashes
    } catch (err) {
      reportError = errorText(err)
    }
  })
  async function setAutoSend(on: boolean) {
    const before = autoSend
    autoSend = on
    reportError = ''
    try {
      autoSend = (await api.setReportSettings({ auto_send_crashes: on })).auto_send_crashes
    } catch (err) {
      autoSend = before
      reportError = errorText(err)
    }
  }

  let confirming = $state(false)
  let busy = $state(false)
  let result = $state('')
  let error = $state('')

  const signedOut = (n: number) =>
    n === 0 ? 'No other devices were signed in.' : `Signed out ${n} other device${n === 1 ? '' : 's'}.`

  async function signOutOthers() {
    busy = true
    error = ''
    result = ''
    try {
      result = signedOut(await api.logoutOthers())
      confirming = false
    } catch (err) {
      error = errorText(err)
    } finally {
      busy = false
    }
  }
</script>

<section class="settings-pane">
  <h2>Advanced</h2>
  <div class="settings-field">
    <label class="switch-row">
      <span>Stream diagnostics<InfoTip inline label="About stream diagnostics" tip="Live numbers on streams you share or watch. They're always written to the log for bug reports." /></span>
      <input type="checkbox" role="switch" class="switch" checked={diagUi.on} onchange={(e) => setDiagOverlay(e.currentTarget.checked)} />
    </label>
  </div>

  <div class="settings-field">
    <label class="switch-row">
      <span>Send crash reports automatically<InfoTip inline label="About crash reports" tip="After a crash, a report with the app log goes to the server when you next sign in. Off, it's saved on this computer and you're asked first." /></span>
      <input type="checkbox" role="switch" class="switch" checked={autoSend ?? false} disabled={autoSend === null}
        onchange={(e) => setAutoSend(e.currentTarget.checked)} />
    </label>
    {#if reportError}<p class="error-text" in:rise out:rise role="alert">{reportError}</p>{/if}
  </div>

  <div>
    <h3 class="settings-section-title">Sessions</h3>
    {#if confirming}
      <p class="q">Sign out every other device? This one stays signed in.</p>
      <div class="actions">
        <button class="btn btn-secondary btn-danger-text" disabled={busy} onclick={signOutOthers}>Sign out</button>
        <button class="btn btn-secondary" disabled={busy} onclick={() => (confirming = false)}>Cancel</button>
      </div>
    {:else}
      <button class="btn btn-secondary btn-danger-text" onclick={() => { confirming = true; result = ''; error = '' }}>Sign out all other devices</button>
    {/if}
    {#if result}<p class="ok" role="status">{result}</p>{/if}
    {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
  </div>

  <div><ChangePassword /></div>

  <div><TwoFactorSettings /></div>
</section>

<style>
  .q { margin: 0 0 10px; font-size: 13px; color: var(--text-2); }
  .actions { display: flex; gap: 8px; }
  .ok { margin: 10px 0 0; font-size: 13px; color: var(--text-2); }
  .error-text { margin: 2px 0 0; }
</style>

<script lang="ts">
  // The app's safety net (#132): an error while showing a screen (a render, an effect, or the Shell tearing down at
  // sign-out) leaves "Something went wrong", not a window whose effects quietly stopped. It wraps every screen in App
  // so it outlives a switch between them: a boundary inside the Shell's own branch is torn down with it and can't
  // catch a throw from that teardown. The error goes to the log (lib/uiErrors.ts); Reload mounts the screens afresh,
  // and if that fails again straight away, reloads the page.
  import type { Snippet } from 'svelte'
  import { logBoundaryError } from '../lib/uiErrors'
  import { hideLaunchScreen } from '../lib/launchScreen'
  import ReportBug from './ReportBug.svelte'

  /** `signedIn`: a bug report can be sent; otherwise it can only be saved, as on the login screen. */
  let { children, signedIn = false }: { children: Snippet; signedIn?: boolean } = $props()

  const AGAIN_MS = 10_000
  let lastReset = 0
  let reloadPage = $state(false)
  let reportOpen = $state(false)

  function onerror(e: unknown) {
    logBoundaryError('screen', e)
    hideLaunchScreen() // #722: never leave the splash over the fallback
    reloadPage = Date.now() - lastReset < AGAIN_MS
  }

  function reload(reset: () => void) {
    if (reloadPage) return window.location.reload()
    lastReset = Date.now()
    reportOpen = false
    reset()
  }
</script>

<svelte:boundary {onerror}>
  {@render children()}
  {#snippet failed(_error, reset)}
    <div class="crashed" role="alert" data-tauri-drag-region>
      <h1>Something went wrong</h1>
      <p>Pulse hit an error showing this screen.</p>
      <button type="button" class="btn btn-primary" onclick={() => reload(reset)}>Reload</button>
      <button type="button" class="report" onclick={() => (reportOpen = true)}>Report a bug</button>
    </div>
    {#if reportOpen}<ReportBug saveOnly={!signedIn} onClose={() => (reportOpen = false)} />{/if}
  {/snippet}
</svelte:boundary>

<style>
  .crashed { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; background: var(--bg-0); color: var(--text); text-align: center; }
  h1 { margin: 0; font-size: 20px; font-weight: 700; }
  p { margin: 0; color: var(--text-2); font-size: 14px; }
  /* as on the login screen */
  .report { background: none; border: 0; color: var(--warn-text); font-size: 13px; opacity: .8; }
  .report:hover { opacity: 1; }
</style>

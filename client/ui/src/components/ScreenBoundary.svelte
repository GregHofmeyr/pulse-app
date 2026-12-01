<script lang="ts">
  // The app's safety net (#132): an error while showing a screen (a render, an effect, or the Shell tearing down at
  // sign-out) leaves "Something went wrong", not a window whose effects quietly stopped. It wraps every screen in App
  // so it outlives a switch between them: a boundary inside the Shell's own branch is torn down with it and can't
  // catch a throw from that teardown. The error goes to the log (lib/uiErrors.ts). Reload reloads the whole page, not
  // just the screens: a teardown cut short by a throw can leave the Shell's listeners running (doubled sounds,
  // handlers), which a re-mount wouldn't clear.
  // #795: Svelte sends an error from inside a boundary's own `failed` snippet back to that same boundary, which
  // re-renders the fallback, which throws again: a microtask loop that freezes the window. So the fallback itself is
  // static markup, and anything that runs code (the Report a bug dialog) sits in its own boundary with an empty
  // fallback: a broken dialog closes, logs, and leaves the error screen and its Reload.
  import type { Snippet } from 'svelte'
  import { logBoundaryError } from '../lib/uiErrors'
  import { hideLaunchScreen } from '../lib/launchScreen'
  import ReportBug from './ReportBug.svelte'

  /** `signedIn`: a bug report can be sent; otherwise it can only be saved, as on the login screen. */
  let { children, signedIn = false }: { children: Snippet; signedIn?: boolean } = $props()

  let reportOpen = $state(false)
  let reportBroken = $state(false)

  function onerror(e: unknown) {
    try {
      logBoundaryError('screen', e)
      hideLaunchScreen() // #722: never leave the splash over the fallback
    } catch {
      // the fallback must show whatever logging does
    }
  }

  function onReportError(e: unknown) {
    reportOpen = false
    reportBroken = true
    try {
      logBoundaryError('report', e)
    } catch {
      // as above
    }
  }
</script>

<svelte:boundary {onerror}>
  {@render children()}
  {#snippet failed()}
    <div class="crashed" role="alert" data-tauri-drag-region>
      <h1>Something went wrong</h1>
      <p>Pulse hit an error showing this screen.</p>
      <button type="button" class="btn btn-primary" onclick={() => window.location.reload()}>Reload</button>
      {#if !reportBroken}<button type="button" class="report" onclick={() => (reportOpen = true)}>Report a bug</button>{/if}
    </div>
    {#if reportOpen}
      <svelte:boundary onerror={onReportError}>
        <ReportBug saveOnly={!signedIn} onClose={() => (reportOpen = false)} />
        {#snippet failed()}{/snippet}
      </svelte:boundary>
    {/if}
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

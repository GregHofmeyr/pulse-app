<script lang="ts">
  // A build's link (#621) opened from outside: once you're signed in and your servers are known, its page opens; a
  // build in a server you're not in can't be shown, so this says so instead.
  import { modal } from '../lib/actions'
  import { app } from '../lib/store.svelte'
  import { buildLinks, openBuildLink } from '../lib/buildLinks.svelte'

  $effect(() => {
    const ref = buildLinks.pending
    if (!ref || !app.state.me) return
    buildLinks.pending = null
    openBuildLink(ref)
  })
  const close = () => (buildLinks.denied = false)
</script>

{#if buildLinks.denied}
  <div class="overlay modal-overlay fade-in">
    <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={close}></div>
    <div class="modal pop-in" role="dialog" aria-modal="true" aria-label="Build link" tabindex="-1" use:modal={close}>
      <h1 class="modal-title">Can't open this build</h1>
      <p class="why">It's in a server you're not in.</p>
      <div class="actions">
        <button type="button" class="btn btn-lg btn-secondary" onclick={close}>Close</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .overlay { position: fixed; inset: 0; z-index: 30; }
  .modal { width: min(380px, 100%); }
  .why { margin: 0; color: var(--text-2); }
  .actions { display: flex; justify-content: flex-end; }
</style>

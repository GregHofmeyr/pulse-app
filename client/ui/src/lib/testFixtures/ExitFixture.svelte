<script lang="ts">
  // Test-only (lib/exitReal.svelte.test.ts): a dialog and a cursor menu as the app mounts them, to check against Svelte
  // itself that they're already off the page when their action's cleanup runs, and come back for their exit.
  import { modal, portal } from '../actions'
  import { hasMotion, rise } from '../motion'
  let { dialog = false, menu = false, keyed = 0, rows = [] as string[], list = false }: { dialog?: boolean; menu?: boolean; keyed?: number; rows?: string[]; list?: boolean } = $props()
</script>

<div class="app-root">
  {#if dialog}
    {#key keyed}
      <div class="overlay modal-overlay fade-in" data-test="overlay-{keyed}">
        <div class="modal pop-in" role="dialog" aria-modal="true" tabindex="-1" use:modal={() => {}}><input id="field" /></div>
      </div>
    {/key}
  {/if}
  {#if list}
    <div class="list">
      {#each rows as r (r)}{#if r}<div class="row" data-row={r} out:rise|global={{ on: hasMotion(`gone:${r}`) }}>{r}</div>{/if}{/each}
    </div>
  {/if}
  {#if menu}<div class="menu menu-surface pop-in" data-test="menu" use:portal>item</div>{/if}
</div>

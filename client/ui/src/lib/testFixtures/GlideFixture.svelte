<script lang="ts">
  // Test-only (lib/motionOn.svelte.test.ts): a keyed list whose order changes, as the conversations or members do.
  import { glideOn } from '../motionOn.svelte'
  let { ids = [] as string[], scope = 'a', off = false }: { ids?: string[]; scope?: string; off?: boolean } = $props()
  let el: HTMLElement | undefined = $state()
  glideOn(() => el, () => ids.join(' '), '.row', 'data-id', { off: () => off, scope: () => scope })
</script>

<div class="list" bind:this={el}>{#each ids as id (id)}<div class="row" data-id={id}>{id}</div>{/each}</div>

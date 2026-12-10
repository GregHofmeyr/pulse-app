<script lang="ts">
  // Test-only (lib/motionOn.svelte.test.ts): a list that shows another server's channels without being drawn again.
  import { fadeOn } from '../motionOn.svelte'
  let { serverId = 'a' }: { serverId?: string } = $props()
  let el: HTMLElement | undefined = $state()
  fadeOn(() => el, () => serverId)
</script>

<div class="list" bind:this={el}>{serverId}</div>

<script lang="ts">
  // Test-only (lib/motionOn.svelte.test.ts): a block that swaps its content, as a message does for its edit box.
  import { tweenHeightOn } from '../motionOn.svelte'
  let { editing = false }: { editing?: boolean } = $props()
  let el: HTMLElement | undefined = $state()
  tweenHeightOn(() => el, () => editing)
</script>

<div class="body" bind:this={el}>{#if editing}<textarea></textarea>{:else}<p>text</p>{/if}</div>

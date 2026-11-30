<script lang="ts">
  // PersonZone.test: a zone inside a button with its own (Svelte) click, as on a forwarded message's head.
  import PersonZone from './PersonZone.svelte'
  let { onOuter }: { onOuter: () => void } = $props()
</script>

<button type="button" class="outer" onclick={onOuter}>Forwarded · <PersonZone userId="U2" serverId="S1"><span class="who">sam</span></PersonZone> · now</button>

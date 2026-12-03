<script lang="ts">
  // A small (i) whose tooltip holds what a heading, label or option needs explaining (#756): the explanation lives here
  // instead of a line of subtext under it. Hover or keyboard focus shows it (lib/tooltip.ts); `label` names it for
  // screen readers ("About …").
  import Icon from './Icon.svelte'

  let { tip, label, inline = false }: {
    tip: string
    label: string
    /** Beside a label or option name rather than a heading: no taller than its text. */
    inline?: boolean
  } = $props()
</script>

<button type="button" class="info-tip" class:inline aria-label={label} data-tip={tip}><Icon name="info" size={14} /></button>

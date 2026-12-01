<script lang="ts">
  // ScreenBoundary.test: stands in for the Shell; can throw on its first render or in its teardown.
  type Trap = { render: boolean; teardown: boolean }
  let { trap, channelId }: { trap: Trap; channelId: string } = $props()
  function view() {
    if (trap.render) throw new TypeError('first render failed')
    return channelId
  }
  $effect(() => () => {
    if (trap.teardown) throw new TypeError('teardown failed')
  })
</script>

<p class="shell">{view()}</p>

<script lang="ts">
  // ScreenBoundary.test: stands in for ReportBug when a test wants the fallback's dialog to throw after mounting (#795),
  // as the real one did when a test's lib/tauri mock lacked a function it called.
  $effect(() => {
    throw new TypeError('api.micSampleSaved is not a function')
  })
</script>

<div role="dialog" aria-label="Report a bug"></div>

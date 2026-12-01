<script lang="ts">
  // ScreenBoundary.test: App's shape, one boundary around the screen switch, with App's sign-out order (leave the
  // Shell, then clear its data).
  import { tick } from 'svelte'
  import ScreenBoundary from './ScreenBoundary.svelte'
  import ShellStandIn from './ShellStandInHarness.test.svelte'

  let { trap }: { trap: { render: boolean; teardown: boolean } } = $props()
  let signedIn = $state(true)
  let channel = $state<{ id: string } | undefined>({ id: 'C1' })

  export async function signOut() {
    signedIn = false
    await tick()
    channel = undefined
  }
  export function signIn() {
    channel = { id: 'C2' }
    signedIn = true
  }
</script>

<ScreenBoundary {signedIn}>
  {#if signedIn && channel}
    <ShellStandIn {trap} channelId={channel.id} />
  {:else}
    <p class="login">Log in</p>
  {/if}
</ScreenBoundary>

<script lang="ts">
  // A build's link pasted in a message (#621): a small card with its picture, game and title that opens its page.
  // Anyone in the build's server sees it; someone who isn't (or a deleted build) gets a plain "can't show" line.
  import BuildThumb from './BuildThumb.svelte'
  import Icon from './Icon.svelte'
  import { buildGameName } from '../lib/builds'
  import { app } from '../lib/store.svelte'
  import { linkedBuilds, loadLinkedBuild, openBuildLink } from '../lib/buildLinks.svelte'
  import type { BuildRef } from '../lib/buildLinks'

  let { build }: { build: BuildRef } = $props()

  $effect(() => loadLinkedBuild(build))
  const entry = $derived(linkedBuilds[`${build.channelId}/${build.messageId}`])
  const message = $derived(entry?.status === 'ok' ? entry.message : null)
  const serverId = $derived(app.state.channels[build.channelId]?.server_id ?? null)
  const game = $derived(message && serverId ? buildGameName(app.state, serverId, message) : null)
</script>

{#if message}
  <button type="button" class="card" onclick={() => openBuildLink(build)} aria-label="Open build {message.build?.title}">
    <span class="pic"><BuildThumb {message} /></span>
    <span class="text">
      <span class="kicker"><Icon name="hammer" size={12} />{game ?? 'Build'}</span>
      <span class="title">{message.build?.title}</span>
    </span>
  </button>
{:else if entry?.status === 'gone'}
  <div class="card gone"><Icon name="hammer" size={14} />Can't show this build: it's in a server you're not in, or it was deleted.</div>
{:else}
  <div class="card loading" aria-busy="true"><span class="pic"></span><span class="text"><span class="bar"></span><span class="bar short"></span></span></div>
{/if}

<style>
  .card {
    display: flex; align-items: center; gap: 10px; max-width: min(360px, 100%); min-width: 0; margin-top: 6px;
    padding: 8px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg-2); color: var(--text);
    font: inherit; text-align: left;
  }
  button.card { cursor: pointer; }
  button.card:hover { background: var(--bg-3); }
  button.card:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .pic { flex: none; width: 96px; height: 54px; border-radius: var(--radius-xs); overflow: hidden; background: var(--bg-3); }
  .text { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
  .kicker { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gone { gap: 6px; color: var(--text-3); font-size: 13px; }
  .bar { height: 10px; width: 70%; border-radius: 4px; background: var(--bg-3); }
  .bar.short { width: 40%; }
</style>

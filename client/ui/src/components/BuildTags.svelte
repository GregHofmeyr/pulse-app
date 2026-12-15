<script lang="ts">
  // A build's tags (#624) as plain muted text, `#boss #farming`, never pills (the owner's rule for the game caption and
  // the filter). One line, cut with "…" when it doesn't fit (card and row), or wrapping (the build page, `wrap`). With
  // `onTag`, each is a link-like button that filters the browse view by it (the build page).
  let { tags, onTag, wrap = false }: { tags: string[] | undefined; onTag?: (name: string) => void; wrap?: boolean } = $props()
</script>

{#if tags?.length}
  {#if onTag}
    <span class="build-tags" class:wrap>
      {#each tags as t (t)}<button type="button" class="tag-link" data-tip="Show builds tagged #{t}" onclick={() => onTag(t)}>#{t}</button>{' '}{/each}
    </span>
  {:else}
    <span class="build-tags" class:wrap>{tags.map((t) => `#${t}`).join('  ')}</span>
  {/if}
{/if}

<style>
  .build-tags { display: block; min-width: 0; font-size: 12px; color: var(--text-3); white-space: pre; overflow: hidden; text-overflow: ellipsis; }
  .build-tags.wrap { white-space: normal; overflow-wrap: anywhere; }
  .tag-link { padding: 0; margin-right: 4px; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; overflow-wrap: anywhere; text-align: left; }
  .tag-link:hover { color: var(--text); text-decoration: underline; }
</style>

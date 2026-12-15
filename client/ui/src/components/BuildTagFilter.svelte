<script lang="ts">
  // A builds channel's Tags filter (#624), in its right panel: each tag of the builds in view with its count (the
  // server's, already narrowed by the game and the other picked tags, so a number is what clicking it shows). A click
  // picks it, again unpicks it; several picked narrow the view together. The top 12 show, then "Show all (N)"; "Clear"
  // once any are picked. Plain rows like the Games list, never pills.
  import type { TagCount } from '../lib/protocol/TagCount'

  let { tags, selected, onChange }: {
    /** The counts, most used first; a picked tag always has a row (the server keeps one at 0). */
    tags: TagCount[]
    /** Picked tag keys. */
    selected: string[]
    onChange: (keys: string[]) => void
  } = $props()

  const TOP = 12
  let all = $state(false)
  const picked = $derived(new Set(selected))
  // a picked tag past the top 12 still shows, so it can be unpicked
  const rows = $derived(all ? tags : tags.filter((t, i) => i < TOP || picked.has(t.key)))
  const hidden = $derived(tags.length - rows.length)
  const uid = $props.id()

  function toggle(key: string) {
    onChange(picked.has(key) ? selected.filter((k) => k !== key) : [...selected, key])
  }
</script>

<section class="tag-filter">
  <div class="head">
    <h3 class="menu-label" id="{uid}-h">Tags</h3>
    {#if selected.length}<button type="button" class="link-btn clear" onclick={() => onChange([])}>Clear</button>{/if}
  </div>
  {#if tags.length}
    <div class="list" role="group" aria-labelledby="{uid}-h">
      {#each rows as t (t.key)}
        <button type="button" aria-pressed={picked.has(t.key)} onclick={() => toggle(t.key)}>
          <span class="name">#{t.name}</span><span class="n">{t.count}</span>
        </button>
      {/each}
    </div>
    {#if hidden > 0}
      <button type="button" class="link-btn more" onclick={() => (all = true)}>Show all ({tags.length})</button>
    {:else if all && tags.length > TOP}
      <button type="button" class="link-btn more" onclick={() => (all = false)}>Show fewer</button>
    {/if}
  {:else}
    <p class="none">No tags here yet.</p>
  {/if}
</section>

<style>
  /* the Games list's look (FilterList.svelte): text --inset in from the content box */
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 0 var(--inset); min-width: 0; }
  h3 { margin: 0; }
  .clear { flex-shrink: 0; font-size: 12px; }
  .list { display: flex; flex-direction: column; gap: 1px; margin-top: -2px; }
  .list button { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px var(--inset); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-2); font: inherit; font-size: 14px; text-align: left; }
  .list button:hover { background: var(--bg-3); color: var(--text); }
  .list button[aria-pressed='true'] { background: var(--bg-4); color: var(--text); font-weight: 600; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .n { flex-shrink: 0; color: var(--text-3); font-size: 12px; font-variant-numeric: tabular-nums; }
  .more { align-self: flex-start; margin-left: var(--inset); font-size: 12px; }
  .none { margin: 0; padding: 0 var(--inset); font-size: 13px; color: var(--text-3); }
</style>

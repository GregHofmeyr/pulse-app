<script lang="ts">
  // A builds channel's right panel (#617): Games ("All games", then each game with a build here, with counts that
  // follow Show archived, the search's words (#664) and the picked tags (#624); a click filters the view; a right-click
  // opens its build notes template, #626), Tags (#624: each tag in view with its count; several picked narrow the view
  // together), Sort (#623), the Show archived checkbox, and Archive old builds. The panel and its Games are the shared
  // GameFilterPanel (#663). A server older than tags sends no tag counts: the Tags section stays hidden.
  import BuildGameMenu from './BuildGameMenu.svelte'
  import BuildTagFilter from './BuildTagFilter.svelte'
  import BuildTemplateDialog from './BuildTemplateDialog.svelte'
  import BulkArchive from './BulkArchive.svelte'
  import GameFilterPanel from './GameFilterPanel.svelte'
  import Select from './Select.svelte'
  import { BUILD_SORTS } from '../lib/builds'
  import { menuPoint } from '../lib/participantMenu'
  import { app } from '../lib/store.svelte'
  import type { BuildFacets } from '../lib/protocol/BuildFacets'
  import type { BuildSort } from '../lib/protocol/BuildSort'

  let { channelId, serverId, id, facets, game, onGame, tags = [], onTags = () => {}, archived, onArchived, sort = 'newest', onSort = () => {} }: {
    channelId: string
    /** For the header toggle's `aria-controls`. */
    id?: string
    serverId: string
    facets: BuildFacets | undefined
    game: string | undefined
    onGame: (id: string | undefined) => void
    /** The picked tags' keys (#624). */
    tags?: string[]
    onTags?: (keys: string[]) => void
    archived: boolean
    onArchived: (on: boolean) => void
    sort?: BuildSort
    onSort?: (sort: BuildSort) => void
  } = $props()

  const games = $derived(app.state.games[serverId] ?? [])
  let gameMenu = $state<{ id: string; x: number; y: number; opener: HTMLElement } | null>(null)
  let templateOf = $state<string | null>(null)
</script>

<GameFilterPanel class="builds-panel" {id} {serverId} games={facets?.games} total={facets?.total} selected={game} onSelect={onGame}
  onGameMenu={(g, e, opener) => (gameMenu = { id: g, ...menuPoint(e, opener), opener })}>
  {#if facets?.tags}
    <BuildTagFilter tags={facets.tags} selected={tags} onChange={onTags} />
    <div class="sep" role="separator"></div>
  {/if}
  <section class="sort">
    <h3 class="menu-label">Sort</h3>
    <Select size="sm" label="Sort builds" value={sort} options={[...BUILD_SORTS]} onchange={(v) => v && onSort(v as BuildSort)} />
  </section>
  <div class="sep" role="separator"></div>
  <section>
    <label class="check">
      <input type="checkbox" role="switch" class="switch" checked={archived} onchange={(e) => onArchived(e.currentTarget.checked)} />
      <span>Show archived</span>
    </label>
  </section>
  <div class="sep" role="separator"></div>
  <BulkArchive {channelId} {games} selected={game} />
</GameFilterPanel>

{#if gameMenu}
  <BuildGameMenu gameName={games.find((g) => g.id === gameMenu!.id)?.name ?? 'game'} x={gameMenu.x} y={gameMenu.y} opener={gameMenu.opener}
    onTemplate={() => (templateOf = gameMenu?.id ?? null)} onClose={() => (gameMenu = null)} />
{/if}
{#if templateOf}
  <BuildTemplateDialog gameId={templateOf} {serverId} onClose={() => (templateOf = null)} />
{/if}

<style>
  /* the app-wide on/off switch (app.css .switch), laid out like Inbox filters' "Only unread"; its text on the panel's
     --inset edge */
  .check { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-inline: var(--inset); font-size: 14px; color: var(--text-2); cursor: pointer; }
  .check span { min-width: 0; }
</style>

<script lang="ts">
  // A game's build notes template (#626): the markdown a new build's notes start from when that game is picked
  // ("**Weapon:**", "**Reactor:**", …). Any member of the server may set or clear it; the dialog says who changed it
  // last and when, and previews it as a build's notes read. Blank and Save, or Clear, is no template.
  import { untrack } from 'svelte'
  import { modal } from '../lib/actions'
  import { BUILD_LIMITS } from '../lib/builds'
  import { relativeTime } from '../lib/conversations'
  import { renderMarkdown } from '../lib/markdown'
  import { nameOfIn } from '../lib/selectors'
  import { app, clock } from '../lib/store.svelte'
  import { api, errorText } from '../lib/tauri'
  import { rise } from '../lib/motion'
  import type { Game } from '../lib/protocol/Game'

  let { gameId, serverId, onClose, onSaved = () => {} }: {
    gameId: string
    serverId: string
    onClose: () => void
    /** The game as saved (the form takes the new template at once, before the event lands). */
    onSaved?: (g: Game) => void
  } = $props()

  const game = $derived((app.state.games[serverId] ?? []).find((g) => g.id === gameId))
  const nameOf = $derived(nameOfIn(() => app.state, serverId))
  let body = $state(untrack(() => game?.build_template ?? ''))
  let busy = $state(false)
  let error = $state('')
  const len = $derived([...body.trim()].length)
  const over = $derived(len > BUILD_LIMITS.templateChars)
  const html = $derived(body.trim() ? renderMarkdown(body) : '')
  const changed = $derived(
    game?.build_template_at ? `Last changed by ${nameOf(game.build_template_by ?? null)} · ${relativeTime(game.build_template_at, Date.parse(clock.nowIso))}` : null,
  )

  async function save(text: string | null) {
    if (busy || (text !== null && over)) return
    busy = true
    error = ''
    try {
      const g = await api.setBuildTemplate(gameId, text?.trim() || null)
      onSaved(g)
      onClose()
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }
  const cancel = () => {
    if (!busy) onClose()
  }
</script>

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={cancel}></div>
  <div class="modal template pop-in" role="dialog" aria-modal="true" aria-label="Build template" tabindex="-1" use:modal={cancel}>
    <h1 class="modal-title">Build template<span class="game">{game ? ` · ${game.name}` : ''}</span></h1>
    <p class="hint">A new {game?.name ?? 'build'} build's notes start from this. Anyone in the server can change it.</p>
    <form onsubmit={(e) => { e.preventDefault(); void save(body) }}>
      <label class="field">
        <span class="label settings-label">Template <span class="counter" class:over>{len}/{BUILD_LIMITS.templateChars}</span></span>
        <!-- svelte-ignore a11y_autofocus -->
        <textarea class="input" aria-label="Template" rows="6" placeholder={'**Weapon:**\n**Modules:**\n**Reactor:**'} bind:value={body} disabled={busy} autofocus></textarea>
      </label>
      {#if html}
        <div class="field">
          <span class="label settings-label">Preview</span>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown escapes as message text does -->
          <div class="preview markdown">{@html html}</div>
        </div>
      {/if}
      {#if changed}<p class="changed">{changed}</p>{/if}
      {#if error}<p class="error-text" in:rise role="alert">{error}</p>{/if}
      <div class="actions">
        {#if game?.build_template}<button type="button" class="btn btn-lg btn-secondary clear" disabled={busy} onclick={() => void save(null)}>Clear</button>{/if}
        <button type="button" class="btn btn-lg btn-secondary" disabled={busy} onclick={cancel}>Cancel</button>
        <button type="submit" class="btn btn-lg btn-primary" disabled={busy || over}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  </div>
</div>

<style>
  /* above the build form it can open from */
  .overlay { position: fixed; inset: 0; z-index: 40; }
  .modal { width: min(520px, 100%); }
  .game { font-weight: 400; color: var(--text-2); overflow-wrap: anywhere; }
  .hint { margin: 0; font-size: 13px; color: var(--text-2); }
  form { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .label { display: flex; align-items: center; gap: 8px; }
  .counter { margin-left: auto; font-weight: 400; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .counter.over { color: var(--danger-text); }
  textarea { resize: vertical; min-height: 110px; }
  .preview { max-height: 200px; overflow: auto; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--bg-2); border: 1px solid var(--bg-3); font-size: 14px; overflow-wrap: anywhere; }
  .changed { margin: 0; font-size: 12px; color: var(--text-3); }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .clear { margin-right: auto; }
</style>

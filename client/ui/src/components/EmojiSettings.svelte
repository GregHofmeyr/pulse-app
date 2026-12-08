<script lang="ts">
  import PersonZone from './PersonZone.svelte'
  import InfoTip from './InfoTip.svelte'
  import { app } from '../lib/store.svelte'
  import { api, errorText } from '../lib/tauri'
  import { defaultName, isValidEmojiName, mediaUrl } from '../lib/emoji'
  import { displayName } from '../lib/selectors'
  import type { Server } from '../lib/protocol/Server'
  import type { MediaInfo } from '../lib/protocol/MediaInfo'
  import { markMotion, removals, rise } from '../lib/motion'

  let { server }: { server: Server } = $props()

  const MAX = 100
  const emoji = $derived(
    Object.values(app.state.customEmoji)
      .filter((e) => e.server_id === server.id && e.hash !== null)
      .sort((a, b) => a.name.localeCompare(b.name)),
  )

  let error = $state('')
  let busy = $state(false)

  // Add flow: upload first (the server processes it), preview the result, then name and save.
  let uploaded = $state<MediaInfo | null>(null)
  let newName = $state('')

  /** Shown, and logged (the reason, not the file or name): a failure must never be silent. */
  function fail(what: string, message: string) {
    error = message
    void api.uiLog(`emoji: ${what}: ${message}`)
  }

  async function pick(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    error = ''
    busy = true
    try {
      uploaded = await api.uploadEmojiMedia(new Uint8Array(await file.arrayBuffer()))
      newName = defaultName(file.name)
    } catch (err) {
      uploaded = null
      fail('upload failed', errorText(err))
    } finally {
      busy = false
    }
  }

  const NAME_RULE = 'Emoji names are 2-32 letters, numbers or underscores (no spaces or dashes).'
  const PREVIEW_FAILED = "The image uploaded, but its preview couldn't be shown. Cancel and try again, or try another image."
  const FULL = `This server has ${MAX} emoji, the most it can hold; delete one first.`
  const validName = $derived(isValidEmojiName(newName.trim()))
  /** Typing again: a refused-name alert is stale (the hint under the field keeps saying it while it's still wrong). */
  function edited() {
    if (error === NAME_RULE) error = ''
  }
  function cancelAdd() {
    uploaded = null
    error = ''
  }

  async function save() {
    if (!uploaded || busy) return
    if (!validName) return fail('name refused', NAME_RULE)
    error = ''
    busy = true
    try {
      await api.createEmoji(server.id, newName.trim(), uploaded.hash)
      uploaded = null
    } catch (err) {
      fail('save failed', errorText(err))
    } finally {
      busy = false
    }
  }

  let renameBusy = false // apart from `busy`, so a rename and an upload/save don't block each other
  let renaming = $state<{ id: string; name: string } | null>(null)
  async function commitRename() {
    if (!renaming || renameBusy) return
    if (!isValidEmojiName(renaming.name.trim())) return fail('name refused', NAME_RULE)
    const { id, name } = renaming
    error = ''
    renameBusy = true
    try {
      await api.renameEmoji(id, name.trim())
      renaming = null
    } catch (err) {
      fail('rename failed', errorText(err))
    } finally {
      renameBusy = false
    }
  }
  const focus = (n: HTMLElement) => n.focus()

  let confirming = $state<string | null>(null)
  // #845: one you remove shrinks away and the rest close its gap; someone else's change just happens
  const { see, out: removed, gap } = removals()
  $effect.pre(() => see(emoji.map((x) => x.id)))
  let deleteBusy = false
  async function remove(id: string) {
    if (deleteBusy) return
    error = ''
    deleteBusy = true
    markMotion([`gone:${id}`])
    try {
      await api.deleteEmoji(id)
      confirming = null
    } catch (err) {
      fail('delete failed', errorText(err))
    } finally {
      deleteBusy = false
    }
  }

  const when = (iso: string) => new Date(iso).toLocaleDateString()
</script>

<section class="settings-pane">
  <header>
    <h2>Emoji<InfoTip label="About emoji" tip="Anyone in the server can add, rename and delete emoji. PNG, JPEG, GIF or WebP, up to 2 MB." /></h2>
    <span class="count" aria-label="Emoji used">{emoji.length} / {MAX}</span>
  </header>

  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}

  {#if uploaded}
    <div class="add">
      <div class="previews">
        <img src={mediaUrl(uploaded.hash)} alt="Preview at 128 pixels" width="128" height="128"
          onerror={() => fail('preview failed', PREVIEW_FAILED)} />
        <img src={mediaUrl(uploaded.hash)} alt="Preview at 32 pixels" width="32" height="32" />
      </div>
      <label>Name
        <input class="input input-sm" bind:value={newName} maxlength="32" aria-label="Emoji name" aria-describedby="emoji-name-hint" aria-invalid={!validName}
          oninput={edited} onkeydown={(e) => { if (e.key === 'Enter') void save(); else if (e.key === 'Escape') { e.preventDefault(); cancelAdd() } }} />
      </label>
      <!-- always present (emptied when fine): a live region added along with its text often isn't announced -->
      <small id="emoji-name-hint" class="name-hint" aria-live="polite">{validName ? '' : NAME_RULE}</small>
      <div class="row">
        <button class="btn btn-primary" disabled={busy} onclick={save}>Save</button>
        <button class="btn btn-secondary" onclick={cancelAdd}>Cancel</button>
      </div>
    </div>
  {:else}
    <label class="btn btn-secondary file" class:off={busy || emoji.length >= MAX}>
      {busy ? 'Uploading…' : 'Add emoji'}
      <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={busy || emoji.length >= MAX} onchange={pick} />
    </label>
    {#if emoji.length >= MAX}<p class="full">{FULL}</p>{/if}
  {/if}

  {#if emoji.length === 0}
    <p class="empty">No custom emoji yet.</p>
  {:else}
    <ul class="settings-list">
      {#each emoji as e (e.id)}
        <li class="settings-list-item" out:removed={{ key: e.id }} animate:gap>
          <img src={mediaUrl(e.still_hash ?? e.hash!)} alt={e.name} width="32" height="32" />
          <div class="meta">
            {#if renaming?.id === e.id}
              <input class="input input-sm rename" aria-label="Rename emoji" bind:value={renaming.name} maxlength="32" use:focus
                aria-describedby="emoji-rename-hint" aria-invalid={!isValidEmojiName(renaming.name.trim())} oninput={edited}
                onkeydown={(ev) => { if (ev.key === 'Enter') void commitRename(); else if (ev.key === 'Escape') { ev.preventDefault(); renaming = null; error = '' } }} />
            {:else}
              <span class="name">:{e.name}:</span>
            {/if}
            {#if renaming?.id === e.id}
              <small id="emoji-rename-hint" class="name-hint" aria-live="polite">{isValidEmojiName(renaming.name.trim()) ? '' : NAME_RULE}</small>
            {/if}
            <PersonZone userId={e.added_by} serverId={server.id}><small>{e.added_by ? displayName(app.state, server.id, e.added_by) : 'Unknown'} · {when(e.created_at)}</small></PersonZone>
          </div>
          {#if confirming === e.id}
            <span class="q">Delete :{e.name}:?</span>
            <button class="btn btn-secondary btn-danger-text" onclick={() => remove(e.id)}>Delete</button>
            <button class="btn btn-secondary" onclick={() => { confirming = null; error = '' }}>Cancel</button>
          {:else}
            <button class="btn btn-secondary" aria-label="Rename :{e.name}:" onclick={() => (renaming = { id: e.id, name: e.name })}>Rename</button>
            <button class="btn btn-secondary" aria-label="Delete :{e.name}:" onclick={() => (confirming = e.id)}>Delete</button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  header { display: flex; align-items: baseline; gap: 12px; }
  h2 { margin: 0; font-size: 20px; font-weight: 600; }
  .count { color: var(--text-3); font-size: 13px; }
  .empty { margin: 0; color: var(--text-3); }
  /* a label round the file input, looking like the shared button (as Add sound is) */
  .file { position: relative; align-self: flex-start; cursor: pointer; }
  .file.off { opacity: .5; cursor: default; pointer-events: none; }
  .file input { position: absolute; width: 1px; height: 1px; opacity: 0; }
  .file:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .add { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--bg-4); border-radius: var(--radius-lg); }
  .previews { display: flex; align-items: flex-end; gap: 16px; }
  .add label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-2); }
  .row { display: flex; gap: 8px; }
  .name-hint { color: var(--danger-text); font-size: 12px; }
  /* empty but kept (a live region must exist before its text): take back the flex gap */
  .add .name-hint:empty { margin-top: -12px; }
  .full { margin: -12px 0 0; color: var(--text-3); font-size: 13px; }
  /* the list is the shared .settings-list (app.css) */
  li img { object-fit: contain; }
  .meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .name { font-weight: 600; }
  small { color: var(--text-3); }
  .q { font-size: 13px; color: var(--text-2); }
</style>

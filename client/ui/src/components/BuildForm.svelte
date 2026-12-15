<script lang="ts">
  // A build's full form (#618, spec §4.3), for a new build ("Add details") and for Edit: Title (required), Game (the
  // registry, or "+ Use 'X' as a new game"), Build link, Screenshots (paste, drop or pick; drag or the arrows to
  // reorder; × to remove; at most 10) and Notes. An image pasted anywhere on the form, even while typing in Notes, goes
  // to Screenshots; pasted text stays text. "Mark as sorted" ends a quick drop that has no game or notes. A screenshot's
  // image button makes it the build's thumbnail (#644); pressed again (or the screenshot removed), the default is back:
  // its YouTube video's thumbnail, else its first screenshot. Tags (#624) under Game: tokens with the channel's tags
  // suggested (hidden on a server older than tags). Picking a game while Notes is empty (or still holds the last game's
  // template, untouched) fills Notes with the game's build template (#626), with "Template from <game> · Clear · Edit
  // template" under it; notes someone typed are never touched.
  import { tick, untrack } from 'svelte'
  import BuildTagInput from './BuildTagInput.svelte'
  import BuildTemplateDialog from './BuildTemplateDialog.svelte'
  import GamePicker from './GamePicker.svelte'
  import Icon from './Icon.svelte'
  import InfoTip from './InfoTip.svelte'
  import { attachmentLink } from '../lib/attachmentLinks'
  import { modal } from '../lib/actions'
  import { BUILD_LIMITS, buildShots, channelTags, gameTemplate } from '../lib/builds'
  import { app } from '../lib/store.svelte'
  import type { QuickPrefill } from '../lib/buildPaste'
  import { api, errorText, type StagedFile } from '../lib/tauri'
  import type { Attachment } from '../lib/protocol/Attachment'
  import type { BuildGameEdit } from '../lib/protocol/BuildGameEdit'
  import type { Message } from '../lib/protocol/Message'
  import { pillIn, rise } from '../lib/motion'

  let { channelId, serverId, build = null, prefill = null, onClose, onSaved = () => {} }: {
    channelId: string
    serverId: string
    /** The build being edited; none for a new one. */
    build?: Message | null
    /** A new build's start (quick add's "Add details"). */
    prefill?: QuickPrefill | null
    onClose: () => void
    onSaved?: (m: Message) => void
  } = $props()

  const TOO_MANY = `Up to ${BUILD_LIMITS.maxScreenshots} screenshots.`

  type Shot = { key: string; kind: 'kept'; attachment: Attachment; url: string | null } | { key: string; kind: 'staged'; file: StagedFile }

  // One form per build (or new one): what it opened with.
  const editing = untrack(() => build)
  const start = untrack(() => prefill)
  const b = editing?.build ?? null
  let title = $state(b?.title ?? start?.title ?? '')
  // A game picked automatically (from the link's title) shows in the box, marked "auto picked", until the person keeps
  // it, picks another or clears it; saved untouched, it's sent as "unchanged" and stays a guess (and a quick drop stays one).
  let game = $state<string | null>(b?.game_id ?? null)
  let guessed = $state(!!b?.game_guessed && !!b?.game_id)
  let link = $state(b?.link?.url ?? start?.link ?? '')
  let notes = $state(b?.notes ?? '')
  let tags = $state<string[]>([...(b?.tags ?? [])])
  let tagText = $state('')
  let tagInput: BuildTagInput | undefined = $state()
  // the channel's tags, for suggestions; none held means a server older than tags (#624): no Tags field, and an edit
  // sends none, so the build keeps any it has
  const suggestions = $derived(channelTags(app.state, channelId))
  const showTags = $derived(!!suggestions || tags.length > 0)
  let sorted = $state(false)
  let shots = $state<Shot[]>([
    ...(editing ? buildShots(editing).map((a): Shot => ({ key: `id:${a.id}`, kind: 'kept', attachment: a, url: null })) : []),
    ...(start?.files ?? []).map((f): Shot => ({ key: `staged:${f.id}`, kind: 'staged', file: f })),
  ])
  // the screenshot picked as its thumbnail (#644), by key; none (or one since removed): the default
  let coverKey = $state<string | null>(editing?.build?.cover ? `id:${editing.build.cover}` : null)
  const coverAt = $derived(coverKey ? shots.findIndex((s) => s.key === coverKey) : -1)
  const videoLink = $derived(/^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be)\//i.test(link.trim()))
  let shotsNote = $state('')
  let busy = $state(false)
  let error = $state('')
  // one nonce per form: a retried save reuses the screenshots it already uploaded
  const nonce = crypto.randomUUID()
  let failedSave = false

  const titleLen = $derived([...title.trim()].length)
  const canSave = $derived(titleLen > 0 && titleLen <= BUILD_LIMITS.titleChars && !busy)
  const offerSorted = $derived(!!b?.quick_drop && (!game || guessed) && !notes.trim())

  // kept screenshots' links, for their thumbnails
  $effect(() => {
    if (!editing) return
    for (const s of shots) {
      if (s.kind !== 'kept' || s.url) continue
      const key = s.key
      attachmentLink(editing.id, s.attachment.id, api.attachmentUrls).then(
        (u) => { const x = shots.find((y) => y.key === key); if (x?.kind === 'kept') x.url = u },
        () => {},
      )
    }
  })

  const shotName = (s: Shot) => (s.kind === 'kept' ? s.attachment.name : s.file.name)
  const shotSrc = (s: Shot) => (s.kind === 'kept' ? s.url : s.file.preview)

  function room(): boolean {
    if (shots.length < BUILD_LIMITS.maxScreenshots) return true
    shotsNote = TOO_MANY
    return false
  }
  function addStaged(f: StagedFile) {
    if (f.kind !== 'image') {
      void api.unstageAttachment(f.id).catch(() => {})
      shotsNote = 'Screenshots are images.'
      return
    }
    if (!room()) return void api.unstageAttachment(f.id).catch(() => {})
    shots.push({ key: `staged:${f.id}`, kind: 'staged', file: f })
  }
  async function addFiles(files: File[]) {
    shotsNote = ''
    for (const f of files) {
      if (!f.type.startsWith('image/')) {
        shotsNote = 'Screenshots are images.'
        continue
      }
      if (!room()) return
      try {
        addStaged(await api.stageAttachmentBytes(f.name || 'pasted', new Uint8Array(await f.arrayBuffer())))
      } catch (e) {
        shotsNote = errorText(e)
      }
    }
  }
  async function pick() {
    shotsNote = ''
    const paths = await api.pickAttachmentFiles().catch(() => [] as string[])
    if (!paths.length) return
    try {
      for (const r of await api.stageAttachmentPaths(paths)) {
        if (r.status === 'staged') addStaged(r.file)
        else shotsNote = r.error
      }
    } catch (e) {
      shotsNote = errorText(e)
    }
  }

  // An image pasted anywhere on the form goes to Screenshots (before the field it was pasted in sees it); text is left
  // to the field.
  function pasteCapture(e: ClipboardEvent) {
    const images = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    e.preventDefault()
    e.stopPropagation()
    void addFiles(images)
  }
  function drop(e: DragEvent) {
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return
    e.preventDefault()
    void addFiles(files)
  }

  function move(i: number, by: number) {
    const j = i + by
    if (j < 0 || j >= shots.length) return
    const next = [...shots]
    ;[next[i], next[j]] = [next[j], next[i]]
    shots = next
  }
  function remove(i: number) {
    const [s] = shots.splice(i, 1)
    if (s?.kind === 'staged') void api.unstageAttachment(s.file.id).catch(() => {})
    shotsNote = ''
  }
  // drag to reorder
  let dragging = $state<number | null>(null)
  function dragOver(e: DragEvent, i: number) {
    if (dragging === null) return
    e.preventDefault()
    if (dragging !== i) {
      const next = [...shots]
      const [s] = next.splice(dragging, 1)
      next.splice(i, 0, s)
      shots = next
      dragging = i
    }
  }

  // --- the game's notes template (#626) ---
  /** The game whose template Notes holds, untouched (null: what's there was typed, or there's none). */
  let templateOf = $state<string | null>(null)
  const templateText = (g: string | null) => gameTemplate(app.state, serverId, g)
  const fromTemplate = $derived(!!templateOf && notes.trim() === (templateText(templateOf) ?? '') && !!notes.trim())
  const gameName = (g: string | null) => (g ? ((app.state.games[serverId] ?? []).find((x) => x.id === g)?.name ?? 'this game') : '')
  /** A game picked (or a guess kept): an empty Notes, or one still holding the last game's template, takes this one's. */
  function fillTemplate(g: string | null) {
    if (notes.trim() && !fromTemplate) return
    const t = templateText(g)
    notes = t ?? ''
    templateOf = t ? g : null
  }
  function pickGame(id: string | null) {
    game = id
    guessed = false
    fillTemplate(id)
  }
  function keepGuess() {
    guessed = false
    fillTemplate(game)
  }
  function clearTemplate() {
    notes = ''
    templateOf = null
  }
  let editingTemplate = $state<string | null>(null)

  // an edit's game: an untouched guess is left as it is; anything else is the person's pick (or none)
  const gameEdit = (): BuildGameEdit => (guessed ? 'unchanged' : game ? { set: game } : 'clear')

  async function save() {
    if (!canSave) return
    // a tag typed but not yet a token goes too, unless it's not a tag (it says why, and nothing is saved)
    if (showTags && tagText.trim() && tagInput && !tagInput.commit()) return
    busy = true
    error = ''
    // an untouched template is no notes (the server checks too)
    const typedNotes = fromTemplate ? null : notes.trim() || null
    const fields = { title: title.trim(), game_id: game, link_url: link.trim() || null, notes: typedNotes, attachments: [] as string[], ...(showTags ? { tags: [...tags] } : {}) }
    try {
      const m = editing
        ? await api.updateBuild(editing.id, channelId, { ...fields, game: gameEdit(), mark_sorted: offerSorted && sorted, cover: coverAt >= 0 ? { shot: coverAt } : 'default' }, shots.map((s) => s.key))
        : await api.createBuild(channelId, { ...fields, nonce, ...(coverAt >= 0 ? { cover: coverAt } : {}) }, shots.map((s) => (s.kind === 'staged' ? s.file.id : '')).filter(Boolean))
      onSaved(m)
      onClose()
    } catch (e) {
      error = errorText(e)
      failedSave = true
    } finally {
      busy = false
    }
  }
  function cancel() {
    if (busy) return
    // a failed save's uploads are let go (an edit's go by the build's id, as the core keeps them); a new build's
    // screenshots go back, and an edit's new ones too
    if (failedSave) void api.cancelBuildSave(editing ? `build-edit:${editing.id}` : nonce).catch(() => {})
    for (const s of shots) if (s.kind === 'staged') void api.unstageAttachment(s.file.id).catch(() => {})
    onClose()
  }

  let titleEl: HTMLInputElement | undefined = $state()
  $effect(() => {
    void tick().then(() => titleEl?.focus())
  })
</script>

<div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={cancel}></div>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="modal build-form pop-in" role="dialog" aria-modal="true" aria-label={editing ? 'Edit build' : 'Add build'} tabindex="-1" use:modal={cancel}
    onpastecapture={pasteCapture} ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }} ondrop={drop}>
    <h1 class="modal-title">{editing ? 'Edit build' : 'Add build'}</h1>
    <label class="field">
      <span class="label settings-label">Title <span class="counter" class:over={titleLen > BUILD_LIMITS.titleChars}>{titleLen}/{BUILD_LIMITS.titleChars}</span></span>
      <input bind:this={titleEl} class="input" type="text" aria-label="Title" placeholder="Raven crit build" bind:value={title} disabled={busy} />
    </label>
    <div class="field">
      <span class="label settings-label">Game</span>
      <GamePicker {serverId} value={game} onChange={pickGame} addLabel={(n) => `+ Use '${n}' as a new game`} />
      {#if guessed}
        <p class="guess" in:rise out:rise><span class="hint">Game auto picked from the link</span>
          <button type="button" class="btn btn-quiet keep" onclick={keepGuess}>Keep</button></p>
      {/if}
    </div>
    {#if showTags}
      <div class="field">
        <span class="label settings-label">Tags <span class="counter">{tags.length}/{BUILD_LIMITS.maxTags}</span></span>
        <BuildTagInput bind:this={tagInput} bind:tags bind:pending={tagText} suggestions={suggestions ?? []} disabled={busy} />
      </div>
    {/if}
    <label class="field">
      <span class="label settings-label">Build link</span>
      <input class="input" type="url" aria-label="Build link" placeholder="A video or a build planner (optional)" maxlength={BUILD_LIMITS.linkChars} bind:value={link} disabled={busy} />
    </label>
    <div class="field">
      <span class="label settings-label">Screenshots <InfoTip inline label="About screenshots" tip="Paste, drop or pick them. Drag to reorder. The image button makes one the build's thumbnail." /></span>
      <ul class="shots">
        {#each shots as s, i (s.key)}
          <li draggable="true" in:pillIn out:pillIn class:dragging={dragging === i} class:cover={coverAt === i} ondragstart={(e) => { dragging = i; e.dataTransfer?.setData('text/plain', s.key) }}
            ondragover={(e) => dragOver(e, i)} ondragend={() => (dragging = null)}>
            <span class="pic">{#if shotSrc(s)}<img src={shotSrc(s)} alt="" draggable="false" />{/if}{#if coverAt === i}<span class="cover-tag">Thumbnail</span>{/if}</span>
            <span class="name">{shotName(s)}</span>
            <span class="tools">
              <button type="button" class="icon-btn icon-btn-sm thumb-pick" aria-pressed={coverAt === i} aria-label="Use as thumbnail: {shotName(s)}"
                data-tip={coverAt === i ? (videoLink ? "Use the video's thumbnail" : 'Use the default thumbnail') : 'Use as thumbnail'}
                onclick={() => (coverKey = coverAt === i ? null : s.key)}><Icon name="image" size={16} /></button>
              <button type="button" class="icon-btn icon-btn-sm" aria-label="Move earlier: {shotName(s)}" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="chevronLeft" size={16} /></button>
              <button type="button" class="icon-btn icon-btn-sm" aria-label="Move later: {shotName(s)}" disabled={i === shots.length - 1} onclick={() => move(i, 1)}><Icon name="chevronRight" size={16} /></button>
              <button type="button" class="icon-btn icon-btn-sm" aria-label="Remove {shotName(s)}" onclick={() => remove(i)}><Icon name="x" size={16} /></button>
            </span>
          </li>
        {/each}
        {#if shots.length < BUILD_LIMITS.maxScreenshots}
          <li class="add"><button type="button" class="btn btn-quiet" onclick={() => void pick()}><Icon name="image" size={14} />Add screenshots</button></li>
        {/if}
      </ul>
      {#if shotsNote}<p class="shots-note" role="status">{shotsNote}</p>{/if}
      {#if shots.length && coverAt < 0}<p class="shots-note">Thumbnail: {videoLink ? "the video's" : 'the first screenshot'}.</p>{/if}
    </div>
    <label class="field">
      <span class="label settings-label">Notes</span>
      <textarea class="input" aria-label="Notes" rows="5" placeholder="Modules, gear, how to play it (markdown works)" maxlength={BUILD_LIMITS.notesChars} bind:value={notes} disabled={busy}></textarea>
    </label>
    {#if fromTemplate && templateOf}
      <p class="template-line"><span class="from">Template from {gameName(templateOf)}</span> · <button type="button" class="link-btn" onclick={clearTemplate}>Clear</button>
        · <button type="button" class="link-btn" onclick={() => (editingTemplate = templateOf)}>Edit template</button></p>
    {:else if game && !guessed && !notes.trim() && !templateText(game)}
      <p class="template-line"><button type="button" class="link-btn" onclick={() => (editingTemplate = game)}>Add a notes template for {gameName(game)}</button></p>
    {/if}
    {#if offerSorted}
      <label class="sorted" data-tip="No longer a quick drop"><input type="checkbox" name="sorted" bind:checked={sorted} disabled={busy} /> Mark as sorted</label>
    {/if}
    {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
    <div class="foot">
      <button type="button" class="btn btn-lg btn-secondary" disabled={busy} onclick={cancel}>Cancel</button>
      <button type="button" class="btn btn-lg btn-primary save" disabled={!canSave} onclick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
    </div>
  </div>
</div>

{#if editingTemplate}
  <BuildTemplateDialog gameId={editingTemplate} {serverId} onClose={() => (editingTemplate = null)}
    onSaved={(g) => {
      app.state = { ...app.state, games: { ...app.state.games, [g.server_id]: (app.state.games[g.server_id] ?? []).map((x) => (x.id === g.id ? g : x)) } }
      if (g.id === game) fillTemplate(g.id)
    }} />
{/if}

<style>
  .overlay { position: fixed; inset: 0; z-index: 30; }
  .modal { width: min(560px, 100%); }
  .foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .label { display: flex; align-items: center; gap: 8px; }
  .counter { margin-left: auto; font-weight: 400; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .counter.over { color: var(--danger-text); }
  .hint { font-weight: 400; color: var(--text-3); }
  textarea { resize: vertical; min-height: 96px; }
  .shots { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
  .shots li { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 4px; border-radius: var(--radius-sm); background: var(--bg-2); border: 1px solid var(--bg-3); cursor: grab; }
  .shots li.dragging { opacity: .5; }
  .shots li.add { cursor: default; align-items: center; justify-content: center; min-height: 90px; border-style: dashed; }
  .pic { aspect-ratio: 16 / 9; border-radius: var(--radius-xs); overflow: hidden; background: var(--bg-3); }
  .pic img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .name { font-size: 11px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tools { display: flex; justify-content: flex-end; gap: 2px; }
  .pic { position: relative; }
  .shots li.cover { border-color: var(--focus-ring); }
  .cover-tag { position: absolute; left: 4px; top: 4px; padding: 1px 6px; border-radius: var(--radius-xs); font-size: 10px; font-weight: 600; background: var(--accent); color: var(--on-accent); }
  .thumb-pick[aria-pressed='true'] { color: var(--accent-text); }
  .shots-note { margin: 2px 0 0; font-size: 12px; color: var(--text-2); }
  .guess { margin: 2px 0 0; display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text); }
  .template-line { margin: -6px 0 0; font-size: 12px; color: var(--text-3); min-width: 0; overflow-wrap: anywhere; }
  .template-line .link-btn { font-size: 12px; }
  .sorted { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text); }
</style>

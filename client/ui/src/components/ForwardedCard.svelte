<script lang="ts">
  // A forwarded message (#302): under the forwarder's comment, a card that says where the original was said ("Forwarded
  // from #general in Main", or just "a DM" / "a group"), who said it and when, then what it said: its text as it was
  // forwarded, its GIF, its files (the original's, by reference) and its link previews. The header opens the original
  // when it's somewhere you can see; one deleted shows only that it's gone. A forwarded build (#801) is a link card to its
  // page: its picture, title and game from your own copy (held, else fetched) when you're in its server; for anyone else
  // just "A build", nothing to open (the forward carries none of it).
  import PersonZone from './PersonZone.svelte'
  import { canOpenOriginal, forwardedFrom } from '../lib/forward'
  import { gifOnly, gifsOf } from '../lib/giphy'
  import { renderMessage } from '../lib/markdown'
  import { openMessageAt } from '../lib/reminders.svelte'
  import { previews } from '../lib/linkPreviews.svelte'
  import { app, ui } from '../lib/store.svelte'
  import { buildGameName, heldCopy } from '../lib/builds'
  import { api } from '../lib/tauri'
  import BuildThumb from './BuildThumb.svelte'
  import type { Message } from '../lib/protocol/Message'
  import Icon from './Icon.svelte'
  import GifView from './GifView.svelte'
  import LinkEmbed from './LinkEmbed.svelte'
  import MessageFiles from './MessageFiles.svelte'

  let { message, nameOf, mentionNames = [], onError = () => {} }: {
    /** The forward (its `forwarded` set); its attachments are the original's. */
    message: Message
    nameOf: (userId: string | null) => string
    mentionNames?: string[]
    onError?: (text: string) => void
  } = $props()

  const f = $derived(message.forwarded!)
  const from = $derived(forwardedFrom(app.state, f))
  const openable = $derived(canOpenOriginal(app.state, f))
  const when = $derived(new Date(f.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))
  // the original as a message of its own, for the shared renderers (its own id keeps its render cache apart)
  const original = $derived<Message>({ ...message, id: `${message.id}:fwd`, content: f.content, gif: f.gif, edited_at: null, embeds: f.embeds ?? [], forwarded: undefined, caption_is_fallback: false })
  const html = $derived(f.content ? renderMessage(original, mentionNames, app.state.customEmoji) : '')
  let failedGifs = $state<string[]>([])
  const gifs = $derived(f.gif || previews.show ? gifsOf(original).filter((g) => !failedGifs.includes(g.id)) : [])
  const onlyGif = $derived(gifs.length > 0 && gifOnly(original))
  const embeds = $derived(previews.show ? (f.embeds ?? []) : [])

  const isBuild = $derived(f.channel_kind === 'builds' && !f.thread_root_id && !f.unavailable)
  let fetched = $state<Message | null | undefined>(undefined)
  const held = $derived(isBuild && openable ? heldCopy(app.state, f.channel_id, f.message_id) : undefined)
  $effect(() => {
    if (!isBuild || !openable || held || fetched !== undefined) return
    const id = f.message_id
    api.getBuild(id).then(
      (m) => { if (f.message_id === id) fetched = m?.build ? m : null },
      () => { if (f.message_id === id) fetched = null },
    )
  })
  const shown = $derived(held ?? fetched ?? null)
  const buildServer = $derived(app.state.channels[f.channel_id]?.server_id ?? null)
  const buildGame = $derived(shown && buildServer ? buildGameName(app.state, buildServer, shown) : null)

  function open() {
    if (!openable) return void (ui.notice = f.unavailable ? 'The original message is no longer available.' : "You can't see where the original was sent.")
    void openMessageAt(f.channel_id, f.message_id, f.thread_root_id)
  }
</script>

<div class="fwd" class:gone={f.unavailable}>
  <button type="button" class="head" onclick={open} aria-disabled={!openable}
    data-tip={openable ? 'Open the original' : undefined}>
    <Icon name="reply" size={12} />
    <span class="from">Forwarded from {from}</span>
    {#if !f.unavailable}<span class="by">· <PersonZone userId={f.author_id} channelId={f.channel_id}><span class="who">{nameOf(f.author_id)}</span></PersonZone> · <time datetime={f.created_at}>{when}</time></span>{/if}
  </button>
  {#if f.unavailable}
    <p class="unavailable">The original message is no longer available.</p>
  {:else if isBuild}
    <button type="button" class="build" onclick={open} aria-disabled={!openable} data-tip={openable ? 'Open the build' : undefined}>
      {#if shown}<span class="thumb"><BuildThumb message={shown} /></span>{/if}
      <span class="b-text">
        <span class="b-title">{shown?.build?.title ?? 'A build'}</span>
        {#if buildGame}<small class="b-game">{buildGame}</small>{/if}
      </span>
    </button>
  {:else}
    {#if html && !onlyGif}
      <!-- renderMessage output is DOMPurify-sanitised (allow-list, cached per message) -->
      <div class="content">{@html html}</div>
    {/if}
    {#each gifs as g (g.id)}<GifView gif={g} {onError} onFail={() => (failedGifs = [...failedGifs, g.id])} />{/each}
    {#if message.attachments?.length}<MessageFiles {message} {onError} />{/if}
    {#each embeds as e (e.url)}<LinkEmbed embed={e} messageId={message.id} mine={false} {onError} />{/each}
  {/if}
</div>

<style>
  .fwd { margin-top: 4px; padding: 6px 10px 8px; border-left: 3px solid var(--bg-4); border-radius: var(--radius-xs); background: var(--bg-inset); display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .head { display: flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: var(--text-3); font: inherit; font-size: 12px; text-align: left; cursor: pointer; min-width: 0; }
  .head[aria-disabled='true'] { cursor: default; }
  .head:not([aria-disabled='true']):hover .from, .head:focus-visible .from { color: var(--text); text-decoration: underline; }
  .head :global(svg) { transform: scaleX(-1); flex-shrink: 0; }
  .from { font-weight: 600; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .by { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .content { color: var(--text-body); line-height: 1.5; overflow-wrap: anywhere; }
  .content :global(p) { margin: 0; }
  .content :global(a) { color: var(--accent-text); }
  .content :global(code) { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 12.5px; background: var(--bg-3); border-radius: var(--radius-xs); padding: 1px 6px; }
  .content :global(pre) { background: var(--bg-3); border-radius: var(--radius-sm); padding: 10px; overflow-x: auto; }
  .content :global(img.emoji) { width: 1.375em; height: 1.375em; vertical-align: -0.3em; object-fit: contain; }
  .build { display: flex; align-items: center; gap: 10px; min-width: 0; max-width: 360px; padding: 6px; border: 1px solid var(--bg-4); border-radius: var(--radius-sm); background: var(--bg-2); color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .build[aria-disabled='true'] { cursor: default; }
  .build:not([aria-disabled='true']):hover { background: var(--bg-3); }
  .build:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .thumb { flex-shrink: 0; width: 64px; aspect-ratio: 16 / 9; border-radius: var(--radius-xs); overflow: hidden; display: grid; }
  .b-text { display: flex; flex-direction: column; min-width: 0; }
  .b-title { font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .b-game { font-size: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .unavailable { margin: 0; font-style: italic; color: var(--text-3); font-size: 13px; }
</style>

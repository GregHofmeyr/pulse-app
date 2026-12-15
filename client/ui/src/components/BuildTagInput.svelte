<script lang="ts">
  // A build's Tags field (#624), in the full form: type a tag and press Enter or comma and it becomes a removable token
  // (plain text with a ×, never a coloured pill); Backspace in an empty box removes the last. A list under the box
  // suggests the channel's tags, most used first, filtered as you type; picking one uses the channel's spelling. At
  // most 8, each 1 to 24 characters of letters, digits, spaces, - + ' and . (checked here as the server does).
  import { BUILD_LIMITS, tagKey, tagProblem } from '../lib/builds'
  import type { TagCount } from '../lib/protocol/TagCount'

  let { tags = $bindable([]), suggestions = [], disabled = false, pending = $bindable('') }: {
    /** The tags, in order. */
    tags: string[]
    /** The channel's tags, most used first. */
    suggestions?: TagCount[]
    disabled?: boolean
    /** What's typed and not yet a token (the form adds it on Save). */
    pending?: string
  } = $props()

  let open = $state(false)
  let hi = $state(-1)
  let note = $state('')
  let blurTimer: ReturnType<typeof setTimeout> | undefined
  const uid = $props.id()

  const have = $derived(new Set(tags.map(tagKey)))
  const full = $derived(tags.length >= BUILD_LIMITS.maxTags)
  const typed = $derived(tagKey(pending))
  const list = $derived(full ? [] : suggestions.filter((s) => !have.has(s.key) && (!typed || s.key.includes(typed))).slice(0, 8))
  const shown = $derived(open && list.length > 0)

  /** Adds `raw` as a token: the channel's spelling when it has the tag; a repeat is dropped; past 8 or invalid, says
   *  why and keeps the text. True when it was taken (or was already there). */
  export function commit(raw = pending): boolean {
    const name = raw.trim().split(/\s+/).join(' ')
    if (!name) return true
    const key = tagKey(name)
    if (have.has(key)) {
      pending = ''
      return true
    }
    if (full) {
      note = `Up to ${BUILD_LIMITS.maxTags} tags.`
      return false
    }
    const problem = tagProblem(name)
    if (problem) {
      note = problem
      return false
    }
    tags = [...tags, suggestions.find((s) => s.key === key)?.name ?? name]
    pending = ''
    note = ''
    hi = -1
    return true
  }
  function remove(i: number) {
    tags = tags.filter((_, j) => j !== i)
    note = ''
  }
  function onInput(e: Event & { currentTarget: HTMLInputElement }) {
    const v = e.currentTarget.value
    // a comma ends a tag (also in pasted text: "boss, farming")
    if (v.includes(',')) {
      const parts = v.split(',')
      let left = parts.pop() ?? ''
      // one that isn't a tag stays in the box (it says why) with what came after it
      const bad = parts.findIndex((p) => !commit(p))
      if (bad >= 0) left = [...parts.slice(bad), left].map((p) => p.trim()).filter(Boolean).join(' ')
      pending = left
      e.currentTarget.value = left // maybe the same text as before the comma: nothing would redraw it
    } else {
      pending = v
    }
    open = true
    hi = -1
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault() // never submits or closes the form
      if (shown && hi >= 0 && list[hi]) commit(list[hi].name)
      else commit()
    } else if (e.key === 'Backspace' && pending === '' && tags.length) {
      e.preventDefault()
      remove(tags.length - 1)
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length) {
      e.preventDefault()
      open = true
      hi = e.key === 'ArrowDown' ? (hi + 1) % list.length : (hi <= 0 ? list.length - 1 : hi - 1)
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault() // closes the list, not the dialog
      e.stopPropagation()
      open = false
    }
  }
  function onBlur() {
    clearTimeout(blurTimer)
    blurTimer = setTimeout(() => (open = false), 120)
  }
</script>

<div class="tag-input">
  <div class="box input" class:disabled>
    {#each tags as t, i (t)}
      <span class="token"><span class="text">#{t}</span><button type="button" class="x" aria-label="Remove tag {t}" {disabled} onclick={() => remove(i)}>×</button></span>
    {/each}
    <input type="text" role="combobox" aria-label="Tags" aria-expanded={shown} aria-controls="{uid}-list" aria-autocomplete="list" autocomplete="off"
      placeholder={tags.length ? '' : 'boss, farming, a character (optional)'} maxlength={BUILD_LIMITS.tagChars * 4} value={pending} disabled={disabled || full}
      oninput={onInput} onkeydown={onKey} onfocus={() => { clearTimeout(blurTimer); open = true }} onblur={onBlur} />
  </div>
  {#if shown}
    <ul id="{uid}-list" class="menu-surface pop-in" role="listbox" aria-label="Tags in this channel">
      {#each list as s, i (s.key)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- mousedown keeps the input focused so the click lands before blur closes the list -->
        <li role="option" class="menu-item" aria-selected={i === hi} class:hi={i === hi} onmousedown={(e) => e.preventDefault()} onclick={() => commit(s.name)}>
          <span class="name">#{s.name}</span><span class="n">{s.count}</span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if note}<p class="note" role="status">{note}</p>{:else if full}<p class="note">{BUILD_LIMITS.maxTags} tags: the most a build has.</p>{/if}
</div>

<style>
  .tag-input { position: relative; min-width: 0; }
  /* the tokens and the box wrap inside the field's width, never past it */
  .box { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; box-sizing: border-box; cursor: text; }
  .box.disabled { opacity: .7; }
  .token { display: inline-flex; align-items: center; gap: 2px; min-width: 0; max-width: 100%; font-size: 13px; color: var(--text-2); }
  .text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .x { flex-shrink: 0; padding: 0 2px; border: 0; background: none; color: var(--text-3); font: inherit; line-height: 1; cursor: pointer; }
  .x:hover { color: var(--text); }
  input { flex: 1; min-width: 80px; padding: 0; border: 0; outline: none; background: transparent; color: inherit; font: inherit; }
  ul { position: absolute; z-index: 5; left: 0; right: 0; top: calc(100% + 4px); margin: 0; list-style: none; max-height: 180px; overflow-y: auto; --pop-origin: top; }
  li { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .n { flex-shrink: 0; color: var(--text-3); font-size: 12px; font-variant-numeric: tabular-nums; }
  .note { margin: 4px 0 0; font-size: 12px; color: var(--text-2); }
</style>

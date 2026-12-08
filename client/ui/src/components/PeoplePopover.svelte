<script lang="ts">
  // Who's behind a count (#335): a reaction's reactors, or everyone in an avatar stack (poll and QOTY voters, quote
  // award givers, plan RSVPs). A small list of people, each a name and avatar that opens their card on a click and
  // their person menu on a right-click (or ContextMenu / Shift+F10 on the name). Esc, Tab out or a click outside
  // closes it, and the focus goes back to what opened it.
  import { onMount, untrack } from 'svelte'
  import Avatar from './Avatar.svelte'
  import Name from './Name.svelte'
  import PersonZone from './PersonZone.svelte'
  import Loading from './Loading.svelte'
  import { placeMenu } from '../lib/menuPlace'
  import { clickOutside, portal } from '../lib/actions'
  import { app } from '../lib/store.svelte'
  import { displayName } from '../lib/selectors'
  import { closeBack, popFrom } from '../lib/motion'

  let { label, icon, people, serverId, x, y, opener, note = '', onClose }: {
    /** What it lists ("Reacted with 👍"), its heading and the dialog's name. */
    label: string
    /** An image drawn after the heading in place of its last word: a reaction's emoji as the chips draw it (twemoji, or
     *  a custom emoji's still), not the system font's glyph. `text` is the heading before it ("Reacted with"). */
    icon?: { text: string; src: string }
    /** Who, in order; null while they load. */
    people: string[] | null
    serverId: string | null
    x: number
    y: number
    opener: HTMLElement
    /** A line under the list (a failure, or people counted but not named). */
    note?: string
    onClose: () => void
  } = $props()

  let el = $state<HTMLElement>()
  let left = $state(untrack(() => x))
  let top = $state(untrack(() => y))
  let closed = false

  onMount(() => {
    if (!el) return
    ;({ left, top } = placeMenu(x, y, el.offsetWidth, el.offsetHeight))
    el.focus()
  })
  // the list arriving takes the focus to its first person, if it's still on the popover itself
  $effect(() => {
    if (people?.length && el && document.activeElement === el) el.querySelector<HTMLElement>('button.name')?.focus()
  })

  function close(refocus: boolean) {
    if (closed) return
    closed = true
    if (refocus && opener.isConnected) opener.focus()
    closeBack(el, opener, onClose)
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
    } else if (e.key === 'Tab') {
      const names = el ? [...el.querySelectorAll<HTMLElement>('button.name')] : []
      const at = names.indexOf(document.activeElement as HTMLElement)
      if ((e.shiftKey && at <= 0) || (!e.shiftKey && at === names.length - 1)) {
        e.preventDefault()
        close(true)
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const names = el ? [...el.querySelectorAll<HTMLElement>('button.name')] : []
      if (!names.length) return
      e.preventDefault()
      const at = names.indexOf(document.activeElement as HTMLElement)
      names[(at + (e.key === 'ArrowDown' ? 1 : -1) + names.length) % names.length].focus()
    }
  }
</script>

<div use:portal bind:this={el} class="people menu-surface" use:popFrom={opener} role="dialog" aria-label={label} tabindex="-1" style:left="{left}px" style:top="{top}px"
  onkeydown={keydown} use:clickOutside={(e) => { if (e.type !== 'keydown') close(false) }}>
  <div class="head name-clip">{#if icon}{icon.text} <img src={icon.src} alt="" draggable="false" />{:else}{label}{/if}</div>
  {#if people === null}
    <Loading />
  {:else}
    <ul>
      {#each people as id (id)}
        <li>
          <PersonZone userId={id} {serverId} row>
            <span class="who">
              <Avatar {id} name={displayName(app.state, serverId, id)} size={24} />
              <span class="nm name-room"><Name userId={id} {serverId} surface="menu" /></span>
            </span>
          </PersonZone>
        </li>
      {/each}
    </ul>
  {/if}
  {#if note}<p class="note">{note}</p>{/if}
</div>

<style>
  .people { position: fixed; z-index: 55; width: max-content; min-width: 180px; max-width: 260px; max-height: min(320px, 60vh); padding: 6px; gap: 2px; font-size: 13px; outline: none; overflow-y: auto; --pop-origin: top left; }
  .head { padding: 4px 6px 6px; color: var(--text-3); font-size: 12px; }
  /* as a reaction chip draws it (#182: edged on light themes) */
  .head img { width: 16px; height: 16px; vertical-align: -3px; filter: drop-shadow(0 0 1px var(--emoji-edge)); }
  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .who { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 3px 6px; border-radius: var(--radius-sm); }
  .who:hover { background: var(--bg-3); }
  .nm { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .note { margin: 0; padding: 4px 6px; color: var(--text-3); font-size: 12px; }
</style>

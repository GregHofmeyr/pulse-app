<script lang="ts">
  import Avatar from './Avatar.svelte'
  import PersonZone from './PersonZone.svelte'
  import PeoplePopover from './PeoplePopover.svelte'
  import { isMenuKey, menuPoint } from '../lib/participantMenu'

  let { userIds, nameOf, max = 5, serverId = null, label = 'Voters' }: {
    userIds: string[]
    nameOf: (userId: string | null) => string
    /** Avatars shown before the rest collapse into "+N". */
    max?: number
    /** Where it shows, for the person menus (#335): a server, or null. */
    serverId?: string | null
    /** What the full list is headed with ("Going", a poll option). */
    label?: string
  } = $props()

  const shown = $derived(userIds.slice(0, max))
  const extra = $derived(userIds.length - shown.length)
  // every name, however many (the avatars stop at `max`, the tip does not)
  const tip = $derived.by(() => {
    const names = userIds.map((id) => nameOf(id))
    return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  })

  // #335: a right-click on an avatar opens that person's menu; on "+N" (or ContextMenu / Shift+F10 on the stack) the
  // list of everyone, each opening theirs
  let all = $state<{ x: number; y: number; opener: HTMLElement } | null>(null)
  let stack = $state<HTMLElement>()
  function openAll(e: MouseEvent | KeyboardEvent) {
    if ((e instanceof KeyboardEvent && !isMenuKey(e)) || !stack) return
    e.preventDefault()
    e.stopPropagation()
    all = { ...menuPoint(e, stack), opener: stack }
  }
</script>

{#if userIds.length > 0}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <span class="stack" bind:this={stack} data-tip={tip} role="img" aria-label={tip} tabindex="0" onkeydown={openAll}>
    {#each shown as id (id)}<PersonZone userId={id} {serverId}><Avatar {id} name={nameOf(id)} size={18} /></PersonZone>{/each}
    {#if extra > 0}<span class="more" role="presentation" oncontextmenu={openAll}>+{extra}</span>{/if}
  </span>
  {#if all}
    <PeoplePopover {label} people={userIds} {serverId} x={all.x} y={all.y} opener={all.opener} onClose={() => (all = null)} />
  {/if}
{/if}

<style>
  .stack { display: inline-flex; align-items: center; }
  .stack :global(.av) { box-shadow: 0 0 0 2px var(--ring); }
  /* each avatar sits in its own person zone (display: contents), so the overlap goes by zone */
  .stack :global(.person-zone ~ .person-zone > .av) { margin-left: -6px; }
  .more { margin-left: 5px; font-size: 11px; color: var(--text-3); }
</style>

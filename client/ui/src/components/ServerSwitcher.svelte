<script lang="ts">
  // The server switcher (#629): the top row no longer holds a tab per server (it filled up and cut servers off). A
  // four-square Servers button beside Home opens your servers as a list, in your order (#185), with the current
  // server kept beside it as a label. The button carries what's new in the others (a mention count, else a dot) and
  // the call badge when your call is in one of them.
  //
  // In the list: click a server to go there; drag one to move it (lib/railDrag.ts, down the list), or Alt+Up /
  // Alt+Down on it, or Move up / Move down in its right-click menu (ServerMenu). Up / Down / Home / End move between
  // the rows; Esc closes it and puts the focus back on the button. Right-click on the label opens the current
  // server's menu too.
  import { tick } from 'svelte'
  import Icon from './Icon.svelte'
  import ServerChip from './ServerChip.svelte'
  import { app } from '../lib/store.svelte'
  import { clickOutside } from '../lib/actions'
  import { railDrag } from '../lib/railDrag'
  import { avatarColor, initial } from '../lib/avatar'
  import { inVoice, serverBadge } from '../lib/conversations'
  import { STATUS_LABEL, myStatusIn } from '../lib/serverStatus'
  import type { Server } from '../lib/protocol/Server'

  let { servers, activeId, callAt, nowIso, menuOpen, onSelect, onCreate, onMenu, onMove, onStep }: {
    /** Your servers, in your order. */
    servers: Server[]
    /** The server you're in, or null on Home. */
    activeId: string | null
    /** Where the call you're in lives: a server's id, 'home' or null. */
    callAt: string | null
    nowIso: string
    /** A server's right-click menu is open: a press in it (or the Esc that closes it) leaves the list open. */
    menuOpen: boolean
    onSelect: (id: string) => void
    onCreate: () => void
    /** Right-click (or the menu key) on a server: its menu at the pointer, opened from `opener`. */
    onMenu: (id: string, x: number, y: number, opener: HTMLElement) => void
    /** `id` dropped at `index` (counted without it). */
    onMove: (id: string, index: number) => void
    /** One place up (-1) or down (1). */
    onStep: (id: string, dir: -1 | 1) => void
  } = $props()

  let open = $state(false)
  let button = $state<HTMLButtonElement>()
  let list = $state<HTMLElement>()

  const active = $derived(servers.find((s) => s.id === activeId) ?? null)
  // what's new in the servers you're not looking at
  const elsewhere = $derived.by(() => {
    let mentions = 0
    let dot = false
    for (const s of servers) {
      if (s.id === activeId) continue
      const b = serverBadge(app.state, s.id, nowIso)
      mentions += b.mentions
      dot ||= b.dot || b.mentions > 0
    }
    return { mentions, dot }
  })
  const callElsewhere = $derived(!!callAt && callAt !== 'home' && callAt !== activeId && servers.some((s) => s.id === callAt))
  const buttonLabel = $derived(
    ['Servers', elsewhere.mentions > 0 ? `${elsewhere.mentions} mentions` : elsewhere.dot ? 'new messages' : '', callElsewhere ? "you're in a call in one" : '']
      .filter(Boolean)
      .join(', '),
  )

  const rows = () => (list ? [...list.querySelectorAll<HTMLButtonElement>('[role=menuitem]')] : [])
  async function show() {
    open = true
    await tick()
    ;(list?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? rows()[0])?.focus()
  }
  function close(focusButton = false) {
    open = false
    if (focusButton) button?.focus()
  }
  const toggle = () => (open ? close() : void show())
  let label = $state<HTMLButtonElement>()
  function outside(e: Event) {
    // a press on the button or the label: their click toggles it
    const t = e.target
    if (menuOpen || (t instanceof Node && (button?.contains(t) || label?.contains(t)))) return
    close(e instanceof KeyboardEvent)
  }
  function pick(id: string) {
    close()
    onSelect(id)
  }
  function create() {
    close()
    onCreate()
  }
  function menu(e: MouseEvent, id: string) {
    e.preventDefault()
    onMenu(id, e.clientX, e.clientY, e.currentTarget as HTMLElement)
  }
  async function keys(e: KeyboardEvent) {
    const all = rows()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const id = (document.activeElement as HTMLElement | null)?.dataset.server
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      if (!id) return
      onStep(id, e.key === 'ArrowUp' ? -1 : 1)
      // the row moved: keep the focus on it
      await tick()
      list?.querySelector<HTMLButtonElement>(`[data-server="${id}"]`)?.focus()
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const go = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null
    if (go === null) return
    e.preventDefault()
    all[(go + all.length) % all.length]?.focus()
  }
</script>

{#snippet chip(s: Server)}
  <!-- its icon (#55) when it has one, else its initial on its colour; your call's ring, your own status here (#154) -->
  {@const st = myStatusIn(app.state, s.id)}
  <span class="chip" class:call-here={callAt === s.id} class:pic={!!s.icon_hash} style:background={s.icon_hash ? undefined : avatarColor(s.id)}>{#if s.icon_hash}<ServerChip id={s.id} name={s.name} iconHash={s.icon_hash} still={s.icon_still} size={22} radius="var(--radius-xs)" />{:else}{initial(s.name)}{/if}{#if callAt === s.id}<span class="call-badge" aria-hidden="true"><Icon name="speaker" size={10} /></span>{/if}{#if st}<span class="own-status s-{st}" role="img" aria-label="Your status here: {STATUS_LABEL[st]}" data-tip="Your status here: {STATUS_LABEL[st]}"></span>{/if}</span>
{/snippet}

{#snippet marks(s: Server)}
  {@const badge = serverBadge(app.state, s.id, nowIso)}
  {@const talking = inVoice(app.state, s.id)}
  <!-- the badge already says it for your own call's server -->
  {#if talking > 0 && callAt !== s.id}<span class="invc" aria-label="{talking} in voice" data-tip="{talking} in voice"><Icon name="speaker" size={14} /></span>{/if}
  {#if badge.mentions > 0}<span class="pill">{badge.mentions > 99 ? '99+' : badge.mentions}</span>{:else if badge.dot}<span class="dot" aria-label="new messages"></span>{/if}
{/snippet}

<div class="switcher">
  <button bind:this={button} class="tab servers" class:open data-menu-toggle aria-haspopup="menu" aria-expanded={open} aria-label={buttonLabel} data-tip="Servers"
    onclick={toggle}>
    <span class="grid" class:call-here={callElsewhere}><Icon name="grid" size={16} />{#if callElsewhere}<span class="call-badge" aria-hidden="true"><Icon name="speaker" size={10} /></span>{/if}</span>
    {#if elsewhere.mentions > 0}<span class="corner pill" aria-hidden="true">{elsewhere.mentions > 99 ? '99+' : elsewhere.mentions}</span>{:else if elsewhere.dot}<span class="corner dot" aria-hidden="true"></span>{/if}
  </button>
  {#if active}
    <!-- the current server, as a label: a click opens the list too, right-click its menu -->
    <button bind:this={label} class="tab active current" aria-haspopup="menu" aria-label={callAt === active.id ? `${active.name} (you're in a call here)` : undefined}
      onclick={toggle} oncontextmenu={(e) => menu(e, active.id)}>
      {@render chip(active)}<span class="name">{active.name}</span>{@render marks(active)}
    </button>
  {/if}
  {#if open}
    <div bind:this={list} class="server-list menu-surface pop-in" role="menu" aria-label="Servers" tabindex="-1" use:clickOutside={outside} onkeydown={keys}
      use:railDrag={{ onDrop: onMove, disabled: servers.length < 2, axis: 'y' }}>
      <div class="rows">
        {#each servers as s (s.id)}
          <button class="menu-item row" role="menuitem" data-server={s.id} aria-current={s.id === activeId ? 'true' : undefined}
            aria-label={callAt === s.id ? `${s.name} (you're in a call here)` : undefined}
            onclick={() => pick(s.id)} oncontextmenu={(e) => menu(e, s.id)}>
            {@render chip(s)}<span class="name">{s.name}</span>{@render marks(s)}
          </button>
        {/each}
      </div>
      {#if servers.length}<span class="menu-sep" role="separator"></span>{/if}
      <button class="menu-item row add" role="menuitem" onclick={create}><span class="plus"><Icon name="plus" size={14} /></span>Create a server</button>
    </div>
  {/if}
</div>

<style>
  .switcher { position: relative; display: flex; align-items: center; gap: 6px; min-width: 0; }
  .tab { height: 36px; padding: 0 12px 0 10px; border-radius: var(--radius-md); border: 1px solid transparent; background: transparent; color: var(--text-2); display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; white-space: nowrap; --call-gap: var(--bg-0); }
  .tab:hover { background: var(--bg-2); --call-gap: var(--bg-2); }
  .tab.active { background: var(--bg-3); border-color: var(--bg-4); color: var(--text); --call-gap: var(--bg-3); }
  /* the four squares: a square button; its count or dot on its corner, cut out of the title bar */
  .tab.servers { position: relative; width: 36px; flex-shrink: 0; padding: 0; justify-content: center; }
  .tab.servers.open { background: var(--bg-2); color: var(--text); }
  .grid { position: relative; display: grid; }
  .grid.call-here { padding: 3px; margin: -3px; }
  .corner { position: absolute; top: 1px; right: 0; pointer-events: none; box-shadow: 0 0 0 2px var(--bg-0); }
  .tab.servers:hover .corner { box-shadow: 0 0 0 2px var(--bg-2); }
  .corner.pill { margin: 0; min-width: 14px; height: 14px; font-size: 9px; padding: calc((14px - 1cap) / 2) 3px; }
  .corner.dot { top: 5px; right: 5px; margin: 0; }
  /* the label: its name gives way first (ellipsis), and goes when the window is narrow */
  .current { min-width: 0; max-width: 240px; }
  .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (max-width: 720px) {
    .current .name { display: none; }
    .current { padding: 0 8px; }
  }
  .chip { position: relative; flex-shrink: 0; width: 22px; height: 22px; border-radius: var(--radius-xs); color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; }
  .own-status { position: absolute; right: -3px; bottom: -3px; width: 9px; height: 9px; border-radius: 50%; box-shadow: 0 0 0 2px var(--call-gap, var(--bg-0)); }
  .own-status.s-online { background: var(--ok); }
  .own-status.s-dnd { background: var(--danger); }
  .own-status.s-invisible { background: var(--presence-off); }
  .pill { flex-shrink: 0; margin-left: 4px; min-width: 16px; height: 16px; border-radius: var(--radius-sm); background: var(--danger); color: var(--on-danger); font-size: 10px; font-weight: 700; display: inline-block; box-sizing: border-box; text-align: center; line-height: normal; text-box: trim-both cap alphabetic; padding: calc((16px - 1cap) / 2) 4px; }
  .invc { flex-shrink: 0; color: var(--accent-text); display: grid; margin-left: -2px; }
  .dot { flex-shrink: 0; margin-left: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--text); display: inline-block; }
  /* the list: under the button, as wide as its longest name allows, never past the window; scrolls when long */
  .server-list { position: absolute; top: calc(100% + 6px); left: 0; z-index: 30; width: max-content; min-width: 220px; max-width: min(300px, calc(100vw - 32px)); max-height: calc(100vh - 80px); --pop-origin: top left; outline: none; }
  .rows { display: flex; flex-direction: column; gap: 2px; min-height: 0; overflow-y: auto; }
  .row { --call-gap: var(--surface-menu); min-width: 0; }
  .row:hover, .row:focus-visible { --call-gap: var(--bg-4); }
  .row .name { flex: 1; }
  .row[aria-current='true'] { background: var(--bg-3); font-weight: 600; --call-gap: var(--bg-3); }
  .add { color: var(--text-2); }
  .plus { width: 22px; height: 22px; flex-shrink: 0; display: grid; place-items: center; border: 1px dashed var(--bg-4); border-radius: var(--radius-xs); }
  /* dragging a server (#185, lib/railDrag.ts): transforms only; the others slide aside, the lifted one follows the
     pointer */
  .server-list :global([data-server]) { transition: transform var(--dur) var(--ease), background-color var(--dur-fast) var(--ease); }
  .server-list:global(.dragging) { user-select: none; touch-action: none; }
  .server-list:global(.dragging) :global(*) { cursor: grabbing; }
  .server-list :global([data-server].lifted) { position: relative; z-index: 2; background: var(--bg-4); box-shadow: var(--shadow-1); transition: none; }
  .server-list:global(.settling) :global([data-server]) { transition: none !important; }
</style>

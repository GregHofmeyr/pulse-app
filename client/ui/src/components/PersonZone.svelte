<script lang="ts">
  // Where a person shows (#335): a name, an avatar, a row or a line naming them. A right-click on it, or ContextMenu /
  // Shift+F10 on what has focus inside it, opens their person menu (PersonMenu, the one MemberMenu every surface
  // shares), with the self variant for you and Unblock for someone you've blocked. It takes no room of its own
  // (display: contents), so wrapping a name never moves a layout. No one to show (a system line, "Someone") opens
  // nothing, and the event is left to whatever is around it.
  import type { Snippet } from 'svelte'
  import { personMenuAt, type PersonMenuAt } from '../lib/participantMenu'
  import { messagePerson } from '../lib/messagePerson'
  import PersonMenu from './PersonMenu.svelte'
  import { app } from '../lib/store.svelte'

  let { userId, serverId, channelId, row = false, onMessage = messagePerson, onViewProfile, onPicked, children }: {
    userId: string | null | undefined
    /** The server it shows in, or null (a DM's, a group's, a list outside servers); left out, `channelId`'s. */
    serverId?: string | null
    /** Where it was said, when the surface knows the channel rather than the server (a card in a message). */
    channelId?: string | null
    /** The zone is a person row: placed as the member lists' (`rowMenuAt`). */
    row?: boolean
    onMessage?: (userId: string) => void
    onViewProfile?: (userId: string) => void
    onPicked?: () => void
    children: Snippet
  } = $props()

  const sid = $derived(serverId !== undefined ? serverId : ((channelId && app.state.channels[channelId]?.server_id) || null))
  let menu = $state<PersonMenuAt | null>(null)
  function open(e: MouseEvent | KeyboardEvent, zone: HTMLElement) {
    // from the keyboard, the menu sits under (and hands focus back to) what had focus, not the zone (it has no box)
    const focused = e instanceof KeyboardEvent && document.activeElement instanceof HTMLElement && zone.contains(document.activeElement) ? document.activeElement : null
    menu = personMenuAt(e, userId, sid, row ? zone : (focused ?? zone), { row }) ?? menu
  }
  // delegated, like the handlers round it: a Svelte handler on a button or card the zone sits in never sees an event
  // from inside the menu (the menu's own, deeper, have run by then)
  const stop = (e: Event) => e.stopPropagation()
</script>

<!-- one line, no gaps: a zone sits inside running text, so it must add no space. What happens in the menu stays there
     (its host stops clicks and keys): a zone may sit inside a button or a card with its own. -->
<span class="person-zone" role="presentation" oncontextmenu={(e) => open(e, e.currentTarget)} onkeydown={(e) => open(e, e.currentTarget)}>{@render children()}</span>{#if menu}<span class="person-menu-host" role="presentation" onclick={stop} ondblclick={stop} onmousedown={stop} onkeydown={stop} oncontextmenu={stop}><PersonMenu {menu} {onMessage} {onViewProfile} {onPicked} onClose={() => (menu = null)} /></span>{/if}

<style>
  .person-zone, .person-menu-host { display: contents; }
</style>

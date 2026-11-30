<script lang="ts">
  // "Where you show up" (#727): a small slice of the real app under the card, as wide as the card: the voice channel
  // list on the left (you with your ring lit) and a short chat on the right (ending on your typing line). It reads
  // the editor's draft, so a name that would clip shows clipped here first. Static: the ring is a list ring and the
  // typing dots don't move. A small framed window, as wide as the card and on its edges: the sidebar's surface on the
  // left, the chat's on the right, a line between, as in the app. Names are never wrapped in a clipping box: each
  // Name clips itself, with room for its font and effect inside its own box, and the panes' padding holds that room.
  import Avatar from '../Avatar.svelte'
  import Icon from '../Icon.svelte'
  import Name from '../Name.svelte'
  import SpeakingRing from '../SpeakingRing.svelte'
  import { previewUser } from '../../lib/profileDraft'
  import type { ProfileEditorState } from '../../lib/profileEditor.svelte'
  import { app } from '../../lib/store.svelte'
  import { typingLine } from '../../lib/typingLine'
  import type { User } from '../../lib/protocol/User'

  let { state: st }: { state: ProfileEditorState } = $props()

  // the other person in the slice: a test person, not anyone real
  const alex: User = { id: 'alex-preview', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const RING_D = 24
  const me = $derived(app.state.me)
  const pu = $derived(me ? previewUser(me, st.draft) : null)
  const line = $derived(pu ? typingLine([{ id: pu.id, name: pu.display_name, custom: pu.typing_text ?? null }]) : null)
</script>

{#if me && pu}
  <div class="show-up" role="group" aria-label="Where you show up">
    <div class="voice" role="group" aria-label="Voice channel">
      <span class="head">VOICE</span>
      <span class="chan"><Icon name="speaker" size={14} /><span class="text">Lounge</span></span>
      <span class="member" data-you>
        <span class="av"><Avatar id={me.id} name={pu.display_name} user={pu} size={RING_D} /><SpeakingRing userId={me.id} d={RING_D} speaking place="list" own user={pu} /></span>
        <span class="who"><Name userId={me.id} serverId={null} user={pu} text={pu.display_name} interactive={false} surface="side" /></span>
      </span>
      <span class="member">
        <span class="av"><Avatar id={alex.id} name={alex.display_name} user={alex} size={RING_D} /></span>
        <span class="who"><Name userId={alex.id} serverId={null} user={alex} text={alex.display_name} interactive={false} surface="side" /></span>
      </span>
    </div>
    <div class="chat" role="group" aria-label="Chat">
      <div class="msg" data-line="alex">
        <Avatar id={alex.id} name={alex.display_name} user={alex} size={28} />
        <span class="said"><span class="who"><Name userId={alex.id} serverId={null} user={alex} text={alex.display_name} interactive={false} /></span><span class="text">new banner??</span></span>
      </div>
      <div class="msg" data-line="you">
        <Avatar id={me.id} name={pu.display_name} user={pu} size={28} />
        <span class="said"><span class="who"><Name userId={me.id} serverId={null} user={pu} text={pu.display_name} interactive={false} /></span><span class="text">Looking good!</span></span>
      </div>
      {#if line}
        <p class="typing" data-typing>
          <strong class="who"><Name userId={me.id} serverId={null} user={pu} text={pu.display_name} interactive={false} flow /></strong><span class="text rest">{line.rest}</span>
          <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        </p>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* exactly the card's width (ProfileCard: --card-w, app.css), centred under it as the card is, so both edges line up;
     never wider than the column it sits in */
  .show-up { --k: var(--card-k); box-sizing: border-box; width: min(100%, var(--card-w)); min-width: 0; display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    border: 1px solid var(--line-soft); border-radius: var(--radius-lg); overflow: clip; color: var(--text); font-size: 13px; }
  /* the sidebar's surface and the chat's (Shell: .side, .content), a line between */
  .voice, .chat { min-width: 0; display: flex; flex-direction: column; gap: 6px; padding: 10px; }
  .voice { background: var(--bg-1); border-right: 1px solid var(--line-soft); }
  .chat { gap: 8px; background: var(--bg-2); }
  .head { font-size: 11px; font-weight: 700; letter-spacing: .06em; color: var(--text-3); }
  .chan { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--text-2); font-weight: 500; }
  .chan :global(svg) { flex: none; }
  .member { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 28px; padding-left: 10px; font-weight: 600; color: var(--text-2); }
  .av { position: relative; display: inline-flex; flex-shrink: 0; }
  /* a name's slot: shrinks, never clips (the Name inside ellipses itself, with its paint room inside its own box) */
  .who { display: block; min-width: 0; }
  .member .who { flex: 1 1 auto; }
  /* plain text: an ellipsis at its own edge */
  .text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .msg { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
  .said { min-width: 0; flex: 1; display: flex; flex-direction: column; font-weight: 600; }
  .said .text { font-weight: 400; color: var(--text); }
  .typing { margin: 0; min-width: 0; display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-3); }
  .typing .who { flex: 0 1 auto; color: var(--text); }
  .typing .rest { flex: 0 1 auto; }
  .dots { display: inline-flex; gap: 3px; flex-shrink: 0; margin-left: 2px; }
  .dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--text-3); }
</style>

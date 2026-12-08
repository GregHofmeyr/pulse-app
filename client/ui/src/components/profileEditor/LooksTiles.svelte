<script lang="ts">
  // The Looks section's right column (#727): picture tiles in four short groups. A tile's face is the current choice
  // as a picture, not a label: your avatar and banner, your name in its style, the theme as a miniature card, the glow
  // as a plain card chip haloed or flat with a switch in the corner (not a second miniature card, which read as Theme),
  // your ring on a sample avatar, the ring colour. Avatar and banner open the card's own Change / Remove menu
  // (ImageMenu); Glow toggles; Theme opens its popover. Name style and both Speaking ring tiles open their popovers (`open` holds which).
  import Avatar from '../Avatar.svelte'
  import Name from '../Name.svelte'
  import SpeakingRing from '../SpeakingRing.svelte'
  import CardThemePopover from './CardThemePopover.svelte'
  import NameStylePopover from './NameStylePopover.svelte'
  import RingPopover from './RingPopover.svelte'
  import ImageMenu from './ImageMenu.svelte'
  import MiniCard from './MiniCard.svelte'
  import { cardVars } from '../../lib/cardTheme'
  import { mediaUrl } from '../../lib/emoji'
  import { previewUser } from '../../lib/profileDraft'
  import type { ProfileEditorState } from '../../lib/profileEditor.svelte'
  import { RING_COLORS, speakCss } from '../../lib/speakingRing'
  import { nameBg } from '../../lib/theme.svelte'
  import { app } from '../../lib/store.svelte'
  import { rise } from '../../lib/motion'

  let { state: st }: { state: ProfileEditorState } = $props()

  type Popover = 'name' | 'theme' | 'ring'
  let open = $state<Popover | null>(null)
  const me = $derived(app.state.me)
  const pu = $derived(me ? previewUser(me, st.draft) : null)
  const colour = $derived(pu ? speakCss(pu, st.draft.ringColor, nameBg('side')) : 'var(--speak-green)')
  const colourLabel = $derived(RING_COLORS.find((c) => c.key === st.draft.ringColor)?.label ?? 'Colour')
  const RING_D = 36
  // Accounts from before display names have their username as one: nudge once (#47), until dismissed.
  const NUDGE_KEY = (id: string) => `pulse.nameNudgeDismissed.${id}`
  let nudgeGone = $state(false)
  const nudge = $derived.by(() => {
    const u = st.profile.user
    if (!me || nudgeGone || (u.display_name && u.display_name !== u.username)) return false
    try {
      return localStorage.getItem(NUDGE_KEY(me.id)) === null
    } catch {
      return true
    }
  })
  function dismissNudge() {
    nudgeGone = true
    try {
      if (me) localStorage.setItem(NUDGE_KEY(me.id), '1')
    } catch {
      // no storage: it stays dismissed until the editor closes
    }
  }
  const glowVars = $derived(Object.entries(cardVars(st.draft.themeTop, st.draft.themeBottom)).map(([k, v]) => `${k}: ${v}`).join('; '))
</script>

{#snippet avatarTrigger({ toggle, open: on, busy }: { toggle: () => void; open: boolean; busy: boolean })}
  <button type="button" class="tile square" aria-label="Avatar" aria-haspopup="menu" aria-expanded={on} aria-busy={busy} data-menu-toggle onclick={toggle}>
    {#if pu && me}<Avatar id={me.id} name={pu.display_name} user={pu} size={56} />{/if}
  </button>
{/snippet}
{#snippet bannerTrigger({ toggle, open: on, busy }: { toggle: () => void; open: boolean; busy: boolean })}
  <button type="button" class="tile banner" aria-label="Banner" aria-haspopup="menu" aria-expanded={on} aria-busy={busy} data-menu-toggle onclick={toggle}>
    {#if st.draft.bannerHash}<img src={mediaUrl(st.draft.bannerStill ?? st.draft.bannerHash)} alt="" draggable="false" />{:else}<span class="none"></span>{/if}
  </button>
{/snippet}

<div class="tiles">
  <section aria-labelledby="lt-pictures">
    <h3 class="settings-section-title" id="lt-pictures">Avatar &amp; banner</h3>
    <div class="row">
      <div class="cell"><ImageMenu kind="avatar" state={st} trigger={avatarTrigger} /></div>
      <div class="cell wide"><ImageMenu kind="banner" state={st} trigger={bannerTrigger} /></div>
    </div>
  </section>

  <section aria-labelledby="lt-name">
    <h3 class="settings-section-title" id="lt-name">Name</h3>
    <div class="row">
      <button type="button" class="tile wide" aria-label="Name style" aria-haspopup="dialog" onclick={() => (open = 'name')}>
        {#if me && pu}<span class="face-name"><Name userId={me.id} serverId={null} user={pu} text={pu.display_name} interactive={false} /></span>{/if}
      </button>
    </div>
    {#if nudge}
      <div class="nudge" in:rise out:rise role="note">
        <span><strong>Pick how your name looks.</strong> Capitals, spaces and emoji are all fine; your username stays for signing in.</span>
        <button type="button" class="btn btn-secondary" onclick={dismissNudge}>Dismiss</button>
      </div>
    {/if}
  </section>

  <section aria-labelledby="lt-card">
    <h3 class="settings-section-title" id="lt-card">Card</h3>
    <div class="row">
      <button type="button" class="tile mini" aria-label="Card theme" aria-haspopup="dialog" onclick={() => (open = 'theme')}>
        <MiniCard top={st.draft.themeTop} bottom={st.draft.themeBottom} />
      </button>
      <button type="button" role="switch" class="tile glow" aria-label="Glow" data-tip="A soft glow in your card's colours around it. Everyone sees your card as you set it." aria-checked={st.draft.glow} style={glowVars} onclick={() => (st.draft.glow = !st.draft.glow)}>
        <span class="glow-chip" aria-hidden="true"></span><span class="sw" aria-hidden="true"></span>
      </button>
    </div>
  </section>

  <section aria-labelledby="lt-ring">
    <h3 class="settings-section-title" id="lt-ring">Speaking ring</h3>
    <div class="row">
      <button type="button" class="tile square" aria-label="Ring style" aria-haspopup="dialog" onclick={() => (open = 'ring')}>
        {#if me && pu}
          <span class="ring-stage" style:--d="{RING_D}px">
            <Avatar id={me.id} name={pu.display_name} user={pu} size={RING_D} />
            <SpeakingRing userId={me.id} d={RING_D} speaking place="list" own style={st.draft.ringStyle} color={st.draft.ringColor} user={pu} />
          </span>
        {/if}
      </button>
      <button type="button" class="tile square" aria-label="Ring colour" aria-haspopup="dialog" onclick={() => (open = 'ring')}>
        <span class="swatch" style:--swatch={colour} data-tip={colourLabel}></span>
      </button>
    </div>
  </section>
</div>

{#if open === 'name'}<NameStylePopover state={st} onClose={() => (open = null)} />{/if}
{#if open === 'theme'}<CardThemePopover state={st} onClose={() => (open = null)} />{/if}
{#if open === 'ring'}<RingPopover state={st} onClose={() => (open = null)} />{/if}

<style>
  .tiles { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  section { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding-bottom: 16px; border-bottom: 1px solid var(--line-soft); }
  section:last-child { border-bottom: 0; padding-bottom: 0; }
  h3 { margin: 0; }
  .nudge { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-width: 0; padding: 10px 12px; border-radius: var(--radius-md); background: var(--accent-soft); color: var(--text); font-size: 13px; }
  .nudge span { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
  .row { display: flex; gap: 8px; min-width: 0; }
  .cell { position: relative; flex: 0 0 auto; min-width: 0; }
  .cell.wide { flex: 1 1 0; }
  /* --ring: Classic's gap ring is the tile's own surface, not a dark halo on it */
  .tile { --ring: var(--bg-3); position: relative; display: grid; place-items: center; min-width: 0; height: 76px; padding: 0; overflow: hidden; border: 2px solid transparent; border-radius: var(--radius-lg); background: var(--bg-3); color: var(--text); font: inherit; cursor: pointer; }
  .tile:hover { --ring: var(--bg-4); background: var(--bg-4); }
  .tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .tile.square { flex: 0 0 76px; aspect-ratio: 1; }
  .row > .tile { flex: 1 1 0; }
  .row > .tile.square { flex: 0 0 76px; }
  .cell > .tile { width: 100%; }
  .cell > .tile.square { width: 76px; }
  .tile.wide, .tile.banner { width: 100%; }
  .tile.mini, .tile.glow { padding: 10px; }
  .tile.mini :global(.mc) { border-radius: var(--radius-md); }
  .tile[aria-expanded='true'] { border-color: var(--focus-ring); }
  .tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .none { width: 100%; height: 100%; background: repeating-linear-gradient(135deg, var(--bg-4) 0 6px, var(--bg-3) 6px 12px); }
  .face-name { display: block; max-width: 100%; padding: 0 14px; box-sizing: border-box; font-weight: 600; font-size: 16px; }
  /* the name ellipses itself (Name.svelte); the tile's padding is the room its glow reaches into */
  .face-name :global(.name) { display: block; max-width: 100%; margin-inline: auto; }
  /* Glow (#727): a plain card chip in the card's colours, haloed in them when on (with their haze on the tile, so it
     still shows on a light theme), flat and faded when off; the small switch in the corner says which either way */
  .glow-chip { width: 46px; height: 30px; border-radius: var(--radius-sm); background: linear-gradient(to bottom, var(--card-top), var(--card-bottom)); box-shadow: inset 0 0 0 1px var(--card-edge); transition: opacity var(--dur) var(--ease); }
  .tile.glow[aria-checked='true'] { background: radial-gradient(closest-side, var(--glow-top-a), transparent), var(--bg-3); }
  .tile.glow[aria-checked='true']:hover { background: radial-gradient(closest-side, var(--glow-top-a), transparent), var(--bg-4); }
  .tile.glow[aria-checked='true'] .glow-chip { box-shadow: inset 0 0 0 1px var(--card-edge), 0 0 0 2px var(--glow-top), 0 0 12px 4px var(--glow-top), 0 2px 15px 4px var(--glow-bottom-a); }
  .tile.glow[aria-checked='false'] .glow-chip { opacity: .55; filter: saturate(.3); }
  .sw { position: absolute; right: 8px; bottom: 8px; width: 24px; height: 14px; border-radius: 7px; background: var(--bg-4); box-shadow: inset 0 0 0 1px var(--line-strong); transition: background var(--dur-fast) var(--ease); }
  .sw::after { content: ''; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: var(--text-3); transition: transform var(--dur-fast) var(--ease); }
  .tile.glow[aria-checked='true'] .sw { background: var(--accent); box-shadow: none; }
  .tile.glow[aria-checked='true'] .sw::after { background: var(--on-accent); transform: translateX(10px); }
  /* isolate: Halo and Liquid draw behind the avatar (z-index -1), which must stay in front of the tile */
  .ring-stage { position: relative; display: block; width: var(--d); height: var(--d); isolation: isolate; }
  .swatch { width: 36px; height: 36px; border-radius: 50%; background: var(--swatch); box-shadow: inset 0 0 0 1px var(--line-strong); }
</style>

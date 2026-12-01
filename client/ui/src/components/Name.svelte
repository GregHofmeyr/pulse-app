<script lang="ts">
  import { app } from '../lib/store.svelte'
  import { appearance } from '../lib/appearance.svelte'
  import { displayName, roleColorFor, userOf } from '../lib/selectors'
  import { nameCss, resolveNameStyle } from '../lib/nameStyle'
  import { letters, popColors } from '../lib/nameEffects'
  import { openCard } from '../lib/profileCard.svelte'
  import { nameOpts, type NameSurface } from '../lib/theme.svelte'

  import type { User } from '../lib/protocol/User'

  let { userId, serverId, text, interactive = true, size = 'normal', user, surface = 'chat', bg, play = false, flow = false }: {
    userId: string
    serverId: string | null
    text?: string
    interactive?: boolean
    size?: 'normal' | 'card'
    /** What it sits on, so it's made readable there (#42): the chat and dialogs, the sidebar and member lists, or a menu (a profile card passes `bg`, its own colour). */
    surface?: NameSurface
    /** The exact colour it sits on, instead of `surface` (a profile card's own surface, #139). */
    bg?: string
    /** Style the name as this user instead of the stored one (the profile editor's preview). */
    user?: User
    /** Its name effect plays (#468): in the profile editor and while a full profile is open. Elsewhere it is still,
     *  and plays only while the name is hovered. `brief` (a full profile, the editor's preview, #806): on WebKitGTK it plays a
     *  few seconds, then rests until hovered; an endless one there re-composites the whole window every frame (the Linux stutter). */
    play?: boolean | 'brief'
    /** The name sits inside running text, not a row of its own: its padding gives the glyphs paint room without growing the line (#727). */
    flow?: boolean
  } = $props()

  const resolved = $derived(resolveNameStyle(user ?? userOf(app.state, userId), { roleColor: roleColorFor(app.state, serverId, userId), showStyles: appearance.showNameStyles, ...nameOpts(surface), ...(bg ? { bg } : {}) }))
  const css = $derived(nameCss(resolved, true))
  const fx = $derived(resolved.effect?.key ?? null)
  const label = $derived(text ?? displayName(app.state, serverId, userId))
  // Pop bounces letter by letter; a gradient name gives each letter its own colour along the gradient
  const popLetters = $derived(fx === 'pop' ? letters(label) : [])
  const popInk = $derived(fx === 'pop' ? popColors(resolved.paint, popLetters.length) : [])
</script>

{#snippet content()}
  {#if fx === 'pop'}
    <span class="sr-only">{label}</span><span class="fx-letters" aria-hidden="true">{#each popLetters as l, i}<span class="fx-l" style:--i={i} style:color={popInk[i]}>{l}</span>{/each}</span>
  {:else}<span class="fx-t">{label}</span>{/if}
{/snippet}

{#if interactive}
  <button type="button" class="name" class:card={size === 'card'} class:flow class:fx-play={!!play} class:fx-brief={play === 'brief'} data-fx={fx} style={css} onclick={(e) => openCard(userId, serverId, e.currentTarget)}>{@render content()}</button>
{:else}
  <span class="name" class:card={size === 'card'} class:flow class:fx-play={!!play} class:fx-brief={play === 'brief'} data-fx={fx} style={css}>{@render content()}</span>
{/if}

<style>
  /* The font scale evens out the fonts; the line height stays at the parent's, so rows keep their height.
     fit-content: a stretching parent (a flex column) would widen the box, and a gradient spans the box, not the text. */
  .name { display: inline-block; width: fit-content; font-size: calc(1em * var(--name-scale, 1)); line-height: calc(1.4em / var(--name-scale, 1)); vertical-align: bottom; white-space: nowrap;
    /* never clips (#727): room inside the box on every side. Above and below, --name-pad (a tall font sets more) grows
       the row a few px; an effect's glow, stroke or bounce adds --fx-pad-x / --fx-pad-y, and a script font's swashes
       and slant --name-pad-x, given back by negative margins so they take no room. The side rooms add up: a slanted
       letter's overhang and the glow or shadow drawn round it both reach past the box. WebKitGTK has no
       overflow-clip-margin, so this padding is what keeps a name whole there; the margin is extra room where the
       engine has it. The room takes no clicks or hovers (pointer-events: none here, back on for the letters), so a
       wide one never covers a neighbouring avatar, time or word: a click on the letters still reaches the button. */
    --name-px: calc(var(--name-pad-x, .08em) + var(--fx-pad-x, 0em)); --name-py: var(--fx-pad-y, 0em);
    padding-block: calc(var(--name-pad, .14em) + var(--name-py)); margin-block: calc(-1 * var(--name-py));
    padding-inline: var(--name-px); margin-inline: calc(-1 * var(--name-px)); max-width: calc(100% + 2 * var(--name-px));
    overflow: clip; overflow-clip-margin: .35em; text-overflow: ellipsis; pointer-events: none; }
  /* The click target is the letters' box, grown to the full line (#739): an inline box's own height is the font's
     ascent + descent, a px or two under the line in a tight row. A little vertical padding on an inline box takes clicks without
     changing the line, so it makes up the difference; the sides get none. (Not inline-block: an atomic inline loses
     the ellipsis, a long name would end in nothing.) */
  .fx-t, .fx-letters { pointer-events: auto; padding-block: .05em; }
  /* line height in the card's own em: still the parent's 1.4 */
  .name.flow { margin-block: calc(-1 * (var(--name-pad, .14em) + var(--name-py))); }
  .name.card { font-size: calc(1.15em * var(--name-scale, 1)); line-height: calc(1.4em / (1.15 * var(--name-scale, 1))); }
  button.name { background: none; border: 0; font-family: inherit; font-weight: inherit; color: inherit; cursor: pointer; text-align: left; }
  button.name:hover { text-decoration: underline; }

  /* ---- Name effects (#468): a still look everywhere; the moving one plays on hover, or with .fx-play (the editor,
     a full profile). The colours come from lib/nameEffects.ts as --fx-*: the name's own colour where it has one,
     else the text colour it sits in. ---- */
  .name[data-fx] { position: relative; }
  /* each effect's paint room past the glyphs (see .name) */
  .name[data-fx='neon'] { --fx-pad-x: .45em; --fx-pad-y: .35em; }
  .name[data-fx='ember'] { --fx-pad-x: .3em; --fx-pad-y: .3em; }
  .name[data-fx='glitch'] { --fx-pad-x: .14em; --fx-pad-y: .06em; }
  .name[data-fx='toon'] { --fx-pad-x: .12em; --fx-pad-y: .1em; }
  .name[data-fx='pop'] { --fx-pad-y: .26em; }
  .name[data-fx='gummy'] { --fx-pad-x: .06em; --fx-pad-y: .1em; }
  button.name[data-fx]:hover { text-decoration: none; }

  /* Neon's glow is a drop-shadow filter, not text-shadow (#727): a text-shadow paints over a gradient name's clipped
     fill, so the letters went white and fuzzy as the glow grew and crisp as it shrank. A filter's shadow sits under the
     letters, which stay sharp; playing, only the glow flickers like a tube (the letters never move or blur). */
  .name[data-fx='neon'] { filter: drop-shadow(0 0 2px var(--fx-a, currentColor)) drop-shadow(0 0 2px var(--fx-neon-b, transparent)) drop-shadow(0 0 6px var(--fx-glow, currentColor)) drop-shadow(0 0 6px var(--fx-glow-b, transparent)); }
  .name[data-fx='neon']:hover, .name[data-fx='neon'].fx-play { animation: fx-neon 3.2s linear infinite; }
  @keyframes fx-neon {
    0%, 17%, 21%, 24%, 61%, 65%, 100% { filter: drop-shadow(0 0 2px var(--fx-a, currentColor)) drop-shadow(0 0 2px var(--fx-neon-b, transparent)) drop-shadow(0 0 6px var(--fx-glow, currentColor)) drop-shadow(0 0 6px var(--fx-glow-b, transparent)); }
    19%, 22.5%, 63% { filter: drop-shadow(0 0 1px var(--fx-a, currentColor)) drop-shadow(0 0 1px var(--fx-neon-b, transparent)) drop-shadow(0 0 0 transparent) drop-shadow(0 0 0 transparent); }
  }

  .name[data-fx='toon'] { -webkit-text-stroke: .05em var(--fx-dark, var(--bg-0)); paint-order: stroke fill; text-shadow: .08em .08em 0 var(--fx-b, var(--bg-0)); }
  .name[data-fx='toon']:hover, .name[data-fx='toon'].fx-play { animation: fx-toon .9s steps(2) infinite; }
  @keyframes fx-toon {
    from { text-shadow: .08em .08em 0 var(--fx-b, var(--bg-0)); transform: rotate(-1.5deg); }
    to { text-shadow: -.08em .08em 0 var(--fx-b, var(--bg-0)); transform: rotate(1.5deg); }
  }

  /* pre: a space is a letter of its own here, and an inline-block holding only a space would collapse to nothing */
  .fx-l { display: inline-block; white-space: pre; }
  .name[data-fx='pop'] { text-shadow: 0 .1em 0 var(--fx-dark, var(--bg-0)); }
  .name[data-fx='pop']:hover .fx-l, .name[data-fx='pop'].fx-play .fx-l { animation: fx-pop .9s cubic-bezier(.3, 1.6, .5, 1) infinite; animation-delay: calc(var(--i) * 60ms); }
  @keyframes fx-pop { 0%, 60%, 100% { transform: translateY(0); } 30% { transform: translateY(-.22em); } }

  .name[data-fx='gummy'] { filter: drop-shadow(0 .07em 0 var(--fx-dark, var(--bg-0))); }
  .name[data-fx='gummy']:hover, .name[data-fx='gummy'].fx-play { animation: fx-gummy 1.1s ease-in-out infinite; }
  @keyframes fx-gummy { 0%, 100% { transform: scale(1, 1); } 30% { transform: scale(1.06, .92); } 55% { transform: scale(.96, 1.05); } 75% { transform: scale(1.02, .98); } }

  .name[data-fx='prism'] { background-position: 0% 50%; }
  .name[data-fx='prism']:hover, .name[data-fx='prism'].fx-play { animation: fx-prism 2.4s linear infinite; }
  @keyframes fx-prism { to { background-position: 300% 50%; } }

  .name[data-fx='shimmer'] { background-position: 100% 50%; }
  .name[data-fx='shimmer']:hover, .name[data-fx='shimmer'].fx-play { animation: fx-shimmer 1.8s ease-in-out infinite; }
  @keyframes fx-shimmer { to { background-position: -150% 50%; } }

  .name[data-fx='glitch'] { text-shadow: .06em 0 var(--fx-g1, var(--accent)), -.06em 0 var(--fx-g2, var(--danger-text)); }
  .name[data-fx='glitch']:hover, .name[data-fx='glitch'].fx-play { animation: fx-glitch .5s steps(3) infinite; }
  @keyframes fx-glitch {
    0% { text-shadow: .06em 0 var(--fx-g1, var(--accent)), -.06em 0 var(--fx-g2, var(--danger-text)); transform: translate(0); }
    33% { text-shadow: -.08em .04em var(--fx-g1, var(--accent)), .08em -.04em var(--fx-g2, var(--danger-text)); transform: translate(1px, -1px); }
    66% { text-shadow: .08em -.04em var(--fx-g1, var(--accent)), -.08em .04em var(--fx-g2, var(--danger-text)); transform: translate(-1px, 1px); }
    100% { transform: translate(0); }
  }

  /* Ember: fire letters with a warm glow, and small charcoal specks of ash that drift up while it plays (so it never
     reads as an orange Neon) */
  .name[data-fx='ember'] { filter: drop-shadow(0 0 4px var(--fx-fire)); }
  .name[data-fx='ember']::after { content: ''; position: absolute; inset: 0; pointer-events: none; opacity: .55;
    background-image: radial-gradient(circle, var(--fx-ash) 0 1px, transparent 1.6px), radial-gradient(circle, var(--fx-ash-2) 0 .8px, transparent 1.4px), radial-gradient(circle, var(--fx-ash) 0 .7px, transparent 1.2px);
    background-size: 1.9em 1.3em, 2.7em 1.6em, 1.3em 1.1em; background-position: .2em .4em, 1.1em .1em, .6em .9em; }
  .name[data-fx='ember']:hover, .name[data-fx='ember'].fx-play { animation: fx-ember 1.3s ease-in-out infinite alternate; }
  .name[data-fx='ember']:hover::after, .name[data-fx='ember'].fx-play::after { animation: fx-ash 2.2s linear infinite; }
  @keyframes fx-ember { from { filter: drop-shadow(0 0 2px var(--fx-fire)) brightness(.95); } to { filter: drop-shadow(0 -.1em 7px var(--fx-fire)) brightness(1.12); } }
  @keyframes fx-ash { from { transform: translateY(.5em); opacity: 0; } 30% { opacity: .7; } to { transform: translateY(-.9em); opacity: 0; } }

  /* A brief play (a full profile) on WebKitGTK: about four seconds of the effect, then the still look until hovered.
     Measured in WebKitGTK 2.54 at 2560x1600: an endless effect costs about 10 ms of CPU a frame, most of it the app
     process compositing the whole window again, so at 240 Hz a full profile pinned cores (#727's follow-up). Hovered,
     it plays on as anywhere else. WebView2 composites it on the GPU and keeps the endless play. */
  .name[data-fx='neon'] { --fx-runs: 1; }
  .name[data-fx='toon'], .name[data-fx='pop'], .name[data-fx='gummy'], .name[data-fx='ember'] { --fx-runs: 4; }
  .name[data-fx='prism'], .name[data-fx='shimmer'] { --fx-runs: 2; }
  .name[data-fx='glitch'] { --fx-runs: 8; }
  :global(.webkitgtk) .name[data-fx].fx-brief:not(:hover), :global(.webkitgtk) .name[data-fx].fx-brief:not(:hover) .fx-l { animation-iteration-count: var(--fx-runs, 2); }
  :global(.webkitgtk) .name[data-fx].fx-brief:not(:hover)::after { animation-iteration-count: 2; }

  @media (prefers-reduced-motion: reduce) {
    .name[data-fx], .name[data-fx]::after, .name[data-fx] .fx-l { animation: none !important; }
  }
</style>

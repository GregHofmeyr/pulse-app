<script lang="ts">
  // The Speaking ring popover (#727): every style as a tile drawing that ring on a sample avatar (still), grouped
  // "Still or looping" and "Follows your voice", then the colour row, with a live ring and you on your card, in chat and
  // in the channel list beside them. It writes the editor's draft as you pick; Cancel puts style and colour back as they
  // were on open, Apply only closes. The big ring talks (a fake speech envelope, written straight onto its stage) only
  // for a style that follows your voice, while motion is allowed, the window is focused and the stage is on screen.
  import { untrack } from 'svelte'
  import EditorPopover from './EditorPopover.svelte'
  import YouPreview from './YouPreview.svelte'
  import Avatar from '../Avatar.svelte'
  import Icon from '../Icon.svelte'
  import SpeakingRing from '../SpeakingRing.svelte'
  import { motion, observe } from '../../lib/animate.svelte'
  import { previewUser } from '../../lib/profileDraft'
  import type { ProfileEditorState } from '../../lib/profileEditor.svelte'
  import { envelopeStep, isReactive, PREVIEW_D, RING_COLORS, RING_STYLES, ringState, speakCss, type RingColor } from '../../lib/speakingRing'
  import { app } from '../../lib/store.svelte'
  import { nameBg } from '../../lib/theme.svelte'
  import { windowFocus } from '../../lib/windowFocus.svelte'

  let { state: st, onClose }: { state: ProfileEditorState; onClose: () => void } = $props()

  const before = untrack(() => ({ style: st.draft.ringStyle, color: st.draft.ringColor }))
  const GROUPS = [
    { key: 'looping', label: 'Still or looping', styles: RING_STYLES.filter((r) => !r.reactive) },
    { key: 'voice', label: 'Follows your voice', styles: RING_STYLES.filter((r) => r.reactive) },
  ]
  /** A style tile's avatar; its ring box is 1.32 times this, so the tile leaves room round it (.16 D a side, in whole
   *  px so the ring lands on the pixel grid). */
  const TILE_D = 40
  const TILE_ROOM = Math.round(TILE_D * 0.16)
  const STAGE_ROOM = Math.round(PREVIEW_D * 0.16)

  const me = $derived(app.state.me)
  const pu = $derived(me ? previewUser(me, st.draft) : null)
  /** A swatch's colour, as the ring would draw it on this theme (the light themes' White is ink). */
  const swatchCss = (c: RingColor) => speakCss(pu, c, nameBg('side'))
  const profileTip = $derived(st.draft.colors.length ? 'Your name colour, from Name style' : "Your name colour, from Name style. You haven't set one, so it's green.")

  // The big ring as SpeakingRing draws it: still under reduced motion or while you're live. Window focus is left out so
  // the caption keeps describing what others see; the ring itself goes still unfocused, and the envelope checks focus.
  const previewRing = $derived(ringState({ lit: true, place: 'preview', style: st.draft.ringStyle, reducedMotion: motion.reducedMotion, streaming: motion.streaming, focused: true, animating: true }))
  const CAPTION_TIP = 'How your avatar lights up when you talk. Everyone in the call sees it. With reduced motion on, everyone sees the still version of each ring. In big calls some rings show still to keep things smooth.'
  const caption = $derived(previewRing !== 'still' ? 'Preview · talking' : motion.reducedMotion ? 'Preview · still (reduced motion is on)' : "Preview · still (you're live)")
  let stage = $state<HTMLElement>()
  let stageSeen = $state(false)
  $effect(() => {
    const el = stage
    if (!el) return
    return observe(el, (v) => (stageSeen = v))
  })
  const envelopeOn = $derived(previewRing === 'on' && stageSeen && windowFocus.focused && isReactive(st.draft.ringStyle))
  $effect(() => {
    const el = stage
    if (!el || !envelopeOn) return
    let s = { lvl: 0, pause: 0 }
    const id = setInterval(() => {
      s = envelopeStep(s, Math.random())
      el.style.setProperty('--lvl', String(s.lvl))
    }, 70)
    return () => {
      clearInterval(id)
      el.style.removeProperty('--lvl')
    }
  })

  function cancel() {
    st.draft.ringStyle = before.style
    st.draft.ringColor = before.color
    onClose()
  }
  /** Arrow keys move along a group's radios, as a radio group does (one run across both style groups). */
  function arrows(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    const to = all[(at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]
    to.focus()
    to.click()
  }
</script>

{#snippet tiles()}
  {#if me && pu}
    <div class="styles" role="radiogroup" aria-label="Ring style" tabindex="-1" onkeydown={arrows}>
      {#each GROUPS as g (g.key)}
        <div class="group" role="group" aria-label={g.label}>
          <h3>{g.label}</h3>
          <div class="grid">
            {#each g.styles as r (r.key)}
              <button type="button" role="radio" class="tile" aria-label={r.label} aria-checked={st.draft.ringStyle === r.key} tabindex={st.draft.ringStyle === r.key ? 0 : -1} onclick={() => (st.draft.ringStyle = r.key)}>
                <span class="face" style:--d="{TILE_D}px" style:--room="{TILE_ROOM}px">
                  <Avatar id={me.id} name={pu.display_name} user={pu} size={TILE_D} />
                  <SpeakingRing userId={me.id} d={TILE_D} speaking place="list" own style={r.key} color={st.draft.ringColor} user={pu} />
                </span>
                <span class="label">{r.label}</span>
              </button>
            {/each}
          </div>
        </div>
      {/each}
    </div>

    <div class="group">
      <h3>Colour</h3>
      <div class="swatches" role="radiogroup" aria-label="Ring colour" tabindex="-1" onkeydown={arrows}>
        {#each RING_COLORS as c (c.key)}
          <button type="button" role="radio" class="swatch" aria-label={c.label} data-tip={c.key === 'profile' ? profileTip : c.label}
            aria-checked={st.draft.ringColor === c.key} tabindex={st.draft.ringColor === c.key ? 0 : -1} style:--swatch={swatchCss(c.key)} onclick={() => (st.draft.ringColor = c.key)}></button>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}
{#snippet preview()}
  {#if me && pu}
    <div class="big">
      <div class="ring-stage" bind:this={stage} style:--d="{PREVIEW_D}px" style:--room="{STAGE_ROOM}px">
        <Avatar id={me.id} name={pu.display_name} user={pu} size={PREVIEW_D} />
        <SpeakingRing userId={me.id} d={PREVIEW_D} speaking place="preview" style={st.draft.ringStyle} color={st.draft.ringColor} user={pu} />
      </div>
      <div class="cap">
        <p class="caption">{caption}</p>
        <button type="button" class="info" aria-label="About the speaking ring" data-tip={CAPTION_TIP}><Icon name="info" size={14} /></button>
      </div>
    </div>
  {/if}
  <YouPreview state={st} />
{/snippet}

<EditorPopover title="Speaking ring" onCancel={cancel} onApply={onClose} {tiles} {preview} />

<style>
  .styles { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
  .group { display: flex; flex-direction: column; gap: 8px; min-width: 0; margin-bottom: 20px; }
  .styles .group { margin-bottom: 0; }
  .group:last-child { margin-bottom: 0; }
  h3 { margin: 0; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; min-width: 0; }
  /* --ring: Classic's gap ring is the surface it sits on (as in the app's lists), not a dark halo on the tile */
  .tile { --ring: var(--bg-3); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-width: 0; padding: 8px; overflow: hidden; border: 2px solid transparent; border-radius: var(--radius-lg); background: var(--bg-3); color: var(--text); font: inherit; line-height: 16px; cursor: pointer; }
  .tile:hover { --ring: var(--bg-4); background: var(--bg-4); }
  .tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .tile[aria-checked='true'] { border-color: var(--focus-ring); }
  /* the avatar, with the room its 1.32 D ring box needs (.16 D each side) so the ring never reaches the tile's edge */
  /* isolate: Halo and Liquid draw behind the avatar (z-index -1), which must stay in front of the tile */
  .face { position: relative; flex: none; display: block; width: var(--d); height: var(--d); margin: var(--room); isolation: isolate; }
  .label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; color: var(--text-2); }
  .swatches { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; min-width: 0; }
  /* a flat disc with a 1px inset edge; the chosen one gets a 2px ring 2px outside it. Whole px only, no layered
     border-and-shadow rings, so each edge is one crisp line */
  .swatch { flex: none; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: var(--swatch); box-shadow: inset 0 0 0 1px var(--line-strong); cursor: pointer; }
  .swatch[aria-checked='true'] { outline: 2px solid var(--text); outline-offset: 2px; }
  .swatch:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .big { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
  .ring-stage { position: relative; flex: none; width: var(--d); height: var(--d); margin: var(--room); isolation: isolate; border-radius: 50%; }
  .cap { display: flex; align-items: center; justify-content: center; gap: 4px; min-width: 0; max-width: 100%; }
  .caption { margin: 0; min-width: 0; text-align: center; font-size: 12px; color: var(--text-3); }
  .info { flex: none; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: help; }
  .info:hover { color: var(--text); }
  .info:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>

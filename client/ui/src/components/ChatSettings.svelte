<script lang="ts">
  import Segmented from './Segmented.svelte'
  import ClipDropSettings from './ClipDropSettings.svelte'
  import InfoTip from './InfoTip.svelte'
  import { motion, setAnimateMode, type AnimateMode } from '../lib/animate.svelte'
  import { previews, setShowPreviews } from '../lib/linkPreviews.svelte'
  import { planPrefs, setPlanReminders, setPlanSomething } from '../lib/plans.svelte'
  import { app } from '../lib/store.svelte'
  import { errorText } from '../lib/tauri'
  import { setWatchParties, watchPrefs } from '../lib/watchParty.svelte'

  const modes: { value: AnimateMode; label: string }[] = [
    { value: 'always', label: 'Always' },
    { value: 'hover', label: 'On hover' },
    { value: 'never', label: 'Never' },
  ]

  // Plan reminders (#399): kept by the server, so it follows you to every device
  let remindersError = $state('')
  async function changeReminders(on: boolean) {
    remindersError = ''
    try {
      await setPlanReminders(on)
    } catch (e) {
      remindersError = errorText(e)
    }
  }
</script>

<section class="settings-pane">
  <h2>Chat</h2>
  <!-- in short groups; a plain on/off is a switch row, its detail in its (i) -->
  <div class="settings-group">
    <h3 class="settings-section-title">Messages</h3>
    <div class="settings-field"><span class="settings-label">ANIMATE EMOJI<InfoTip inline label="About animating emoji" tip="Always: while Pulse is in focus. On hover: while your pointer is over them. Never: their first frame. Your system's reduce-motion setting always stops them." /></span>
      <Segmented label="Animate emoji" options={modes} value={motion.mode} onchange={setAnimateMode} />
    </div>
    <div class="toggles">
      {@render toggle('Show link previews', 'Links show a preview card; videos and music play when you click them. This device only.', previews.show, () => setShowPreviews(!previews.show))}
    </div>
  </div>
  <div class="settings-group">
    <h3 class="settings-section-title">Calls</h3>
    <div class="toggles">
      {@render toggle('Watch parties', 'In a voice channel, a YouTube card can start a watch party: everyone who joins watches the same moment. This device only.', watchPrefs.on, () => setWatchParties(!watchPrefs.on))}
    </div>
  </div>
  <div class="settings-group">
    <h3 class="settings-section-title">Plans</h3>
    <div class="toggles">
      {@render toggle('Plan something', 'The Plan button and /plan post invites with RSVPs, forecasts and reminders. Off, plans others post still show. This device only.', planPrefs.on, () => setPlanSomething(!planPrefs.on))}
      {@render toggle('Plan reminders', 'A ping an hour before a plan you said Going or Maybe to. Every device.', app.state.planReminders, () => void changeReminders(!app.state.planReminders))}
    </div>
    {#if remindersError}<small class="err" role="alert">{remindersError}</small>{/if}
  </div>
  <!-- Clip drop (#382): its own feature (Windows only), apart from Game activity -->
  <ClipDropSettings />
</section>

{#snippet toggle(label: string, tip: string, on: boolean, flip: () => void)}
  <div class="row">
    <div><strong>{label}<InfoTip inline label="About {label}" {tip} /></strong></div>
    <button class="switch" aria-label={label} aria-pressed={on} class:on onclick={flip}><span></span></button>
  </div>
{/snippet}

<style>
  .err { color: var(--danger-text); }
  /* the same switch rows as Voice & Audio's */
  .toggles { display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
  .row > div { flex: 1; min-width: 0; }
  .row strong { overflow-wrap: anywhere; }
</style>

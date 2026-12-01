<script lang="ts">
  import Segmented from './Segmented.svelte'
  import ClipDropSettings from './ClipDropSettings.svelte'
  import { motion, setAnimateMode, type AnimateMode } from '../lib/animate.svelte'
  import { previews, setShowPreviews } from '../lib/linkPreviews.svelte'
  import { planPrefs, setPlanReminders, setPlanSomething } from '../lib/plans.svelte'
  import { app } from '../lib/store.svelte'
  import { errorText } from '../lib/tauri'
  import { setWatchParties, watchPrefs } from '../lib/watchParty.svelte'

  const modes: { value: AnimateMode; label: string; help: string }[] = [
    { value: 'always', label: 'Always', help: 'Animated emoji play while Pulse is in focus.' },
    { value: 'hover', label: 'On hover', help: 'Animated emoji play while your pointer is over them.' },
    { value: 'never', label: 'Never', help: 'Animated emoji show their first frame.' },
  ]
  const onOff: { value: boolean; label: string }[] = [
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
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
  <!-- in short groups: each helper is one line, its detail in the line's tooltip -->
  <div class="settings-group">
    <h3 class="settings-section-title">Messages</h3>
    <div class="settings-field"><span class="settings-label">ANIMATE EMOJI</span>
      <Segmented label="Animate emoji" options={modes} value={motion.mode} onchange={setAnimateMode} />
      <small data-tip="Your system's reduce-motion setting always stops them.">{modes.find((m) => m.value === motion.mode)?.help}</small>
    </div>
    <div class="settings-field"><span class="settings-label">SHOW LINK PREVIEWS</span>
      <Segmented label="Show link previews" options={onOff} value={previews.show} onchange={setShowPreviews} />
      <small data-tip={previews.show ? 'Videos and music play when you click them.' : null}>{previews.show ? 'Links show a preview card.' : 'Links show as plain links.'} This device only.</small>
    </div>
  </div>
  <div class="settings-group">
    <h3 class="settings-section-title">Calls</h3>
    <div class="settings-field"><span class="settings-label">WATCH PARTIES</span>
      <Segmented label="Watch parties" options={onOff} value={watchPrefs.on} onchange={setWatchParties} />
      <small data-tip={watchPrefs.on ? 'In a voice channel, a YouTube card can start a watch party: everyone in the call who joins it watches the same video at the same moment.' : 'A party handed to you is passed on. The channel list still shows when one is on.'}>{watchPrefs.on ? 'Watch YouTube together in a call.' : 'No Start or Join watch party.'} This device only.</small>
    </div>
  </div>
  <div class="settings-group">
    <h3 class="settings-section-title">Plans</h3>
    <div class="settings-field"><span class="settings-label">PLAN SOMETHING</span>
      <Segmented label="Plan something" options={onOff} value={planPrefs.on} onchange={setPlanSomething} />
      <small data-tip={planPrefs.on ? 'The Plan button and /plan post invites with RSVPs. Plans show the forecast for their place, and you get a notification an hour before one you said Going or Maybe to.' : 'Plans others post still show, and reminders still reach your inbox (unless Plan reminders is off).'}>{planPrefs.on ? 'Invites with RSVPs, forecasts and reminders.' : 'No Plan button, forecasts or reminder notifications.'} This device only.</small>
    </div>
    <div class="settings-field"><span class="settings-label">PLAN REMINDERS</span>
      <Segmented label="Plan reminders" options={onOff} value={app.state.planReminders} onchange={(v) => void changeReminders(v)} />
      <small data-tip={app.state.planReminders ? 'An hour before a plan you said Going or Maybe to, its reminder line pings you: your inbox, and a notification while Plan something is on.' : 'Nothing in your inbox, no notification.'}>{app.state.planReminders ? 'A ping an hour before plans you said yes to.' : "Plans' reminder lines don't ping you."} Every device.</small>
      {#if remindersError}<small class="err" role="alert">{remindersError}</small>{/if}
    </div>
  </div>
  <!-- Clip drop (#382): its own feature (Windows only), apart from Game activity -->
  <ClipDropSettings />
</section>

<style>
  .err { color: var(--danger-text); }
</style>

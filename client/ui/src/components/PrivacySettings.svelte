<script lang="ts">
  // Settings → Privacy (#45): the people you appear offline to, each with Remove; then Blocked people (#474). Add person (#188) opens the people
  // picker with anyone you could hide from; their right-click menu ("Appear offline to them") does it too. Private to
  // you, like private nicknames: they're never told.
  import PersonZone from './PersonZone.svelte'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import PeoplePicker from './PeoplePicker.svelte'
  import { app } from '../lib/store.svelte'
  import { api, errorText } from '../lib/tauri'
  import { displayName } from '../lib/selectors'
  import { activityPrefs, mediaActivity, setReadMedia, setShareBrowsers, setSharePlayers, setShowActivity } from '../lib/activityPrefs.svelte'
  import { playerName, songLine } from '../lib/activity'
  import type { MusicPlayer } from '../lib/protocol/MusicPlayer'
  import GameActivitySettings from './GameActivitySettings.svelte'
  import BlockedPeople from './BlockedPeople.svelte'
  import InfoTip from './InfoTip.svelte'
  import { markMotion, removals, rise } from '../lib/motion'
  const uid = $props.id()
  // each switch's detail: its (i), and its description for screen readers
  const TIP = {
    read: "Lets Pulse see what Spotify (and the players below) on this computer is playing. Off, Pulse doesn't look at all.",
    show: '"Listening to" on your profile, for everyone who can see you online. Off, it only updates a Jam you share to the stage.',
    players: 'YouTube Music, Apple Music, Tidal, Deezer and foobar2000 apps, besides Spotify.',
    browsers: "Music sites in Chrome, Edge, Brave, Firefox, Vivaldi or Opera, only when it's clearly a song. Videos never show.",
  }
  // "Spotify is playing …", "A browser is playing …" (an older core sends no player: Spotify)
  const readingName = (p: MusicPlayer | undefined) => {
    const n = playerName(p ?? 'spotify')
    return p === 'browser' || p === 'other' ? n.charAt(0).toUpperCase() + n.slice(1) : n
  }

  let error = $state('')
  // the name you see them by (#47); the list keeps the order you hid them in
  const hidden = $derived(app.state.appearOfflineTo.map((id) => ({ id, name: displayName(app.state, null, id) })))

  // Anyone you could be seen by: sharing a server, DM or group with you; never you, nor anyone already on the list.
  const candidates = $derived.by(() => {
    const s = app.state
    const ids = new Set([...Object.values(s.members).flatMap((ms) => ms.map((m) => m.user.id)), ...Object.values(s.dmMembers).flat()])
    ids.delete(s.me?.id ?? '')
    for (const id of s.appearOfflineTo) ids.delete(id)
    return [...ids]
  })
  let picking = $state(false)
  async function add(ids: string[]) {
    picking = false
    error = ''
    try {
      // each AppearOfflineChanged that follows puts them on the list
      for (const id of ids) await api.setAppearOffline(id, true)
    } catch (e) {
      error = errorText(e)
    }
  }

  // #845: one you remove shrinks away and the rest close its gap; someone else's change just happens
  const { see, out: removed, gap } = removals()
  $effect.pre(() => see(hidden.map((p) => p.id)))

  async function remove(id: string) {
    markMotion([`gone:${id}`])
    error = ''
    try {
      // the AppearOfflineChanged that follows takes them off the list
      await api.setAppearOffline(id, false)
    } catch (e) {
      error = errorText(e)
    }
  }
</script>

<section class="settings-pane">
  <h2>Privacy</h2>
  <!-- "Listening to" (#275): both off until turned on; reading off means Pulse runs nothing for it -->
  <div class="settings-field">
    <h3 class="settings-section-title">Activity</h3>
    <label class="switch-row">
      <span>Read media activity<InfoTip inline label="About reading media activity" tip={TIP.read} /></span>
      <input type="checkbox" role="switch" class="switch" checked={activityPrefs.read} aria-describedby="{uid}-read-help"
        onchange={(e) => setReadMedia(e.currentTarget.checked)} />
    </label>
    <small class="sr-only" id="{uid}-read-help">{TIP.read}</small>
    <label class="switch-row">
      <span>Show my activity<InfoTip inline label="About showing your activity" tip={TIP.show} /></span>
      <input type="checkbox" role="switch" class="switch" checked={activityPrefs.show} disabled={!activityPrefs.read} aria-describedby="{uid}-show-help"
        onchange={(e) => setShowActivity(e.currentTarget.checked)} />
    </label>
    <small class="sr-only" id="{uid}-show-help">{TIP.show}</small>
    <!-- other players (#322): each group on until turned off, only while reading -->
    <label class="switch-row">
      <span>Share music from other players<InfoTip inline label="About other players" tip={TIP.players} /></span>
      <input type="checkbox" role="switch" class="switch" checked={activityPrefs.players} disabled={!activityPrefs.read} aria-describedby="{uid}-players-help"
        onchange={(e) => setSharePlayers(e.currentTarget.checked)} />
    </label>
    <small class="sr-only" id="{uid}-players-help">{TIP.players}</small>
    <label class="switch-row">
      <span>Share music from a browser<InfoTip inline label="About browser music" tip={TIP.browsers} /></span>
      <input type="checkbox" role="switch" class="switch" checked={activityPrefs.browsers} disabled={!activityPrefs.read} aria-describedby="{uid}-browsers-help"
        onchange={(e) => setShareBrowsers(e.currentTarget.checked)} />
    </label>
    <small class="sr-only" id="{uid}-browsers-help">{TIP.browsers}</small>
    {#if activityPrefs.read}
      <p class="reading" aria-live="polite">{mediaActivity.playing ? `${readingName(mediaActivity.playing.player)} is playing ${songLine(mediaActivity.playing)}` : 'Nothing playing right now.'}</p>
    {/if}
  </div>
  <GameActivitySettings />
  <div class="settings-field">
    <h3 class="settings-section-title">Appear offline to<InfoTip label="About appearing offline" tip="They see you offline, with your last seen frozen at when you hid. They're never told. You can also right-click someone and pick “Appear offline to them”." /></h3>
    <button type="button" class="btn btn-secondary add" onclick={() => (picking = true)}><Icon name="plus" size={14} /> Add person</button>
    {#if hidden.length}
      <ul class="hidden-list settings-list">
        {#each hidden as p (p.id)}
          <li class="settings-list-item" out:removed={{ key: p.id }} animate:gap>
            <PersonZone userId={p.id} serverId={null} row>
            <Avatar id={p.id} name={p.name} size={28} />
            <span class="who">{p.name}</span>
            <button type="button" class="btn btn-secondary" aria-label="Stop appearing offline to {p.name}" onclick={() => remove(p.id)}>Remove</button>
            </PersonZone>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty">Nobody yet.</p>
    {/if}
    {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
  </div>
  <BlockedPeople />
</section>

{#if picking}
  <PeoplePicker title="Appear offline to" hint="They'll see you offline. They're never told." only={candidates} max={Infinity}
    action="Appear offline" onDone={add} onClose={() => (picking = false)} />
{/if}

<style>
  p:where(:not(.error-text)) { margin: 0; color: var(--text-2); font-size: 13px; }
  /* the list is the shared .settings-list (app.css) */
  .add { align-self: flex-start; }
  .reading { color: var(--text-3); }
  .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
</style>

<script lang="ts">
  // Settings › Privacy › Game activity › "Hide what I'm playing from" (#436): the people who never see what you're
  // playing right now (your "Playing" and its Join; your profile and stats still show to them as to anyone), by the
  // name you see them by, in the order you added them, each with Remove.
  // + Add person opens the people picker; their right-click menu does it too. Kept on your account (every device), and
  // enforced by the server: they see you online with no game, and are never told.
  import PersonZone from './PersonZone.svelte'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import InfoTip from './InfoTip.svelte'
  import PeoplePicker from './PeoplePicker.svelte'
  import { app } from '../lib/store.svelte'
  import { errorText } from '../lib/tauri'
  import { displayName } from '../lib/selectors'
  import { setActivityHidden } from '../lib/gameInvites.svelte'
  import { markMotion, removals, rise } from '../lib/motion'

  const hidden = $derived(app.state.activityHidden.map((id) => ({ id, name: displayName(app.state, null, id) })))
  const candidates = $derived.by(() => {
    const s = app.state
    const ids = new Set([...Object.values(s.members).flatMap((ms) => ms.map((m) => m.user.id)), ...Object.values(s.dmMembers).flat()])
    ids.delete(s.me?.id ?? '')
    for (const id of s.activityHidden) ids.delete(id)
    return [...ids]
  })
  let picking = $state(false)
  let error = $state('')
  // #845: one you remove shrinks away and the rest close its gap
  const { see, out: removed, gap } = removals()
  $effect.pre(() => see(hidden.map((p) => p.id)))
  async function run(f: () => Promise<unknown>) {
    error = ''
    try {
      await f()
    } catch (e) {
      error = errorText(e)
    }
  }
  function add(ids: string[]) {
    picking = false
    void run(async () => {
      for (const id of ids) await setActivityHidden(id, true)
    })
  }
</script>

<div class="hidden-games" data-hidden-games>
  <h4 class="games-title">Hide what I'm playing from<InfoTip inline label="About hiding what you're playing" tip="They see you online with no game and no Join, and your achievement and match posts skip servers they're in. They're never told. You can also right-click someone and pick “Hide what I'm playing”." /></h4>
  <button type="button" class="btn btn-secondary add" onclick={() => (picking = true)}><Icon name="plus" size={14} /> Add person</button>
  {#if hidden.length}
    <ul class="settings-list">
      {#each hidden as p (p.id)}
        <li class="settings-list-item" out:removed={{ key: p.id }} animate:gap>
          <PersonZone userId={p.id} serverId={null} row>
          <Avatar id={p.id} name={p.name} size={28} />
          <span class="who">{p.name}</span>
          <button type="button" class="btn btn-secondary" aria-label="Show {p.name} what you're playing" onclick={() => { markMotion([`gone:${p.id}`]); void run(() => setActivityHidden(p.id, false)) }}>Remove</button>
          </PersonZone>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="empty">Nobody yet.</p>
  {/if}
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
</div>

{#if picking}
  <PeoplePicker title="Hide what I'm playing from" hint="They'll see you online with no game. They're never told." only={candidates} max={Infinity}
    action="Hide" onDone={add} onClose={() => (picking = false)} />
{/if}

<style>
  .hidden-games { display: flex; flex-direction: column; gap: 6px; }
  .games-title { margin: 8px 0 0; font-size: 13px; font-weight: 600; }
  .empty { margin: 0; color: var(--text-3); font-size: 13px; }
  .add { align-self: flex-start; }
  .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
</style>

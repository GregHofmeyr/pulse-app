<script lang="ts">
  // Settings → Privacy → Game activity (#380): the master switch, the finer ones under it (each its own row, so Join
  // can join them later), the Steam account and its achievements (#379), and the games added by hand. Clip drop (#382)
  // is its own feature in Settings › Chat (ClipDropSettings). All on by default. Windows only: elsewhere Pulse never looks.
  import Icon from './Icon.svelte'
  import HiddenGameList from './HiddenGameList.svelte'
  import InfoTip from './InfoTip.svelte'
  import { api, errorText } from '../lib/tauri'
  import { addGame, gameActivity, gamePrefs, removeGame, setGameSwitch, type GameSwitch } from '../lib/gamePrefs.svelte'
  import { linkSteam, loadSteam, setDeadlockSwitch, setSteamHours, setSteamJoin, setSteamShare, steam, steamNote, unlinkSteam } from '../lib/steam.svelte'
  import { BOT_WARNING, DEADLOCK_BOT_PAGE } from '../lib/deadlock'
  import { completionLine, hoursText } from '../lib/achievements'
  import { markMotion, removals, rise } from '../lib/motion'
  const uid = $props.id()
  // each switch's detail: its (i), and its description for screen readers
  const TIP = {
    enabled: 'Windows only. Shows "Playing" with your game to everyone who can see you online. Off, Pulse doesn\'t look at all and sends nothing.',
    steam: 'New unlocks and 100 % completions post in the Achievements channel of servers that have one, and your completion rate shows on your profile. Off, your Pulse server stops reading them.',
    hours: "Your hours in Steam games over the last two weeks show on your profile and your servers' leaderboards, and count toward Touch Grass. Off, your Pulse server stops reading them.",
    join: 'When Steam shows your lobby or game server publicly, people who can see you playing get Join on your profile card and right-click menu. Off, your Pulse server stops looking.',
  }

  // Steam (#379): the link and "Share Steam achievements", which the server keeps (it does the reading)
  $effect(() => {
    if (!steam.status) void loadSteam()
  })
  const steamLink = $derived(steam.status?.link ?? null)
  const steamHint = $derived(steamNote(steam.status))
  const steamRate = $derived(steamLink?.share_achievements ? completionLine(steamLink.completion_rate, steamLink.perfect_games) : null)
  // Steam hours (#383): on unless the server says off (an older server never says)
  const shareHours = $derived(!!steamLink && steamLink.share_hours !== false)
  const steamHours = $derived(shareHours && steamLink?.recent_minutes != null ? `${hoursText(steamLink.recent_minutes)} in Steam games over the last two weeks` : null)
  // Join (#381): the same rule
  const shareJoin = $derived(!!steamLink && steamLink.share_join !== false)
  const steamOff = $derived(!gamePrefs.enabled || !steamLink || !steam.status?.achievements_available || steam.busy)

  // Deadlock (#390): three switches on the linked account, on unless the server says off (an older server never says).
  // They need no game detection: the server reads deadlock-api with the Steam account.
  const deadlockSwitches: { key: 'matches' | 'rank' | 'squad'; field: 'deadlock_matches' | 'deadlock_rank' | 'deadlock_squad'; label: string; tip: string }[] = [
    { key: 'matches', field: 'deadlock_matches', label: 'Post-match cards', tip: 'After each match: hero, K/D/A, win or loss, length and rank change in the Deadlock channel of servers that have one, and your last match on your profile.' },
    { key: 'rank', field: 'deadlock_rank', label: 'Show my rank', tip: 'Your rank badge on your profile and in member lists. Also puts you in the weekly rank movers.' },
    { key: 'squad', field: 'deadlock_squad', label: 'Squad stats', tip: 'Your most-played heroes on your profile, and your games and win rate with people in your servers.' },
  ]
  const deadlockOff = $derived(!steamLink || steam.busy)
  const deadlockDown = $derived(!!steamLink && steam.status?.deadlock_available === false)

  /** The finer switches under the master one; a new feature adds its row here and its key in GameSettings. */
  const finer: { key: Exclude<GameSwitch, 'enabled'>; label: string; help: string }[] = [
    { key: 'art', label: 'Show game art', help: "Steam games show their art, which your Pulse server fetches. Off, the game's Steam id isn't sent." },
    { key: 'time', label: 'Show play time', help: "Others see how long you've been playing. Off, it isn't sent." },
  ]

  // "Add a game": the picked exe, waiting for its name
  let picked = $state<string | null>(null)
  let name = $state('')
  let error = $state('')
  // #845: one you remove shrinks away and the rest close its gap
  const { see, out: removed, gap } = removals()
  $effect.pre(() => see(gamePrefs.games.map((g) => g.exe)))
  async function pick() {
    error = ''
    try {
      const got = await api.pickGameExe()
      if (got) {
        name = got.name
        picked = got.exe
      }
    } catch (e) {
      error = errorText(e)
    }
  }
  function save(e: SubmitEvent) {
    e.preventDefault()
    if (!picked || !name.trim()) return
    addGame(name, picked)
    picked = null
  }
  const fileName = (exe: string) => exe.split(/[\\/]/).pop() ?? exe
</script>

<div class="settings-field game-activity">
  <h3 class="settings-section-title">Game activity</h3>
  <label class="switch-row">
    <span>Game activity<InfoTip inline label="About game activity" tip={TIP.enabled} /></span>
    <input type="checkbox" role="switch" class="switch" data-switch="enabled" checked={gamePrefs.enabled} aria-describedby="{uid}-on-help"
      onchange={(e) => setGameSwitch('enabled', e.currentTarget.checked)} />
  </label>
  <small class="sr-only" id="{uid}-on-help">{TIP.enabled}</small>
  {#each finer as f (f.key)}
    <label class="switch-row sub">
      <span>{f.label}<InfoTip inline label="About {f.label}" tip={f.help} /></span>
      <input type="checkbox" role="switch" class="switch" data-switch={f.key} checked={gamePrefs[f.key]} disabled={!gamePrefs.enabled} aria-describedby="{uid}-{f.key}-help"
        onchange={(e) => setGameSwitch(f.key, e.currentTarget.checked)} />
    </label>
    <small class="sr-only" id="{uid}-{f.key}-help">{f.help}</small>
  {/each}
  <HiddenGameList />
  {#if steam.status}
    <div class="steam" data-steam>
      <h4 class="games-title">Steam account</h4>
      {#if steamLink}
        <div class="settings-list-item">
          <span class="who"><span class="nm">{steamLink.persona ?? 'Steam account linked'}</span>{#if steamLink.persona}<small>Linked Steam account</small>{/if}</span>
          <button type="button" class="btn btn-secondary" disabled={steam.busy} onclick={() => void unlinkSteam()}>Unlink</button>
        </div>
      {:else}
        <button type="button" class="btn btn-secondary add" data-tip="Opens Steam's sign-in in your browser. Pulse never sees your Steam password." disabled={!steam.status.linking_available || steam.busy} onclick={() => void linkSteam()}>Link Steam account</button>
      {/if}
      <label class="switch-row sub">
        <span>Share Steam achievements<InfoTip inline label="About sharing Steam achievements" tip={TIP.steam} /></span>
        <input type="checkbox" role="switch" class="switch" data-switch="steam" checked={!!steamLink?.share_achievements} aria-describedby="{uid}-steam-help"
          disabled={steamOff}
          onchange={(e) => void setSteamShare(e.currentTarget.checked)} />
      </label>
      <small class="sr-only" id="{uid}-steam-help">{TIP.steam}</small>
      {#if steamHint}<p class="note sub" role="status">{steamHint}</p>{/if}
      {#if steamRate}<p class="seen sub">{steamRate}</p>{/if}
      <label class="switch-row sub">
        <span>Share Steam hours<InfoTip inline label="About sharing Steam hours" tip={TIP.hours} /></span>
        <input type="checkbox" role="switch" class="switch" data-switch="steam-hours" checked={shareHours} aria-describedby="{uid}-steam-hours-help"
          disabled={steamOff} onchange={(e) => void setSteamHours(e.currentTarget.checked)} />
      </label>
      <small class="sr-only" id="{uid}-steam-hours-help">{TIP.hours}</small>
      {#if steamHours}<p class="seen sub" data-steam-hours>{steamHours}</p>{/if}
      <label class="switch-row sub">
        <span>Let friends join your game<InfoTip inline label="About letting friends join" tip={TIP.join} /></span>
        <input type="checkbox" role="switch" class="switch" data-switch="steam-join" checked={shareJoin} aria-describedby="{uid}-steam-join-help"
          disabled={steamOff} onchange={(e) => void setSteamJoin(e.currentTarget.checked)} />
      </label>
      <small class="sr-only" id="{uid}-steam-join-help">{TIP.join}</small>
      <div class="deadlock" data-deadlock>
        <h4 class="games-title">Deadlock<InfoTip inline label="About Deadlock stats" tip="Read from deadlock-api.com (unofficial) with your linked Steam account, never from your PC." /></h4>
        {#each deadlockSwitches as d (d.key)}
          <label class="switch-row sub">
            <span>{d.label}<InfoTip inline label="About {d.label}" tip={d.tip} /></span>
            <input type="checkbox" role="switch" class="switch" data-switch="deadlock-{d.key}" checked={!!steamLink && steamLink[d.field] !== false}
              aria-describedby="{uid}-deadlock-{d.key}-help" disabled={deadlockOff} onchange={(e) => void setDeadlockSwitch(d.key, e.currentTarget.checked)} />
          </label>
          <small class="sr-only" id="{uid}-deadlock-{d.key}-help">{d.tip}</small>
        {/each}
        {#if deadlockDown}<p class="seen sub" data-deadlock-down>deadlock-api isn't answering: Deadlock cards and stats are paused.</p>{/if}
        <p class="hint sub" data-tip="Without it your matches still show, just later.">For your newest matches, add deadlock-api's bot as a Steam friend: invite on <a href={DEADLOCK_BOT_PAGE} target="_blank" rel="noopener noreferrer">deadlock-api.com</a>.</p>
        <p class="note sub" data-bot-warning>{BOT_WARNING}</p>
      </div>
      {#if steam.error}<p class="error-text" in:rise out:rise role="alert">{steam.error}</p>{/if}
    </div>
  {/if}
  {#if gamePrefs.enabled && gameActivity.detecting}
    <p class="seen" in:rise out:rise aria-live="polite">{gameActivity.playing ? `Pulse sees you playing ${gameActivity.playing}` : 'No game running right now.'}</p>
  {/if}

  <h4 class="games-title">Games added by hand<InfoTip inline label="About games added by hand" tip="Steam games are found on their own. For anything else, pick its .exe: its location stays on this computer." /></h4>
  {#if gamePrefs.games.length}
    <ul class="settings-list">
      {#each gamePrefs.games as g (g.exe)}
        <li class="settings-list-item" out:removed={{ key: g.exe }} animate:gap>
          <span class="who"><span class="nm">{g.name}</span><small data-tip={g.exe}>{fileName(g.exe)}</small></span>
          <button type="button" class="btn btn-secondary" aria-label="Remove {g.name}" onclick={() => { markMotion([`gone:${g.exe}`]); removeGame(g.exe) }}>Remove</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if picked}
    <form class="add-form" in:rise out:rise onsubmit={save}>
      <label class="name-field">Name it <input class="input input-sm" aria-label="Game name" bind:value={name} maxlength="100" required /></label>
      <small data-tip={picked}>{fileName(picked)}</small>
      <div class="actions">
        <button type="submit" class="btn btn-primary" disabled={!name.trim()}>Add</button>
        <button type="button" class="btn btn-secondary" onclick={() => (picked = null)}>Cancel</button>
      </div>
    </form>
  {:else}
    <button type="button" class="btn btn-secondary add" onclick={() => void pick()}><Icon name="plus" size={14} /> Add a game</button>
  {/if}
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
</div>

<style>
  p:where(:not(.error-text)) { margin: 0; color: var(--text-2); font-size: 13px; }
  /* under the master switch, as far in as its sub rows (app.css .switch-row.sub) */
  .sub:not(.switch-row) { margin-left: 20px; }
  .steam, .deadlock { display: flex; flex-direction: column; gap: 6px; }
  .note { color: var(--warn-text); }
  .seen { color: var(--text-3); }
  .games-title { margin: 8px 0 0; font-size: 13px; font-weight: 600; }
  .add { align-self: flex-start; }
  .who { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .nm, .who small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .nm { font-weight: 600; }
  .who small, .add-form small { color: var(--text-3); }
  .add-form { display: flex; flex-direction: column; gap: 6px; }
  .name-field { display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .actions { display: flex; gap: 6px; }
</style>

<script lang="ts">
  import PasswordInput from './PasswordInput.svelte'
  import { onMount } from 'svelte'
  import { api, twoFactor, errorText } from '../lib/tauri'
  import { rise } from '../lib/motion'

  // Unknown (null) when the 2FA state couldn't be read: the code field is offered, optional.
  let twoFactorOn = $state<boolean | null>(null)
  let open = $state(false)
  let busy = $state(false)
  let error = $state('')
  let done = $state(false)
  // Typed passwords live only here, and are dropped on cancel, success and close.
  let current = $state('')
  let next = $state('')
  let confirm = $state('')
  let code = $state('')

  onMount(async () => {
    try {
      twoFactorOn = (await twoFactor.status())?.enabled ?? null
    } catch {
      twoFactorOn = null
    }
  })

  function clear() {
    current = ''
    next = ''
    confirm = ''
    code = ''
    error = ''
  }
  function start() {
    clear()
    done = false
    open = true
  }
  function cancel() {
    clear()
    open = false
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    error = ''
    if (next !== confirm) {
      error = "The new passwords don't match."
      return
    }
    busy = true
    try {
      await api.changePassword(current, next, twoFactorOn === false ? null : code.trim() || null)
      clear()
      open = false
      done = true
    } catch (err) {
      error = errorText(err)
    } finally {
      busy = false
    }
  }
</script>

<h3 class="settings-section-title">Password</h3>
{#if open}
  <form in:rise out:rise onsubmit={submit}>
    <label class="settings-label">Current password <PasswordInput aria-label="Current password" class="input input-sm" bind:value={current} required autocomplete="current-password" /></label>
    <label class="settings-label">New password <PasswordInput aria-label="New password" class="input input-sm" bind:value={next} required minlength={8} autocomplete="new-password" /></label>
    <label class="settings-label">Confirm new password <PasswordInput aria-label="Confirm new password" class="input input-sm" bind:value={confirm} required autocomplete="new-password" /></label>
    {#if twoFactorOn !== false}
      <label class="settings-label">Code
        <input class="input input-sm" bind:value={code} required={twoFactorOn === true} autocomplete="one-time-code" autocapitalize="off" spellcheck="false"
          placeholder={twoFactorOn ? '6-digit code or recovery code' : 'only if two-factor is on'} />
      </label>
    {/if}
    <p class="q">Your other devices will be signed out.</p>
    <div class="actions">
      <button class="btn btn-primary" disabled={busy}>Change</button>
      <button type="button" class="btn btn-secondary" disabled={busy} onclick={cancel}>Cancel</button>
    </div>
  </form>
  {#if error}<p class="error-text" in:rise out:rise role="alert">{error}</p>{/if}
{:else}
  <button class="btn btn-secondary" onclick={start}>Change password</button>
  {#if done}<p class="ok" in:rise role="status">Password changed. Other devices were signed out.</p>{/if}
{/if}

<style>
  form { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
  label { display: flex; flex-direction: column; gap: 6px; }
  /* :global: the password fields' inputs live inside PasswordInput */
  input, label :global(input) { width: 240px; }
  .q { margin: 0; font-size: 13px; color: var(--text-2); }
  .actions { display: flex; gap: 8px; }
  .ok { margin: 10px 0 0; font-size: 13px; color: var(--text-2); }
  .error-text { margin: 10px 0 0; }
</style>

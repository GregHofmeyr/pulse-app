// @vitest-environment jsdom
// Settings › Chat: Plan reminders (#399) is kept by the server (every device), shows at once, and goes back with the
// reason when the server refuses.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args) }))

import ChatSettings from './ChatSettings.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { flushMicrotasks } from '../lib/testSettle'

let cmp: ReturnType<typeof mount> | undefined
const sw = () => document.querySelector<HTMLButtonElement>('button.switch[aria-label="Plan reminders"]')!

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue(undefined)
  app.state = emptyState()
  cmp = mount(ChatSettings, { target: document.body })
  flushSync()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

describe('Plan reminders', () => {
  it('on by default; Off saves it on the server for every device', async () => {
    expect(sw().getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[aria-label="About Plan reminders"]')!.getAttribute('data-tip')).toContain('Every device.')
    sw().click()
    flushSync()
    expect(app.state.planReminders).toBe(false)
    await flushMicrotasks(6)
    expect(invoke).toHaveBeenCalledWith('set_plan_reminders', { on: false })
    expect(sw().getAttribute('aria-pressed')).toBe('false')
  })

  it('a refusal puts it back and says why', async () => {
    invoke.mockRejectedValueOnce('try again in a moment')
    sw().click()
    await flushMicrotasks(6)
    flushSync()
    expect(app.state.planReminders).toBe(true)
    expect(sw().getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[role=alert]')!.textContent).toBe('try again in a moment')
  })
})

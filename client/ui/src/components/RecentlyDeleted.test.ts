// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: never) => (cmd === 'ui_log' ? Promise.resolve() : invoke(cmd, args)),
}))

import RecentlyDeleted from './RecentlyDeleted.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import type { DeletedChannel } from '../lib/protocol/DeletedChannel'
import type { ChannelKind } from '../lib/protocol/ChannelKind'
import { nextTask } from '../lib/testSettle'

const server = { id: 'S1', name: 'Home', icon_hash: null }
const DAY = 86_400_000
const user = (id: string, username: string) => ({ user: { id, username, display_name: username, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, nickname: null })
const gone = (id: string, name: string, kind: ChannelKind, o: Partial<DeletedChannel> = {}): DeletedChannel => ({
  channel: { id, server_id: 'S1', kind, name, position: 3 },
  deleted_by: 'U2',
  deleted_at: new Date(Date.now() - 2 * DAY).toISOString(),
  purge_at: new Date(Date.now() + 5 * DAY - 60_000).toISOString(),
  can_restore: true,
  can_purge: false,
  held: null,
  ...o,
})

let cmp: ReturnType<typeof mount> | undefined
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const text = (t: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === t)
async function show(list: DeletedChannel[]) {
  invoke.mockImplementation(async (cmd: string) => (cmd === 'list_deleted_channels' ? list : undefined))
  app.state = { ...emptyState(), members: { S1: [user('U1', 'alex'), user('U2', 'sam')] } }
  cmp = mount(RecentlyDeleted, { target: document.body, props: { server } })
  flushSync()
  await nextTask()
  flushSync()
}

beforeEach(() => invoke.mockReset())
afterEach(() => { if (cmp) unmount(cmp); cmp = undefined; document.body.innerHTML = '' })

describe('RecentlyDeleted', () => {
  it('lists each channel with its kind, who deleted it, when and the days left', async () => {
    await show([gone('T1', 'old-stuff', 'text'), gone('V1', 'Lounge 2', 'voice', { deleted_by: 'U1' })])
    expect(invoke).toHaveBeenCalledWith('list_deleted_channels', { serverId: 'S1' })
    const rows = [...document.querySelectorAll('li')].map((li) => li.textContent ?? '')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain('#old-stuff')
    expect(rows[0]).toContain('Text')
    expect(rows[0]).toContain('Deleted by sam')
    expect(rows[0]).toContain('5 days left')
    expect(rows[1]).toContain('Lounge 2')
    expect(rows[1]).toContain('Voice')
    expect(rows[1]).toContain('Deleted by alex')
  })

  it("right-click the 'Deleted by' name opens that person's menu (#335)", async () => {
    await show([gone('T1', 'old-stuff', 'text')])
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    document.querySelector('li .by')!.dispatchEvent(e)
    flushSync()
    expect(e.defaultPrevented).toBe(true)
    expect(document.querySelector('[role=menu]')?.getAttribute('aria-label')).toBe('Actions for sam')
  })

  it('names a builds channel and leaves out a kind it does not know', async () => {
    await show([gone('B1', 'raven-builds', 'builds'), gone('X1', 'later', 'unknown')])
    const rows = [...document.querySelectorAll('li')].map((li) => li.textContent ?? '')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('Builds')
  })

  it('says when there is nothing in it', async () => {
    await show([])
    expect(document.body.textContent).toContain('No deleted channels')
  })

  it('offers Restore and Delete now only to whoever may', async () => {
    await show([gone('T1', 'mine', 'text'), gone('T2', 'theirs', 'text', { can_restore: false }), gone('T3', 'owned', 'text', { can_purge: true })])
    expect(button('Restore #mine')).not.toBeNull()
    expect(button('Delete #mine now')).toBeNull()
    expect(button('Restore #theirs')).toBeNull()
    expect(button('Delete #owned now')).not.toBeNull()
  })

  it('restores and drops the row', async () => {
    await show([gone('T1', 'old-stuff', 'text')])
    button('Restore #old-stuff')!.click()
    await nextTask()
    flushSync()
    expect(invoke).toHaveBeenCalledWith('restore_channel', { channelId: 'T1' })
    expect(document.querySelectorAll('li')).toHaveLength(0)
  })

  it('a restore into a full server keeps the row and says why (#364)', async () => {
    await show([gone('T1', 'old-stuff', 'text')])
    const full = 'This server is at its channel limit. Free up some space first.'
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'restore_channel') throw full
      return cmd === 'list_deleted_channels' ? [gone('T1', 'old-stuff', 'text')] : undefined
    })
    button('Restore #old-stuff')!.click()
    await nextTask()
    flushSync()
    expect(document.querySelector('[role=alert]')?.textContent).toBe(full)
    expect(document.querySelectorAll('li')).toHaveLength(1)
  })

  it('a restore refused because someone else purged it reloads the list and drops the row, saying so (#115)', async () => {
    await show([gone('T1', 'old-stuff', 'text'), gone('T2', 'other', 'text')])
    // purged elsewhere meanwhile: the server says it isn't there, and the list no longer has it
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'restore_channel') throw 'not found'
      return cmd === 'list_deleted_channels' ? [gone('T2', 'other', 'text')] : undefined
    })
    button('Restore #old-stuff')!.click()
    await nextTask()
    flushSync()
    expect(invoke).toHaveBeenCalledTimes(3) // the first load, the restore, and the reload
    expect([...document.querySelectorAll('li')].map((li) => li.textContent)).toEqual([expect.stringContaining('#other')])
    expect(document.querySelector('[role=alert]')).toBeNull()
    expect(document.querySelector('[role=status]')?.textContent).toBe('#old-stuff was already deleted for good.')
  })

  it('one restored by someone else meanwhile says that instead', async () => {
    await show([gone('T1', 'old-stuff', 'text')])
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'restore_channel') {
        // their restore's event came first: the channel is live again
        app.state = { ...app.state, channels: { T1: { id: 'T1', server_id: 'S1', kind: 'text', name: 'old-stuff', position: 3 } } }
        throw 'not found'
      }
      return cmd === 'list_deleted_channels' ? [] : undefined
    })
    button('Restore #old-stuff')!.click()
    await nextTask()
    flushSync()
    expect(document.querySelectorAll('li')).toHaveLength(0)
    expect(document.querySelector('[role=status]')?.textContent).toBe('#old-stuff is already back.')
  })

  it('deletes for good only once confirmed', async () => {
    await show([gone('T1', 'old-stuff', 'text', { can_purge: true })])
    button('Delete #old-stuff now')!.click()
    flushSync()
    expect(invoke).not.toHaveBeenCalledWith('purge_channel', expect.anything())
    expect(document.body.textContent).toContain("Delete #old-stuff for good? Everything in it goes, and it can't be undone.")
    text('Cancel')!.click()
    flushSync()
    expect(invoke).not.toHaveBeenCalledWith('purge_channel', expect.anything())
    button('Delete #old-stuff now')!.click()
    flushSync()
    text('Delete for good')!.click()
    await nextTask()
    flushSync()
    expect(invoke).toHaveBeenCalledWith('purge_channel', { channelId: 'T1' })
    expect(document.querySelectorAll('li')).toHaveLength(0)
  })

  it('a refusal stays and says why', async () => {
    await show([gone('T1', 'quotes', 'quotes', { can_purge: true })])
    invoke.mockRejectedValueOnce("It holds a Quote of the Year winner, so it can't be deleted for good.")
    button('Delete #quotes now')!.click()
    flushSync()
    text('Delete for good')!.click()
    await nextTask()
    flushSync()
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Quote of the Year')
    expect(document.querySelectorAll('li')).toHaveLength(1)
  })

  it('a held channel says why instead of its days left', async () => {
    await show([gone('Q1', 'quotes', 'quotes', { held: 'It holds a Quote of the Year winner, so it can\'t be deleted for good.' })])
    const row = document.querySelector('li')!.textContent!
    expect(row).toContain('It holds a Quote of the Year winner')
    expect(row).not.toContain('days left')
  })
})

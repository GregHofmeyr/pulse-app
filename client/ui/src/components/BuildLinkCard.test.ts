// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args), convertFileSrc: (s: string) => s }))

import BuildLinkCard from './BuildLinkCard.svelte'
import BuildLinkDenied from './BuildLinkDenied.svelte'
import { handleReady, resetState, ui } from '../lib/store.svelte'
import { buildLinks, linkedBuilds, openBuildLink } from '../lib/buildLinks.svelte'
import { testReady } from '../lib/testReady'
import { nextTask } from '../lib/testSettle'

const build = (id: string, m: Partial<Message> = {}): Message => ({
  id, channel_id: 'B1', author_id: 'U1', kind: 'normal', content: '', reply_to_id: null,
  created_at: '2026-10-01T10:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null,
  quote: null, qoty_card: null, embeds: [], clip: null,
  build: {
    title: `Build ${id}`, title_auto: false, game_id: 'G1', game_guessed: false, link: null, notes: '', quick_drop: false,
    updated_at: '2026-10-02T10:00:00.000Z', archived_at: null, archived_by: null, reply_count: 0, last_reply_id: null, replies_seen: null,
  },
  ...m,
})

let cmp: ReturnType<typeof mount> | undefined
async function flush() {
  flushSync()
  await nextTask()
  flushSync()
}

beforeEach(() => {
  invoke.mockReset()
  for (const k of Object.keys(linkedBuilds)) delete linkedBuilds[k]
  buildLinks.denied = false
  buildLinks.pending = null
  ui.goTo = null
  ui.openBuild = null
  resetState()
  handleReady(testReady([{ id: 'B1', server_id: 'S1', kind: 'builds', name: 'raven-builds', position: 0 }], {
    servers: [{ id: 'S1', name: 'Main', icon_hash: null, owner_id: 'U1' }],
    games: [{ id: 'G1', server_id: 'S1', name: 'The First Descendant', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' }],
  }))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

describe('BuildLinkCard (#621)', () => {
  it('a build in one of your servers shows its game and title, and opens its page', async () => {
    invoke.mockImplementation(async (cmd) => (cmd === 'get_build' ? build('M1') : undefined))
    cmp = mount(BuildLinkCard, { target: document.body, props: { build: { channelId: 'B1', messageId: 'M1' } } })
    await flush()
    expect(invoke.mock.calls.filter(([c]) => c === 'get_build')).toEqual([['get_build', { messageId: 'M1' }]])
    const card = document.querySelector<HTMLButtonElement>('button.card')!
    expect(card.textContent).toContain('The First Descendant')
    expect(card.textContent).toContain('Build M1')
    card.click()
    expect(ui.goTo).toBe('B1')
    expect(ui.openBuild).toEqual({ channelId: 'B1', messageId: 'M1' })
  })

  it("a build in a server you're not in says it can't be shown, without asking the server", async () => {
    cmp = mount(BuildLinkCard, { target: document.body, props: { build: { channelId: 'X9', messageId: 'M1' } } })
    await flush()
    expect(invoke.mock.calls.some(([c]) => c === 'get_build')).toBe(false)
    expect(document.querySelector('.card.gone')!.textContent).toContain("Can't show this build")
  })

  it('a deleted build, or one the server refuses, says so too', async () => {
    invoke.mockImplementation(async (cmd) => { if (cmd === 'get_build') throw new Error('not found') })
    cmp = mount(BuildLinkCard, { target: document.body, props: { build: { channelId: 'B1', messageId: 'M2' } } })
    await flush()
    expect(document.querySelector('.card.gone')).not.toBeNull()
  })
})

describe('opening a build link (#621)', () => {
  it("one from a server you're not in opens the can't-open dialog", async () => {
    cmp = mount(BuildLinkDenied, { target: document.body })
    expect(openBuildLink({ channelId: 'X9', messageId: 'M1' })).toBe(false)
    await flush()
    expect(document.body.textContent).toContain("Can't open this build")
    expect(ui.openBuild).toBeNull()
  })

  it('a link that started the app opens once you are signed in', async () => {
    cmp = mount(BuildLinkDenied, { target: document.body })
    buildLinks.pending = { channelId: 'B1', messageId: 'M1' }
    await flush()
    expect(ui.openBuild).toEqual({ channelId: 'B1', messageId: 'M1' })
    expect(buildLinks.pending).toBeNull()
  })
})

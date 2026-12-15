// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attachment } from '../lib/protocol/Attachment'
import type { Build } from '../lib/protocol/Build'
import type { Message } from '../lib/protocol/Message'
import { FakeIntersectionObserver, fakeMatchMedia } from '../lib/testMotion'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args), convertFileSrc: (s: string) => s }))
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import BuildForm from './BuildForm.svelte'
import BuildPage from './BuildPage.svelte'
import { app, handleReady, resetState } from '../lib/store.svelte'
import { setBuildFacets } from '../lib/builds'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { testMe, testReady } from '../lib/testReady'
import { nextTask } from '../lib/testSettle'

const ready = () =>
  testReady([{ id: 'B1', server_id: 'S1', kind: 'builds', name: 'raven-builds', position: 0 }], {
    members: [{ server_id: 'S1', members: [{ user: testMe, nickname: null }] }],
    games: [{ id: 'G1', server_id: 'S1', name: 'The First Descendant', created_by: 'U1', created_at: '2026-10-01T00:00:00Z' }],
  })

const shotAtt = (n: number): Attachment => ({
  id: `A${n}`, name: `shot${n}.webp`, content_type: 'image/webp', kind: 'image', size: 100, width: 1600, height: 900, duration_ms: null, expires_at: null, expired: false,
})
const build = (b: Partial<Build> = {}, m: Partial<Message> = {}): Message => ({
  id: 'M001', channel_id: 'B1', author_id: 'U1', kind: 'normal', content: '', reply_to_id: null,
  created_at: '2026-10-01T10:00:00.000Z', edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null,
  quote: null, qoty_card: null, embeds: [], clip: null,
  build: {
    title: 'Raven bunny', title_auto: false, game_id: 'G1', game_guessed: false,
    link: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: null, thumb: null, provider: 'youtube', provider_id: 'dQw4w9WgXcQ' },
    notes: 'Max crit', quick_drop: false, updated_at: null, archived_at: null, archived_by: null, reply_count: 0, last_reply_id: null, replies_seen: null, ...b,
  },
  ...m,
})

let n = 0
const staged = (name: string) => ({ id: `st${++n}`, name, size: 500, content_type: 'image/webp', kind: 'image', width: 40, height: 20, preview: null })
let cmp: ReturnType<typeof mount> | undefined
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd)
async function flush() {
  for (let i = 0; i < 3; i++) {
    flushSync()
    await nextTask()
  }
  flushSync()
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  try { localStorage.clear() } catch { /* none */ }
  n = 0
  invoke.mockReset()
  invoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === 'stage_attachment_bytes') return staged('pasted.webp')
    if (cmd === 'attachment_urls') return []
    if (cmd === 'list_replies') return []
    if (cmd === 'add_game') return { id: 'G2', server_id: 'S1', name: (args as { name: string }).name, created_by: 'U1', created_at: '2026-10-01T00:00:00Z' }
    if (cmd === 'create_build' || cmd === 'update_build') return build()
    return undefined
  })
  resetState()
  handleReady(ready())
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const onClose = vi.fn()
async function form(props: Record<string, unknown> = {}) {
  cmp = mount(BuildForm, { target: document.body, props: { channelId: 'B1', serverId: 'S1', onClose, ...props } })
  await flush()
}
const q = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(`.build-form ${s}`)!
function typeIn(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  el.value = text
  el.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
function paste(target: Element, data: { files?: File[]; text?: string }) {
  const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(e, 'clipboardData', { value: { files: data.files ?? [], getData: (t: string) => (t === 'text/plain' ? (data.text ?? '') : '') } })
  target.dispatchEvent(e)
  return e
}
const png = (name = 'image.png') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })
const shotNames = () => [...document.querySelectorAll('.build-form .shots li .name')].map((e) => e.textContent?.trim())
const save = () => q<HTMLButtonElement>('button.save')

describe('BuildForm', () => {
  it('pasting an image while typing notes adds a screenshot and keeps the notes', async () => {
    await form()
    const notes = q<HTMLTextAreaElement>('textarea[aria-label="Notes"]')
    notes.focus()
    typeIn(notes, 'Max crit, bunny spam')
    const e = paste(notes, { files: [png()] })
    expect(e.defaultPrevented).toBe(true)
    await flush()
    expect(shotNames()).toEqual(['pasted.webp'])
    expect(notes.value).toBe('Max crit, bunny spam')
  })

  it('pasting text in notes stays text', async () => {
    await form()
    const notes = q<HTMLTextAreaElement>('textarea[aria-label="Notes"]')
    const e = paste(notes, { text: 'Use the Raven module' })
    expect(e.defaultPrevented).toBe(false)
    await flush()
    expect(calls('stage_attachment_bytes')).toHaveLength(0)
    expect(shotNames()).toEqual([])
  })

  it('screenshots reorder and remove', async () => {
    await form({ build: build({}, { attachments: [1, 2, 3].map(shotAtt) }) })
    expect(shotNames()).toEqual(['shot1.webp', 'shot2.webp', 'shot3.webp'])
    document.querySelectorAll<HTMLButtonElement>('.build-form .shots li')[2].querySelector<HTMLButtonElement>('button[aria-label^="Move earlier"]')!.click()
    flushSync()
    expect(shotNames()).toEqual(['shot1.webp', 'shot3.webp', 'shot2.webp'])
    document.querySelectorAll<HTMLButtonElement>('.build-form .shots li')[0].querySelector<HTMLButtonElement>('button[aria-label^="Remove"]')!.click()
    flushSync()
    expect(shotNames()).toEqual(['shot3.webp', 'shot2.webp'])
    // a new one goes in its place in the order
    paste(q('textarea[aria-label="Notes"]'), { files: [png()] })
    await flush()
    save().click()
    await flush()
    expect((calls('update_build')[0][1] as { order: string[] }).order).toEqual(['id:A3', 'id:A2', 'staged:st1'])
  })

  // #644
  it("a screenshot's image button makes it the thumbnail, by its place when saved", async () => {
    await form({ build: build({}, { attachments: [1, 2].map(shotAtt) }) })
    const lis = () => [...document.querySelectorAll<HTMLElement>('.build-form .shots li:not(.add)')]
    const pick = (i: number) => lis()[i].querySelector<HTMLButtonElement>('button.thumb-pick')!
    expect(q('.shots-note')!.textContent).toContain("the video's")
    pick(1).click()
    flushSync()
    expect(pick(1).getAttribute('aria-pressed')).toBe('true')
    expect(lis()[1].querySelector('.cover-tag')).not.toBeNull()
    // it follows the screenshot as the order changes
    lis()[1].querySelector<HTMLButtonElement>('button[aria-label^="Move earlier"]')!.click()
    flushSync()
    save().click()
    await flush()
    const args = calls('update_build')[0][1] as { body: { cover: unknown }; order: string[] }
    expect(args.order).toEqual(['id:A2', 'id:A1'])
    expect(args.body.cover).toEqual({ shot: 0 })
  })

  it('pressed again, or its screenshot removed, the thumbnail is the default', async () => {
    await form({ build: build({ cover: 'A2' }, { attachments: [1, 2].map(shotAtt) }) })
    const lis = () => [...document.querySelectorAll<HTMLElement>('.build-form .shots li:not(.add)')]
    expect(lis()[1].querySelector('button.thumb-pick')!.getAttribute('aria-pressed')).toBe('true')
    lis()[1].querySelector<HTMLButtonElement>('button[aria-label^="Remove"]')!.click()
    flushSync()
    expect(document.querySelector('.build-form .cover-tag')).toBeNull()
    save().click()
    await flush()
    expect((calls('update_build')[0][1] as { body: { cover: unknown } }).body.cover).toBe('default')
  })

  it("a new build's picked thumbnail goes by its place among the uploads", async () => {
    await form()
    typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Fresh')
    paste(q('textarea[aria-label="Notes"]'), { files: [png()] })
    await flush()
    paste(q('textarea[aria-label="Notes"]'), { files: [png()] })
    await flush()
    expect(q('.shots-note')!.textContent).toContain('the first screenshot')
    document.querySelectorAll<HTMLElement>('.build-form .shots li:not(.add)')[1].querySelector<HTMLButtonElement>('button.thumb-pick')!.click()
    flushSync()
    save().click()
    await flush()
    expect((calls('create_build')[0][1] as { body: { cover?: number } }).body.cover).toBe(1)
  })

  it('an 11th screenshot is refused with a note', async () => {
    await form({ build: build({}, { attachments: Array.from({ length: 10 }, (_, i) => shotAtt(i)) }) })
    expect(shotNames()).toHaveLength(10)
    paste(q('textarea[aria-label="Notes"]'), { files: [png()] })
    await flush()
    expect(shotNames()).toHaveLength(10)
    expect(calls('stage_attachment_bytes')).toHaveLength(0)
    expect(q('.shots-note').textContent).toBe('Up to 10 screenshots.')
  })

  it('a new game name is added to the registry', async () => {
    await form()
    const game = q<HTMLInputElement>('input[aria-label="Game"]')
    game.focus()
    typeIn(game, 'Warframe')
    const add = [...document.querySelectorAll<HTMLElement>('.build-form [role=option]')].find((o) => o.textContent?.includes('Warframe'))!
    expect(add.textContent?.trim()).toBe("+ Use 'Warframe' as a new game")
    add.click()
    await flush()
    expect(calls('add_game')[0][1]).toEqual({ serverId: 'S1', name: 'Warframe' })
    typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Excalibur')
    save().click()
    await flush()
    expect((calls('create_build')[0][1] as { body: { game_id: string } }).body.game_id).toBe('G2')
  })

  it('Save is disabled without a title', async () => {
    await form({ prefill: { title: '', link: 'https://planner.example/raven', files: [] } })
    expect(q<HTMLInputElement>('input[aria-label="Build link"]').value).toBe('https://planner.example/raven')
    expect(save().disabled).toBe(true)
    const title = q<HTMLInputElement>('input[aria-label="Title"]')
    typeIn(title, 'Raven planner')
    expect(save().disabled).toBe(false)
    expect(q('.counter').textContent).toBe('13/120')
    save().click()
    await flush()
    const args = calls('create_build')[0][1] as { channelId: string; body: Record<string, unknown>; staged: string[] }
    expect(args.channelId).toBe('B1')
    expect(args.body).toMatchObject({ title: 'Raven planner', game_id: null, link_url: 'https://planner.example/raven', notes: null, attachments: [] })
    expect(args.staged).toEqual([])
    expect(onClose).toHaveBeenCalled()
  })

  it('Edit opens prefilled and saves an update', async () => {
    cmp = mount(BuildPage, { target: document.body, props: { message: build({}, { attachments: [shotAtt(1)] }), serverId: 'S1', onBack: () => {} } })
    await flush()
    document.querySelector<HTMLButtonElement>('.build-actions button[aria-haspopup=menu]')!.click()
    flushSync()
    ;[...document.querySelectorAll<HTMLElement>('.build-actions [role=menuitem]')].find((e) => e.textContent?.trim() === 'Edit')!.click()
    await flush()
    expect(q<HTMLInputElement>('input[aria-label="Title"]').value).toBe('Raven bunny')
    expect(q<HTMLInputElement>('input[aria-label="Game"]').value).toBe('The First Descendant')
    expect(q<HTMLInputElement>('input[aria-label="Build link"]').value).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    expect(q<HTMLTextAreaElement>('textarea[aria-label="Notes"]').value).toBe('Max crit')
    expect(shotNames()).toEqual(['shot1.webp'])
    typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Raven bunny v2')
    save().click()
    await flush()
    expect(calls('update_build')[0][1]).toEqual({
      messageId: 'M001', channelId: 'B1',
      body: { title: 'Raven bunny v2', game_id: 'G1', game: { set: 'G1' }, link_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', notes: 'Max crit', attachments: [], mark_sorted: false, cover: 'default' },
      order: ['id:A1'],
    })
    expect(document.querySelector('.build-form')).toBeNull()
  })

  it('editing a build with a guessed game sends it unchanged until it is kept', async () => {
    const guessed = build({ quick_drop: true, game_id: 'G1', game_guessed: true, notes: null })
    type Body = { game_id: string | null; game?: unknown; mark_sorted: boolean }
    const body = () => (calls('update_build')[0][1] as { body: Body }).body
    await form({ build: guessed })
    // the automatic pick shows in the box, marked as auto picked, with Keep
    expect(q<HTMLInputElement>('input[aria-label="Game"]').value).toBe('The First Descendant')
    expect(q('.guess .hint').textContent).toBe('Game auto picked from the link')
    expect(q('.guess button.keep')).not.toBeNull()
    // still a quick drop with only a guess: Mark as sorted is offered
    expect(document.querySelector('.build-form input[name=sorted]')).not.toBeNull()
    save().click()
    await flush()
    // an untouched guess is sent as "unchanged": the server keeps it a guess (and the quick drop)
    expect(body()).toMatchObject({ game_id: 'G1', game: 'unchanged', mark_sorted: false })
    unmount(cmp!)
    invoke.mockClear()

    // Keep confirms it
    await form({ build: guessed })
    q<HTMLButtonElement>('.guess button.keep').click()
    flushSync()
    expect(document.querySelector('.build-form .guess')).toBeNull()
    expect(document.querySelector('.build-form input[name=sorted]')).toBeNull()
    expect(q<HTMLInputElement>('input[aria-label="Game"]').value).toBe('The First Descendant')
    save().click()
    await flush()
    expect(body()).toMatchObject({ game_id: 'G1', game: { set: 'G1' } })
    unmount(cmp!)
    invoke.mockClear()

    // clearing the box clears it
    await form({ build: guessed })
    typeIn(q<HTMLInputElement>('input[aria-label="Game"]'), '')
    expect(document.querySelector('.build-form .guess')).toBeNull()
    save().click()
    await flush()
    expect(body()).toMatchObject({ game_id: null, game: 'clear' })
  })

  it('cancelling after a failed save gives up its uploads', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'stage_attachment_bytes') return staged('pasted.webp')
      if (cmd === 'create_build' || cmd === 'update_build') throw 'can\'t reach the server'
      return undefined
    })
    await form()
    typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Raven')
    paste(q('textarea[aria-label="Notes"]'), { files: [png()] })
    await flush()
    save().click()
    await flush()
    expect(q('.error-text').textContent).toContain('reach the server')
    const nonce = (calls('create_build')[0][1] as { body: { nonce: string } }).body.nonce
    ;[...document.querySelectorAll<HTMLButtonElement>('.build-form .foot button')].find((b) => b.textContent === 'Cancel')!.click()
    await flush()
    expect(calls('cancel_build_save').map((c) => c[1])).toEqual([{ nonce }])
    expect(calls('unstage_attachment').map((c) => c[1])).toEqual([{ id: 'st1' }])
    unmount(cmp!)
    invoke.mockClear()
    // an edit's save goes by the build's id
    await form({ build: build() })
    save().click()
    await flush()
    ;[...document.querySelectorAll<HTMLButtonElement>('.build-form .foot button')].find((b) => b.textContent === 'Cancel')!.click()
    await flush()
    expect(calls('cancel_build_save').map((c) => c[1])).toEqual([{ nonce: 'build-edit:M001' }])
  })

  it('Mark as sorted clears the quick drop badge', async () => {
    const drop = build({ quick_drop: true, game_id: null, notes: null })
    await form({ build: drop })
    const sorted = q<HTMLInputElement>('input[type=checkbox][name=sorted]')
    expect(sorted.closest('label')?.textContent).toContain('Mark as sorted')
    sorted.click()
    flushSync()
    save().click()
    await flush()
    expect((calls('update_build')[0][1] as { body: { mark_sorted: boolean } }).body.mark_sorted).toBe(true)
    // a build that isn't a quick drop has no such box
    unmount(cmp!)
    await form({ build: build() })
    expect(document.querySelector('.build-form input[name=sorted]')).toBeNull()
  })

  describe('tags (#624)', () => {
    const withTags = (tags = [{ key: 'boss', name: 'Boss', count: 5 }, { key: 'farming', name: 'farming', count: 2 }, { key: 'pvp', name: 'PvP', count: 1 }]) => {
      app.state = setBuildFacets(app.state, 'B1', false, { total: 3, games: [], tags })
    }
    const tagBox = () => q<HTMLInputElement>('input[aria-label="Tags"]')
    const tokens = () => [...document.querySelectorAll('.build-form .token .text')].map((t) => t.textContent)
    const suggested = () => [...document.querySelectorAll('.build-form .tag-input [role=option] .name')].map((t) => t.textContent)
    const key = (k: string, init: KeyboardEventInit = {}) => {
      tagBox().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
      flushSync()
    }

    it('hidden while the server is older than tags (no tag counts held)', async () => {
      await form()
      expect(document.querySelector('.build-form input[aria-label="Tags"]')).toBeNull()
      typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Raven')
      save().click()
      await flush()
      expect((calls('create_build')[0][1] as { body: Record<string, unknown> }).body).not.toHaveProperty('tags')
    })

    it('Enter or a comma makes a token, Backspace removes the last, the channel spelling wins', async () => {
      withTags()
      await form()
      tagBox().focus()
      typeIn(tagBox(), 'boss')
      key('Enter')
      expect(tokens()).toEqual(['#Boss'])
      typeIn(tagBox(), 'end   game,')
      expect(tokens()).toEqual(['#Boss', '#end game'])
      expect(tagBox().value).toBe('')
      typeIn(tagBox(), 'BOSS')
      key('Enter')
      expect(tokens()).toEqual(['#Boss', '#end game']) // a repeat is dropped
      key('Backspace')
      expect(tokens()).toEqual(['#Boss'])
      typeIn(tagBox(), '#nope')
      key('Enter')
      expect(tokens()).toEqual(['#Boss'])
      expect(q('.tag-input .note').textContent).toMatch(/only/)
      // a tag typed but not entered goes on Save
      typeIn(tagBox(), 'pvp')
      typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Raven')
      save().click()
      await flush()
      expect((calls('create_build')[0][1] as { body: { tags: string[] } }).body.tags).toEqual(['Boss', 'PvP'])
    })

    it("suggests the channel's tags, most used first, filtered as typed, none already used", async () => {
      withTags()
      await form()
      tagBox().focus()
      flushSync()
      expect(suggested()).toEqual(['#Boss', '#farming', '#PvP'])
      typeIn(tagBox(), 'p')
      expect(suggested()).toEqual(['#PvP'])
      document.querySelector<HTMLElement>('.build-form .tag-input [role=option]')!.click()
      flushSync()
      expect(tokens()).toEqual(['#PvP'])
      tagBox().focus()
      typeIn(tagBox(), '')
      expect(suggested()).toEqual(['#Boss', '#farming'])
    })

    it('stops at 8 with a note', async () => {
      withTags([])
      await form()
      for (let i = 0; i < 8; i++) {
        typeIn(tagBox(), `t${i}`)
        key('Enter')
      }
      expect(tokens()).toHaveLength(8)
      expect(tagBox().disabled).toBe(true)
      expect(q('.tag-input .note').textContent).toBe('8 tags: the most a build has.')
    })

    it("an edit sends its tags (removing them all clears them); the form never spills", async () => {
      withTags()
      await form({ build: build({ tags: ['Boss', 'farming'] }) })
      expect(tokens()).toEqual(['#Boss', '#farming'])
      document.querySelector<HTMLButtonElement>('.build-form .token .x')!.click()
      flushSync()
      save().click()
      await flush()
      expect((calls('update_build')[0][1] as { body: { tags: string[] } }).body.tags).toEqual(['farming'])
      const css = readFileSync(resolve(__dirname, 'BuildTagInput.svelte'), 'utf8').split('<style>')[1]
      expect(css).toMatch(/\.box \{[^}]*flex-wrap: wrap[^}]*min-width: 0/)
      expect(css).toMatch(/\.text \{[^}]*text-overflow: ellipsis/)
    })

    it('an edit of a build with tags shows them even if the server sent no counts yet', async () => {
      await form({ build: build({ tags: ['Boss'] }) })
      expect(tokens()).toEqual(['#Boss'])
    })
  })

  describe("a game's notes template (#626)", () => {
    const TEMPLATE = '**Descendant:**\n**Weapon:**'
    const withTemplate = (gameId = 'G1', body: string | undefined = TEMPLATE) => {
      app.state = { ...app.state, games: { ...app.state.games, S1: (app.state.games.S1 ?? []).map((g) => (g.id === gameId ? { ...g, build_template: body } : g)) } }
    }
    const notes = () => q<HTMLTextAreaElement>('textarea[aria-label="Notes"]')
    function pick(name: string) {
      const game = q<HTMLInputElement>('input[aria-label="Game"]')
      game.focus()
      typeIn(game, name)
    }

    it('picking a game with empty notes fills its template; untouched, it swaps for the next game and is saved as no notes', async () => {
      withTemplate()
      app.state = { ...app.state, games: { ...app.state.games, S1: [...app.state.games.S1, { id: 'G3', server_id: 'S1', name: 'Warframe', created_by: null, created_at: '2026-10-01T00:00:00Z', build_template: '**Frame:**' }] } }
      await form()
      pick('The First Descendant')
      expect(notes().value).toBe(TEMPLATE)
      expect(q('.template-line .from').textContent).toBe('Template from The First Descendant')
      pick('Warframe')
      expect(notes().value).toBe('**Frame:**')
      typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Excalibur')
      save().click()
      await flush()
      expect((calls('create_build')[0][1] as { body: { notes: string | null } }).body.notes).toBeNull()
    })

    it('never touches notes someone typed, and Clear empties an untouched one', async () => {
      withTemplate()
      await form()
      typeIn(notes(), 'my own notes')
      pick('The First Descendant')
      expect(notes().value).toBe('my own notes')
      expect(document.querySelector('.build-form .template-line .from')).toBeNull()
      typeIn(notes(), '')
      pick('')
      pick('The First Descendant')
      expect(notes().value).toBe(TEMPLATE)
      ;[...document.querySelectorAll<HTMLButtonElement>('.build-form .template-line .link-btn')].find((b) => b.textContent === 'Clear')!.click()
      flushSync()
      expect(notes().value).toBe('')
    })

    it('a filled-in template is kept as notes', async () => {
      withTemplate()
      await form()
      pick('The First Descendant')
      typeIn(notes(), `${TEMPLATE} Bunny`)
      expect(document.querySelector('.build-form .template-line .from')).toBeNull()
      typeIn(q<HTMLInputElement>('input[aria-label="Title"]'), 'Bunny')
      save().click()
      await flush()
      expect((calls('create_build')[0][1] as { body: { notes: string | null } }).body.notes).toBe(`${TEMPLATE} Bunny`)
    })

    it('a game with no template offers one; the dialog saves it, previews it, and fills the empty notes', async () => {
      invoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === 'set_build_template') {
          const a = args as { gameId: string; body: string | null }
          return { id: a.gameId, server_id: 'S1', name: 'The First Descendant', created_by: 'U1', created_at: '2026-10-01T00:00:00Z', build_template: a.body, build_template_by: 'U1', build_template_at: '2026-12-15T08:00:00Z' }
        }
        return undefined
      })
      await form()
      pick('The First Descendant')
      const offer = q<HTMLButtonElement>('.template-line .link-btn')
      expect(offer.textContent).toBe('Add a notes template for The First Descendant')
      offer.click()
      await flush()
      const dialog = document.querySelector<HTMLElement>('[role=dialog][aria-label="Build template"]')!
      const area = dialog.querySelector<HTMLTextAreaElement>('textarea')!
      typeIn(area, '**Weapon:**')
      expect(dialog.querySelector('.preview strong')?.textContent).toBe('Weapon:')
      dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
      await flush()
      expect(calls('set_build_template')[0][1]).toEqual({ gameId: 'G1', body: '**Weapon:**' })
      expect(document.querySelector('[aria-label="Build template"]')).toBeNull()
      expect(notes().value).toBe('**Weapon:**')
    })
  })
})

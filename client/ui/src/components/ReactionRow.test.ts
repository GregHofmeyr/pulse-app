// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../lib/protocol/Message'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args) }))

import ReactionRow from './ReactionRow.svelte'
import MessageItem from './MessageItem.svelte'
import { app } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { tipTiming } from '../lib/tooltip'
import { nextTask } from '../lib/testSettle'
import { closeCard, profileUi } from '../lib/profileCard.svelte'

const msg = (over: Partial<Message> = {}): Message => ({
  id: 'M1', channel_id: 'C1', author_id: 'U2', kind: 'normal', content: 'hi',
  reply_to_id: null, created_at: '2026-10-01T00:00:00.000Z', edited_at: null, deleted: false, mentions: [],
  reactions: [{ emoji: '👍', count: 2, me: true }], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], ...over,
})
const load = (m: Message) => {
  app.state = { ...emptyState(), messages: { C1: [m] } }
}
const cur = () => app.state.messages['C1'][0]
const chips = () => [...document.querySelectorAll('.chip:not(.add)')] as HTMLButtonElement[]

let cmp: ReturnType<typeof mount> | undefined
const onError = vi.fn()
function show(m: Message) {
  load(m)
  cmp = mount(ReactionRow, { target: document.body, props: { message: app.state.messages['C1'][0], meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
  flushSync()
}
const TIP_DELAY = tipTiming.delay
beforeEach(() => {
  invoke.mockReset(); invoke.mockResolvedValue(undefined); onError.mockClear()
  Element.prototype.scrollIntoView = () => {}
  // the shared hover delay is its own test below; the rest hover with none
  tipTiming.delay = 0
  // frames run at once: the emoji picker mounts all its cells as it opens (its deferral is EmojiPicker.test.ts's)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => {
  tipTiming.delay = TIP_DELAY
  vi.unstubAllGlobals()
})
function deferred<T = unknown>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd)
function showItem(m: Message) {
  load(m)
  cmp = mount(MessageItem, { target: document.body, props: {
    message: cur(), serverId: null, name: 'sam', nameOf: (id: string | null) => id ?? '', replyTo: null, grouped: false, mine: false,
    onReply: () => {}, onEdit: async () => {}, onDelete: async () => {}, meId: 'U1',
  } })
  flushSync()
}
const cell = (k: string) => [...document.querySelectorAll<HTMLButtonElement>('.cell')].find((c) => c.dataset.key === k)!
afterEach(() => { if (cmp) unmount(cmp); cmp = undefined; document.body.innerHTML = '' })

describe('ReactionRow', () => {
  it('clicking your highlighted chip removes your reaction', async () => {
    show(msg())
    chips()[0].click()
    await tick()
    expect(invoke).toHaveBeenCalledWith('remove_reaction', { messageId: 'M1', emoji: '👍' })
    expect(cur().reactions).toEqual([{ emoji: '👍', count: 1, me: false }])
  })

  it('a failed call restores the chip and reports the error', async () => {
    invoke.mockRejectedValueOnce('too many reactions')
    show(msg())
    chips()[0].click()
    await new Promise((r) => setTimeout(r, 0))
    expect(cur().reactions).toEqual([{ emoji: '👍', count: 2, me: true }])
    expect(onError).toHaveBeenCalledOnce()
  })

  it('deleted_custom_shows_name_chip', () => {
    const X1 = { id: 'X1', server_id: 'S1', name: 'party', hash: null, still_hash: null, animated: false, added_by: null, created_at: '2026-10-01T00:00:00.000Z' }
    show(msg({ reactions: [{ emoji: 'custom:X1', count: 3, me: false }, { emoji: 'custom:ZZ', count: 1, me: false }] }))
    app.state = { ...app.state, customEmoji: { X1 } } // X1 deleted (hash null); ZZ unknown
    flushSync()
    const gone = [...document.querySelectorAll('.gone')].map((e) => e.textContent)
    expect(gone).toEqual([':party:', ':custom:ZZ:'])
    expect(document.querySelector('.chip img')).toBeNull()
  })

  it('hover lists reactors, fetching fresh on each hover', async () => {
    invoke.mockResolvedValue(['U2', 'U3'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new Event('pointerenter'))
    await new Promise((r) => setTimeout(r, 0))
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U3')
    c.dispatchEvent(new Event('pointerleave'))
    invoke.mockResolvedValue(['U2', 'U4']) // one left, one joined: same count
    c.dispatchEvent(new Event('pointerenter'))
    await new Promise((r) => setTimeout(r, 0))
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U4')
    expect(invoke.mock.calls.filter((x) => x[0] === 'list_reactors')).toHaveLength(2)
  })

  it('failure after an event landed takes the server list, not a blind decrement', async () => {
    // Someone else's event (count 2, excludes me) arrives mid-flight, then add fails.
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '🎉', count: 4, me: true }] }] } }
        throw 'boom'
      }
      if (cmd === 'list_reactors') return ['U2', 'U3']
      return undefined
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 2, me: false }])
    expect(onError).toHaveBeenCalledOnce()
  })

  it('failure with no event and an unreachable reactor list undoes the flip', async () => {
    invoke.mockRejectedValue('offline')
    show(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 2, me: false }])
  })

  it('failure at the 100-reactor cap undoes the flip instead of trusting the list', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_reactors') return Array.from({ length: 100 }, (_, i) => `X${i}`)
      if (cmd === 'add_reaction') throw 'boom'
      return undefined
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 150, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 150, me: false }])
  })

  it('an event landing during the settle fetch is not overwritten', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') throw 'boom'
      if (cmd === 'list_reactors') {
        app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '🎉', count: 9, me: false }] }] } }
        return ['U2', 'U3'] // older snapshot
      }
      return undefined
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 9, me: false }])
  })

  it('failure after my own event landed keeps the committed reaction', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '🎉', count: 3, me: true }] }] } }
        throw 'response lost'
      }
      if (cmd === 'list_reactors') return ['U1', 'U2', 'U3']
      return undefined
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 3, me: true }])
  })
})

describe('MessageItem reactions', () => {
  it('hidden_on_deleted_message', () => {
    load(msg({ deleted: true }))
    cmp = mount(MessageItem, { target: document.body, props: {
      message: cur(), serverId: null, name: 'sam', nameOf: () => 'sam', replyTo: null, grouped: false, mine: false,
      onReply: () => {}, onEdit: async () => {}, onDelete: async () => {},
    } })
    flushSync()
    expect(document.querySelector('.reactions')).toBeNull()
    expect(document.querySelector('[aria-label="Add reaction"]')).toBeNull()
  })
})

describe('reaction toggles', () => {
  it('a second toggle while the first is in flight waits for it, then applies', async () => {
    const add = deferred()
    invoke.mockImplementation(async (cmd: string) => (cmd === 'add_reaction' ? add.promise : undefined))
    load(msg({ reactions: [{ emoji: '🎉', count: 1, me: false }] }))
    const { react } = await import('../lib/reactions')
    const r = (on: boolean) => react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', on, 'U1', onError)
    const first = r(true) // a double click: add, then remove
    const second = r(false)
    await nextTask()
    expect(calls('remove_reaction')).toHaveLength(0)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 2, me: true }])
    add.resolve(undefined)
    await Promise.all([first, second])
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['add_reaction', 'remove_reaction'])
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 1, me: false }])
  })

  it('picking an emoji you already hold is a no-op', async () => {
    showItem(msg({ reactions: [{ emoji: '👍', count: 2, me: true }] }))
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    cell('👍').click()
    await nextTask()
    expect(invoke).not.toHaveBeenCalled()
    expect(cur().reactions).toEqual([{ emoji: '👍', count: 2, me: true }])
  })

  it('the message smiley button opens the picker and adds the pick', async () => {
    showItem(msg({ reactions: [] }))
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    cell('🎉').click()
    flushSync()
    expect(document.querySelector('.cell')).toBeNull() // picker closed
    await nextTask()
    expect(invoke).toHaveBeenCalledWith('add_reaction', { messageId: 'M1', emoji: '🎉' })
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 1, me: true }])
  })

  it('smile_button_shift_click_toggles_and_keeps_the_picker_open', async () => {
    showItem(msg({ reactions: [{ emoji: '👍', count: 1, me: true }] }))
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    const shiftClick = (k: string) => cell(k).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    shiftClick('👍') // already mine: removes
    await nextTask()
    expect(calls('remove_reaction')).toHaveLength(1)
    expect(document.querySelector('.cell')).not.toBeNull()
    shiftClick('🎉') // not mine: adds
    await nextTask()
    expect(invoke).toHaveBeenCalledWith('add_reaction', { messageId: 'M1', emoji: '🎉' })
    expect(document.querySelector('.cell')).not.toBeNull()
  })

  const shiftClick = (k: string) => cell(k).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
  const openFromChip = () => {
    ;(document.querySelector('.chip.add') as HTMLButtonElement).click()
    flushSync()
  }

  it('chip_shift_click_removes_your_sole_reaction_and_the_picker_stays', async () => {
    show(msg({ reactions: [{ emoji: '👍', count: 1, me: true }] }))
    openFromChip()
    shiftClick('👍')
    await nextTask()
    flushSync()
    expect(calls('remove_reaction')).toHaveLength(1)
    expect(cur().reactions).toEqual([])
    expect(document.querySelector('.cell')).not.toBeNull() // the row emptied, the picker did not go
    shiftClick('🎉')
    await nextTask()
    expect(invoke).toHaveBeenCalledWith('add_reaction', { messageId: 'M1', emoji: '🎉' })
    expect(document.querySelectorAll('.picker')).toHaveLength(1)
  })

  it('chip_shift_click_adds_when_not_yours_and_plain_click_closes', async () => {
    show(msg({ reactions: [{ emoji: '👍', count: 1, me: false }] }))
    openFromChip()
    shiftClick('👍')
    await nextTask()
    expect(invoke).toHaveBeenCalledWith('add_reaction', { messageId: 'M1', emoji: '👍' })
    expect(document.querySelector('.cell')).not.toBeNull()
    cell('🎉').click()
    await nextTask()
    expect(document.querySelector('.cell')).toBeNull()
  })

  it('a_closed_picker_does_not_reopen_after_the_row_empties_and_refills', async () => {
    show(msg({ reactions: [{ emoji: '👍', count: 1, me: true }] }))
    openFromChip()
    cell('👍').click() // plain click: adds (already mine, no-op) and closes
    flushSync()
    expect(document.querySelector('.cell')).toBeNull()
    app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [] }] } }
    flushSync()
    app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '🎉', count: 1, me: false }] }] } }
    flushSync()
    expect(document.querySelector('.cell')).toBeNull()
  })

  it('rapid_shift_clicks_on_one_emoji_add_then_remove_in_order', async () => {
    const add = deferred()
    invoke.mockImplementation(async (cmd: string) => (cmd === 'add_reaction' ? add.promise : undefined))
    load(msg({ reactions: [] }))
    cmp = mount(MessageItem, { target: document.body, props: {
      get message() { return cur() }, // live, as in the app: the store's message, not a snapshot
      serverId: null, name: 'sam', nameOf: (id: string | null) => id ?? '', replyTo: null, grouped: false, mine: false,
      onReply: () => {}, onEdit: async () => {}, onDelete: async () => {}, meId: 'U1',
    } })
    flushSync()
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    shiftClick('🎉')
    await tick() // the optimistic flip lands; the add itself stays in flight
    shiftClick('🎉') // optimistic state already says mine: this one removes
    await tick()
    await nextTask()
    expect(calls('remove_reaction')).toHaveLength(0) // queued behind the add still in flight
    add.resolve(undefined)
    await nextTask()
    expect(invoke.mock.calls.map((c) => c[0]).filter((c) => c.endsWith('_reaction'))).toEqual(['add_reaction', 'remove_reaction'])
    expect(cur().reactions).toEqual([])
  })

  it('a failed add removes the new chip again and reports the error', async () => {
    invoke.mockRejectedValue('nope')
    showItem(msg({ reactions: [] }))
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    cell('🎉').click()
    await nextTask()
    expect(cur().reactions).toEqual([])
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('nope') // inline on the message
  })

  it('both pickers open in the same fixed popover', () => {
    showItem(msg())
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    expect((document.querySelector('.emoji-popover') as HTMLElement).style.position).toBe('fixed')
    ;(document.querySelector('.actions [aria-label="Add reaction"]') as HTMLButtonElement).click()
    flushSync()
    expect(document.querySelector('.emoji-popover')).toBeNull()
    ;(document.querySelector('.reactions .add') as HTMLButtonElement).click()
    flushSync()
    expect((document.querySelector('.emoji-popover') as HTMLElement).style.position).toBe('fixed')
  })

  it('a fetch failure after my own event landed keeps the committed reaction', async () => {
    const { noteReactionEvent } = await import('../lib/reactions')
    const { applyEvent } = await import('../lib/state')
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        const e = { t: 'ReactionAdded' as const, d: { channel_id: 'C1', message_id: 'M1', emoji: '🎉', user_id: 'U1', count: 3 } }
        noteReactionEvent(e, 'U1')
        app.state = applyEvent(app.state, e, 0)
        throw 'response lost'
      }
      throw 'offline'
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 3, me: true }])
    expect(onError).toHaveBeenCalledOnce()
  })

  it('a capped reactor list after my own event landed keeps the committed reaction', async () => {
    const { noteReactionEvent } = await import('../lib/reactions')
    const { applyEvent } = await import('../lib/state')
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        const e = { t: 'ReactionAdded' as const, d: { channel_id: 'C1', message_id: 'M1', emoji: '🎉', user_id: 'U1', count: 151 } }
        noteReactionEvent(e, 'U1')
        app.state = applyEvent(app.state, e, 0)
        throw 'response lost'
      }
      if (cmd === 'list_reactors') return Array.from({ length: 100 }, (_, i) => `X${i}`)
    })
    show(msg({ reactions: [{ emoji: '🎉', count: 150, me: false }] }))
    const { react } = await import('../lib/reactions')
    await react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', true, 'U1', onError)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 151, me: true }])
  })
})

describe('toggle interleavings', () => {
  const r = async (on: boolean) => {
    const { react } = await import('../lib/reactions')
    return react(() => app.state, (s) => (app.state = s), 'C1', 'M1', '🎉', on, 'U1', onError)
  }

  it('my own event in the opposite direction does not count as the toggle landing', async () => {
    const { noteReactionEvent } = await import('../lib/reactions')
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        noteReactionEvent({ t: 'ReactionRemoved', d: { channel_id: 'C1', message_id: 'M1', emoji: '🎉', user_id: 'U1', count: 2 } }, 'U1')
        throw 'boom'
      }
      throw 'offline'
    })
    load(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    await r(true)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 2, me: false }])
  })

  it('someone else\'s event in the same direction does not count either', async () => {
    const { noteReactionEvent } = await import('../lib/reactions')
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') {
        noteReactionEvent({ t: 'ReactionAdded', d: { channel_id: 'C1', message_id: 'M1', emoji: '🎉', user_id: 'U2', count: 3 } }, 'U1')
        throw 'boom'
      }
      throw 'offline'
    })
    load(msg({ reactions: [{ emoji: '🎉', count: 2, me: false }] }))
    await r(true)
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 2, me: false }])
  })

  it('a queued toggle still runs after the one before it fails', async () => {
    const add = deferred()
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'add_reaction') return add.promise
      if (cmd === 'list_reactors') return ['U1', 'U2'] // the add did commit
      return undefined
    })
    load(msg({ reactions: [{ emoji: '🎉', count: 1, me: false }] }))
    const first = r(true)
    const second = r(false)
    add.reject('response lost')
    await Promise.all([first, second])
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['add_reaction', 'list_reactors', 'remove_reaction'])
    expect(cur().reactions).toEqual([{ emoji: '🎉', count: 1, me: false }])
    expect(onError).toHaveBeenCalledOnce()
  })
})

describe('reactor tooltip', () => {
  it('a hover waits the shared tooltip delay before asking, so sweeping across chips asks nothing (#173)', async () => {
    tipTiming.delay = TIP_DELAY
    vi.useFakeTimers()
    try {
      invoke.mockResolvedValue(['U2', 'U3'])
      show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }, { emoji: '🎉', count: 1, me: false }] }))
      const [a, b] = chips()
      a.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(TIP_DELAY / 2)
      a.dispatchEvent(new Event('pointerleave'))
      b.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(TIP_DELAY / 2)
      b.dispatchEvent(new Event('pointerleave'))
      vi.advanceTimersByTime(TIP_DELAY * 2)
      expect(calls('list_reactors')).toHaveLength(0)
      a.dispatchEvent(new Event('pointerenter'))
      vi.advanceTimersByTime(TIP_DELAY)
      expect(calls('list_reactors')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hands its text to the shared tooltip (data-tip), only once the names are in: no "…" placeholder', async () => {
    const names = deferred<string[]>()
    invoke.mockReturnValueOnce(names.promise)
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    expect(c.hasAttribute('data-tip-live')).toBe(true)
    c.dispatchEvent(new FocusEvent('focus'))
    flushSync()
    expect(c.getAttribute('data-tip')).toBeNull()
    names.resolve(['U2', 'U3'])
    await nextTask()
    flushSync()
    expect(c.getAttribute('data-tip')).toBe('U2 and U3')
  })

  it('shows on keyboard focus, described by the chip, and hides on blur', async () => {
    invoke.mockResolvedValue(['U2', 'U3'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new FocusEvent('focus'))
    await nextTask()
    flushSync()
    const tip = document.querySelector('.tip')!
    expect(tip.textContent).toBe('U2 and U3')
    expect(tip.id).not.toBe('')
    expect(c.getAttribute('aria-describedby')).toBe(tip.id)
    c.dispatchEvent(new FocusEvent('blur'))
    flushSync()
    expect(document.querySelector('.tip')).toBeNull()
    expect(c.getAttribute('aria-describedby')).toBeNull()
  })

  it('a slow earlier fetch never overwrites a newer one', async () => {
    const slow = deferred<string[]>()
    invoke.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(['U2', 'U4'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new Event('pointerenter'))
    c.dispatchEvent(new Event('pointerleave'))
    c.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U4')
    slow.resolve(['U2', 'U3'])
    await nextTask()
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U4')
  })

  it('a click (hover, then focus) fetches once and never flickers back to loading', async () => {
    invoke.mockResolvedValue(['U2', 'U3'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    flushSync()
    c.dispatchEvent(new FocusEvent('focus'))
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U3')
    await nextTask()
    expect(calls('list_reactors')).toHaveLength(1)
  })

  it('stays while the chip has focus, after the pointer leaves', async () => {
    invoke.mockResolvedValue(['U2', 'U3'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new FocusEvent('focus'))
    c.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    c.dispatchEvent(new Event('pointerleave'))
    flushSync()
    expect(document.querySelector('.tip')?.textContent).toBe('U2 and U3')
    c.dispatchEvent(new FocusEvent('blur'))
    flushSync()
    expect(document.querySelector('.tip')).toBeNull()
  })

  it('is keyed by the emoji, not the chip position', async () => {
    invoke.mockResolvedValue(['U2'])
    show(msg({ reactions: [{ emoji: '🎉', count: 1, me: false }, { emoji: 'custom:X1', count: 1, me: false }] }))
    chips()[1].dispatchEvent(new FocusEvent('focus'))
    await nextTask()
    flushSync()
    const tip = document.querySelector('.tip')!
    expect(tip.id).toBe('reactors-M1-custom-X1')
    expect(chips()[1].getAttribute('aria-describedby')).toBe(tip.id)
  })
})

describe('reactor tooltip edge cases', () => {
  const two = () => msg({ reactions: [{ emoji: '👍', count: 2, me: false }, { emoji: '🎉', count: 1, me: false }] })
  const tipText = () => document.querySelector('.tip')?.textContent
  // The message follows app.state, as MessageItem's does, so a count change reaches the row.
  function showLive(m: Message) {
    load(m)
    cmp = mount(ReactionRow, { target: document.body, props: { get message() { return app.state.messages['C1'][0] }, meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
    flushSync()
  }

  it('restores the focused chip\'s tip when the pointer leaves another chip', async () => {
    invoke.mockImplementation(async (_c, a) => ((a as { emoji: string }).emoji === '👍' ? ['U2', 'U3'] : ['U9']))
    show(two())
    const [a, b] = chips()
    a.dispatchEvent(new FocusEvent('focus'))
    b.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    flushSync()
    expect(tipText()).toBe('U9')
    b.dispatchEvent(new Event('pointerleave'))
    await nextTask()
    flushSync()
    expect(tipText()).toBe('U2 and U3')
    expect(a.getAttribute('aria-describedby')).toBe(document.querySelector('.tip')!.id)
  })

  it('refetches when the count changes while the tip is open', async () => {
    invoke.mockResolvedValue(['U2', 'U3'])
    showLive(two())
    chips()[0].dispatchEvent(new Event('pointerenter'))
    await nextTask()
    flushSync()
    expect(tipText()).toBe('U2 and U3')
    invoke.mockResolvedValue(['U2', 'U3', 'U4'])
    app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '👍', count: 3, me: false }, cur().reactions[1]] }] } }
    await nextTask()
    flushSync()
    expect(calls('list_reactors')).toHaveLength(2)
    expect(tipText()).toBe('U2, U3 and U4')
  })

  it('a click on a failing chip (hover, then focus) makes one request, and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    invoke.mockRejectedValue('offline')
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    c.dispatchEvent(new FocusEvent('focus'))
    await nextTask()
    expect(calls('list_reactors')).toHaveLength(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('refetches when only "me" flips (a click that swaps one reactor)', async () => {
    invoke.mockResolvedValue(['U2'])
    showLive(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    chips()[0].dispatchEvent(new Event('pointerenter'))
    await nextTask()
    app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions: [{ emoji: '👍', count: 2, me: true }] }] } }
    await nextTask()
    expect(calls('list_reactors')).toHaveLength(2)
  })

  it('a failed fetch shows a fallback, and the next show retries', async () => {
    invoke.mockRejectedValueOnce('offline').mockResolvedValue(['U2', 'U3'])
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: false }] }))
    const c = chips()[0]
    c.dispatchEvent(new FocusEvent('focus'))
    await nextTask()
    flushSync()
    expect(tipText()).toMatch(/couldn.t load/i)
    c.dispatchEvent(new Event('pointerenter')) // same click: not a new show
    await nextTask()
    expect(calls('list_reactors')).toHaveLength(1)
    c.dispatchEvent(new FocusEvent('blur'))
    c.dispatchEvent(new Event('pointerleave'))
    c.dispatchEvent(new Event('pointerenter')) // a new show retries
    await nextTask()
    flushSync()
    expect(tipText()).toBe('U2 and U3')
    expect(calls('list_reactors')).toHaveLength(2)
  })
})

describe('chips you cannot add to', () => {
  const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
  const ce = (id: string, server: string, hash: string | null) =>
    ({ id, server_id: server, name: `e${id}`, hash, still_hash: null, animated: false, added_by: null, created_at: '2026-10-01T00:00:00.000Z' })
  function showCustom(reactions: Message['reactions']) {
    app.state = {
      ...emptyState(), me,
      servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
      members: { S1: [{ user: me, nickname: null }] },
      customEmoji: { X1: ce('X1', 'S1', 'h1'), X2: ce('X2', 'S2', 'h2'), X3: ce('X3', 'S1', null) },
      messages: { C1: [msg({ reactions })] },
    }
    cmp = mount(ReactionRow, { target: document.body, props: { message: cur(), meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
    flushSync()
  }
  const chip = (key: string) => chips()[cur().reactions.findIndex((r) => r.emoji === key)]
  async function hoverTip(c: HTMLButtonElement) {
    c.dispatchEvent(new Event('pointerenter'))
    await nextTask()
    flushSync()
    return document.querySelector('.tip')?.textContent ?? ''
  }

  it("a chip from a server you're not in is not toggled and says why", async () => {
    invoke.mockResolvedValue(['U2'])
    showCustom([{ emoji: 'custom:X2', count: 1, me: false }])
    const c = chip('custom:X2')
    expect(c.getAttribute('aria-disabled')).toBe('true')
    c.click()
    await nextTask()
    expect(calls('add_reaction')).toHaveLength(0)
    expect(cur().reactions).toEqual([{ emoji: 'custom:X2', count: 1, me: false }])
    expect(await hoverTip(c)).toContain("From a server you're not in")
  })

  it('a deleted or unknown emoji chip is not toggled and says why', async () => {
    invoke.mockResolvedValue(['U2'])
    showCustom([{ emoji: 'custom:X3', count: 1, me: false }, { emoji: 'custom:ZZ', count: 1, me: false }])
    for (const key of ['custom:X3', 'custom:ZZ']) {
      const c = chip(key)
      expect(c.getAttribute('aria-disabled')).toBe('true')
      c.click()
      await nextTask()
      expect(await hoverTip(c)).toContain('This emoji was deleted')
      c.dispatchEvent(new Event('pointerleave'))
    }
    expect(calls('add_reaction')).toHaveLength(0)
  })

  it('a reaction you hold stays removable even when you could not add it', async () => {
    showCustom([{ emoji: 'custom:X2', count: 2, me: true }, { emoji: 'custom:X3', count: 1, me: true }])
    expect(chip('custom:X2').hasAttribute('aria-disabled')).toBe(false)
    chip('custom:X2').click()
    chip('custom:X3').click()
    await nextTask()
    expect(calls('remove_reaction').map((c) => (c[1] as { emoji: string }).emoji)).toEqual(['custom:X2', 'custom:X3'])
  })

  it('a usable custom chip from your server still adds', async () => {
    showCustom([{ emoji: 'custom:X1', count: 1, me: false }])
    expect(chip('custom:X1').hasAttribute('aria-disabled')).toBe(false)
    chip('custom:X1').click()
    await nextTask()
    expect(calls('add_reaction')).toHaveLength(1)
  })

  it('suggestions are faded and pick one reaction per person', async () => {
    load(msg())
    cmp = mount(ReactionRow, { target: document.body, props: { message: cur(), meId: 'U1', nameOf: (id: string | null) => id ?? '', onError, onePerPerson: true, suggest: ['🎉', '❤️'] } })
    flushSync()
    const faded = [...document.querySelectorAll<HTMLButtonElement>('.chip.suggest')]
    expect(faded.map((b) => b.getAttribute('aria-label'))).toEqual(['React with 🎉', 'React with ❤️'])
    faded[0].click()
    await nextTask()
    expect(calls('add_reaction')).toEqual([['add_reaction', { messageId: 'M1', emoji: '🎉' }]])
    // my 👍 was given up locally: one reaction per person
    expect(cur().reactions.find((r) => r.emoji === '👍')?.me).toBe(false)
    expect(cur().reactions.find((r) => r.emoji === '🎉')?.me).toBe(true)
  })

  it('suggestions show on a quote with no reactions yet', () => {
    load(msg({ reactions: [] }))
    cmp = mount(ReactionRow, { target: document.body, props: { message: cur(), meId: 'U1', nameOf: (id: string | null) => id ?? '', onError, onePerPerson: true, suggest: ['🎉'] } })
    flushSync()
    expect(document.querySelectorAll('.chip.suggest').length).toBe(1)
  })
})

describe('Hide completely (#508)', () => {
  it("counts without the people you hide, and drops a chip only they reacted with", () => {
    load(msg({ reactions: [{ emoji: '👍', count: 2, me: false, users: ['U2', 'U3'] }, { emoji: '😂', count: 1, me: false, users: ['U3'] }] }))
    app.state = { ...app.state, blocks: [{ user_id: 'U3', mode: 'hide' }] }
    cmp = mount(ReactionRow, { target: document.body, props: { message: cur(), meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
    flushSync()
    expect(chips().map((c) => c.querySelector('.n')!.textContent)).toEqual(['1'])
    // a line still counts them
    app.state = { ...app.state, blocks: [{ user_id: 'U3', mode: 'line' }] }
    flushSync()
    expect(chips().map((c) => c.querySelector('.n')!.textContent)).toEqual(['2', '1'])
  })
})


describe('who reacted (#335)', () => {
  const person = (id: string, name: string) => ({ user: { id, username: name, display_name: name, avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }, online: true, last_seen_at: null })
  const list = () => document.querySelector('[role=dialog]')
  const rows = () => [...document.querySelectorAll('[role=dialog] .who')]
  const menuOf = () => document.querySelector('[role=menu]')?.getAttribute('aria-label')
  function showWithPeople() {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'list_reactors' ? ['U2', 'U3', 'U4'] : undefined))
    load(msg({ reactions: [{ emoji: '👍', count: 3, me: false }] }))
    app.state = { ...app.state, people: { U2: person('U2', 'sam'), U3: person('U3', 'kim'), U4: person('U4', 'jo') }, blocks: [{ user_id: 'U4', mode: 'block' }] } as never
    cmp = mount(ReactionRow, { target: document.body, props: { message: cur(), meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
    flushSync()
  }

  it("right-click a chip lists its reactors (someone you've blocked counted, not named); right-click one opens their menu", async () => {
    showWithPeople()
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    chips()[0].dispatchEvent(e)
    flushSync()
    expect(e.defaultPrevented).toBe(true)
    expect(list()?.getAttribute('aria-label')).toBe('Reacted with 👍')
    await nextTask()
    flushSync()
    expect(rows().map((r) => r.querySelector('.nm')?.textContent?.trim())).toEqual(['sam', 'kim'])
    expect(list()?.textContent).toContain('and 1 other')
    // a right-click toggles nothing
    expect(invoke.mock.calls.some((c) => c[0] === 'add_reaction' || c[0] === 'remove_reaction')).toBe(false)
    rows()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    flushSync()
    expect(menuOf()).toBe('Actions for kim')
  })

  it('Shift+F10 on a chip opens the list too', async () => {
    showWithPeople()
    chips()[0].focus()
    chips()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    flushSync()
    await nextTask()
    flushSync()
    expect(list()).not.toBeNull()
    expect(rows()).toHaveLength(2)
  })

  it('heads the list with the emoji as the chip draws it', () => {
    showWithPeople()
    chips()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    flushSync()
    const head = list()?.querySelector('.head')
    expect(head?.textContent?.trim()).toBe('Reacted with')
    expect(head?.querySelector('img')?.getAttribute('src')).toBe(chips()[0].querySelector('img')?.getAttribute('src'))
  })

  it('a click on a reactor opens their card', async () => {
    showWithPeople()
    chips()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    flushSync()
    await nextTask()
    flushSync()
    rows()[0].querySelector<HTMLButtonElement>('button.name')!.click()
    flushSync()
    expect(profileUi.card?.userId).toBe('U2')
    closeCard()
  })

  it('Esc closes the list and gives the focus back to the chip; a left-click on the chip still toggles', async () => {
    showWithPeople()
    chips()[0].focus()
    chips()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
    flushSync()
    await nextTask()
    flushSync()
    expect(list()?.contains(document.activeElement)).toBe(true)
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(chips()[0])
    chips()[0].click()
    await nextTask()
    expect(invoke.mock.calls.some((c) => c[0] === 'add_reaction')).toBe(true)
  })
})

// #845: a new reaction slides in (Svelte's local transition: not on first render); one more on a chip bumps it
describe('reaction motion', () => {
  const bumps: Element[] = []
  beforeEach(() => {
    bumps.length = 0
    ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[]) {
      if (frames.some((f) => f.transform === 'scale(1.22)')) bumps.push(this)
      return { cancel: () => {}, finished: Promise.resolve(), onfinish: null }
    }
  })
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    if (cmp) unmount(cmp)
    cmp = undefined
  })

  // the message as a live prop (a getter on the store), so changes reach the row as they do in the app
  function showLive(m: Message) {
    load(m)
    cmp = mount(ReactionRow, { target: document.body, props: { get message() { return cur() }, meId: 'U1', nameOf: (id: string | null) => id ?? '', onError } })
    flushSync()
  }
  const setReactions = (reactions: Message['reactions']) => {
    app.state = { ...app.state, messages: { C1: [{ ...cur(), reactions }] } }
    flushSync()
  }

  it('the first reaction on a message slides in; reactions there on first render do not (#845 review)', async () => {
    const opened: string[] = []
    ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = function (k: Keyframe[]) {
      opened.push(JSON.stringify(k))
      const a = { cancel() {}, finished: Promise.resolve() }
      Object.defineProperty(a, 'onfinish', { set(f: () => void) { setTimeout(f) }, get() { return null } })
      return a
    }
    showLive(msg({ reactions: [] }))
    await new Promise((r) => setTimeout(r, 0))
    expect(opened.filter((k) => k.includes('clip'))).toHaveLength(0)
    setReactions([{ emoji: '🔥', count: 1, me: false }])
    await new Promise((r) => setTimeout(r, 0))
    expect(opened.filter((k) => k.includes('clip')).length).toBeGreaterThan(0)
    if (cmp) unmount(cmp)
    cmp = undefined
    opened.length = 0
    showLive(msg({ reactions: [{ emoji: '🔥', count: 1, me: false }] }))
    await new Promise((r) => setTimeout(r, 0))
    expect(opened.filter((k) => k.includes('clip'))).toHaveLength(0)
  })

  it('first render bumps nothing', () => {
    show(msg({ reactions: [{ emoji: '👍', count: 2, me: true }, { emoji: '🔥', count: 1, me: false }] }))
    flushSync()
    expect(bumps).toHaveLength(0)
  })

  it('a count going up live bumps that chip only; going down does not', () => {
    showLive(msg({ reactions: [{ emoji: '👍', count: 2, me: true }, { emoji: '🔥', count: 1, me: false }] }))
    setReactions([{ emoji: '👍', count: 2, me: true }, { emoji: '🔥', count: 2, me: false }])
    expect(bumps).toHaveLength(1)
    expect(bumps[0]).toBe(chips()[1])
    setReactions([{ emoji: '👍', count: 1, me: false }, { emoji: '🔥', count: 2, me: false }])
    expect(bumps).toHaveLength(1)
  })
})

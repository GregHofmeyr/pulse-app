// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: never) => invoke(cmd, args) }))

import ReportBug from './ReportBug.svelte'
import { settleTask } from '../lib/testSettle'

let cmp: ReturnType<typeof mount> | undefined
function show(props: Record<string, unknown> = {}) {
  cmp = mount(ReportBug, { target: document.body, props: { onClose: () => {}, ...props } })
  flushSync()
}
beforeEach(() => {
  invoke.mockReset()
  invoke.mockImplementation(async (cmd) => (cmd === 'submit_report' || cmd === 'submit_idea' ? 'TVWXYZ' : undefined))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!
const radio = (name: string) => [...dialog().querySelectorAll<HTMLButtonElement>('[role=radio]')].find((b) => b.textContent?.trim() === name)!
const area = () => dialog().querySelector('textarea')!
const button = (name: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)
function type(text: string) {
  area().value = text
  area().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const send = async () => { button('Send')!.click(); flushSync(); await settleTask(0) }

describe('Report a bug / Suggest an idea (#218)', () => {
  it('opens on Bug, with the Bug / Idea switch at the top', () => {
    show()
    const group = dialog().querySelector('[role=radiogroup]')!
    expect(group.getAttribute('aria-label')).toBe('Report type')
    expect([...group.querySelectorAll('[role=radio]')].map((b) => b.textContent?.trim())).toEqual(['Bug', 'Idea'])
    expect(radio('Bug').getAttribute('aria-checked')).toBe('true')
    expect(dialog().getAttribute('aria-label')).toBe('Report a bug')
    expect(dialog().textContent).toContain('recent app log')
    // the switch sits above the text box
    expect(group.compareDocumentPosition(area()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a bug is sent with its diagnostics, as before', async () => {
    show()
    type('voice cut out')
    await send()
    // with the page's stream state (#605): nothing live or watched here
    expect(invoke).toHaveBeenCalledWith('submit_report', {
      text: 'voice cut out',
      ui: {
        stream: { live: null, watching: 0, watching_ghost: 0 },
        // and the page's memory (#607)
        page: expect.objectContaining({ dom_nodes: expect.any(Number) }),
        // and the devices Settings selects (nothing saved here: system defaults)
        audio: { input: null, output: null },
      },
    })
    expect(dialog().textContent).toContain('Thanks! Report #TVWXYZ sent.')
  })

  it('Idea: a bigger box, says nothing else is attached, and sends as an idea', async () => {
    show()
    const bugRows = Number(area().getAttribute('rows'))
    radio('Idea').click()
    flushSync()
    // the switch doesn't submit the form (only the mic sample lookup has run)
    expect(invoke.mock.calls.map(([c]) => c).filter((c) => c !== 'mic_sample_saved')).toEqual([])
    expect(radio('Idea').getAttribute('aria-checked')).toBe('true')
    expect(dialog().getAttribute('aria-label')).toBe('Suggest an idea')
    expect(dialog().querySelector('h1')?.textContent).toBe('Suggest an idea')
    expect(Number(area().getAttribute('rows'))).toBeGreaterThan(bugRows)
    expect(area().classList.contains('idea')).toBe(true)
    expect(dialog().textContent).not.toContain('app log')
    expect(dialog().textContent).toContain('No logs or system info')
    type('Let me pin a clip')
    await send()
    expect(invoke).toHaveBeenCalledWith('submit_idea', { text: 'Let me pin a clip' })
    expect(invoke).not.toHaveBeenCalledWith('submit_report', expect.anything())
    expect(dialog().textContent).toContain('Thanks! Idea #TVWXYZ sent.')
  })

  it('switching keeps what was typed', () => {
    show()
    type('half a thought')
    radio('Idea').click()
    flushSync()
    expect(area().value).toBe('half a thought')
  })

  it("an idea that couldn't be sent offers Send again, not saving a report file", async () => {
    invoke.mockImplementation(async () => { throw "can't reach the server: dns error" })
    show()
    radio('Idea').click()
    flushSync()
    type('x')
    await send()
    expect(dialog().textContent).toContain("Couldn't reach the server.")
    expect(button('Save report')).toBeUndefined()
    expect(button('Send')?.disabled).toBe(false)
  })

  it('signed out (save only), there is no Idea switch', () => {
    show({ saveOnly: true })
    expect(dialog().querySelector('[role=radiogroup]')).toBeNull()
    expect(dialog().getAttribute('aria-label')).toBe('Report a bug')
  })

  describe('mic sample (#584)', () => {
    const withSample = () =>
      invoke.mockImplementation(async (cmd) => (cmd === 'mic_sample_saved' ? 1_790_000_000 : cmd === 'submit_report' || cmd === 'save_report' ? 'TVWXYZ' : undefined))
    const box = () => dialog().querySelector<HTMLInputElement>('.sample input[type=checkbox]')
    const tick = () => { box()!.click(); flushSync() }

    it('no sample recorded: no checkbox, and the report goes without one', async () => {
      show()
      await settleTask(0)
      expect(box()).toBeNull()
      type('x')
      await send()
      expect(invoke).toHaveBeenCalledWith('submit_report', expect.not.objectContaining({ micSample: expect.anything() }))
    })

    it('a sample exists: an unticked checkbox with a privacy line; unticked sends none', async () => {
      withSample()
      show()
      await settleTask(0)
      flushSync()
      expect(box()).not.toBeNull()
      expect(box()!.checked).toBe(false)
      expect(dialog().textContent).toContain('Attach my mic sample')
      expect(dialog().querySelector<HTMLElement>('.sample')?.dataset.tip).toContain('your voice')
      type('x')
      await send()
      expect(invoke).toHaveBeenCalledWith('submit_report', expect.not.objectContaining({ micSample: expect.anything() }))
    })

    it('ticked, the report asks for the sample to go with it', async () => {
      withSample()
      show()
      await settleTask(0)
      flushSync()
      tick()
      type('my mic crackles')
      await send()
      expect(invoke).toHaveBeenCalledWith('submit_report', expect.objectContaining({ text: 'my mic crackles', micSample: true }))
    })

    it('an older server refused the sample: the sent dialog says so and stays up (#782)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        invoke.mockImplementation(async (cmd) =>
          cmd === 'mic_sample_saved' ? 1_790_000_000 : cmd === 'submit_report' ? { id: 'TVWXYZ', sample_dropped: true } : undefined,
        )
        const onClose = vi.fn()
        show({ onClose })
        await vi.advanceTimersByTimeAsync(0)
        flushSync()
        tick()
        type('my mic crackles')
        button('Send')!.click()
        flushSync()
        await vi.advanceTimersByTimeAsync(0)
        flushSync()
        expect(dialog().textContent).toContain('Report #TVWXYZ sent.')
        expect(dialog().textContent).toContain('Sent without your mic sample.')
        await vi.advanceTimersByTimeAsync(3000)
        expect(onClose).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('the sample went: no note', async () => {
      invoke.mockImplementation(async (cmd) =>
        cmd === 'mic_sample_saved' ? 1_790_000_000 : cmd === 'submit_report' ? { id: 'TVWXYZ', sample_dropped: false } : undefined,
      )
      show()
      await settleTask(0)
      flushSync()
      tick()
      type('x')
      await send()
      flushSync()
      expect(dialog().textContent).toContain('Report #TVWXYZ sent.')
      expect(dialog().textContent).not.toContain('without your mic sample')
    })

    it('ticked and saved to a file, the WAVs are copied beside it', async () => {
      withSample()
      show({ saveOnly: true })
      await settleTask(0)
      flushSync()
      tick()
      type('x')
      button('Save report')!.click()
      flushSync()
      await settleTask(0)
      expect(invoke).toHaveBeenCalledWith('save_report', expect.objectContaining({ micSample: true }))
    })

    it('an idea never offers the sample', async () => {
      withSample()
      show()
      await settleTask(0)
      flushSync()
      radio('Idea').click()
      flushSync()
      expect(box()).toBeNull()
    })
  })
})

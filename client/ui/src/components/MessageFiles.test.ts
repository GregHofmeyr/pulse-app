// @vitest-environment jsdom
// A message's files (#57): the image grid and viewer, players, file cards and the run-programs warning.
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { cmd: string; args: unknown }[] = []
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: { messageId?: string }) => {
    calls.push({ cmd, args })
    if (cmd === 'attachment_urls') {
      // an image whose id starts with `big` has a display copy (B1); the rest are older images without one
      return current.map((a) => ({
        id: a.id, url: `https://store.test/${a.id}?X-Amz-Expires=3600`, expires_at: '2099-01-01T00:00:00.000Z',
        ...(a.id.startsWith('big') ? { display_url: `https://store.test/${a.id}.display?X-Amz-Expires=3600` } : {}),
      }))
    }
    if (cmd === 'save_attachment') return saveAnswer()
    return undefined
  },
}))

import MessageFiles from './MessageFiles.svelte'
import ImageViewer from './ImageViewer.svelte'
import { forgetAttachmentLinks } from '../lib/attachmentLinks'
import { downloads } from '../lib/downloads.svelte'
import type { Attachment } from '../lib/protocol/Attachment'
import type { Message } from '../lib/protocol/Message'
import { settle } from '../lib/testSettle'

let current: Attachment[] = []
let saveAnswer: () => Promise<string | null> = async () => '/home/kim/Downloads/report.pdf'
const att = (id: string, name: string, kind: Attachment['kind'], extra: Partial<Attachment> = {}): Attachment => ({
  id, name, kind, content_type: 'application/octet-stream', size: 2048, width: null, height: null, duration_ms: null, expires_at: null, expired: false, ...extra,
})
const message = (attachments: Attachment[]): Message => ({
  id: `M${Math.random()}`, channel_id: 'C1', author_id: 'U1', kind: 'normal', content: '', reply_to_id: null, created_at: '2026-11-11T00:00:00.000Z',
  edited_at: null, deleted: false, mentions: [], reactions: [], thread_root_id: null, quote: null, qoty_card: null, clip: null, embeds: [], attachments,
})

let cmp: ReturnType<typeof mount> | undefined
function show(atts: Attachment[]) {
  current = atts
  cmp = mount(MessageFiles, { target: document.body, props: { message: message(atts) } })
  flushSync()
}

beforeEach(() => {
  saveAnswer = async () => '/home/kim/Downloads/report.pdf'
  calls.length = 0
  forgetAttachmentLinks()
})
afterEach(() => {
  downloads.reset()
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

describe('MessageFiles', () => {
  it('shows one image large, its shape known before it loads', async () => {
    show([att('a', 'shot.webp', 'image', { width: 4096, height: 2048 })])
    const single = document.querySelector<HTMLElement>('.single')!
    expect(single.style.width).toBe('400px')
    expect(single.style.aspectRatio).toBe('400 / 200')
    await settle()
    expect(single.querySelector('img')!.getAttribute('src')).toBe('https://store.test/a?X-Amz-Expires=3600')
    // one request for the message's links
    expect(calls.filter((c) => c.cmd === 'attachment_urls')).toHaveLength(1)
  })

  it('shows an image from its display copy, and the viewer from the original (B1)', async () => {
    show([att('big1', 'shot.webp', 'image', { width: 4096, height: 2048 })])
    await settle()
    const single = document.querySelector<HTMLElement>('.single')!
    expect(single.querySelector('img')!.getAttribute('src')).toBe('https://store.test/big1.display?X-Amz-Expires=3600')
    single.click()
    await settle()
    const viewer = document.querySelector('[role=dialog] img')!
    expect(viewer.getAttribute('src')).toBe('https://store.test/big1?X-Amz-Expires=3600')
    // still one request for both
    expect(calls.filter((c) => c.cmd === 'attachment_urls')).toHaveLength(1)
  })

  it('a display copy that fails twice falls back to the original before the file card', async () => {
    show([att('big1', 'shot.webp', 'image', { width: 4096, height: 2048 })])
    await settle()
    const img = () => document.querySelector<HTMLImageElement>('.single img')
    expect(img()!.getAttribute('src')).toBe('https://store.test/big1.display?X-Amz-Expires=3600')
    img()!.dispatchEvent(new Event('error'))
    await settle()
    expect(img()!.getAttribute('src')).toBe('https://store.test/big1.display?X-Amz-Expires=3600')
    img()!.dispatchEvent(new Event('error'))
    await settle()
    expect(img()!.getAttribute('src')).toBe('https://store.test/big1?X-Amz-Expires=3600')
    img()!.dispatchEvent(new Event('error'))
    await settle()
    // now the original failed too: a file card
    expect(img()).toBeNull()
    expect(document.body.textContent).toContain('shot.webp')
  })

  it('grid tiles show display copies where there are some', async () => {
    show([att('big1', '1.webp', 'image', { width: 3000, height: 2000 }), att('b', '2.webp', 'image', { width: 3000, height: 2000 })])
    await settle()
    const srcs = [...document.querySelectorAll('.tile img')].map((i) => i.getAttribute('src'))
    expect(srcs).toEqual(['https://store.test/big1.display?X-Amz-Expires=3600', 'https://store.test/b?X-Amz-Expires=3600'])
  })

  it('keeps the original where the copy would be softer: a 3x screen, a panorama in a tile, an unknown size', async () => {
    vi.stubGlobal('devicePixelRatio', 3)
    try {
      show([att('big1', 'shot.webp', 'image', { width: 4096, height: 2048 })])
      await settle()
      expect(document.querySelector('.single img')!.getAttribute('src')).toBe('https://store.test/big1?X-Amz-Expires=3600')
    } finally {
      vi.unstubAllGlobals()
    }
    unmount(cmp!)
    cmp = undefined
    show([att('big2', 'pano.webp', 'image', { width: 8000, height: 1000 }), att('big3', 'x.webp', 'image')])
    await settle()
    const srcs = [...document.querySelectorAll('.tile img')].map((i) => i.getAttribute('src'))
    expect(srcs).toEqual(['https://store.test/big2?X-Amz-Expires=3600', 'https://store.test/big3?X-Amz-Expires=3600'])
  })

  it('shows several images in a grid and opens the viewer on the one clicked', async () => {
    show([att('a', '1.webp', 'image'), att('b', '2.webp', 'image'), att('c', '3.webp', 'image'), att('d', '4.webp', 'image')])
    await settle()
    const grid = document.querySelector<HTMLElement>('.grid')!
    expect(grid.style.getPropertyValue('--cols')).toBe('2')
    expect(grid.querySelectorAll('.tile')).toHaveLength(4)
    document.querySelector<HTMLButtonElement>('[aria-label="Open 3.webp"]')!.click()
    await settle()
    const dialog = document.querySelector('[role=dialog]')!
    expect(dialog.getAttribute('aria-label')).toBe('3.webp')
  })

  // #845: the image grows out of its thumbnail, so the thumbnail is hidden while it's open (one image, not two)
  it('the clicked thumbnail is hidden while the viewer shows it, and back after closing', async () => {
    show([att('a', '1.webp', 'image'), att('b', '2.webp', 'image')])
    await settle()
    const tile = document.querySelector<HTMLButtonElement>('[aria-label="Open 2.webp"]')!
    tile.click()
    await settle()
    expect(tile.style.visibility).toBe('hidden')
    expect(document.querySelector<HTMLElement>('[aria-label="Open 1.webp"]')!.style.visibility).not.toBe('hidden')
    document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-label="Close"]')!.click()
    await settle()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(tile.style.visibility).not.toBe('hidden')
  })

  it('closing after paging to an image with no thumbnail in view still closes (#845)', async () => {
    const onClose = vi.fn()
    current = [att('a', '1.webp', 'image'), att('b', '2.webp', 'image')]
    cmp = mount(ImageViewer, { target: document.body, props: { images: current, messageId: 'M1', start: 0, onClose, source: () => null } })
    flushSync()
    document.querySelector<HTMLElement>('[role=dialog]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-label="Close"]')!.click()
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  describe('the shrink back (#845 review)', () => {
    const shrinks: Element[] = []
    beforeEach(() => {
      shrinks.length = 0
      ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: Element, k: Keyframe[]) {
        if (k.length === 2 && String(k[1].scale ?? '') !== '1 1' && k[0].scale === '1 1') shrinks.push(this)
        return { cancel() {}, finished: Promise.resolve() }
      }
    })
    afterEach(() => {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    })
    const thumbAt = (r: DOMRect, list?: HTMLElement) => {
      const t = document.createElement('button')
      t.getBoundingClientRect = () => r
      ;(list ?? document.body).append(t)
      return t
    }
    async function openViewer(source: HTMLElement) {
      const onClose = vi.fn()
      current = [att('a', '1.webp', 'image')]
      cmp = mount(ImageViewer, { target: document.body, props: { images: current, messageId: 'M1', start: 0, onClose, source: () => source } })
      flushSync()
      await settle()
      const img = document.querySelector<HTMLImageElement>('[role=dialog] img')!
      img.getBoundingClientRect = () => new DOMRect(100, 100, 800, 600)
      img.dispatchEvent(new Event('load'))
      flushSync()
      return { img, onClose }
    }
    const closeBtn = () => document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-label="Close"]')!

    it('shrinks into a thumbnail in view', async () => {
      const { img, onClose } = await openViewer(thumbAt(new DOMRect(10, 10, 100, 80)))
      closeBtn().click()
      await settle()
      expect(shrinks).toContain(img)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('zoomed in, it just goes (its zoom would throw the shrink off)', async () => {
      const { onClose } = await openViewer(thumbAt(new DOMRect(10, 10, 100, 80)))
      document.querySelector<HTMLElement>('[role=dialog]')!.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
      flushSync()
      closeBtn().click()
      await settle()
      expect(shrinks).toHaveLength(0)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('a thumbnail scrolled out of its list (under the header) gets a plain exit', async () => {
      const list = document.createElement('div')
      list.style.overflowY = 'auto'
      list.getBoundingClientRect = () => new DOMRect(0, 200, 800, 400)
      document.body.append(list)
      const { onClose } = await openViewer(thumbAt(new DOMRect(10, 100, 100, 80), list))
      closeBtn().click()
      await settle()
      expect(shrinks).toHaveLength(0)
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  // #289: a spoiler shows blurred under a cover until clicked; then it's the file as usual
  it('a spoiler image is blurred until clicked, and only then opens the viewer', async () => {
    show([att('a', 'ending.webp', 'image', { spoiler: true }), att('b', 'cat.webp', 'image')])
    await settle()
    const tile = document.querySelector<HTMLButtonElement>('[aria-label="Show spoiler: ending.webp"]')!
    expect(tile.classList.contains('covered')).toBe(true)
    expect(tile.textContent).toContain('Spoiler')
    expect(tile.querySelector('img')!.getAttribute('alt')).toBe('')
    // the viewer from the other image doesn't page onto the hidden one
    document.querySelector<HTMLButtonElement>('[aria-label="Open cat.webp"]')!.click()
    await settle()
    expect(document.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBe('cat.webp')
    expect(document.querySelectorAll('[role=dialog] img').length).toBeLessThanOrEqual(1)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await settle()
    // first click reveals, it doesn't open
    tile.click()
    await settle()
    expect(tile.classList.contains('covered')).toBe(false)
    expect(tile.getAttribute('aria-label')).toBe('Open ending.webp')
    expect(tile.querySelector('img')!.getAttribute('alt')).toBe('ending.webp')
    tile.click()
    await settle()
    expect(document.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBe('ending.webp')
  })

  it('a spoiler file card is covered and out of reach until clicked', async () => {
    show([att('f', 'plot.pdf', 'file', { spoiler: true }), att('g', 'menu.pdf', 'file')])
    await settle()
    const boxes = [...document.querySelectorAll<HTMLElement>('.file-box')]
    // Svelte sets `inert` as a property where the DOM has one (jsdom doesn't reflect it)
    const inert = (b: HTMLElement) => { const el = b.querySelector<HTMLElement>('.spoiler-content')!; return el.hasAttribute('inert') || el.inert === true }
    expect(inert(boxes[0])).toBe(true)
    expect(boxes[0].querySelector('.blurred')).not.toBeNull()
    expect(boxes[1].querySelector('.spoiler-cover')).toBeNull()
    expect(inert(boxes[1])).toBe(false)
    boxes[0].querySelector<HTMLButtonElement>('[aria-label="Show spoiler: plot.pdf"]')!.click()
    await settle()
    expect(boxes[0].querySelector('.spoiler-cover')).toBeNull()
    expect(inert(boxes[0])).toBe(false)
    expect(boxes[0].querySelector('[aria-label="Download plot.pdf"]')).not.toBeNull()
  })

  it('plays a video in the clip player, audio in an audio player', async () => {
    show([att('v', 'clip.mp4', 'video', { width: 1280, height: 720 }), att('s', 'song.mp3', 'audio')])
    await settle()
    expect(document.querySelector('[aria-label="Video player"]')).not.toBeNull()
    expect(document.querySelector('audio')!.getAttribute('src')).toBe('https://store.test/s?X-Amz-Expires=3600')
  })

  it('shows other files as cards with their size, and saves one by name', async () => {
    show([att('f', 'report.pdf', 'file', { size: 1.4 * 1024 * 1024 })])
    expect(document.querySelector('.card .name')!.textContent).toBe('report.pdf')
    expect(document.querySelector('.card .size')!.textContent).toBe('1.4 MB')
    expect(document.querySelector('.warn')).toBeNull()
    document.querySelector<HTMLButtonElement>('[aria-label="Download report.pdf"]')!.click()
    await settle()
    expect(calls.find((c) => c.cmd === 'save_attachment')!.args).toMatchObject({ attachmentId: 'f', name: 'report.pdf' })
  })

  it('a file card shows how far it has saved, cancels, and says Saved (#205)', async () => {
    let finish: (v: string | null) => void = () => {}
    saveAnswer = () => new Promise((r) => (finish = r))
    show([att('f', 'world.zip', 'file', { size: 300 * 1024 * 1024 })])
    document.querySelector<HTMLButtonElement>('[aria-label="Download world.zip"]')!.click()
    await settle()
    downloads.progress({ key: 'file:f', received: 42, total: 100 })
    flushSync()
    const button = document.querySelector<HTMLButtonElement>('.card .download')!
    expect(button.textContent?.trim()).toBe('42% · Cancel')
    expect(button.getAttribute('aria-label')).toBe('Cancel download of world.zip, 42%')
    expect(button.querySelector('.ring')).not.toBeNull()
    button.click()
    await settle()
    expect(calls.filter((c) => c.cmd === 'cancel_download').map((c) => c.args)).toEqual([{ key: 'file:f' }])
    finish(null)
    await settle()
    expect(button.textContent?.trim()).toBe('Download')
    // and again, to the end
    button.click()
    await settle()
    downloads.progress({ key: 'file:f', received: 0, total: null })
    flushSync()
    expect(button.textContent?.trim()).toBe('Cancel')
    expect(button.querySelector('.ring')!.classList.contains('spin')).toBe(true)
    finish('/home/kim/Downloads/world.zip')
    await settle()
    expect(button.textContent?.trim()).toBe('Saved')
    expect(button.getAttribute('aria-label')).toBe('Saved world.zip')
    // Show in folder (#333) reveals where it went
    const folder = document.querySelector<HTMLButtonElement>('.card .folder')!
    expect(folder.textContent?.trim()).toBe('Show in folder')
    folder.click()
    await settle()
    expect(calls.filter((c) => c.cmd === 'reveal_path').map((c) => c.args)).toEqual([{ path: '/home/kim/Downloads/world.zip' }])
  })

  it('Show in folder keeps Saved up while the pointer is on it, then goes with it (#333)', async () => {
    vi.useFakeTimers()
    try {
      show([att('f', 'report.pdf', 'file')])
      document.querySelector<HTMLButtonElement>('[aria-label="Download report.pdf"]')!.click()
      await vi.runAllTicks(); await settle()
      const folder = () => document.querySelector<HTMLButtonElement>('.card .folder')
      folder()!.dispatchEvent(new PointerEvent('pointerenter'))
      vi.advanceTimersByTime(60_000)
      flushSync()
      expect(folder()).not.toBeNull()
      folder()!.dispatchEvent(new PointerEvent('pointerleave'))
      vi.advanceTimersByTime(60_000)
      flushSync()
      expect(folder()).toBeNull()
      expect(document.querySelector('.card .download')!.textContent?.trim()).toBe('Download')
    } finally {
      vi.useRealTimers()
    }
  })

  it('an audio file and a video file offer Show in folder once saved (#333)', async () => {
    show([att('s', 'song.mp3', 'audio'), att('v', 'match.mp4', 'video')])
    document.querySelector<HTMLButtonElement>('[aria-label="Download song.mp3"]')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('.audio .folder')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('button.clip-dl')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('.video button.clip-dl-folder')!.click()
    await settle()
    expect(calls.filter((c) => c.cmd === 'reveal_path')).toHaveLength(2)
  })

  it('a video file shows its progress on the player\'s download icon (#205)', async () => {
    saveAnswer = () => new Promise(() => {})
    show([att('v', 'match.mp4', 'video')])
    const icon = document.querySelector<HTMLButtonElement>('button.clip-dl')!
    icon.click()
    await settle()
    downloads.progress({ key: 'file:v', received: 1, total: 4 })
    flushSync()
    expect(icon.getAttribute('aria-label')).toBe('Cancel download, 25%')
  })

  it('warns that a program can run before it is downloaded', () => {
    show([att('x', 'Setup.exe', 'file')])
    expect(document.querySelector('.warn')!.textContent).toContain('This file can run programs on your computer')
  })

  it('a temporary send says when it expires, then Expired with no Download', () => {
    const soon = new Date(Date.now() + 6 * 86_400_000 + 60_000).toISOString()
    show([att('t', 'world.zip', 'file', { expires_at: soon, size: 300 * 1024 * 1024 })])
    expect(document.querySelector('.card .size')!.textContent).toBe('300 MB · expires in 6 days')
    expect(document.querySelector('[aria-label="Download world.zip"]')).not.toBeNull()
    unmount(cmp!)
    show([att('t', 'world.zip', 'file', { expires_at: soon, expired: true })])
    expect(document.querySelector('.expired')!.textContent).toBe('Expired')
    expect(document.querySelector('[aria-label="Download world.zip"]')).toBeNull()
  })

  it('an image that won\'t load becomes a file card', async () => {
    show([att('a', 'broken.webp', 'image')])
    await settle()
    for (let i = 0; i < 2; i++) {
      document.querySelector('.single img')?.dispatchEvent(new Event('error'))
      await settle()
    }
    expect(document.querySelector('.single')).toBeNull()
    expect(document.querySelector('.card .name')!.textContent).toBe('broken.webp')
  })
})

describe('ImageViewer', () => {
  it('moves with the arrows, saves, and closes on Escape', async () => {
    const images = [att('a', '1.webp', 'image'), att('b', '2.webp', 'image')]
    current = images
    const onClose = vi.fn()
    const v = mount(ImageViewer, { target: document.body, props: { images, messageId: 'M1', onClose } })
    flushSync()
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    flushSync()
    expect(dialog.getAttribute('aria-label')).toBe('2.webp')
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    flushSync()
    expect(dialog.getAttribute('aria-label')).toBe('1.webp')
    ;[...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Save image'))!.click()
    await settle()
    expect(calls.find((c) => c.cmd === 'save_attachment')!.args).toMatchObject({ messageId: 'M1', attachmentId: 'a', name: '1.webp' })
    flushSync()
    ;[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Show in folder')!.click()
    await settle()
    expect(calls.filter((c) => c.cmd === 'reveal_path').map((c) => c.args)).toEqual([{ path: '/home/kim/Downloads/report.pdf' }])
    document.querySelector<HTMLButtonElement>('.modal-close')!.click()
    expect(onClose).toHaveBeenCalled()
    unmount(v)
  })
})

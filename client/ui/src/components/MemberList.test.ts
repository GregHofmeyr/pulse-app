// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../lib/testMotion'

const invoke = vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined)
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)

import MemberList from './MemberList.svelte'
import { app, ui } from '../lib/store.svelte'
import { emptyState } from '../lib/state'
import { appearance } from '../lib/appearance.svelte'
import { motion } from '../lib/animate.svelte'
import { closeCard, profileUi } from '../lib/profileCard.svelte'
import { reactiveProps } from '../lib/testProps.svelte'
import { resetDeadlockRanks } from '../lib/deadlock.svelte'

const A = 'a'.repeat(64)
const S = 'b'.repeat(64)
const url = (h: string) => `pulse-media://localhost/${h}`
// a list's still is the server's 96 px copy
const small = (h: string) => `${url(h)}/96`
const alex = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: A, avatar_still: S, style: { font: 'fredoka', colors: ['#ffc4a3'] } }

let cmp: ReturnType<typeof mount> | undefined
const onMessage = vi.fn()
beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue(undefined)
  onMessage.mockReset()
  profileUi.rename = null
  appearance.showNameStyles = true
  motion.streaming = false
  window.dispatchEvent(new Event('focus'))
  closeCard()
  resetDeadlockRanks()
  app.state = { ...emptyState(), me: alex, members: { S1: [{ user: alex, nickname: null }, { user: sam, nickname: 'Sammy' }] } } as never
  cmp = mount(MemberList, { target: document.body, props: { serverId: 'S1', onMessage } })
  flushSync()
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
  closeCard()
})
const row = (n: number) => document.querySelectorAll<HTMLElement>('.members .row')[n]

describe('MemberList: the card (#182)', () => {
  const samRow = () => [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.textContent?.includes('Sammy'))!
  const ROW = { left: 800, right: 1000, top: 100, bottom: 144, width: 200, height: 44, x: 800, y: 100, toJSON() {} } as DOMRect

  it('a click on the row background opens their card, as the name and avatar do; again closes it', () => {
    samRow().click()
    flushSync()
    expect(profileUi.card?.userId).toBe('U2')
    samRow().click()
    flushSync()
    expect(profileUi.card).toBeNull()
  })

  it("a click on the row's message button doesn't", () => {
    samRow().querySelector<HTMLButtonElement>('button.msg')!.click()
    flushSync()
    expect(profileUi.card).toBeNull()
    expect(onMessage).toHaveBeenCalledWith('U2')
  })

  it('opened from the name or avatar, the card sits beside the whole row, not over the avatar column', () => {
    samRow().getBoundingClientRect = () => ROW
    samRow().querySelector<HTMLButtonElement>('.who button.name')!.click()
    flushSync()
    expect(profileUi.card?.anchor).toEqual(ROW)
    // the name is still what it toggles on and gives focus back to
    expect(profileUi.card?.opener).toBe(samRow().querySelector('.who button.name'))
    closeCard()
    samRow().querySelector<HTMLButtonElement>('button.avbtn')!.click()
    flushSync()
    expect(profileUi.card?.anchor).toEqual(ROW)
  })
})

describe('MemberList', () => {
  it('rows use Name and Avatar', () => {
    const r = row(1)
    const name = r.querySelector<HTMLElement>('.name')!
    expect(name.textContent).toBe('Sammy')
    expect(name.getAttribute('style')).toContain('Fredoka')
    expect(name.getAttribute('style')).toContain('rgb(255, 196, 163)')
    const img = r.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    flushSync()
    expect(img.getAttribute('src')).toBe(small(S))
    name.click()
    flushSync()
    expect(profileUi.card).toMatchObject({ userId: 'U2', serverId: 'S1' })
  })
  it('the avatar animates while the pointer is over its row', () => {
    const r = row(1)
    const img = r.querySelector('img')!
    FakeIntersectionObserver.set(img, true)
    flushSync()
    r.dispatchEvent(new Event('pointerenter'))
    flushSync()
    expect(img.getAttribute('src')).toBe(url(A))
    r.dispatchEvent(new Event('pointerleave'))
    flushSync()
    expect(img.getAttribute('src')).toBe(small(S))
  })
  it('a profile change restyles the row live', () => {
    app.state = { ...app.state, members: { S1: [app.state.members.S1[0], { user: { ...sam, style: { font: null, colors: ['#a3d8ff'] } }, nickname: 'Sammy' }] } }
    flushSync()
    expect(row(1).querySelector('.name')!.getAttribute('style')).toContain('rgb(163, 216, 255)')
  })

  it('shows the name that applies, with the display name small under a nickname, never the username (#47)', () => {
    app.state = { ...app.state, members: { S1: [app.state.members.S1[0], { user: { ...sam, display_name: 'Sam 🎸' }, nickname: 'Sammy' }] } }
    flushSync()
    expect(row(1).querySelector('.name')!.textContent).toBe('Sammy')
    expect(row(1).querySelector('small')!.textContent).toBe('Sam 🎸')
    expect(row(1).textContent).not.toContain('sam')
    // no nickname: the display name, nothing small
    app.state = { ...app.state, members: { S1: [app.state.members.S1[0], { user: { ...sam, display_name: 'Sam 🎸' }, nickname: null }] } }
    flushSync()
    expect(row(1).querySelector('.name')!.textContent).toBe('Sam 🎸')
    expect(row(1).querySelector('small')).toBeNull()
    // your private nickname for them, when they have no server nickname
    app.state = { ...app.state, privateNicks: { U2: 'Bestie' } }
    flushSync()
    expect(row(1).querySelector('.name')!.textContent).toBe('Bestie')
    expect(row(1).querySelector('small')!.textContent).toBe('Sam 🎸')
  })
})

describe('MemberList status dots (#169)', () => {
  const people = (samStatus: string, samOnline: boolean) =>
    ({ U1: { user: alex, online: true, last_seen_at: null, status: 'online' }, U2: { user: sam, online: samOnline, last_seen_at: null, status: samStatus } }) as never
  const dot = (n: number) => row(n).querySelector('.av .pres')

  it('each avatar has its person\'s dot, from presenceOf', () => {
    app.state = { ...app.state, people: people('dnd', true) }
    flushSync()
    expect(dot(0)!.classList.contains('online')).toBe(true)
    expect(dot(1)!.classList.contains('dnd')).toBe(true)
    expect(dot(1)!.getAttribute('aria-label')).toBe('Do Not Disturb')
    app.state = { ...app.state, people: people('offline', false) }
    flushSync()
    expect(dot(1)!.classList.contains('offline')).toBe(true)
  })

  it('your own dot follows your status (Invisible is yours alone)', () => {
    app.state = { ...app.state, people: people('online', true), myStatus: { status: 'invisible', dnd_until: null } }
    flushSync()
    // you're under Offline then (#170), where everyone else sees you
    const mine = [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.querySelector('.name')!.textContent === 'alex')!
    expect(mine.querySelector('.pres')!.getAttribute('aria-label')).toBe('Invisible')
  })

  it('never draws someone else as Invisible, whatever the server says (#171)', () => {
    app.state = { ...app.state, people: people('invisible', false) }
    flushSync()
    const samRow = [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.textContent?.includes('Sammy'))!
    expect(samRow.querySelector('.pres')!.classList.contains('offline')).toBe(true)
    expect(document.querySelector('.members .pres.invisible')).toBeNull()
  })
})

describe('MemberList Online and Offline sections (#170)', () => {
  const kim = { ...alex, id: 'U3', username: 'kim', display_name: 'kim' }
  const jo = { ...alex, id: 'U4', username: 'jo', display_name: 'jo' }
  const p = (user: object, status: string) => ({ user, online: status !== 'offline', last_seen_at: null, status })
  const labels = () => [...document.querySelectorAll('.members .label')].map((l) => l.textContent?.trim())
  const section = (name: string) => [...document.querySelectorAll<HTMLElement>('.members .row')].filter((r) => r.dataset.section === name).map((r) => r.querySelector('.name')!.textContent)

  it('Online (DND included) above Offline, each with its count; offline rows dimmed', () => {
    app.state = {
      ...app.state,
      members: { S1: [{ user: jo, nickname: null }, { user: alex, nickname: null }, { user: sam, nickname: 'Sammy' }, { user: kim, nickname: null }] },
      people: { U1: p(alex, 'online'), U2: p(sam, 'dnd'), U3: p(kim, 'offline'), U4: p(jo, 'offline') },
    } as never
    flushSync()
    expect(labels()).toEqual(['Online — 2', 'Offline — 2'])
    expect(section('online')).toEqual(['alex', 'Sammy'])
    expect(section('offline')).toEqual(['jo', 'kim'])
    // the headings sit above their rows
    const all = [...document.querySelectorAll('.members .label, .members .row')].map((e) => e.classList.contains('label') ? e.textContent?.trim() : e.querySelector('.name')!.textContent)
    expect(all).toEqual(['Online — 2', 'alex', 'Sammy', 'Offline — 2', 'jo', 'kim'])
    for (const r of document.querySelectorAll<HTMLElement>('.members .row')) expect(r.classList.contains('off')).toBe(r.dataset.section === 'offline')
  })

  it('someone sent as offline (Invisible, or hiding from you) is under Offline; a section with nobody has no heading', () => {
    app.state = { ...app.state, people: { U1: p(alex, 'online'), U2: p(sam, 'invisible') } } as never
    flushSync()
    expect(labels()).toEqual(['Online — 1', 'Offline — 1'])
    expect(section('offline')).toEqual(['Sammy'])
    app.state = { ...app.state, people: { U1: p(alex, 'online'), U2: p(sam, 'online') } } as never
    flushSync()
    expect(labels()).toEqual(['Online — 2'])
  })

  it('a status change moves them live', () => {
    app.state = { ...app.state, people: { U1: p(alex, 'online'), U2: p(sam, 'online') } } as never
    flushSync()
    expect(section('online')).toEqual(['alex', 'Sammy'])
    app.state = { ...app.state, people: { ...app.state.people, U2: p(sam, 'offline') } } as never
    flushSync()
    expect(section('offline')).toEqual(['Sammy'])
  })
})

describe('MemberList row menu (#113)', () => {
  const menu = () => document.querySelector<HTMLElement>('[role=menu]')
  const items = () => [...document.querySelectorAll<HTMLElement>('[role=menu] [data-item]')]
  const ids = () => items().map((i) => i.dataset.item)
  const label = (id: string) => document.querySelector(`[role=menu] [data-item="${id}"]`)!.textContent
  const pickItem = (id: string) => {
    document.querySelector<HTMLElement>(`[role=menu] [data-item="${id}"]`)!.click()
    flushSync()
  }
  const rightClick = (el: Element) => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }))
    flushSync()
  }
  const key = (el: Element, k: string, init: KeyboardEventInit = {}) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
    flushSync()
  }

  it('right-click on a row opens its menu: profile, message, server and private nickname (#137)', () => {
    rightClick(row(1))
    expect(menu()).not.toBeNull()
    expect(menu()!.getAttribute('aria-label')).toBe('Actions for Sammy')
    expect(ids()).toEqual(['profile', 'message', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
    expect(label('private-nick')).toBe('Set private nickname')
    expect(label('profile')).toBe('View profile')
    expect(label('message')).toBe('Message')
    expect(label('nick')).toBe('Change server nickname')
    expect(document.activeElement).toBe(items()[0])
  })

  it('no reset items; with a private nickname set it says Change (#137)', () => {
    app.state = { ...app.state, privateNicks: { U2: 'Bestie' } }
    flushSync()
    rightClick(row(1))
    expect(ids()).toEqual(['profile', 'message', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
    expect(label('private-nick')).toBe('Change private nickname')
  })

  it('Notify me when they go live, and back (#60)', () => {
    rightClick(row(1))
    expect(label('live-notify')).toBe('Notify me when they go live')
    pickItem('live-notify')
    expect(invoke.mock.calls.filter(([c]) => c === 'set_live_notify').map(([, a]) => a)).toEqual([{ userId: 'U2', on: true }])
    expect(menu()).toBeNull()
    app.state = { ...app.state, liveNotify: ['U2'] }
    flushSync()
    rightClick(row(1))
    expect(label('live-notify')).toBe('Stop notifying me when they go live')
    pickItem('live-notify')
    expect(invoke.mock.calls.filter(([c]) => c === 'set_live_notify').at(-1)![1]).toEqual({ userId: 'U2', on: false })
  })

  it('Appear offline to them, and back (#45)', () => {
    rightClick(row(1))
    expect(label('appear-offline')).toBe('Appear offline to them')
    pickItem('appear-offline')
    expect(invoke.mock.calls.filter(([c]) => c === 'set_appear_offline').map(([, a]) => a)).toEqual([{ userId: 'U2', hidden: true }])
    expect(menu()).toBeNull()
    app.state = { ...app.state, appearOfflineTo: ['U2'] }
    flushSync()
    rightClick(row(1))
    expect(label('appear-offline')).toBe('Stop appearing offline to them')
    pickItem('appear-offline')
    expect(invoke.mock.calls.filter(([c]) => c === 'set_appear_offline').at(-1)![1]).toEqual({ userId: 'U2', hidden: false })
  })

  it('your own row: profile and your server nickname, no message', () => {
    rightClick(row(0))
    expect(ids()).toEqual(['profile', 'nick'])
  })

  it('each item does what it says', () => {
    rightClick(row(1))
    pickItem('nick')
    expect(profileUi.rename).toEqual({ kind: 'server', userId: 'U2', serverId: 'S1' })
    expect(menu()).toBeNull()

    rightClick(row(1))
    pickItem('private-nick')
    expect(profileUi.rename).toEqual({ kind: 'private', userId: 'U2' })
    expect(menu()).toBeNull()

    rightClick(row(1))
    pickItem('message')
    expect(onMessage).toHaveBeenCalledWith('U2')
    expect(menu()).toBeNull()

    rightClick(row(1))
    pickItem('profile')
    expect(profileUi.card).toMatchObject({ userId: 'U2', serverId: 'S1' })
    expect(menu()).toBeNull()
  })

  it('the keyboard: ContextMenu or Shift+F10 on the name opens it, arrows wrap, Esc and Tab close and return focus', () => {
    const name = row(1).querySelector<HTMLElement>('.name')!
    name.focus()
    key(name, 'F10', { shiftKey: true })
    expect(menu()).not.toBeNull()
    key(document.activeElement!, 'Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(name)
    key(name, 'ContextMenu')
    const list = items()
    expect(document.activeElement).toBe(list[0])
    key(document.activeElement!, 'ArrowUp')
    expect(document.activeElement).toBe(list[list.length - 1])
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(list[0])
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(list[1])
    key(document.activeElement!, 'End')
    expect(document.activeElement).toBe(list[list.length - 1])
    key(document.activeElement!, 'Home')
    expect(document.activeElement).toBe(list[0])
    key(document.activeElement!, 'Tab')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(name)
  })

  it('Enter picks the focused item once', () => {
    const name = row(1).querySelector<HTMLElement>('.name')!
    name.focus()
    key(name, 'ContextMenu')
    key(document.activeElement!, 'ArrowDown')
    key(document.activeElement!, 'Enter')
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(menu()).toBeNull()
  })

  it('a click outside closes it', async () => {
    rightClick(row(1))
    await new Promise((r) => setTimeout(r, 0))
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    flushSync()
    expect(menu()).toBeNull()
  })

  describe('server mute and deafen (#144)', () => {
    const held = (muted_by: string | null, deafened_by: string | null, user = 'U2') => {
      app.state = { ...app.state, serverVoice: { S1: { [user]: { server_id: 'S1', user_id: user, muted_by, deafened_by } } } }
      flushSync()
    }
    const tip = (id: string) => document.querySelector(`[role=menu] [data-item="${id}"]`)!.getAttribute('data-tip')
    const inLounge = () => {
      app.state = {
        ...app.state,
        channels: { V1: { id: 'V1', server_id: 'S1', kind: 'voice', name: 'Lounge', position: 0 } },
        voice: { V1: [{ user_id: 'U2', flags: { muted: false, deafened: false } }] },
      } as never
      flushSync()
    }

    it('someone out of voice with nothing held: no server voice items', () => {
      rightClick(row(1))
      expect(ids()).toEqual(['profile', 'message', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
    })

    it('server muted while out of voice: Server unmute, saying who did it, as in the voice menu', () => {
      held('U1', null)
      rightClick(row(1))
      expect(ids()).toEqual(['profile', 'message', 'server-mute', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
      expect(label('server-mute')).toBe('Server unmute')
      expect(tip('server-mute')).toBe('Server muted by alex')
      pickItem('server-mute')
      expect(invoke).toHaveBeenCalledWith('server_voice', { serverId: 'S1', userId: 'U2', mute: false, deafen: null })
      expect(menu()).toBeNull()
    })

    it('server deafened while out of voice: Server undeafen', () => {
      held(null, 'U1')
      rightClick(row(1))
      expect(ids()).toEqual(['profile', 'message', 'server-deafen', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
      expect(label('server-deafen')).toBe('Server undeafen')
      expect(tip('server-deafen')).toBe('Server deafened by alex')
      pickItem('server-deafen')
      expect(invoke).toHaveBeenCalledWith('server_voice', { serverId: 'S1', userId: 'U2', mute: null, deafen: false })
    })

    it("in this server's voice: Server mute and Server deafen, as in the voice menu (Disconnect stays there)", () => {
      inLounge()
      rightClick(row(1))
      expect(ids()).toEqual(['profile', 'message', 'server-mute', 'server-deafen', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
      expect(label('server-mute')).toBe('Server mute')
      expect(tip('server-mute')).toBeNull()
    })

    it('never on your own row, even held (someone else has to undo it)', () => {
      held('U2', 'U2', 'U1')
      rightClick(row(0))
      expect(ids()).toEqual(['profile', 'nick'])
    })

    it('a refusal is a toast, not the call box line (#147)', async () => {
      invoke.mockImplementation(async (cmd: unknown) => {
        if (cmd === 'server_voice') throw "they aren't in this server's voice"
      })
      held('U1', null)
      rightClick(row(1))
      pickItem('server-mute')
      await new Promise((r) => setTimeout(r, 0))
      expect(ui.notice).toContain("they aren't in this server's voice")
    })
  })
})

// #238: a big server's list draws its first rows with the switch, the rest just after that first frame
describe('MemberList: drawn incrementally', () => {
  const afterFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(() => setTimeout(r))))
  const many = (server: string, n: number) => Array.from({ length: n }, (_, i) => ({ user: { ...alex, id: `${server}-U${i}`, username: `kim${i}`, display_name: `kim ${i}` }, nickname: null }))
  const rows = () => document.querySelectorAll('.members .row').length
  const later = () => document.querySelector<HTMLElement>('.members .later')?.style.height ?? null

  it('the first 30 rows, the rest held at their height, then all of them; again on a switch', async () => {
    unmount(cmp!)
    app.state = { ...emptyState(), me: alex, members: { S1: many('S1', 50), S2: many('S2', 40) } } as never
    const props = reactiveProps({ serverId: 'S1', onMessage })
    cmp = mount(MemberList, { target: document.body, props })
    flushSync()
    expect(rows()).toBe(30)
    expect(later()).toBe(`${20 * 44}px`)
    expect(document.querySelector('.label')!.textContent).toContain('50') // the count is the whole list's
    await afterFrame()
    expect(rows()).toBe(50)
    expect(later()).toBeNull()
    props.serverId = 'S2'
    flushSync()
    expect(rows()).toBe(30)
    await afterFrame()
    expect(rows()).toBe(40)
  })
})

describe('MemberList: Listening to (#275)', () => {
  it("someone's song takes the line under their name, with Spotify's icon at the row's end; gone, the name clip is back", () => {
    const samRow = () => [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.textContent?.includes('Sammy'))!
    expect(samRow().querySelector('.name-clip')?.textContent).toBe('sam')
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online', listening: { title: 'Song', artist: 'The Band', album: null, spotify_id: null, art: null } } } }
    flushSync()
    expect(samRow().querySelector('.listening-line')?.textContent).toBe('Listening to Song · The Band')
    expect(samRow().querySelector('.name-clip')).toBeNull()
    expect(samRow().querySelector('.sp .spotify-icon')).not.toBeNull()
    // another player (#322): a generic icon named for it, never Spotify's
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online', listening: { title: 'Song', artist: 'Jo', album: 'Album', spotify_id: null, art: null, player: 'tidal' } } } }
    flushSync()
    expect(samRow().querySelector('.sp .spotify-icon')).toBeNull()
    expect(samRow().querySelector('.sp .player-icon')?.getAttribute('data-tip')).toBe('Tidal')
    expect(samRow().querySelector('.listening-line')?.getAttribute('data-tip')).toBe('Listening to Song · Jo on Tidal')
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online' } } }
    flushSync()
    expect(samRow().querySelector('.listening-line')).toBeNull()
    expect(samRow().querySelector('.name-clip')?.textContent).toBe('sam')
  })
})

describe('MemberList: Playing (#392)', () => {
  it("the game someone plays takes the line under their name, over their song; a custom status still comes first", () => {
    const samRow = () => [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.textContent?.includes('Sammy'))!
    const listening = { title: 'Song', artist: 'The Band', album: null, spotify_id: null, art: null }
    const playing = { name: 'Space Game', steam_app_id: 570, started_at: null, art: null }
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online', listening, playing } } }
    flushSync()
    const line = samRow().querySelector<HTMLElement>('[data-playing-line]')!
    expect(line.textContent).toBe('Playing Space Game')
    expect(line.dataset.tip).toBe('Playing Space Game')
    expect(samRow().querySelector('.listening-line')).toBeNull()
    expect(samRow().querySelector('.sp')).toBeNull()
    expect(samRow().querySelector('.name-clip')).toBeNull()
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online', playing, custom_status: { text: 'Busy', emoji: null } } } }
    flushSync()
    expect(samRow().querySelector('[data-playing-line]')).toBeNull()
    expect(samRow().querySelector('.custom-status')).not.toBeNull()
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online' } } }
    flushSync()
    expect(samRow().querySelector('[data-playing-line]')).toBeNull()
    expect(samRow().querySelector('.name-clip')?.textContent).toBe('sam')
  })
})

describe('MemberList: custom status (#152)', () => {
  it('one muted line under the name, cut to fit, the whole text in its tooltip; plain text, never markup', () => {
    const samRow = () => [...document.querySelectorAll<HTMLElement>('.members .row')].find((r) => r.textContent?.includes('Sammy'))!
    const text = '<b>Gaming</b> with **everyone** for a very long time indeed'
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online', custom_status: { text, emoji: null } } } }
    flushSync()
    const line = samRow().querySelector<HTMLElement>('.who .custom-status')!
    expect(line.textContent?.trim()).toBe(text)
    expect(line.querySelector('b')).toBeNull()
    expect(line.dataset.tip).toBe(text)
    expect(samRow().querySelector('.name-clip')).toBeNull()
    // gone (the server sends none to someone they look offline to): the name clip is back
    app.state = { ...app.state, people: { U2: { user: sam, online: true, last_seen_at: null, status: 'online' } } }
    flushSync()
    expect(samRow().querySelector('.custom-status')).toBeNull()
    expect(samRow().querySelector('.name-clip')?.textContent).toBe('sam')
  })
})

describe('MemberList: Deadlock ranks (#390)', () => {
  it("asks for the server's ranks and shows a badge after the name of those who have one", async () => {
    expect(invoke).toHaveBeenCalledWith('deadlock_ranks', { serverId: 'S1' })
    const { deadlockRanks } = await import('../lib/deadlock.svelte')
    deadlockRanks.S1 = { U2: { badge: 83, tier: 8, subrank: 3, name: 'Oracle', image: { hash: A, width: 32, height: 32 } } }
    flushSync()
    const badges = document.querySelectorAll<HTMLImageElement>('[data-deadlock-rank]')
    expect(badges).toHaveLength(1)
    expect(badges[0].closest('.row')!.textContent).toContain('Sammy')
    expect(badges[0].alt).toBe('Deadlock rank Oracle 3')
    expect(badges[0].getAttribute('src')).toBe(url(A))
    delete deadlockRanks.S1
  })
})

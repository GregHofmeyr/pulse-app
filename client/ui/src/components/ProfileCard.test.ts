// @vitest-environment jsdom
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMatchMedia, FakeIntersectionObserver } from '../lib/testMotion'

vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
vi.stubGlobal('matchMedia', fakeMatchMedia(false).matchMedia)
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }))

import { invoke } from '@tauri-apps/api/core'
import ProfileCard from './ProfileCard.svelte'
import ProfileCardPopover, { CARD_HOLD_MS } from './ProfileCardPopover.svelte'
import { app, noteProfileUpdate, PROFILE_STALE_MS, resetState, ui } from '../lib/store.svelte'
import { applyEvent, emptyState } from '../lib/state'
import { closeCard, closeFull, openCard, profileUi } from '../lib/profileCard.svelte'
import { cardVars, THEME_PRESETS } from '../lib/cardTheme'
import { setTheme, setTint } from '../lib/theme.svelte'
import { contrast, luminance, parseHex } from '../lib/color'
import { appearance } from '../lib/appearance.svelte'
import { badgeStore } from '../lib/badges.svelte'
import type { User } from '../lib/protocol/User'
import type { CardProfile } from '../lib/protocol/CardProfile'
import type { ProfileStats } from '../lib/protocol/ProfileStats'
import { DEFAULT_THEME, SKELETON_THEME } from '../lib/cardTheme'

const BANNER = 'c'.repeat(64)
const sam: User = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const alex: User = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const card = (over: Partial<CardProfile> = {}): CardProfile => ({ banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null, ...over })
const stats: ProfileStats = { voice_seconds: 9000, member_since: '2026-10-03T00:00:00Z', top_reaction: null, times_renamed: 0 }

let cmp: ReturnType<typeof mount> | undefined
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd)

beforeEach(() => {
  resetState()
  badgeStore.reset()
  app.state = { ...emptyState(), me: alex, people: { U1: { user: alex, online: true, last_seen_at: null }, U2: { user: sam, online: true, last_seen_at: null } } } as never
  appearance.showNameStyles = true
  closeCard()
  closeFull()
  ui.goTo = null
  vi.mocked(invoke).mockReset()
  vi.mocked(invoke).mockImplementation((async () => undefined) as never)
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = undefined
  document.body.innerHTML = ''
})

function show(props: Record<string, unknown> = {}) {
  cmp = mount(ProfileCard, { target: document.body, props: { user: sam, card: card(), badges: [], stats, serverId: null, ...props } })
  flushSync()
  return document.querySelector('.card') as HTMLElement
}

describe('ProfileCard', () => {
  it('renders each preset theme', () => {
    for (const p of THEME_PRESETS) {
      const el = show({ card: card({ theme_top: p.top, theme_bottom: p.bottom }) })
      expect(el.style.getPropertyValue('--card-top')).toBe(cardVars(p.top, p.bottom)['--card-top'])
      expect(el.style.getPropertyValue('--glow-bottom')).toBe(p.bottom)
      unmount(cmp!)
      cmp = undefined
      document.body.innerHTML = ''
    }
  })

  describe('light card colours (#156)', () => {
    const lum = (c: string) => luminance(parseHex(c)!)
    it('a pastel card is drawn in its colours as picked, with dark text, in a dark app theme too', () => {
      setTheme('dark')
      const el = show({ card: card({ theme_top: '#ffc8e0', theme_bottom: '#ffffff' }) })
      expect(el.style.getPropertyValue('--card-top')).toBe('#ffc8e0')
      expect(el.style.getPropertyValue('--card-bottom')).toBe('#ffffff')
      expect(el.classList.contains('light')).toBe(true)
      expect(lum(el.style.getPropertyValue('--card-text'))).toBeLessThan(0.02)
    })
    it('a dark card keeps light text in a light app theme', () => {
      setTheme('light')
      const el = show({ card: card({ theme_top: '#22325e', theme_bottom: '#0d1430' }) })
      expect(el.classList.contains('light')).toBe(false)
      expect(lum(el.style.getPropertyValue('--card-text'))).toBeGreaterThan(0.8)
      setTheme('dark')
    })
  })

  describe('the glow (#156)', () => {
    it('glows unless its owner turned it off; an older server (no field) means on', () => {
      expect(show().classList.contains('glow')).toBe(true)
      unmount(cmp!)
      cmp = undefined
      expect(show({ card: card({ glow: true }) }).classList.contains('glow')).toBe(true)
      unmount(cmp!)
      cmp = undefined
      expect(show({ card: card({ glow: false }) }).classList.contains('glow')).toBe(false)
    })
  })

  describe('on a light theme (#139)', () => {
    afterEach(() => {
      setTint('plain')
      setTheme('dark')
    })
    const rgbOf = (css: string) => {
      const m = /color: (#[0-9a-f]{6}|rgb\((\d+), (\d+), (\d+)\))/.exec(css)
      if (!m) return null
      if (m[1].startsWith('#')) return m[1]
      return '#' + [m[2], m[3], m[4]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')
    }

    it('the card keeps its colours; a light theme only lifts it, live', () => {
      setTheme('light')
      const el = show({ card: card({ theme_top: '#ffb6d9', theme_bottom: '#ffffff' }) })
      expect(el.style.getPropertyValue('--card-top')).toBe('#ffb6d9')
      expect(el.style.getPropertyValue('--card-lift')).toBe('var(--shadow-2)')
      // white on a white chat would vanish: the border is a darker shade
      expect(el.style.getPropertyValue('--card-border-bottom')).not.toBe('#ffffff')
      setTheme('dark')
      flushSync()
      expect(el.style.getPropertyValue('--card-top')).toBe('#ffb6d9')
      expect(el.style.getPropertyValue('--card-lift')).toBe('0 0 #0000')
    })

    it('a light name colour is made readable on the light card itself', () => {
      setTheme('light')
      const peach = { ...sam, style: { font: null, colors: ['#ffc4a3'] } }
      app.state = { ...app.state, people: { ...app.state.people, U2: { user: peach, online: true, last_seen_at: null } } } as never
      const el = show({ user: peach, card: card({ theme_top: '#ffb6d9', theme_bottom: '#ffffff' }) })
      const color = rgbOf(el.querySelector('.who .name')!.getAttribute('style')!)
      expect(color).not.toBeNull()
      expect(contrast(color!, el.style.getPropertyValue('--card-top'))).toBeGreaterThanOrEqual(4.5)
    })

    it('no glow comes from anything but the card colours (#139: the leftover purple)', () => {
      setTheme('light')
      const el = show({ card: card({ theme_top: '#ffb6d9', theme_bottom: '#ffffff' }) })
      const style = el.getAttribute('style')!
      for (const purple of ['#8a3cff', '#8b9cff', '#4c5bd4']) expect(style).not.toContain(purple)
    })
  })

  it('banner, avatar, name, username · pronouns, bio', () => {
    const el = show({ card: card({ banner_hash: BANNER, pronouns: 'they/them', bio: 'hi **there**' }) })
    expect(el.querySelector('.banner img')!.getAttribute('src')).toContain(BANNER)
    expect(el.querySelector('.av')).not.toBeNull()
    // the card's avatar, 12% bigger since #156, the same on the full profile (#330)
    expect(el.querySelector('.av')!.getAttribute('style')).toContain('90px')
    expect(el.querySelector('.name')!.textContent).toBe('sam')
    expect(el.querySelector('.handle')!.textContent).toBe('@sam · they/them')
    expect(el.querySelector('.bio')!.innerHTML).toContain('<strong>there</strong>')
  })

  it('a custom status (#152) under the handle, in full and as plain text; yours from your own copy; none on the preview', () => {
    app.state = { ...app.state, people: { ...app.state.people, U2: { ...app.state.people.U2, custom_status: { text: '<i>on</i> a break', emoji: '☕' } } } }
    let el = show()
    const line = el.querySelector<HTMLElement>('[data-custom-status]')!
    expect(line.textContent?.trim()).toBe('<i>on</i> a break')
    expect(line.querySelector('i')).toBeNull()
    expect(line.querySelector('img')?.getAttribute('alt')).toBe('☕')
    unmount(cmp!)
    el = show({ preview: true })
    expect(el.querySelector('[data-custom-status]')).toBeNull()
    unmount(cmp!)
    app.state = { ...app.state, myCustomStatus: { current: { text: 'Mine', emoji: null }, until: null, recent: [] } }
    el = show({ user: alex })
    expect(el.querySelector('[data-custom-status]')?.textContent?.trim()).toBe('Mine')
  })

  it('no banner still renders', () => {
    const el = show()
    expect(el.querySelector('.banner img')).toBeNull()
    expect(el.querySelector('.name')!.textContent).toBe('sam')
    expect(el.querySelector('.handle')!.textContent).toBe('@sam')
    expect(el.querySelector('.bio')).toBeNull()
  })

  it('badges row hidden when there are none', () => {
    expect(show().querySelector('.badges')).toBeNull()
    unmount(cmp!)
    cmp = undefined
    // held but not in the showcase: no row
    const held = (key: string, rarity: 'rare' | 'epic' = 'rare') => ({ key, earned_at: '2026-10-03T00:00:00Z', first_earner: false, tier: 1, rarity, first_tiers: [], count: 0, hidden: false, seen: true })
    expect(show({ badges: [held('night_owl')], showcase: [] }).querySelector('.badges')).toBeNull()
    unmount(cmp!)
    cmp = undefined
    const el = show({ badges: [held('night_owl')], showcase: ['night_owl'] })
    expect(el.querySelector('.badges [aria-label="Night Owl"]')).not.toBeNull()
  })

  it('shows the showcase badges, in order, the small size', async () => {
    vi.mocked(invoke).mockImplementation((async (cmd: string) =>
      cmd === 'get_badge_catalogue'
        ? { people: 4, badges: [
            { key: 'ghost', name: 'Ghost', description: '', icon: '👻', hidden: false, hand_given: false, one_of_a_kind: false, stacking: false, unit: 'count', tiers: [{ threshold: 10, rarity: 'rare', holders: 1 }], progress: null, parts: [], art: null, hint: null },
            { key: 'night_owl', name: 'Night Owl', description: '', icon: '🦉', hidden: false, hand_given: false, one_of_a_kind: false, stacking: false, unit: 'count', tiers: [{ threshold: 1, rarity: 'epic', holders: 1 }], progress: null, parts: [], art: null, hint: null },
          ] }
        : undefined) as never)
    const held = (key: string) => ({ key, earned_at: '2026-10-03T00:00:00Z', first_earner: false, tier: 1, rarity: 'rare' as const, first_tiers: [], count: 0, hidden: false, seen: true })
    const el = show({ badges: [held('ghost'), held('night_owl'), held('the_yapper')], showcase: ['night_owl', 'ghost'] })
    await vi.waitFor(() => expect(el.querySelector('.badges')!.textContent).toContain('👻'))
    const shown = [...el.querySelectorAll('.badges .badge-icon')]
    expect(shown).toHaveLength(2)
    expect(shown.map((b) => b.getAttribute('aria-label'))).toEqual(['Night Owl', 'Ghost'])
    expect(shown.every((b) => b.classList.contains('show'))).toBe(true)
  })

  it('shows Member since and Voice from the stats', () => {
    const el = show()
    expect(el.querySelector('.info')!.textContent).toContain('Member since')
    expect(el.querySelector('.info')!.textContent).toContain('Oct 3, 2026')
    expect(el.querySelector('.info')!.textContent).toContain('2.5 h')
  })

  it('shows the Steam completion rate only when they share it (#379)', () => {
    expect(show().querySelector('[data-stat="steam_completion"]')).toBeNull()
    unmount(cmp!)
    const el = show({ stats: { ...stats, steam_completion: 62.5, steam_perfect_games: 2 } })
    // the rate as the value, the perfect games as a second line under it (#727: nothing wraps mid-phrase)
    const row = el.querySelector('[data-stat="steam_completion"]')!
    expect(row.querySelector('dt')!.textContent).toBe('Steam completion')
    expect(row.querySelector('dd')!.firstChild!.textContent).toBe('62.5 %')
    expect(row.querySelector('dd small')!.textContent).toBe('2 perfect games')
  })

  it('shows Steam hours over two weeks only when they share some (#383)', () => {
    expect(show().querySelector('[data-stat="steam_recent"]')).toBeNull()
    unmount(cmp!)
    expect(show({ stats: { ...stats, steam_recent_minutes: 0 } }).querySelector('[data-stat="steam_recent"]')).toBeNull()
    unmount(cmp!)
    const el = show({ stats: { ...stats, steam_recent_minutes: 1290 } })
    expect(el.querySelector('[data-stat="steam_recent"]')!.textContent).toBe('Steam, 2 weeks21.5 h')
  })

  it('profile_card_renders_only_shown_in_order (#727)', () => {
    // a hidden stat's neutral 0 / "" never shows; the rows follow `shown`
    const el = show({ stats: { ...stats, voice_seconds: 0, member_since: '', steam_completion: 50, steam_perfect_games: 1, steam_recent_minutes: 600, shown: ['steam_recent', 'steam_completion'] } })
    expect([...el.querySelectorAll('.info dt')].map((d) => d.textContent)).toEqual(['Steam, 2 weeks', 'Steam completion'])
    expect(el.querySelector('.info')!.textContent).not.toContain('Member since')
    expect(el.querySelector('.info')!.textContent).not.toContain('Voice')
    unmount(cmp!)
    // all hidden: no empty panel
    expect(show({ stats: { ...stats, voice_seconds: 0, member_since: '', shown: [] } }).querySelector('.info')).toBeNull()
    unmount(cmp!)
    // shown but nothing to show yet (no Steam data): no blank row
    expect(show({ stats: { ...stats, shown: ['voice', 'steam_completion'] } }).querySelectorAll('.info dt')).toHaveLength(1)
  })

  it('old_server_without_shown_shows_today_default (#727)', () => {
    const el = show({ stats: { ...stats, steam_completion: 62.5, steam_perfect_games: 2, steam_recent_minutes: 1290 } })
    expect([...el.querySelectorAll('.info dt')].map((d) => d.textContent)).toEqual(['Member since', 'Voice', 'Steam completion', 'Steam, 2 weeks'])
  })

  it('Join (#381): on their Playing panel and in the card\'s right-click menu, even with no nickname items', () => {
    const join = { kind: 'server' as const, app_id: 440, address: '203.0.113.7:27015' }
    app.state = { ...app.state, people: { ...app.state.people, U2: { user: sam, online: true, last_seen_at: null, playing: { name: 'Hat Game', steam_app_id: 440, started_at: null, art: null, join } } } } as never
    const el = show()
    expect(el.querySelector('section.playing button.join')!.textContent).toBe('Join')
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })
    el.querySelector('section.playing')!.dispatchEvent(e)
    flushSync()
    expect(e.defaultPrevented).toBe(true)
    expect(document.querySelector('[role=menu] [data-item="join-game"]')!.textContent).toBe('Join game')
  })

  it("shows In <channel> when they're in voice", () => {
    app.state = {
      ...app.state,
      channels: { V1: { id: 'V1', server_id: 'S1', kind: 'voice', name: 'Lounge', position: 0 } },
      voice: { V1: [{ user_id: 'U2', flags: { muted: false, deafened: false } }], V9: [{ user_id: 'U1', flags: { muted: false, deafened: false } }] },
    } as never
    expect(show().querySelector('.info')!.textContent).toContain('In Lounge')
    unmount(cmp!)
    cmp = undefined
    // a room you can't see (not in your channels) isn't named
    app.state = { ...app.state, channels: {}, } as never
    expect(show().querySelector('.room')).toBeNull()
    unmount(cmp!)
    cmp = undefined
    // nor is a group call (no server), even one you're in
    app.state = {
      ...app.state,
      channels: { G1: { id: 'G1', server_id: null, kind: 'group', name: 'Pals', position: 0 } },
      voice: { G1: [{ user_id: 'U2', flags: { muted: false, deafened: false } }] },
    } as never
    expect(show().querySelector('.room')).toBeNull()
  })

  it('the name keeps their own colour (never a role colour) and their nickname', () => {
    const styled = { ...sam, style: { font: null, colors: ['#ffc4a3'] } }
    app.state = {
      ...app.state,
      people: { ...app.state.people, U2: { user: styled, online: true, last_seen_at: null } },
      members: { S1: [{ user: styled, nickname: 'Sammy' }] },
      roleColors: { S1: { U2: '#a3d8ff' } },
    } as never
    const name = show({ user: styled, serverId: 'S1' }).querySelector('.name')!
    expect(name.textContent).toBe('Sammy')
    expect(name.getAttribute('style')).toContain('rgb(255, 196, 163)')
    expect(name.getAttribute('style')).not.toContain('rgb(163, 216, 255)')
  })

  describe('name layers (#47, #48)', () => {
    const named = { ...sam, display_name: 'Sam 🎸' }
    const inServer = (nickname: string | null, privateNick?: string) => {
      app.state = {
        ...app.state,
        people: { ...app.state.people, U2: { user: named, online: true, last_seen_at: null } },
        members: { S1: [{ user: alex, nickname: null }, { user: named, nickname }] },
        servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
        privateNicks: privateNick ? { U2: privateNick } : {},
      } as never
    }

    it('shows the name that applies, and the username only as @handle', () => {
      inServer('Big Dog', 'Sammy')
      let el = show({ user: named, serverId: 'S1' })
      expect(el.querySelector('.name')!.textContent).toBe('Big Dog')
      expect(el.querySelector('.handle')!.textContent).toBe('@sam')
      unmount(cmp!)
      el = show({ user: named, serverId: null })
      expect(el.querySelector('.name')!.textContent).toBe('Sammy')
      unmount(cmp!)
      inServer(null)
      el = show({ user: named, serverId: null })
      expect(el.querySelector('.name')!.textContent).toBe('Sam 🎸')
      expect(el.querySelector('.msg')!.getAttribute('placeholder')).toBe('Message @Sam 🎸')
    })

    it('no nickname buttons on the card: they live in the right-click menu (#137, owner)', () => {
      inServer('Big Dog', 'Sammy')
      for (const [user, serverId] of [[named, 'S1'], [named, null], [alex, 'S1']] as const) {
        const el = show({ user, serverId })
        expect([...el.querySelectorAll('button, a')].some((b) => /nickname/i.test(b.textContent ?? ''))).toBe(false)
        expect(el.querySelector('.private-nick')).toBeNull()
        unmount(cmp!)
        cmp = undefined
      }
    })

    it('right-click the card: their server nickname and your private one; no View profile or Message, the card is both (#137)', () => {
      inServer('Big Dog')
      const el = show({ user: named, serverId: 'S1' })
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })
      el.querySelector('.who')!.dispatchEvent(e)
      flushSync()
      expect(e.defaultPrevented).toBe(true)
      const ids = () => [...document.querySelectorAll<HTMLElement>('[role=menu] [data-item]')].map((i) => i.dataset.item)
      expect(ids()).toEqual(['invite-server', 'nick', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
      const item = document.querySelector<HTMLElement>('[role=menu] [data-item="private-nick"]')!
      expect(item.textContent).toBe('Set private nickname')
      item.click()
      flushSync()
      expect(profileUi.rename).toEqual({ kind: 'private', userId: 'U2' })
      expect(document.querySelector('[role=menu]')).toBeNull()
    })

    it('right-click the card outside servers: Change nickname (your private one)', () => {
      inServer(null, 'Sammy')
      const el = show({ user: named, serverId: null })
      el.querySelector('.who')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      flushSync()
      const ids = [...document.querySelectorAll<HTMLElement>('[role=menu] [data-item]')].map((i) => i.dataset.item)
      expect(ids).toEqual(['invite-server', 'private-nick', 'live-notify', 'message-sound', 'person-dnd', 'appear-offline', 'hide-game', 'block'])
      expect(document.querySelector('[role=menu] [data-item="private-nick"]')!.textContent).toBe('Change nickname')
    })

    it('appear offline is never a button or a link on the card, only in its right-click menu (#45, owner)', () => {
      inServer('Big Dog')
      for (const [user, serverId] of [[named, 'S1'], [named, null], [alex, null]] as const) {
        const el = show({ user, serverId })
        expect([...el.querySelectorAll('button, a, [role=button], [role=link]')].some((b) => /offline/i.test(b.textContent ?? '') || /offline/i.test(b.getAttribute('aria-label') ?? ''))).toBe(false)
        unmount(cmp!)
        cmp = undefined
      }
    })

    it('no right-click menu in the preview', () => {
      inServer('Big Dog')
      const el = show({ user: named, serverId: 'S1', preview: true })
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      el.querySelector('.who')!.dispatchEvent(e)
      flushSync()
      expect(document.querySelector('[role=menu]')).toBeNull()
      expect(e.defaultPrevented).toBe(false)
    })
  })

  it('the message box sends to the DM and switches to it', async () => {
    const onClose = vi.fn()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'create_dm' ? { id: 'D1', server_id: null, kind: 'dm', name: null, position: 0 } : undefined)) as never)
    const el = show({ onClose })
    const box = el.querySelector('input.msg') as HTMLInputElement
    expect(box.placeholder).toBe('Message @sam')
    box.value = 'hey'
    box.dispatchEvent(new Event('input'))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(calls('send_message')).toHaveLength(1))
    expect(calls('create_dm')[0][1]).toEqual({ userIds: ['U2'] })
    expect(calls('send_message')[0][1]).toMatchObject({ channelId: 'D1', content: 'hey', replyToId: null })
    expect(app.state.pending.D1).toHaveLength(1)
    expect(ui.goTo).toBe('D1')
    expect(onClose).toHaveBeenCalled()
  })

  it('a failed send shows the error and keeps the draft', async () => {
    const onClose = vi.fn()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'create_dm') throw "You can't message sam."
    }) as never)
    const el = show({ onClose })
    const box = el.querySelector('input.msg') as HTMLInputElement
    box.value = 'hey'
    box.dispatchEvent(new Event('input'))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(el.querySelector('[role="alert"]')).not.toBeNull())
    expect(el.querySelector('[role="alert"]')!.textContent).toContain("You can't message sam.")
    expect(box.value).toBe('hey')
    expect(calls('send_message')).toHaveLength(0)
    expect(ui.goTo).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a malicious bio renders inert', () => {
    const el = show({ card: card({ bio: '<img src=x onerror=alert(1)> [click](javascript:alert(1))' }) })
    const bio = el.querySelector('.bio')!
    expect(bio.textContent).toContain('click')
    expect(bio.querySelector('[onerror]')).toBeNull()
    expect([...bio.querySelectorAll('a')].some((a) => /^\s*javascript:/i.test(a.getAttribute('href') ?? ''))).toBe(false)
  })

  it('no message box on your own card or in preview', () => {
    expect(show({ user: alex }).querySelector('input.msg')).toBeNull()
    unmount(cmp!)
    cmp = undefined
    const el = show({ preview: true })
    expect(el.querySelector('input.msg')).toBeNull()
    expect([...el.querySelectorAll('button')].some((b) => b.textContent === 'View full profile')).toBe(false)
  })

  it('View full profile calls openFull', () => {
    const el = show({ serverId: 'S1' })
    const b = [...el.querySelectorAll('button')].find((x) => x.textContent === 'View full profile')!
    b.click()
    expect(profileUi.full).toEqual({ userId: 'U2', serverId: 'S1' })
  })

  it("the quick card's avatar opens the full profile too; the full card's and the preview's don't", () => {
    const el = show({ serverId: 'S1' })
    el.querySelector<HTMLButtonElement>('button.avatar-link')!.click()
    expect(profileUi.full).toEqual({ userId: 'U2', serverId: 'S1' })
    closeFull()
    unmount(cmp!)
    cmp = undefined
    const full = show({ size: 'full' })
    expect(full.querySelector('button.avatar-link')).toBeNull()
    // the full profile's card is drawn like the quick card (#330): the same avatar size
    expect(full.querySelector('.av')!.getAttribute('style')).toContain('90px')
    unmount(cmp!)
    cmp = undefined
    expect(show({ preview: true }).querySelector('button.avatar-link')).toBeNull()
  })

  // #806: the editor's preview plays its name effect briefly too (it rests on WebKitGTK until hovered), as the full card
  // does (#805); the quick card plays it only on hover
  it("the preview's and the full card's names play briefly; the quick card's doesn't play", () => {
    const named = (el: HTMLElement) => el.querySelector('.name')!.classList
    let n = named(show({ preview: true }))
    expect(n.contains('fx-play') && n.contains('fx-brief')).toBe(true)
    unmount(cmp!)
    n = named(show({ size: 'full' }))
    expect(n.contains('fx-play') && n.contains('fx-brief')).toBe(true)
    unmount(cmp!)
    n = named(show())
    expect(n.contains('fx-play') || n.contains('fx-brief')).toBe(false)
  })

  it('your own card (quick and full) has Edit profile; it closes the card and the full profile and asks for Settings → Profile', () => {
    const edit = (el: HTMLElement) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Edit profile')
    expect(edit(show())).toBeUndefined() // someone else's
    unmount(cmp!)
    cmp = undefined
    expect(edit(show({ user: alex, preview: true }))).toBeUndefined()
    unmount(cmp!)
    cmp = undefined
    expect(edit(show({ user: alex, size: 'full' }))).toBeDefined()
    unmount(cmp!)
    cmp = undefined
    profileUi.card = { userId: 'U1', serverId: null, anchor: new DOMRect(), opener: document.body }
    profileUi.full = { userId: 'U1', serverId: null }
    const onClose = vi.fn()
    edit(show({ user: alex, onClose }))!.click()
    expect(profileUi.edit).toBe(true)
    expect(profileUi.card).toBeNull()
    expect(profileUi.full).toBeNull()
  })

  it('your card has Notes (#308): opens your notes (a DM with only you) and closes the card', async () => {
    const onClose = vi.fn()
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'create_dm' ? { id: 'N1', server_id: null, kind: 'dm', name: null, position: 0 } : undefined)) as never)
    const el = show({ user: alex, onClose })
    ;[...el.querySelectorAll<HTMLButtonElement>('.actions button')].find((b) => b.textContent?.trim() === 'Notes')!.click()
    await vi.waitFor(() => expect(ui.goTo).toBe('N1'))
    expect(calls('create_dm')[0][1]).toEqual({ userIds: ['U1'] })
    expect(onClose).toHaveBeenCalled()
  })

  it('the bio is plain text under the name, not a panel', () => {
    const bio = show({ card: card({ bio: 'hello there' }) }).querySelector('.bio')!
    expect(bio.textContent).toContain('hello there')
    expect(bio.classList.contains('panel')).toBe(false)
  })

  it('your quick card groups Edit profile, your status, Badges and Settings in one box', () => {
    const el = show({ user: alex })
    const rows = [...el.querySelectorAll<HTMLButtonElement>('.actions button')]
    expect(rows.map((b) => b.textContent?.trim())).toEqual(['Edit profile', 'Online', 'Badges', 'Notes', 'Settings'])
    // the status row opens your status menu (#45), without Your profile: you're on it
    rows[1].click()
    flushSync()
    const picker = document.querySelector('[role=menu][aria-label="Your status"]')!
    expect(picker).not.toBeNull()
    expect(picker.querySelector('[data-item="profile"]')).toBeNull()
    picker.querySelector<HTMLButtonElement>('[data-item="dnd"]')!.click()
    flushSync()
    document.querySelector<HTMLButtonElement>('[aria-label="Do Not Disturb for"] [role=menuitem]')!.click()
    flushSync()
    expect(calls('set_status')).toHaveLength(1)
    expect(document.querySelector('[role=menu][aria-label="Your status"]')).toBeNull()
    expect(profileUi.full).toBeNull()
    // Badges opens the full profile, where the trophy case is
    rows[2].click()
    expect(profileUi.full).toEqual({ userId: 'U1', serverId: null })
    // your own card needs no separate link: the avatar and Badges open the full profile
    expect([...el.querySelectorAll('button')].some((b) => b.textContent === 'View full profile')).toBe(false)
  })

  it('your status row shows your status and its dot (#45)', () => {
    app.state = { ...app.state, myStatus: { status: 'dnd', dnd_until: null } }
    let row = show({ user: alex }).querySelectorAll<HTMLButtonElement>('.actions button')[1]
    expect(row.textContent?.trim()).toBe('Do Not Disturb')
    expect(row.querySelector('.status.dnd')).not.toBeNull()
    expect(document.querySelector('.ring .pres')!.classList.contains('dnd')).toBe(true)
    unmount(cmp!)
    cmp = undefined
    app.state = { ...app.state, myStatus: { status: 'invisible', dnd_until: null } }
    row = show({ user: alex }).querySelectorAll<HTMLButtonElement>('.actions button')[1]
    expect(row.textContent?.trim()).toBe('Invisible')
    expect(document.querySelector('.ring .pres')!.classList.contains('invisible')).toBe(true)
  })

  it("someone else's card never draws the Invisible dot, whatever the server says of them (#171)", () => {
    // the server sends an Invisible person as offline; even a stray 'invisible' must draw as offline
    for (const status of ['offline', 'invisible']) {
      app.state = { ...app.state, people: { ...app.state.people, U2: { user: sam, online: false, last_seen_at: null, status } } } as never
      show()
      const dot = document.querySelector('.ring .pres')!
      expect(dot.classList.contains('offline')).toBe(true)
      expect(dot.classList.contains('invisible')).toBe(false)
      expect(dot.getAttribute('aria-label')).toBe('Offline')
      expect(document.querySelector('.invisible')).toBeNull()
      unmount(cmp!)
      cmp = undefined
    }
  })

  it('your full card keeps Edit profile and status, without Badges (the trophy case is beside it)', () => {
    const rows = [...show({ user: alex, size: 'full' }).querySelectorAll('.actions button')].map((b) => b.textContent?.trim())
    expect(rows).toEqual(['Edit profile', 'Online', 'Notes', 'Settings'])
  })

  it('Settings on your card opens Settings: the card and the full profile give way (#168)', () => {
    profileUi.card = { userId: 'U1', serverId: null, anchor: new DOMRect(), opener: document.body }
    profileUi.full = { userId: 'U1', serverId: null }
    const settings = [...show({ user: alex }).querySelectorAll<HTMLButtonElement>('.actions button')].find((b) => b.textContent?.trim() === 'Settings')!
    expect(settings.querySelector('svg')).not.toBeNull()
    settings.click()
    expect(profileUi.settings).toBe(true)
    expect(profileUi.card).toBeNull()
    expect(profileUi.full).toBeNull()
    profileUi.settings = false
  })

  it("someone else's card has no actions box", () => {
    const el = show()
    expect(el.querySelector('.actions')).toBeNull()
    expect([...el.querySelectorAll('button')].some((b) => b.textContent === 'View full profile')).toBe(true)
  })
})

describe('ProfileCardPopover', () => {
  const profile = (u: User, c: CardProfile) => ({ user: u, card: c, stats, badges: [], name_archive: [] })

  it('an open card follows a ProfileUpdated', async () => {
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile(sam, card({ bio: 'old' })) : undefined)) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const anchor = document.createElement('button')
    document.body.append(anchor)
    openCard('U2', null, anchor)
    flushSync()
    await vi.waitFor(() => expect(document.querySelector('.bio')?.textContent).toContain('old'))
    const nameBefore = document.querySelector('.card .name')!.getAttribute('style') ?? ''
    const styled = { ...sam, style: { font: 'fredoka', colors: ['#a3d8ff'] } }
    const e = { t: 'ProfileUpdated', d: { user: styled, card: card({ bio: 'new', theme_top: '#8a3cff', theme_bottom: '#ff8a2a' }) } } as const
    noteProfileUpdate(e)
    app.state = applyEvent(app.state, e, 0)
    flushSync()
    await tick()
    expect(document.querySelector('.card .name')!.getAttribute('style')).not.toBe(nameBefore)
    expect(document.querySelector('.card .name')!.getAttribute('style')).toContain('Fredoka')
    expect(document.querySelector('.bio')!.textContent).toContain('new')
    expect((document.querySelector('.card') as HTMLElement).style.getPropertyValue('--glow-top')).toBe('#8a3cff')
    expect(calls('get_profile')).toHaveLength(1)
  })

  it('the popover places itself by the --card-w token (#729)', () => {
    const place = (token: string) => {
      const real = window.getComputedStyle
      const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation(((el: Element, pseudo?: string | null) => {
        const cs = real(el, pseudo)
        return new Proxy(cs, { get: (t, k) => (k === 'getPropertyValue' ? (n: string) => (n === '--card-w' ? token : t.getPropertyValue(n)) : Reflect.get(t, k)) })
      }) as never)
      try {
        vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
        cmp = mount(ProfileCardPopover, { target: document.body })
        profileUi.card = { userId: 'U2', serverId: null, anchor: new DOMRect(600, 0, 100, 20), opener: document.body }
        flushSync()
        return (document.querySelector('.pop') as HTMLElement).style.left
      } finally {
        spy.mockRestore()
        unmount(cmp!)
        cmp = undefined
        closeCard()
        document.body.innerHTML = ''
      }
    }
    // no room to the right of the anchor, so it sits left of it, by the card's width
    expect(place('420px')).toBe(`${600 - 8 - 420}px`)
    expect(place('336px')).toBe(`${600 - 8 - 336}px`)
    expect(place('calc(300px * 1.12)')).toBe(`${600 - 8 - 336}px`) // unreadable: the fallback
  })

  it('shows the user with a skeleton bio while loading', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    openCard('U2', null, document.body)
    flushSync()
    expect(document.querySelector('.card .name')!.textContent).toBe('sam')
    expect(document.querySelector('.skeleton')).not.toBeNull()
  })

  it('an uncached card holds its pop-in a moment (#182): a quick load shows the real card, never a skeleton that then grows', async () => {
    vi.useFakeTimers()
    try {
      let answer: (v: unknown) => void = () => {}
      vi.mocked(invoke).mockImplementation(((cmd: string) => (cmd === 'get_profile' ? new Promise((r) => (answer = r)) : Promise.resolve())) as never)
      cmp = mount(ProfileCardPopover, { target: document.body })
      openCard('U2', null, document.body)
      flushSync()
      const pop = () => document.querySelector<HTMLElement>('.pop')!
      expect(pop().classList.contains('held')).toBe(true)
      expect(pop().classList.contains('grow-in')).toBe(false)
      answer(profile(sam, card({ bio: 'quick' })))
      await vi.advanceTimersByTimeAsync(20)
      flushSync()
      expect(pop().classList.contains('held')).toBe(false)
      expect(pop().classList.contains('grow-in')).toBe(true)
      expect(pop().querySelector('.skeleton')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a slow load shows the skeleton after the hold', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
      cmp = mount(ProfileCardPopover, { target: document.body })
      openCard('U2', null, document.body)
      flushSync()
      expect(document.querySelector('.pop')!.classList.contains('held')).toBe(true)
      await vi.advanceTimersByTimeAsync(CARD_HOLD_MS)
      flushSync()
      expect(document.querySelector('.pop')!.classList.contains('held')).toBe(false)
      expect(document.querySelector('.pop')!.classList.contains('grow-in')).toBe(true)
      expect(document.querySelector('.skeleton')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a cached card is never held', () => {
    app.state = { ...app.state, profiles: { ...app.state.profiles, U2: { user: sam, card: card(), stats, badges: [], showcase: [], name_archive: [], fetchedAt: Date.now() } as never } }
    vi.mocked(invoke).mockImplementation((async () => undefined) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    openCard('U2', null, document.body)
    flushSync()
    expect(document.querySelector('.pop')!.classList.contains('held')).toBe(false)
  })

  it('the loading card has the loaded shape and no one\'s colours: a full banner, a stats placeholder, neutral greys (#173)', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    openCard('U2', null, document.body)
    flushSync()
    const banner = document.querySelector('.card .banner')!
    expect(banner.classList.contains('none')).toBe(false)
    expect(document.querySelectorAll('.skeleton')).toHaveLength(2)
    expect((document.querySelector('.card') as HTMLElement).style.getPropertyValue('--glow-top')).toBe(SKELETON_THEME.top)
    expect(SKELETON_THEME.top).not.toBe(DEFAULT_THEME.top)
  })

  it('Escape closes and returns focus', async () => {
    vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile(sam, card()) : undefined)) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const anchor = document.createElement('button')
    document.body.append(anchor)
    anchor.focus()
    openCard('U2', null, anchor)
    flushSync()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement).not.toBe(anchor)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    flushSync()
    expect(profileUi.card).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(anchor)
  })

  it('stays inside the window, measured, even when opened low down', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    const h = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(507)
    try {
      cmp = mount(ProfileCardPopover, { target: document.body })
      const anchor = document.createElement('button')
      document.body.append(anchor)
      anchor.getBoundingClientRect = () => ({ left: 20, right: 60, top: window.innerHeight - 30, bottom: window.innerHeight - 10, width: 40, height: 20, x: 20, y: window.innerHeight - 30, toJSON() {} })
      openCard('U2', null, anchor)
      flushSync()
      const top = parseInt((document.querySelector('.pop') as HTMLElement).style.top)
      // the measured box holds the card plus 26px of room for its glow on each side
      expect(top + 507 - 52).toBeLessThanOrEqual(window.innerHeight - 8)
      expect(top).toBeGreaterThanOrEqual(8)
    } finally {
      h.mockRestore()
    }
  })

  it('clicking the same name again closes it', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const anchor = document.createElement('button')
    document.body.append(anchor)
    anchor.addEventListener('click', () => openCard('U2', null, anchor))
    anchor.focus()
    anchor.click()
    flushSync()
    expect(profileUi.card).not.toBeNull()
    // a real click: pointerdown, then click
    anchor.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    flushSync()
    anchor.click()
    flushSync()
    expect(profileUi.card).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('a press on the anchor that never took focus is left to its click too', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const anchor = document.createElement('span')
    document.body.append(anchor)
    anchor.getBoundingClientRect = () => ({ left: 10, right: 50, top: 10, bottom: 30, width: 40, height: 20, x: 10, y: 10, toJSON() {} })
    openCard('U2', null, anchor)
    flushSync()
    anchor.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }))
    flushSync()
    expect(profileUi.card).not.toBeNull()
    openCard('U2', null, anchor)
    expect(profileUi.card).toBeNull()
  })

  it('a press inside what had focus (not the opener) closes it', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const box = document.createElement('textarea')
    const anchor = document.createElement('button')
    document.body.append(box, anchor)
    box.focus()
    openCard('U2', null, anchor)
    flushSync()
    box.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    flushSync()
    expect(profileUi.card).toBeNull()
  })

  it('toggling compares the opener, not its rectangle', () => {
    const rect = () => ({ left: 10, right: 50, top: 10, bottom: 30, width: 40, height: 20, x: 10, y: 10, toJSON() {} })
    const a = document.createElement('button')
    const b = document.createElement('button')
    a.getBoundingClientRect = rect
    b.getBoundingClientRect = rect
    openCard('U2', null, a)
    openCard('U2', null, b) // another element at the same spot: moves the card, doesn't close it
    expect(profileUi.card?.opener).toBe(b)
    let top = 10
    b.getBoundingClientRect = () => ({ ...rect(), top: (top += 100), y: top })
    openCard('U2', null, b) // the same element, scrolled since: closes
    expect(profileUi.card).toBeNull()
  })

  it('a cached card shows at once and refreshes in the background once over 5 minutes old', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000_000)
    try {
      vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile(sam, card({ bio: 'fresh' })) : undefined)) as never)
      cmp = mount(ProfileCardPopover, { target: document.body })
      const anchor = document.createElement('button')
      document.body.append(anchor)
      openCard('U2', null, anchor)
      flushSync()
      await vi.waitFor(() => expect(document.querySelector('.bio')?.textContent).toContain('fresh'))
      expect(calls('get_profile')).toHaveLength(1)
      closeCard()
      flushSync()
      // reopened within 5 minutes: no request
      now.mockReturnValue(5_000_000 + PROFILE_STALE_MS - 1)
      openCard('U2', null, anchor)
      flushSync()
      await tick()
      expect(calls('get_profile')).toHaveLength(1)
      closeCard()
      flushSync()
      // reopened later: the cached card at once, then one background request
      vi.mocked(invoke).mockImplementation((async (cmd: string) => (cmd === 'get_profile' ? profile(sam, card({ bio: 'newer' })) : undefined)) as never)
      now.mockReturnValue(5_000_000 + 2 * PROFILE_STALE_MS)
      openCard('U2', null, anchor)
      flushSync()
      expect(document.querySelector('.bio')!.textContent).toContain('fresh')
      expect(document.querySelector('.skeleton')).toBeNull()
      await vi.waitFor(() => expect(document.querySelector('.bio')?.textContent).toContain('newer'))
      await tick()
      expect(calls('get_profile')).toHaveLength(2)
    } finally {
      now.mockRestore()
    }
  })

  it('a window resize closes it', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    openCard('U2', null, document.body)
    flushSync()
    window.dispatchEvent(new Event('resize'))
    flushSync()
    expect(profileUi.card).toBeNull()
  })

  it('an outside click closes it', () => {
    vi.mocked(invoke).mockImplementation((() => new Promise(() => {})) as never)
    cmp = mount(ProfileCardPopover, { target: document.body })
    const outside = document.createElement('div')
    const anchor = document.createElement('button')
    document.body.append(outside, anchor)
    openCard('U2', null, anchor)
    flushSync()
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    flushSync()
    expect(profileUi.card).toBeNull()
  })
})

describe('ProfileCard editable (#727)', () => {
  const snip = (html: string) => createRawSnippet(() => ({ render: () => html }))
  it('renders the given slots in place of the read-only name, pronouns and bio', () => {
    const el = show({
      preview: true,
      card: card({ pronouns: 'they/them', bio: 'read only bio' }),
      editable: { name: snip('<input data-slot="name" />'), pronouns: snip('<input data-slot="pronouns" />'), bio: snip('<div data-slot="bio"></div>') },
    })
    for (const s of ['name', 'pronouns', 'bio']) expect(el.querySelector(`[data-slot=${s}]`)).not.toBeNull()
    expect(el.textContent).not.toContain('they/them')
    expect(el.textContent).not.toContain('read only bio')
    expect(el.querySelector('.name')).toBeNull()
    expect(el.querySelector('.handle')!.textContent).toContain('@sam')
  })
  it('the avatar and banner slots replace the pencil veils', () => {
    const el = show({
      preview: true,
      editable: { name: snip('<i></i>'), pronouns: snip('<i></i>'), bio: snip('<i></i>'), avatar: snip('<b data-slot="avatar"></b>'), banner: snip('<b data-slot="banner"></b>') },
    })
    expect(el.querySelector('.ring [data-slot=avatar]')).not.toBeNull()
    expect(el.querySelector('.banner [data-slot=banner]')).not.toBeNull()
  })
})

// #845 review: closing clears the target before the card's exit starts; the fold still goes back into the opener
describe('the card folds back into its opener', () => {
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  })
  it('its exit keeps the origin it opened from', async () => {
    const frames: string[] = []
    ;(HTMLElement.prototype as unknown as { animate: unknown }).animate = function (k: Keyframe[]) {
      frames.push(JSON.stringify(k))
      const a = { cancel() {}, finished: Promise.resolve(), currentTime: 0, playState: 'finished', _f: null as null | (() => void) }
      Object.defineProperty(a, 'onfinish', { set(f: () => void) { setTimeout(f) }, get() { return null } })
      return a
    }
    cmp = mount(ProfileCardPopover, { target: document.body })
    profileUi.card = { userId: 'U2', serverId: null, anchor: new DOMRect(300, 200, 40, 40), opener: document.body }
    flushSync()
    await vi.waitFor(() => expect(document.querySelector('.pop')).not.toBeNull())
    frames.length = 0
    closeCard()
    flushSync()
    await new Promise((r) => setTimeout(r, 0))
    const fold = frames.find((f) => f.includes('transform-origin') || f.includes('transformOrigin'))
    expect(fold).toBeDefined()
    expect(fold).not.toMatch(/0px 0px/)
    await new Promise((r) => setTimeout(r, 10))
  })
})

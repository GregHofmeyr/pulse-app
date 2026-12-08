// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
const room = vi.hoisted(() => ({
  connected: true,
  onLost: () => {},
  disconnect: async () => {},
  watch: async () => 0,
  unwatch: () => {},
  setLayer: vi.fn(),
  remoteStats: async () => undefined,
}))
vi.mock('../lib/stream/room', () => ({ StreamRoom: { connect: async () => room, pick: async () => null }, STREAM_UNAVAILABLE: 'unavailable' }))

import VoicePanel from './VoicePanel.svelte'
import UserTile from './UserTile.svelte'
import StreamTileForTest from './StreamTile.svelte'
import { app } from '../lib/store.svelte'
import { applyEvent, applyReady, emptyState } from '../lib/state'
import { voice } from '../lib/voice.svelte'
import { stream, streamApi } from '../lib/stream/stream.svelte'
import { callView, openFull, openOwnFull } from '../lib/stream/viewer.svelte'
import { diag, diagUi } from '../lib/stream/diag.svelte'
import { testQoty } from '../lib/testReady'
import { mediaUrl } from '../lib/emoji'
import type { Ready } from '../lib/protocol/Ready'
import { motion } from '../lib/animate.svelte'
import { stageLayout, tileScale } from '../lib/stagelayout'
import { reloadVoiceChat, takeChatFocus, voiceChat } from '../lib/voiceChat.svelte'
import { reloadStageView } from '../lib/stageShareView.svelte'
import { reloadSelfPreview, selfPreview } from '../lib/stream/selfTile.svelte'
import type { StageShare } from '../lib/protocol/StageShare'
import { settleTask } from '../lib/testSettle'

const me = { id: 'U1', username: 'alex', display_name: 'alex', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const sam = { id: 'U2', username: 'sam', display_name: 'sam', avatar_hash: null, avatar_still: null, style: { font: null, colors: [] } }
const flags = { muted: false, deafened: false }
// voice-only: out of the call, Watch joins first (the ghost path has its own tests)
const samStream = { channel_id: 'V1', user_id: 'U2', settings: { height: 720, fps: 60, audio: false, allow_ghosts: false }, status: 'live' as const, viewers: [], ghosts: 0, started_at: '2026-10-26T10:00:00Z' }
const ready: Ready = {
  me,
  servers: [{ id: 'S1', name: 'Main', icon_hash: null }],
  channels: [{ id: 'V1', server_id: 'S1', kind: 'voice', name: 'Lounge', position: 0 }],
  members: [{ server_id: 'S1', members: [{ user: me, nickname: null }, { user: sam, nickname: null }] }],
  dm_members: [], voice: [{ channel_id: 'V1', members: [{ user_id: 'U1', flags }, { user_id: 'U2', flags }] }],
  people: [], read_states: [], mutes: [], hidden: [], latest: [], streams: [samStream], custom_emoji: [], frequent_emoji: [], qoty: [], speaker_links: [], thread_seen: [], games: [], clip_views: [], private_nicknames: [], sounds: [], sound_favourites: [], frequent_sounds: [], server_voice: [], status: { status: 'online', dnd_until: null }, appear_offline_to: [], live_notify: [],
}

let cmp: ReturnType<typeof mount> | undefined
const mountPanel = () => {
  cmp = mount(VoicePanel, { target: document.body, props: { channelId: 'V1', serverId: 'S1', onMessage: () => {}, onVoiceSettings: () => {} } })
  flushSync()
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text)
const WATCH = "Watch sam's stream"

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue(undefined)
  localStorage.clear()
  reloadSelfPreview()
  voice.localMutes = {}
  voice.volumes = {}
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0)')
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  app.state = applyReady(emptyState(), ready)
  voice.channelId = 'V1'
  voice.joining = null
  voice.leaving = null
  voice.connection = 'connected'
  voice.stage = { stage: 'connected', attempt: null }
  voice.error = ''
  stream.live = null
  stream.stopping = null
  stream.watching = []
  room.setLayer.mockClear()
})
afterEach(async () => {
  if (cmp) unmount(cmp)
  cmp = undefined
  callView.full = null
  callView.own = null
  callView.goTo = null
  callView.joinThenWatch = null
  await streamApi.unwatchAll()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('join failure', () => {
  it('a_failed_join_shows_no_second_error_in_the_panel', async () => {
    voice.channelId = null
    voice.connection = 'disconnected'
    voice.stage = { stage: 'disconnected', attempt: null }
    invoke.mockImplementation((c: string) => (c === 'join_voice' ? Promise.reject("couldn't connect to voice: x") : Promise.resolve()))
    mountPanel()
    button('Join voice')!.click()
    await settleTask()
    expect(voice.joinFailed?.channelId).toBe('V1')
    // VoiceStatus shows the failure (with Retry and Dismiss); the panel doesn't repeat it
    expect(q('.panel .error-text[role=alert]')).toBeNull()
  })
})

describe('stream tiles', () => {
  it('not_watching_tile_shows_live_watch_and_viewer_count', () => {
    mountPanel()
    const tile = q('[data-stream="U2"]')!
    expect(tile.textContent).toContain('LIVE')
    expect(button(WATCH)).toBeDefined()
    expect(tile.querySelector('.viewers')).toBeNull()
    unmount(cmp!)
    app.state = applyEvent(app.state, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U2', viewers: ['U1', 'U3'], ghosts: 0 } }, 0)
    cmp = mount(VoicePanel, { target: document.body, props: { channelId: 'V1', serverId: 'S1', onMessage: () => {}, onVoiceSettings: () => {} } })
    flushSync()
    expect(q('[data-stream="U2"] .viewers')?.textContent?.trim()).toBe('2')
  })

  it('a_not_watching_tile_shows_the_streamers_profile_picture_live', () => {
    mountPanel()
    expect(q('[data-stream="U2"] .av')!.textContent!.trim()).toBe('S')
    const pic = 'c'.repeat(64)
    app.state = applyEvent(app.state, { t: 'ProfileUpdated', d: { user: { ...sam, avatar_hash: pic }, card: { banner_hash: null, banner_still: null, theme_top: '#3a3d46', theme_bottom: '#16171b', pronouns: null, bio: null } } }, 0)
    flushSync()
    expect(q('[data-stream="U2"] .av img')?.getAttribute('src')).toBe(`${mediaUrl(pic)}/96`) // a small tile: the 96 px copy
  })

  it('one_click_watches_the_stream', async () => {
    mountPanel()
    q('[data-stream="U2"]')!.click()
    await settleTask()
    expect(invoke).toHaveBeenCalledWith('stream_watch', { channelId: 'V1', streamer: 'U2' })
    expect(invoke.mock.calls.filter(([c]) => c === 'stream_watch')).toHaveLength(1)
  })

  it('the_watch_button_watches_once', async () => {
    mountPanel()
    button(WATCH)!.click()
    await settleTask()
    expect(invoke.mock.calls.filter(([c]) => c === 'stream_watch')).toHaveLength(1)
  })

  it('watching_tile_has_volume_quality_stop_and_full_view', async () => {
    mountPanel()
    await streamApi.watch('V1', 'U2')
    await settleTask()
    const tile = q('[data-stream="U2"]')!
    expect(tile.querySelector('video')).not.toBeNull()
    expect(tile.querySelector('input[aria-label="Stream volume"]')).not.toBeNull()
    expect(tile.querySelector('[aria-label="Quality"]')).not.toBeNull()
    expect(button('Stop watching')).toBeDefined()
    expect(button('Full view')).toBeDefined()
    expect(tile.textContent).not.toContain('LIVE')
  })

  it('stop_watching_returns_the_tile_to_not_watching', async () => {
    mountPanel()
    await streamApi.watch('V1', 'U2')
    await settleTask()
    button('Stop watching')!.click()
    await settleTask()
    expect(stream.watching).toEqual([])
    expect(q('[data-stream="U2"]')!.textContent).toContain('LIVE')
  })

  it('on_linux_the_reason_replaces_watch', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)')
    mountPanel()
    const tile = q('[data-stream="U2"]')!
    expect(tile.textContent).toContain("Watching from Linux isn't supported yet")
    tile.click()
    expect(invoke.mock.calls.filter(([c]) => c === 'stream_watch')).toHaveLength(0)
  })

  it('in_a_channel_you_are_not_in_join_and_watch_joins_first', () => {
    voice.channelId = null
    voice.connection = 'disconnected'
    mountPanel()
    const tile = q('[data-stream="U2"]')!
    expect(tile.textContent).toContain('Join & watch')
    // a click elsewhere on the tile doesn't join
    tile.click()
    expect(invoke.mock.calls.filter(([c]) => c === 'join_voice')).toHaveLength(0)
    button("Join and watch sam's stream")!.click()
    expect(invoke).toHaveBeenCalledWith('join_voice', expect.objectContaining({ channelId: 'V1' }))
    // the watch waits for the join to connect
    expect(invoke.mock.calls.filter(([c]) => c === 'stream_watch')).toHaveLength(0)
    expect(stream.watching).toEqual([])
    expect(callView.joinThenWatch).toEqual({ channelId: 'V1', streamer: 'U2' })
  })

  it('out_of_the_call_a_stream_that_allows_ghosts_is_watched_as_a_ghost', async () => {
    app.state = applyEvent(app.state, { t: 'StreamUpdated', d: { stream: { ...samStream, settings: { ...samStream.settings, allow_ghosts: true } } } }, 0)
    voice.channelId = null
    voice.connection = 'disconnected'
    mountPanel()
    const tile = q('[data-stream="U2"]')!
    expect(tile.textContent).not.toContain('Join & watch')
    expect(button("Watch sam's stream as a ghost")).toBeDefined()
    tile.click()
    await settleTask()
    expect(invoke).toHaveBeenCalledWith('stream_watch', { channelId: 'V1', streamer: 'U2', ghost: true })
    expect(invoke.mock.calls.filter(([c]) => c === 'join_voice')).toHaveLength(0)
    expect(stream.watching[0]).toMatchObject({ streamer: 'U2', ghost: true })
  })

  it('the_tile_shows_the_ghost_count_next_to_the_viewers', () => {
    app.state = applyEvent(app.state, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U2', viewers: ['U1'], ghosts: 2 } }, 0)
    mountPanel()
    expect(q('[data-stream="U2"] .viewers')!.textContent).toContain('👻 2')
  })

  it('your_live_card_counts_ghosts_and_never_names_them', () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1', settings: { ...samStream.settings, allow_ghosts: true } } } }, 0)
    app.state = applyEvent(app.state, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U1', viewers: ['U2'], ghosts: 3 } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    const card = q('[data-stream="U1"] .viewers')!
    expect(card.textContent).toContain('Watching: sam')
    expect(card.textContent).toContain('👻 3')
    // only ghosts watching: still a count, not "nobody"
    app.state = applyEvent(app.state, { t: 'ViewersChanged', d: { channel_id: 'V1', user_id: 'U1', viewers: [], ghosts: 1 } }, 0)
    flushSync()
    expect(q('[data-stream="U1"] .viewers')!.textContent).toContain('👻 1')
    expect(q('[data-stream="U1"] .viewers')!.textContent).not.toContain('Nobody')
  })

  it('the_live_card_switches_ghosts_off_mid_stream', async () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1', settings: { ...samStream.settings, allow_ghosts: true } } } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    const box = [...document.querySelectorAll('[data-stream="U1"] label')].find((l) => l.textContent?.includes('Allow ghost viewers'))!.querySelector('input')!
    expect(box.checked).toBe(true)
    box.click()
    await settleTask()
    expect(invoke).toHaveBeenCalledWith('stream_go_live', { channelId: 'V1', settings: { height: 720, fps: 60, audio: false, allow_ghosts: false } })
    expect(stream.live?.allowGhosts).toBe(false)
  })

  it('own_stream_tile_shows_the_local_preview_and_hide_toggle', () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    const tile = q('[data-stream="U1"]')!
    expect(tile.querySelector('video')).not.toBeNull()
    expect(button('Hide preview')).toBeDefined()
    expect(tile.textContent).not.toContain('Watch')
    expect(tile.classList.contains('own')).toBe(true)
    expect(tile.querySelector('.card.tile')).not.toBeNull()
  })

  describe('hiding your own tile (#603)', () => {
    const goLive = () => {
      app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
      stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    }
    const stopCalls = () => invoke.mock.calls.filter(([c]) => c === 'stream_stop')

    it('hide_preview_removes_the_whole_tile_and_the_stream_keeps_going', async () => {
      goLive()
      mountPanel()
      expect(button('Show my stream')).toBeUndefined()
      const tilesBefore = document.querySelectorAll('.slot').length
      button('Hide preview')!.click()
      await settleTask()
      expect(q('[data-stream="U1"]')).toBeNull()
      expect(document.querySelectorAll('.slot').length).toBe(tilesBefore - 1)
      expect(q('[data-stream="U1"] video')).toBeNull()
      // the stream itself: still live, nothing stopped or re-announced
      expect(stream.live?.channelId).toBe('V1')
      expect(stopCalls()).toEqual([])
      expect(invoke.mock.calls.some(([c]) => c === 'stream_go_live')).toBe(false)
      // the restore control: labelled, focusable, and handed the focus the hide button had
      const restore = button('Show my stream')!
      expect(restore.tagName).toBe('BUTTON')
      expect(restore.tabIndex).toBe(0)
      expect(document.activeElement).toBe(restore)
    })

    it('show_my_stream_brings_the_tile_back', async () => {
      goLive()
      mountPanel()
      button('Hide preview')!.click()
      await settleTask()
      button('Show my stream')!.click()
      await settleTask()
      const tile = q('[data-stream="U1"]')!
      expect(tile).not.toBeNull()
      expect(tile.querySelector('video')).not.toBeNull()
      expect(button('Show my stream')).toBeUndefined()
      expect(stream.live?.channelId).toBe('V1')
      expect(stopCalls()).toEqual([])
    })

    it('other_tiles_are_unaffected', async () => {
      goLive()
      mountPanel()
      button('Hide preview')!.click()
      await settleTask()
      const sams = q('[data-stream="U2"]')!
      expect(sams).not.toBeNull()
      expect(button(WATCH)).toBeDefined()
      expect(sams.classList.contains('own')).toBe(false)
      // the people stay: your own user tile and sam's
      expect(q('[data-user="U1"]')).not.toBeNull()
      expect(q('[data-user="U2"]')).not.toBeNull()
      // and sam's tile still watches on a click, as before
      sams.click()
      await settleTask()
      expect(q('[data-stream="U2"].watching')).not.toBeNull()
    })

    it('the_choice_is_remembered_on_this_device', async () => {
      goLive()
      mountPanel()
      button('Hide preview')!.click()
      await settleTask()
      expect(localStorage.getItem('pulse.stream.hidepreview')).toContain('true')
      unmount(cmp!)
      reloadSelfPreview()
      expect(selfPreview.hidden).toBe(true)
      mountPanel()
      expect(q('[data-stream="U1"]')).toBeNull()
      expect(button('Show my stream')).toBeDefined()
    })

    it('with_only_streams_shown_the_empty_grid_says_your_stream_is_hidden', async () => {
      localStorage.setItem('pulse.callgrid.everyone.U1', JSON.stringify({ on: false }))
      app.state = applyEvent(app.state, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U2', reason: 'stopped' } }, 0)
      goLive()
      mountPanel()
      button('Hide preview')!.click()
      await settleTask()
      const empty = q('.empty')!
      expect(empty.textContent).toContain('Your stream is hidden')
      expect(empty.textContent).not.toContain('Nobody')
      button('show it')!.click()
      await settleTask()
      expect(q('[data-stream="U1"]')).not.toBeNull()
    })

    it('live_from_another_device_is_never_hidden', () => {
      localStorage.setItem('pulse.stream.hidepreview', JSON.stringify({ on: true }))
      reloadSelfPreview()
      app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
      mountPanel()
      expect(q('[data-stream="U1"]')!.textContent).toContain("You're live from another device")
      expect(button('Show my stream')).toBeUndefined()
    })
  })

  it('own_stream_from_another_device_shows_the_note', () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
    mountPanel()
    expect(q('[data-stream="U1"]')!.textContent).toContain("You're live from another device")
  })

  it('stopping_here_does_not_flash_the_another_device_note', async () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    void streamApi.stop()
    await settleTask()
    // the server still lists us until its StreamEnded lands
    expect(q('[data-stream="U1"]')).not.toBeNull()
    expect(q('[data-stream="U1"]')!.textContent).not.toContain('another device')
    app.state = applyEvent(app.state, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U1', reason: 'stopped' } }, 0)
    await settleTask()
    expect(q('[data-stream="U1"]')).toBeNull()
    // live from elsewhere later: the note is back
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
    await settleTask()
    expect(q('[data-stream="U1"]')!.textContent).toContain("You're live from another device")
  })

  it('stopping_a_share_with_audio_does_not_flash_the_note_while_audio_stops', async () => {
    invoke.mockImplementation((c: string) => (c === 'stream_audio_stop' ? new Promise(() => {}) : Promise.resolve(undefined)))
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1', settings: { height: 720, fps: 60, audio: true, allow_ghosts: true } } } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: true, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    void streamApi.stop()
    await settleTask()
    expect(invoke.mock.calls.some(([c]) => c === 'stream_audio_stop')).toBe(true)
    expect(q('[data-stream="U1"]')).not.toBeNull()
    expect(q('[data-stream="U1"]')!.textContent).not.toContain('another device')
  })

  it('a_grid_tile_has_no_diagnostics_overlay', async () => {
    diagUi.on = true
    diag.in = { w: 1280, h: 720, fps: 30, kbps: 900, decoder: 'x', powerEfficient: null, freezes: 0, freezeMs: 0, stillLikely: false } as never
    mountPanel()
    q('[data-stream="U2"]')!.click()
    await settleTask()
    expect(q('[data-stream="U2"].watching')).not.toBeNull()
    expect(q('[data-stream="U2"] [aria-label="Stream diagnostics"]')).toBeNull()
    diagUi.on = false
    diag.in = null
  })

  it('own_tile_shows_from_the_local_live_state_before_the_server_lists_it', () => {
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
    mountPanel()
    expect(q('[data-stream="U1"] .card.tile')).not.toBeNull()
  })

  it('a_grid_watch_asks_for_the_low_layer', async () => {
    mountPanel()
    q('[data-stream="U2"]')!.click()
    await settleTask()
    expect(room.setLayer).toHaveBeenCalledWith('U2', 'low')
  })

  it('the_quality_list_opens_upward_on_the_tile', async () => {
    mountPanel()
    await streamApi.watch('V1', 'U2')
    await settleTask()
    expect(q('[data-stream="U2"] .select')?.getAttribute('data-drop')).toBe('up')
  })

  it('the_preview_is_a_keyboard_target_for_full_view', async () => {
    const onFull = vi.fn()
    cmp = mount(StreamTileForTest, { target: document.body, props: { channelId: 'V1', serverId: 'S1', streamer: 'U2', mine: false, onMenu: () => {}, onFull } })
    await streamApi.watch('V1', 'U2')
    await settleTask()
    const host = q('.host')!
    expect(host.getAttribute('role')).toBe('button')
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onFull).toHaveBeenCalledWith({ channelId: 'V1', streamer: 'U2' })
  })
})

describe('muted for you', () => {
  const tile = () => q('[data-user="U2"]')!
  const theirOwnMute = (muted: boolean) => {
    app.state = applyEvent(app.state, { t: 'VoiceStateChanged', d: { channel_id: 'V1', user_id: 'U2', flags: { muted, deafened: false } } } as never, Date.now())
    flushSync()
  }

  it('a_person_you_muted_for_yourself_is_marked_on_their_tile_beside_their_own_mute', () => {
    voice.volumes = { U2: 50 }
    mountPanel()
    expect(tile().querySelector('.vol')!.textContent).toBe('50%')
    expect(tile().querySelector('.for-me')).toBeNull()
    voice.localMutes = { U2: true }
    theirOwnMute(true)
    const mark = tile().querySelector('.for-me')!
    expect(mark.textContent!.trim()).toBe('Muted for you')
    // the text says it: the icon is decoration, not a second announcement
    expect(mark.querySelector('[aria-label]')).toBeNull()
    expect(tile().querySelector('.vol')).toBeNull() // no "50%" while muted for you
    expect(tile().querySelector('.badge [aria-label="Muted"]')).not.toBeNull() // their own, still there
    voice.localMutes = {}
    flushSync()
    expect(tile().querySelector('.for-me')).toBeNull()
    expect(tile().querySelector('.vol')!.textContent).toBe('50%') // back
  })

  it('a_volume_turned_to_zero_reads_0_percent_not_muted', () => {
    voice.volumes = { U2: 0 }
    mountPanel()
    expect(tile().querySelector('.vol')!.textContent).toBe('0%')
  })

  it('you_are_never_marked_muted_for_yourself', () => {
    voice.localMutes = { U1: true }
    mountPanel()
    expect(q('[data-user="U1"] .for-me')).toBeNull()
  })

  it('the_compact_strip_tile_shows_it_as_a_labelled_icon', () => {
    voice.localMutes = { U2: true }
    cmp = mount(UserTile, { target: document.body, props: { entry: { userId: 'U2', name: 'sam', muted: false, deafened: false, pending: false } as never, compact: true, onMenu: () => {} } })
    flushSync()
    const mark = q('.for-me')!
    expect(mark.querySelector('[aria-label="Muted for you"]')).not.toBeNull()
    expect(mark.textContent!.trim()).toBe('')
  })
})

describe('everyone toggle', () => {
  const toggle = () => document.querySelector<HTMLButtonElement>('button[aria-label="Show non-streaming participants"]')!

  it('toggle_hides_user_tiles_and_is_remembered_per_user', () => {
    mountPanel()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('[data-user]').length).toBe(2)
    toggle().click()
    flushSync()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelectorAll('[data-user]').length).toBe(0)
    expect(q('[data-stream="U2"]')).not.toBeNull()
    expect(localStorage.getItem('pulse.callgrid.everyone.U1')).toContain('false')
    unmount(cmp!)
    cmp = mount(VoicePanel, { target: document.body, props: { channelId: 'V1', serverId: 'S1', onMessage: () => {}, onVoiceSettings: () => {} } })
    flushSync()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
  })

  it('the_choice_follows_the_signed_in_user_once_known', () => {
    localStorage.setItem('pulse.callgrid.everyone.U1', JSON.stringify({ on: false }))
    app.state = { ...app.state, me: null }
    mountPanel()
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    app.state = { ...app.state, me }
    flushSync()
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    toggle().click()
    flushSync()
    expect(localStorage.getItem('pulse.callgrid.everyone.U1')).toContain('true')
  })

  it('empty_state_button_shows_everyone_again', () => {
    app.state = applyEvent(app.state, { t: 'StreamEnded', d: { channel_id: 'V1', user_id: 'U2', reason: 'stopped' } }, 0)
    localStorage.setItem('pulse.callgrid.everyone.U1', JSON.stringify({ on: false }))
    mountPanel()
    expect(document.body.textContent).toContain("Nobody's streaming — show everyone")
    expect(document.querySelectorAll('[data-user]').length).toBe(0)
    button('show everyone')!.click()
    flushSync()
    expect(document.querySelectorAll('[data-user]').length).toBe(2)
    expect(document.body.textContent).not.toContain("Nobody's streaming")
  })
})

describe('user tiles', () => {
  it('a_joining_entry_is_greyed_with_a_spinner', () => {
    voice.joining = 'V1'
    app.state = { ...app.state, voice: { ...app.state.voice, V1: [{ user_id: 'U2', flags }] } }
    mountPanel()
    const mineTile = q('[data-user="U1"]')!
    expect(mineTile.classList.contains('pending')).toBe(true)
    expect(mineTile.textContent).toContain('Joining…')
    expect(mineTile.querySelector('[role=progressbar]')).not.toBeNull()
  })

  it('the_menu_key_works_on_a_joining_tile_without_opening_a_menu_yet', () => {
    const onMenu = vi.fn()
    cmp = mount(UserTile, { target: document.body, props: { entry: { userId: 'U1', name: 'alex', muted: false, deafened: false, pending: true }, onMenu } })
    flushSync()
    const btn = q('.avatar-btn')!
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
    expect(onMenu).not.toHaveBeenCalled()
  })

  it('the_menu_key_works_on_your_own_tile', () => {
    const onMenu = vi.fn()
    cmp = mount(UserTile, { target: document.body, props: { entry: { userId: 'U1', name: 'alex', muted: false, deafened: false, pending: false }, onMenu } })
    flushSync()
    const btn = q('.avatar-btn')!
    expect(btn.getAttribute('aria-disabled')).toBe('false')
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
    expect(onMenu).toHaveBeenCalledTimes(1)
    expect(onMenu.mock.calls[0][1]).toBe(btn)
  })
})

describe('Quote of the Year', () => {
  it('a live vote shows its strip under the tiles', () => {
    mountPanel()
    expect(q('.qoty-strip')).toBeNull()
    app.state = applyEvent(app.state, { t: 'QotyStarted', d: { event: testQoty({ members: 2 }) } }, Date.now())
    flushSync()
    const strip = q('.qoty-strip')!
    expect(strip.textContent).toContain('Quote of the Year')
    // under the tiles, above the call controls
    expect(q('.grid-wrap')!.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(strip.compareDocumentPosition(q('.bar-wrap')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('the stage layout (#222)', () => {
  const W = 1200
  const H = 700
  beforeEach(() => {
    motion.reducedMotion = false
    motion.streaming = false
    vi.stubGlobal('ResizeObserver', class {
      cb: () => void
      constructor(cb: () => void) { this.cb = cb }
      observe() { this.cb() }
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('grid-wrap') ? W : 0 })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('grid-wrap') ? H : 0 })
    // a slot is drawn where its style puts it (the stage's own box is at 0, 0)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const px = (v: string) => parseFloat(v) || 0
      const s = this.style
      return { x: px(s.left), y: px(s.top), left: px(s.left), top: px(s.top), width: px(s.width), height: px(s.height), right: 0, bottom: 0, toJSON() {} } as DOMRect
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    motion.reducedMotion = false
  })
  const slots = () => [...document.querySelectorAll<HTMLElement>('.stage .slot')]
  const box = (el: HTMLElement) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) })
  /** Watches a slot's style: the transforms it was given on the way (the FLIP start is set and cleared in one go). */
  const transforms = (el: HTMLElement) => {
    const mo = new MutationObserver(() => {})
    mo.observe(el, { attributes: true, attributeFilter: ['style'], attributeOldValue: true })
    return () => {
      const seen = mo.takeRecords().map((r) => r.oldValue ?? '')
      mo.disconnect()
      return seen.filter((s) => /translate\(/.test(s))
    }
  }
  const toggleEveryone = () => {
    button('Show non-streaming participants')!.click()
    flushSync()
  }

  it('tiles fill the stage as the layout says: you, sam and sam’s stream make a pyramid', () => {
    mountPanel()
    const want = stageLayout({ count: 3, width: W, height: H }).rects
    const got = slots().map(box)
    expect(got).toHaveLength(3)
    got.forEach((g, i) => {
      expect(g.x).toBeCloseTo(want[i].x)
      expect(g.y).toBeCloseTo(want[i].y)
      expect(g.w).toBeCloseTo(want[i].w)
      expect(g.h).toBeCloseTo(want[i].h)
    })
    // the stream shares the layout: it is the third slot
    expect(slots()[2].querySelector('[data-stream="U2"]')).not.toBeNull()
  })

  it('a user tile’s avatar grows with the tile', () => {
    mountPanel()
    const h = box(slots()[0]).h
    expect(q('.slot [data-user="U1"] .av')!.style.width).toBe(`${tileScale(h).avatar}px`)
  })

  it('so does a not-watched stream tile’s', () => {
    mountPanel()
    const h = box(slots()[2]).h
    expect(q('.slot [data-stream="U2"] .av')!.style.width).toBe(`${tileScale(h).avatar}px`)
  })

  it('when tiles leave, the one that stays glides from where it was', () => {
    mountPanel()
    const streamSlot = slots()[2]
    const seen = transforms(streamSlot)
    toggleEveryone()
    expect(slots()).toHaveLength(1)
    expect(seen().length).toBeGreaterThan(0)
    // and ends where the layout puts it, untransformed
    expect(streamSlot.style.transform).toBe('')
  })

  it('under reduced motion it moves at once', () => {
    motion.reducedMotion = true
    mountPanel()
    const seen = transforms(slots()[2])
    toggleEveryone()
    expect(slots()).toHaveLength(1)
    expect(seen()).toEqual([])
  })

  it('a tile that arrives fades in; the first ones on screen do not', () => {
    mountPanel()
    expect(slots().some((s) => s.classList.contains('fade-in'))).toBe(false)
    toggleEveryone()
    toggleEveryone()
    const users = slots().filter((s) => s.querySelector('[data-user]'))
    expect(users).toHaveLength(2)
    expect(users.every((s) => s.classList.contains('fade-in'))).toBe(true)
  })

  it('a tile that changes (sam mutes) does not fade in again', () => {
    mountPanel()
    const sams = q('.slot [data-user="U2"]')!.closest<HTMLElement>('.slot')!
    app.state = applyEvent(app.state, { t: 'VoiceStateChanged', d: { channel_id: 'V1', user_id: 'U2', flags: { muted: true, deafened: false } } }, Date.now())
    flushSync()
    expect(q('.slot [data-user="U2"] .badge')).not.toBeNull()
    expect(q('.slot [data-user="U2"]')!.closest('.slot')).toBe(sams)
    expect(slots().some((s) => s.classList.contains('fade-in'))).toBe(false)
  })
})

describe('the chat toggle (#226)', () => {
  it('top right of the stage header: it toggles the chat panel, pressed while open, and a click asks for the focus', () => {
    reloadVoiceChat()
    mountPanel()
    const toggle = q('#voice-chat-toggle')!
    expect(toggle.closest('.head')).not.toBeNull()
    expect(toggle.parentElement!.lastElementChild).toBe(toggle)
    expect(toggle.getAttribute('aria-label')).toBe('Chat')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('members-panel')
    toggle.click()
    flushSync()
    expect(voiceChat.open).toBe(true)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(toggle.dataset.tip).toBe('Hide chat')
    expect(takeChatFocus()).toBe(true)
    toggle.click()
    flushSync()
    expect(voiceChat.open).toBe(false)
    expect(takeChatFocus()).toBe(false)
  })

  // #230: the row's chat icon's dot and count, on the toggle too, while the panel is closed
  it("carries the chat's unreads (a dot) and mentions (a count) while the panel is closed", () => {
    reloadVoiceChat()
    const withReads = (unread: number, mentions: number, muted = false) => {
      app.state = applyReady(emptyState(), {
        ...ready, read_states: [{ channel_id: 'V1', unread, mentions, last_read_message_id: null }],
        mutes: muted ? [{ target_kind: 'channel', target_id: 'V1', until: null }] : [],
      })
      flushSync()
    }
    withReads(3, 0)
    mountPanel()
    const toggle = q('#voice-chat-toggle')!
    expect(toggle.querySelector('.chat-dot')).not.toBeNull()
    expect(toggle.getAttribute('aria-label')).toBe('Chat, unread messages')
    toggle.click()
    flushSync()
    expect(toggle.querySelector('.chat-dot'), 'open: the chat itself shows them').toBeNull()
    expect(toggle.getAttribute('aria-label')).toBe('Chat')
    toggle.click()
    withReads(3, 2)
    expect(toggle.querySelector('.chat-pill')?.textContent).toBe('2')
    expect(toggle.querySelector('.chat-dot')).toBeNull()
    expect(toggle.getAttribute('aria-label')).toBe('Chat, 2 mentions')
    // muted: no dot, mentions still count, as on the row
    withReads(3, 0, true)
    expect(toggle.querySelector('.chat-dot')).toBeNull()
    withReads(3, 1, true)
    expect(toggle.querySelector('.chat-pill')?.textContent).toBe('1')
    withReads(0, 0)
    expect(toggle.querySelector('.chat-dot, .chat-pill')).toBeNull()
  })
})

describe('Spotify on the stage (#234)', () => {
  const share = (id = 'SH1'): StageShare => ({
    id, channel_id: 'V1', shared_by: 'U2', shared_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 3600_000).toISOString(),
    embed: { url: 'https://open.spotify.com/socialsession/ABC123abc123', provider: 'spotify', kind: 'card', provider_id: 'jam:ABC123abc123', title: 'Join the Jam', description: null, site_name: 'Spotify', author: null, thumb: null, start: null, vertical: false },
  })
  const put = (s: StageShare) => {
    app.state = applyEvent(app.state, { t: 'StageShared', d: { share: s } }, 0)
    flushSync()
  }
  const spotifyBtn = () => q('.head .spotify')
  beforeEach(() => reloadStageView())

  it('the header button opens the paste box and shares the link', async () => {
    mountPanel()
    spotifyBtn()!.click()
    flushSync()
    const box = q('[role=dialog][aria-label="Share Spotify to the stage"]')!
    const input = box.querySelector<HTMLInputElement>('input')!
    input.value = 'spotify:socialsession:ABC123abc123'
    input.dispatchEvent(new Event('input'))
    flushSync()
    box.querySelector<HTMLButtonElement>('form button')!.click()
    await settleTask()
    expect(invoke).toHaveBeenCalledWith('share_to_stage', { channelId: 'V1', url: 'spotify:socialsession:ABC123abc123' })
    expect(q('[aria-label="Share Spotify to the stage"][role=dialog]')).toBeNull()
  })

  it('a refused link says why in the box', async () => {
    invoke.mockImplementation(async (cmd: string) => { if (cmd === 'share_to_stage') throw { kind: 'rejected', message: "that isn't a Spotify link" } })
    mountPanel()
    spotifyBtn()!.click()
    flushSync()
    const box = q('[role=dialog][aria-label="Share Spotify to the stage"]')!
    const input = box.querySelector<HTMLInputElement>('input')!
    input.value = 'https://example.com'
    input.dispatchEvent(new Event('input'))
    flushSync()
    box.querySelector<HTMLButtonElement>('form button')!.click()
    await settleTask()
    expect(box.querySelector('[role=alert]')).not.toBeNull()
  })

  it('out of the call there is nothing to share from', () => {
    voice.channelId = null
    voice.connection = 'disconnected'
    mountPanel()
    expect(spotifyBtn()).toBeNull()
  })

  it('a share shows as the strip above the tiles, for late joiners too', () => {
    app.state = applyReady(emptyState(), { ...ready, stage_shares: [share()] })
    mountPanel()
    const strip = q('.sp-strip')!
    expect(strip.textContent).toContain('Spotify Jam')
    expect(strip.compareDocumentPosition(q('.grid-wrap')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('hidden, the header button is tinted and brings it back; a new share stays hidden', () => {
    mountPanel()
    put(share())
    button('Hide for me')!.click()
    flushSync()
    expect(q('.sp-strip')).toBeNull()
    expect(spotifyBtn()!.classList.contains('waiting')).toBe(true)
    put(share('SH2'))
    expect(q('.sp-strip')).toBeNull()
    spotifyBtn()!.click()
    flushSync()
    expect(q('.sp-strip')).not.toBeNull()
    expect(spotifyBtn()!.classList.contains('waiting')).toBe(false)
  })

  it('hiding by keyboard hands the focus to the header button', async () => {
    mountPanel()
    put(share())
    const x = button('Hide for me')!
    x.focus()
    x.click()
    await settleTask()
    expect(document.activeElement).toBe(spotifyBtn())
  })

  it('a new share shows the strip again after you minimised the last one', () => {
    mountPanel()
    put(share())
    button('Minimise')!.click()
    flushSync()
    expect(q('.sp-strip')).toBeNull()
    expect(q('.pill')).not.toBeNull()
    put(share('SH2'))
    expect(q('.sp-strip')).not.toBeNull()
    expect(q('.pill')).toBeNull()
  })

  it('stopped for everyone, it goes', () => {
    mountPanel()
    put(share())
    app.state = applyEvent(app.state, { t: 'StageShareCleared', d: { channel_id: 'V1', share_id: 'SH1' } }, 0)
    flushSync()
    expect(q('.sp-strip')).toBeNull()
  })

  it('watching a stream in full view hides it; leaving full view brings it back as it was', async () => {
    mountPanel()
    put(share())
    button('Minimise')!.click()
    flushSync()
    await streamApi.watch('V1', 'U2')
    await settleTask()
    button('Full view')!.click()
    await settleTask()
    expect(q('.pill')).toBeNull()
    expect(q('.sp-strip')).toBeNull()
    callView.full = null
    await settleTask()
    expect(q('.pill')).not.toBeNull()
  })
})

describe('your own stream in full view (#609)', () => {
  const goLive = () => {
    app.state = applyEvent(app.state, { t: 'StreamStarted', d: { stream: { ...samStream, user_id: 'U1' } } }, 0)
    stream.live = { channelId: 'V1', res: 720, fps: 60, audio: false, audioMuted: false, label: 'Game', encoderWarning: false, allowGhosts: true }
  }
  const fullscreenCalls = () => invoke.mock.calls.filter((c) => c[0] === 'set_fullscreen').map((c) => (c[1] as { on: boolean }).on)
  const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  const ownFull = () => q('.full-view')

  it('the_full_view_button_on_your_tile_opens_your_capture_in_full_view', async () => {
    goLive()
    mountPanel()
    const open = q('[data-stream="U1"] [data-own-full]')!
    expect(open.getAttribute('aria-label')).toBe('Open your stream in full view')
    open.click()
    await settleTask()
    expect(callView.own).toBe('V1')
    const view = ownFull()!
    expect(view.querySelector('.name')!.textContent).toBe('Your stream')
    // the local capture, not a watch: no quality, volume or Stop watching
    expect(view.querySelector('video[aria-label="Your stream"]')).not.toBeNull()
    expect(button('Stop watching')).toBeUndefined()
    expect(view.querySelector('input[aria-label="Stream volume"]')).toBeNull()
    expect(button('Full screen')).toBeDefined()
    // the grid is gone meanwhile; the stream itself is untouched
    expect(q('[data-stream="U1"]')).toBeNull()
    expect(stream.live?.channelId).toBe('V1')
    expect(invoke.mock.calls.some(([c]) => c === 'stream_stop' || c === 'stream_watch')).toBe(false)
  })

  it('the_preview_itself_opens_it_by_click_or_keyboard', async () => {
    goLive()
    mountPanel()
    const preview = q('[data-stream="U1"] .open')!
    expect(preview.getAttribute('role')).toBe('button')
    expect(preview.tabIndex).toBe(0)
    preview.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settleTask()
    expect(ownFull()).not.toBeNull()
    button('Back')!.click()
    await settleTask()
    expect(ownFull()).toBeNull()
    q('[data-stream="U1"] .open')!.click()
    await settleTask()
    expect(ownFull()).not.toBeNull()
  })

  it('back_and_esc_close_it_and_focus_returns_to_your_tile', async () => {
    goLive()
    mountPanel()
    openOwnFull('V1')
    await settleTask()
    button('Back')!.click()
    await settleTask()
    expect(callView.own).toBeNull()
    expect(q('[data-stream="U1"]')).not.toBeNull()
    expect(document.activeElement).toBe(q('[data-stream="U1"] [data-own-full]'))
    openOwnFull('V1')
    await settleTask()
    esc()
    await settleTask()
    expect(callView.own).toBeNull()
    expect(ownFull()).toBeNull()
  })

  it('full_screen_and_esc_leave_full_screen_first_then_the_view', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'set_fullscreen' ? false : cmd === 'list_messages' ? [] : undefined))
    goLive()
    mountPanel()
    openOwnFull('V1')
    await settleTask()
    button('Full screen')!.click()
    await settleTask()
    expect(ownFull()!.classList.contains('screen')).toBe(true)
    expect(fullscreenCalls()).toEqual([true])
    esc()
    await settleTask()
    expect(ownFull()).not.toBeNull()
    expect(ownFull()!.classList.contains('screen')).toBe(false)
    expect(fullscreenCalls()).toEqual([true, false])
    esc()
    await settleTask()
    expect(ownFull()).toBeNull()
  })

  it('opening_someone_elses_full_view_replaces_yours_and_back', async () => {
    goLive()
    mountPanel()
    await streamApi.watch('V1', 'U2')
    openFull({ channelId: 'V1', streamer: 'U2' })
    await settleTask()
    expect(button('Stop watching')).toBeDefined()
    openOwnFull('V1')
    await settleTask()
    // one full view: sam's went back to a preview, and is still watched
    expect(callView.full).toBeNull()
    expect(stream.watching.find((w) => w.streamer === 'U2')?.view).toBe('preview')
    expect(q('.full-view .name')!.textContent).toBe('Your stream')
    openFull({ channelId: 'V1', streamer: 'U2' })
    await settleTask()
    expect(callView.own).toBeNull()
    expect(q('.full-view .name')!.textContent).toBe('sam')
  })

  it('your_stream_ending_closes_it', async () => {
    goLive()
    mountPanel()
    openOwnFull('V1')
    await settleTask()
    expect(ownFull()).not.toBeNull()
    stream.live = null
    await settleTask()
    expect(ownFull()).toBeNull()
  })

  it('a_hidden_preview_offers_no_full_view', async () => {
    goLive()
    mountPanel()
    button('Hide preview')!.click()
    await settleTask()
    expect(q('[data-own-full]')).toBeNull()
  })
})

// #62: several streams in the grid
describe('several streams in the grid (#62)', () => {
  const people = ['U3', 'U4', 'U5', 'U6'].map((id, i) => ({ ...sam, id, username: ['kim', 'jo', 'u5', 'u6'][i], display_name: ['kim', 'jo', 'u5', 'u6'][i] }))
  const live = (id: string) => ({ ...samStream, user_id: id })
  function fiveLive() {
    app.state = applyReady(emptyState(), {
      ...ready,
      members: [{ server_id: 'S1', members: [me, sam, ...people].map((user) => ({ user, nickname: null })) }],
      voice: [{ channel_id: 'V1', members: ['U1', 'U2', 'U3', 'U4', 'U5', 'U6'].map((user_id) => ({ user_id, flags })) }],
      streams: [samStream, ...['U3', 'U4', 'U5', 'U6'].map(live)],
    })
    mountPanel()
  }
  const inTile = (id: string, label: string) =>
    [...document.querySelectorAll(`[data-stream="${id}"] button`)].find((b) => b.getAttribute('aria-label') === label) as HTMLButtonElement | undefined

  it('a watched tile has a mute button for its stream', async () => {
    fiveLive()
    await streamApi.watch('V1', 'U2')
    flushSync()
    inTile('U2', "Mute sam's stream")!.click()
    flushSync()
    expect(stream.volumes.U2).toBe(0)
    expect(inTile('U2', "Unmute sam's stream")).toBeDefined()
  })

  it('clicking the volume number does not mute the stream', async () => {
    fiveLive()
    await streamApi.watch('V1', 'U2')
    streamApi.setStreamVolume('U2', 120)
    flushSync()
    q('[data-stream="U2"] .pct')!.click()
    flushSync()
    expect(stream.volumes.U2).toBe(120)
  })

  it('two watched streams both play in the grid', async () => {
    fiveLive()
    await streamApi.watch('V1', 'U2')
    await streamApi.watch('V1', 'U3')
    flushSync()
    expect(q('[data-stream="U2"].watching video')).not.toBeNull()
    expect(q('[data-stream="U3"].watching video')).not.toBeNull()
  })

  it('at four watched, Watch says which stream it stops', async () => {
    fiveLive()
    expect(inTile('U6', "Watch u6's stream")!.dataset.tip).toBeUndefined()
    for (const s of ['U2', 'U3', 'U4', 'U5']) await streamApi.watch('V1', s)
    flushSync()
    expect(inTile('U6', "Watch u6's stream")!.dataset.tip).toBe('Stops watching sam')
    // the mini-preview's stream is kept, so the next oldest goes
    callView.mini = { channelId: 'V1', streamer: 'U2' }
    flushSync()
    expect(inTile('U6', "Watch u6's stream")!.dataset.tip).toBe('Stops watching kim')
    callView.mini = null
  })
})

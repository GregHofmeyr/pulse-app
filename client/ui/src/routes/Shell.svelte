<script lang="ts">
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { listen } from '@tauri-apps/api/event'
  import ConnText from '../components/ConnText.svelte'
  import Icon from '../components/Icon.svelte'
  import ChannelList from '../components/ChannelList.svelte'
  import MemberList from '../components/MemberList.svelte'
  import MiniPreview from '../components/MiniPreview.svelte'
  import FullView from '../components/FullView.svelte'
  import StreamToast from '../components/StreamToast.svelte'
  import CallRingPopover from '../components/CallRingPopover.svelte'
  import VoiceStatus from '../components/VoiceStatus.svelte'
  import VoicePanel from '../components/VoicePanel.svelte'
  import TextChannel from '../components/TextChannel.svelte'
  import ClipsChannel from '../components/ClipsChannel.svelte'
  import BuildsChannel from '../components/BuildsChannel.svelte'
  import Settings, { type Section } from '../components/Settings.svelte'
  import FullProfile from '../components/FullProfile.svelte'
  import ProfileEditor from '../components/profileEditor/ProfileEditor.svelte'
  import { openProfileEditor, profileEditor } from '../lib/profileEditor.svelte'
  import NicknameDialog from '../components/NicknameDialog.svelte'
  import CustomStatusDialog from '../components/CustomStatusDialog.svelte'
  import ServerMenu from '../components/ServerMenu.svelte'
  import BlockDialog from '../components/BlockDialog.svelte'
  import ServerChip from '../components/ServerChip.svelte'
  import { STATUS_LABEL, myStatusIn } from '../lib/serverStatus'
  import ServerNameEdit from '../components/ServerNameEdit.svelte'
  import ServerSettings from '../components/ServerSettings.svelte'
  import InviteDialog from '../components/InviteDialog.svelte'
  import ServerActionDialog from '../components/ServerActionDialog.svelte'
  import InviteLinkDialog from '../components/InviteLinkDialog.svelte'
  import BuildLinkDenied from '../components/BuildLinkDenied.svelte'
  import { inviteLinks } from '../lib/inviteLinks.svelte'
  import { requestCreateCategory } from '../lib/categoryUi.svelte'
  import { clickOutside, containsOwned, modal, narrowerThan } from '../lib/actions'
  import { NARROW_BODY, orderOf, searchMakesRoom, sidebarLayout } from '../lib/layout'
  import { hasPersonalOrder, resetPersonalOrder, savePersonalOrder } from '../lib/channelOrder.svelte'
  import { COLUMNS, fitColumns, RIGHT_DEFAULT, RIGHT_MIN } from '../lib/columns'
  import { columns, resetColumn, setColumn } from '../lib/columns.svelte'
  import { CHAT_TOGGLE_ID, setVoiceChat, voiceChat } from '../lib/voiceChat.svelte'
  import ColumnHandle from '../components/ColumnHandle.svelte'
  import ReportBug from '../components/ReportBug.svelte'
  import PatchNotes from '../components/PatchNotes.svelte'
  import { patchNotes, previousPatchNotes } from '../patchNotes'
  import { markPatchNotesSeen, patchNotesSeen } from '../lib/patchNotesSeen.svelte'
  import { installUpdate, restartBlocked, updates, UPDATE_READY_TIP } from '../lib/updates.svelte'
  import CrashReportPrompt from '../components/CrashReportPrompt.svelte'
  import ConversationList from '../components/ConversationList.svelte'
  import GoLiveDialog from '../components/GoLiveDialog.svelte'
  import StreamClashDialog from '../components/StreamClashDialog.svelte'
  import QotyBanner from '../components/QotyBanner.svelte'
  import QotyStart from '../components/QotyStart.svelte'
  import PeopleBoard from '../components/PeopleBoard.svelte'
  import PeoplePicker from '../components/PeoplePicker.svelte'
  import GroupMembers from '../components/GroupMembers.svelte'
  import SearchResults from '../components/SearchResults.svelte'
  import { closeSearch, openHit, search } from '../lib/search.svelte'
  import { toRequest } from '../lib/searchQuery'
  // Profiles: the quick card and the full profile
  import ProfileCardPopover from '../components/ProfileCardPopover.svelte'
  import { closeCustomStatus, closeFull, closeRename, openCard, profileUi } from '../lib/profileCard.svelte'
  import { onMount, tick, untrack } from 'svelte'
  import { myServerTips, voice, voiceApi } from '../lib/voice.svelte'
  import { soundboard } from '../lib/soundboard.svelte'
  import { findWatch, followLiveFreeze, stream, streamApi } from '../lib/stream/stream.svelte'
  import { bumpOnRise, chipIn, pillIn, popOut, reveal, rise, settleIn, slideEdge } from '../lib/motion'
  import { miniPick, pendingWatchReady } from '../lib/stream/viewer'
  import { callView, openFull } from '../lib/stream/viewer.svelte'
  import { PANEL_ID, PANEL_TOGGLE_ID, setFullPanels } from '../lib/stream/fullPanels'
  import { closeGoLive, goLiveUi } from '../lib/stream/golive.svelte'
  import { api, errorText, type ClipJob } from '../lib/tauri'
  import { app, clock, loadProfile, openDm, ui } from '../lib/store.svelte'
  import { presenceOf } from '../lib/presence'
  import BadgeToast from '../components/BadgeToast.svelte'
  import GroupIconCrop from '../components/GroupIconCrop.svelte'
  import { badgeStore, logoClick } from '../lib/badges.svelte'
  import { applyEvent, dropClipJob, setClipJob, setShownChannel, trimHistory } from '../lib/state'
  import { chatBadge, conversationName, homeBadge, inVoice, isNotes, notesId, serverBadge, watchOpen, type OpenWatch } from '../lib/conversations'
  import { baseName, displayName, isMember, liveIn } from '../lib/selectors'
  import { CONN_PILL_DELAY_MS, isRefusal } from '../lib/conn'
  import { avatarColor, initial } from '../lib/avatar'
  import Avatar from '../components/Avatar.svelte'
  import Name from '../components/Name.svelte'
  import { keybindsApi, pageActionFor } from '../lib/keybinds'
  import { watchWindowFocus } from '../lib/windowFocus.svelte'
  import type { User } from '../lib/protocol/User'
  // The quick switcher (#309)
  import QuickSwitcher from '../components/QuickSwitcher.svelte'
  import PinnedBuild from '../components/PinnedBuild.svelte'
  import { pinShown } from '../lib/pinnedBuild.svelte'
  import { chooseRightView, rightHidden, settleRightViews, shownRightView } from '../lib/rightViews.svelte'
  import RightViewTabs, { type RightViewTab } from '../components/RightViewTabs.svelte'
  import { openMessage } from '../lib/openMessage'
  import type { Message } from '../lib/protocol/Message'
  import { globalSwitch, SAME_PRESS_MS, loadRecents, pushRecent, saveRecents, switcherKey, type Place } from '../lib/quickSwitch'
  import type { ActionContext } from '../lib/quickActions'
  import { memberServers } from '../lib/reactions'
  import { playToCall } from '../lib/soundboard.svelte'
  import { isNotFound, isRateLimited } from '../lib/soundboard'
  import { pickSource } from '../lib/stream/golive.svelte'
  import { isWindows } from '../lib/stream/platform'
  // The inbox (#306)
  import InboxPopover from '../components/InboxPopover.svelte'
  import { closeInbox, inbox, inboxBadge, openInbox, openItem, toggleInbox } from '../lib/inbox.svelte'
  import { badgeText } from '../lib/inbox'
  import { orderedServers } from '../lib/serverOrder'
  import { moveServerTo, stepServer } from '../lib/serverOrder.svelte'
  import { railDrag } from '../lib/railDrag'

  let { user, onLogout }: { user: User; onLogout: () => void } = $props()
  // rings in the voice list: who's talking, plus whose soundboard sound is playing (render only: never voice.speaking)
  const ringing = $derived(soundboard.playing.size ? new Set([...voice.speaking, ...soundboard.playing]) : voice.speaking)
  // Signed in as `user`; app.state.me follows your profile edits (ProfileUpdated) once Ready has landed.
  const me = $derived(app.state.me ?? user)

  const win = getCurrentWindow()
  let activeServerId = $state<string | null>(null)
  let activeChannelId = $state<string | null>(null)
  let settingsOpen = $state(false)
  /** The server a Quote of the Year is being started for (its start dialog is open). */
  let qotyStart = $state<string | null>(null)

  // The animation freeze while you stream; here so it outlives the voice panel. Returning the stop
  // is what ends it with the shell: a `{ followLiveFreeze() }` body would leak it.
  $effect(() => followLiveFreeze())
  let settingsSection = $state<Section>('voice')
  // The reconnecting pill waits CONN_PILL_DELAY_MS, so a blip doesn't flash it; a refusal shows at
  // once (it says why). A JS timer, not a CSS delay, which the .unfocused pause would hold back.
  const connDown = $derived(app.state.conn !== 'connected')
  const connRefused = $derived(isRefusal(app.state.conn))
  let connShown = $state(false)
  $effect(() => {
    if (!connDown) {
      connShown = false
      return
    }
    if (connRefused) {
      connShown = true
      return
    }
    const t = setTimeout(() => (connShown = true), CONN_PILL_DELAY_MS)
    return () => clearTimeout(t)
  })
  // Nothing is bound by default: until they've chosen, nudge people to pick their keys (Windows;
  // on Linux the compositor binds them).
  let pickKeys = $state(false)
  const windows = !navigator.userAgent.includes('Linux')
  async function checkKeybinds() {
    if (!windows) return
    try {
      pickKeys = !(await keybindsApi.get()).chosen
    } catch {
      /* the nudge is optional */
    }
  }
  function openSettings(section: Section = 'voice') {
    settingsSection = section
    settingsOpen = true
  }
  async function dismissPickKeys() {
    pickKeys = false
    try {
      await keybindsApi.set((await keybindsApi.get()).binds) // saving 'none' counts as a choice
    } catch {
      /* shown again next launch */
    }
  }
  let reportOpen = $state(false)
  let notesOpen = $state(false)
  function openPatchNotes() {
    notesOpen = true
    markPatchNotesSeen(patchNotes.id)
  }
  // #82: a newer version, found while running. Never during a call (the core refuses too); never by itself.
  const updateBlocked = $derived(restartBlocked())
  function restartToUpdate() {
    if (updateBlocked || updates.installing) return
    // a failure is logged and its reason shows in the button's tooltip (#233): the button stays, try again later
    installUpdate(true).catch(() => {})
  }
  // #536: in a call it says the update is ready instead (quiet, never a restart); the call ending brings the button back
  const updateTip = $derived(updateBlocked ? UPDATE_READY_TIP : updates.error ? `Couldn't update: ${updates.error}` : undefined)
  const updateShown = $derived(updates.offer ? (updateBlocked ? 'ready in a call' : 'restart') : null)
  let updateShownLogged: string | null = null
  $effect(() => {
    // what you were shown, for a report about an update that never happened (#536)
    if (updateShown === updateShownLogged) return
    updateShownLogged = updateShown
    if (updateShown) void api.uiLog(`update: title bar shows ${updateShown === 'restart' ? 'Restart to update' : 'Update ready (in a call)'}`, 'info')
  })
  /** Your avatar and name (#168): one control, opening your own card (status and Settings are on it). */
  let meButton = $state<HTMLButtonElement>()
  const myCardOpen = $derived(!!meButton && profileUi.card?.opener === meButton)
  // Full view takes the whole window: both side panels hide, and a toggle in each top corner of its
  // bar brings one back.
  // Every full view starts with both hidden (nothing is remembered); swapping its stream or coming
  // back to it from the mini-preview is the same full view, so what you opened stays open.
  const panels = $state({ left: false, right: false })
  const fullShown = $derived(callView.fullViews > 0)
  let hadFull = false
  $effect(() => {
    const has = !!callView.full || !!callView.own
    untrack(() => {
      if (has && !hadFull) {
        panels.left = false
        panels.right = false
      }
      hadFull = has
    })
  })
  const hideLeft = $derived(fullShown && !panels.left)
  // A narrow window shows one side panel: a replies panel opened from search hides the results meanwhile (#97).
  let narrowBody = $state(false)
  let sidePanel = $state<HTMLElement>()
  let rightPanel = $state<HTMLElement>()
  const leftName = $derived(activeServerId ? 'Channels' : 'Conversations')
  setFullPanels({
    get left() { return panels.left },
    get right() { return panels.right },
    get leftName() { return leftName },
    get hasRight() { return rightAvailable.length > 0 },
    get rightName() { return rightKind ? RIGHT_VIEW[rightKind].label : 'Members' },
    toggle: (side) => (panels[side] = !panels[side]),
  })
  let serverMenuOpen = $state(false)
  /** The server being renamed in place at the top of its channel list (#55), when it's the one showing. */
  let renamingServerId = $state<string | null>(null)
  let serverToggle = $state<HTMLButtonElement>()
  /** The same for the server menu. */
  function closeServerMenu(e: Event) {
    serverMenuOpen = false
    if (e instanceof KeyboardEvent) serverToggle?.focus()
  }
  // The server whose settings are open: the active one (sidebar header menu), or any tab's (its right-click menu, #161).
  let serverSettingsId = $state<string | null>(null)
  const settingsServer = $derived(serverSettingsId ? (app.state.servers.find((s) => s.id === serverSettingsId) ?? null) : null)
  // Both belong to the server they were opened on.
  $effect(() => {
    void activeServerId
    serverMenuOpen = false
    serverSettingsId = null
  })
  let creating = $state(false)
  let newName = $state('')
  let createError = $state('')
  /** People picker: a new DM/group from Home, or Add people in a conversation. */
  let picker = $state<null | { mode: 'new' } | { mode: 'add'; channelId: string }>(null)
  // Badges depend on mute expiry: they re-evaluate on the shared clock.
  const nowIso = $derived(clock.nowIso)
  onMount(() => void checkKeybinds())
  onMount(watchWindowFocus)
  // The clips you're sending: the ones the core already has (after a restart, the ones left over), then every
  // change as `clip://job`. An event beats the list for its job (it's newer). A posted clip's card stays a
  // moment (the clip itself may arrive just after), then goes even if the clip never showed up here.
  const POSTED_CARD_MS = 5_000
  onMount(() => {
    let off: (() => void) | null = null
    let gone = false
    const timers = new Set<ReturnType<typeof setTimeout>>()
    void (async () => {
      const heard = new Set<string>()
      try {
        const f = await listen<ClipJob>('clip://job', (e) => {
          const job = e.payload
          heard.add(job.id)
          app.state = setClipJob(app.state, job)
          if (job.stage !== 'done' || !job.message_id) return
          const t = setTimeout(() => {
            timers.delete(t)
            app.state = dropClipJob(app.state, job.id)
          }, POSTED_CARD_MS)
          timers.add(t)
        })
        if (gone) return f()
        off = f
      } catch {
        // no progress events: the jobs still show as they were at start
      }
      const jobs = await api.clipJobs().catch(() => [] as ClipJob[])
      if (gone) return
      for (const j of jobs ?? []) if (!heard.has(j.id)) app.state = setClipJob(app.state, j)
    })()
    return () => {
      gone = true
      off?.()
      for (const t of timers) clearTimeout(t)
    }
  })
  // The channel whose messages are on screen (the alert rule and jumps go by it): a voice channel's only while its
  // chat panel shows (#226); its stage alone shows none.
  $effect(() => {
    ui.openChannelId = activeChannel?.kind === 'voice' || convoFull ? (chatOnScreen ? activeChannelId : null) : activeChannelId
  })
  // Leaving a channel trims it to its newest messages (scrolling up there fetches older ones again), and the state
  // learns which chat is open: live messages for every other one stay as trimmed (`setShownChannel`).
  // Done when the next channel opens, not in a teardown: a teardown on the shell going away (sign-out)
  // is handed the state from before the reset, and writing that back restores the old session.
  let shown: string | null = null
  $effect(() => {
    const left = shown
    shown = activeChannelId
    const open = shown
    untrack(() => {
      const next = setShownChannel(app.state, open)
      app.state = left && left !== open ? trimHistory(next, left) : next
    })
  })
  const home = $derived(homeBadge(app.state, nowIso))
  /** Where the call you're in lives (#220): its server's id, 'home' for a DM or group call, or null. */
  const callAt = $derived.by(() => {
    const ch = voice.channelId ? app.state.channels[voice.channelId] : undefined
    return !ch ? null : (ch.server_id ?? 'home')
  })

  // Right-click a server tab (#161): its settings, and mute/unmute the whole server (ServerMenu).
  let serverMenu = $state<null | { id: string; x: number; y: number; opener: HTMLElement }>(null)

  // Removed from (or left) the open conversation: step back to Home and say why. The open server
  // channel was deleted: go to another of the server's channels. Only fires when a channel we had
  // actually seen disappears (a just-created one may not have arrived yet).
  let notice = $state('')
  // Each line shows for 4 s from when it's said: a newer line isn't cut short by an older one's timer.
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  function say(line: string) {
    notice = line
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice = ''), 4000)
  }
  let watch: OpenWatch | null = null
  let lastTitle = ''
  $effect(() => {
    const id = activeChannelId
    if (!id) {
      watch = null
      return
    }
    const ch = app.state.channels[id]
    if (ch) lastTitle = ch.server_id && ch.kind !== 'voice' ? `#${ch.name}` : conversationName(app.state, id)
    const w = watchOpen(watch, id, !!ch)
    watch = w.state
    if (!w.removed) return
    const server = activeServerId
    if (server) untrack(() => selectServer(server))
    else activeChannelId = null
    say(server ? `${lastTitle} was deleted.` : `You're no longer in ${lastTitle}.`)
  })
  // The open server was deleted (#184): back to Home, saying so. Only once it had been seen (a just-created one may
  // not have arrived yet).
  let seenServer: { id: string; name: string } | null = null
  $effect(() => {
    const id = activeServerId
    const srv = id ? app.state.servers.find((s) => s.id === id) : undefined
    if (srv) {
      seenServer = { id: srv.id, name: srv.name }
      return
    }
    if (!id || seenServer?.id !== id) return
    const name = seenServer.name
    seenServer = null
    untrack(() => {
      activeServerId = null
      activeChannelId = null
    })
    say(`${name} was deleted.`)
  })
  const pickerTarget = $derived(picker?.mode === 'add' ? app.state.channels[picker.channelId] : null)
  const pickerOthers = $derived(
    picker?.mode === 'add' ? (app.state.dmMembers[picker.channelId] ?? []).filter((u) => u !== app.state.me?.id) : [],
  )

  async function openConversation(id: string) {
    activeServerId = null
    activeChannelId = id
  }

  /** Put a just-created conversation into state before showing it (its gateway event may lag). */
  function adopt(ch: import('../lib/protocol/Channel').Channel): string {
    if (!app.state.channels[ch.id]) app.state = applyEvent(app.state, { t: 'ChannelCreated', d: { channel: ch } }, Date.now())
    return ch.id
  }

  async function messageUser(userId: string) {
    try {
      await openConversation(await openDm(userId))
    } catch (e) {
      say(errorText(e))
    }
  }

  async function pickerDone(ids: string[]) {
    const p = picker
    picker = null
    if (!p) return
    try {
      if (p.mode === 'new') {
        await openConversation(adopt(await api.createDm(ids)))
      } else {
        const ch = app.state.channels[p.channelId]
        const members = (app.state.dmMembers[p.channelId] ?? []).filter((u) => u !== app.state.me?.id)
        if (ch?.kind === 'dm') {
          // Discord-style: adding people to a DM starts a new group; the DM stays as it is.
          await openConversation(adopt(await api.createDm([...members, ...ids])))
        } else {
          await api.addMembers(p.channelId, ids)
        }
      }
    } catch (e) {
      say(errorText(e))
    }
  }

  async function createServer(e: SubmitEvent) {
    e.preventDefault()
    createError = ''
    try {
      const s = await api.createServer(newName.trim())
      creating = false
      newName = ''
      // the ServerCreated/ChannelCreated events may still be in flight: select once they land
      const pick = () => (app.state.servers.some((x) => x.id === s.id) ? selectServer(s.id) : setTimeout(pick, 50))
      pick()
    } catch (err) {
      createError = errorText(err)
    }
  }

  // in your own order (#185): drag a tab, Alt+Left / Alt+Right on it, or Move left / right in its menu
  const servers = $derived(orderedServers(app.state.servers, app.state.serverOrder))
  const moved = (p: Promise<string | null>) => void p.then((msg) => msg && say(msg))
  function tabKeys(e: KeyboardEvent, id: string) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    moved(stepServer(id, e.key === 'ArrowLeft' ? -1 : 1))
  }
  const activeServer = $derived(servers.find((s) => s.id === activeServerId) ?? null)
  const member = $derived(activeServerId ? isMember(app.state, activeServerId) : false)
  const activeChannel = $derived(activeChannelId ? app.state.channels[activeChannelId] : null)
  // #845: a stream playing in the main area isn't relaid out every frame while a panel slides: only the panel moves
  const videoOnScreen = $derived(fullShown || (activeChannel?.kind === 'voice' && stream.watching.some((w) => w.channelId === activeChannelId)))
  /** A DM or group call's stream in full view (#51), in place of the conversation: its streamer, while it's watched. */
  const convoFull = $derived.by(() => {
    const f = callView.full
    const convo = activeChannel?.kind === 'dm' || activeChannel?.kind === 'group'
    return convo && f && f.channelId === activeChannelId && findWatch(f.channelId, f.streamer) ? f.streamer : null
  })
  /** Your own stream in a DM or group call in full view (#609), in place of the conversation. */
  const convoOwn = $derived(
    !convoFull && (activeChannel?.kind === 'dm' || activeChannel?.kind === 'group') && !!activeChannelId &&
      callView.own === activeChannelId && stream.live?.channelId === activeChannelId,
  )
  // Resizable side columns (#160). What the right column holds sets its default; a column that isn't showing (full
  // view, the narrow-window search hand-off, Home with nothing on the right) has no handle and takes no room. Saved
  // widths are fitted to the body's width, so a shrinking window narrows them (lib/columns.ts).
  // A voice channel's chat (#226) takes the members list's place beside its stage while it's open, with its own width.
  const chatOpen = $derived(!!activeChannelId && activeChannel?.kind === 'voice' && !!activeServerId && member && voiceChat.open)
  // the results kept behind a voice channel's chat (#230) come back once it's gone (closed, or another channel)
  $effect(() => {
    if (search.behindChat && !chatOpen) search.behindChat = false
  })
  // A stream in full view (#63) shows the open chat as a strip beside it (FullView: it stays in full screen), so the
  // column doesn't hold it meanwhile; the members list is there instead.
  const chatInStrip = $derived((chatOpen && fullShown) || ((!!convoFull || convoOwn) && voiceChat.open))
  // The right column's views (#638): every one that could fill it now; more than one shows a switcher at its top
  // (lib/rightViews.svelte.ts: the last choice in this place, a view that just arrived, or the first by rank). A pinned
  // build (#619) is there from any view, a DM too.
  type RightKind = keyof typeof RIGHT_DEFAULT
  const RIGHT_RANK: RightKind[] = ['search', 'chat', 'build', 'members', 'group']
  const RIGHT_VIEW: Record<RightKind, { label: string; icon: RightViewTab['icon'] }> = {
    search: { label: 'Search results', icon: 'search' },
    chat: { label: 'Chat', icon: 'message' },
    build: { label: 'Pinned build', icon: 'pin' },
    members: { label: 'Members', icon: 'users' },
    group: { label: 'Members', icon: 'users' },
  }
  const rightPlace = $derived(activeServerId ? `s:${activeServerId}` : activeChannelId ? `c:${activeChannelId}` : 'home')
  const rightAvailable = $derived(RIGHT_RANK.filter((k) =>
    k === 'search' ? search.open
      : k === 'chat' ? chatOpen && !chatInStrip
        : k === 'build' ? pinShown()
          : k === 'members' ? !!activeServerId
            : !activeServerId && activeChannel?.kind === 'group' && !!activeChannelId))
  $effect.pre(() => settleRightViews(rightPlace, rightAvailable))
  const rightKind = $derived(shownRightView(rightPlace, rightAvailable, RIGHT_RANK) as RightKind | null)
  // the chat's tab carries its unreads while another tab shows (the stage's toggle does too)
  const chatTabBadge = $derived.by(() => {
    if (rightKind === 'chat' || !activeChannel || !rightAvailable.includes('chat')) return null
    const b = chatBadge(app.state, activeChannel, nowIso)
    return b.mentions || b.unread ? { label: b.label } : null
  })
  const rightTabs = $derived<RightViewTab[]>(rightAvailable.length > 1 ? rightAvailable.map((k) => ({ id: k, ...RIGHT_VIEW[k], badge: k === 'chat' ? chatTabBadge : null })) : [])
  const tabbed = $derived(rightTabs.length > 1)
  // the results show while they're the right column's view (#638: a voice channel's chat or another view picked in
  // the switcher keeps them open behind it, #230)
  const searchShown = $derived(rightKind === 'search')
  const searchAside = $derived(searchMakesRoom({ narrow: narrowBody, searchOpen: searchShown, threadOpen: !!ui.openThreadId }))
  const hideRight = $derived((fullShown && !panels.right) || searchAside)
  // Before a panel hides: a menu open in it closes (an unseen menu would take Esc first), and focus in
  // it moves to the toggle that brings it back (or it would fall to the top of the page).
  $effect.pre(() => {
    const [left, right] = [hideLeft, hideRight]
    untrack(() => {
      if (left) serverMenuOpen = false
      const at = document.activeElement
      const to = left && sidePanel && containsOwned(sidePanel, at) ? 'left' : right && rightPanel && containsOwned(rightPanel, at) ? 'right' : null
      if (to) void tick().then(() => document.getElementById(PANEL_TOGGLE_ID[to])?.focus())
    })
  })
  const showLeft = $derived(!hideLeft)
  const showRight = $derived(!hideRight && rightKind !== null)
  const chatOnScreen = $derived((showRight && rightKind === 'chat') || chatInStrip)
  // the views there but not on screen, for their own controls (the stage's chat toggle, Esc in the search box)
  $effect(() => {
    const hidden = rightAvailable.filter((k) => !(showRight && k === rightKind))
    untrack(() => {
      if (hidden.join() !== rightHidden.views.join()) rightHidden.views = hidden
    })
  })
  // While the switcher shows, one shared width (its own, saved as `tabs`), so changing tabs never moves the column;
  // a single view keeps its own, as before.
  const rightColumn = $derived(tabbed ? 'tabs' : rightKind === 'chat' ? 'chat' : 'right')
  const rightSaved = $derived(columns[rightColumn])
  // A click's ask for the chat's message box counts only while the chat can show: one made while it can't (search
  // results in its place, full view) mustn't take the focus whenever it next appears.
  $effect(() => {
    if (!chatOnScreen && voiceChat.focusWanted > untrack(() => voiceChat.focusDone)) voiceChat.focusDone = voiceChat.focusWanted
  })
  let bodyEl = $state<HTMLElement>()
  let bodyWidth = $state(0)
  $effect(() => {
    if (!bodyEl || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => (bodyWidth = entries[entries.length - 1]?.contentRect.width ?? 0))
    ro.observe(bodyEl)
    return () => ro.disconnect()
  })
  const rightMin = $derived(tabbed ? Math.max(...rightAvailable.map((k) => RIGHT_MIN[k])) : RIGHT_MIN[rightKind ?? 'members'])
  const rightDefault = $derived(tabbed ? Math.max(...rightAvailable.map((k) => RIGHT_DEFAULT[k])) : RIGHT_DEFAULT[rightKind ?? 'members'])
  const fitted = $derived(fitColumns({ saved: { left: columns.left, right: rightSaved }, body: bodyWidth, left: showLeft, right: showRight, rightDefault, rightMin }))
  const rightLabel = $derived(rightKind === 'search' ? 'Resize the search results' : rightKind === 'chat' ? 'Resize the chat' : rightKind === 'build' ? 'Resize the pinned build' : 'Resize the members list')
  const RIGHT_VIEW_ID = 'right-view'
  // A focused tab that goes (its view closed) or the whole row going (one view left) would drop the focus to the
  // page: before the update it's handed to the tab now chosen, or to the panel.
  $effect.pre(() => {
    const kind = rightKind
    const withTabs = tabbed
    untrack(() => {
      const at = document.activeElement
      if (!(at instanceof HTMLElement) || !at.closest('.right-tabs')) return
      if (withTabs && at.id === `right-tab-${kind}`) return
      void tick().then(() => document.getElementById(withTabs && kind ? `right-tab-${kind}` : RIGHT_VIEW_ID)?.focus())
    })
  })
  /** The chat's close button: the panel goes, and the focus it had goes to the stage's toggle. */
  function closeChat() {
    const at = document.activeElement
    const inside = !at || at === document.body || !!rightPanel?.contains(at)
    setVoiceChat(false)
    if (inside) void tick().then(() => document.getElementById(CHAT_TOGGLE_ID)?.focus())
  }
  // The channel views below take their id from activeChannelId (a plain string), never activeChannel.id: for the
  // moment a channel leaves the data before its view goes (a sign-out's reset, a delete), activeChannel is undefined,
  // and reading .id there threw and left the window blank after a sign-in (2026-11-03).

  /** Show channel `id` (with its server), if it exists. */
  function showChannel(id: string) {
    const ch = app.state.channels[id]
    if (!ch) return
    activeServerId = ch.server_id
    activeChannelId = id
  }
  // The call view asked to be shown (a Watch from a toast or popover, Join & watch, the mini-preview).
  $effect(() => {
    const id = callView.goTo
    if (!id) return
    untrack(() => {
      showChannel(id)
      callView.goTo = null
    })
  })
  // Your own profile, once per connection (Ready empties the cache): its unseen badges light the
  // [NEW] dot on your avatar even when they were given while you were away (#49).
  const ownCached = $derived(!!app.state.profiles[me.id])
  $effect(() => {
    if (app.state.conn !== 'connected' || ownCached) return
    untrack(() => loadProfile(me.id).catch(() => {}))
  })
  // Edit profile on your own card asks for the profile editor.
  $effect(() => {
    if (!profileUi.edit) return
    untrack(() => {
      profileUi.edit = false
      openProfileEditor()
    })
  })
  // Settings on your own card (#168).
  $effect(() => {
    if (!profileUi.settings) return
    untrack(() => {
      profileUi.settings = false
      openSettings()
    })
  })
  // Search covers one server, or one conversation: going elsewhere closes its results (a result's
  // click stays in the same scope, so it never does). Signing out closes them too.
  $effect(() => {
    const sc = search.scope
    if (!search.open || !sc) return
    const stays = sc.kind === 'server' ? activeServerId === sc.serverId : activeServerId === null && activeChannelId === sc.channelId
    if (!stays) untrack(closeSearch)
  })
  $effect(() => () => untrack(closeSearch))
  // Something asked for a line to show for a moment (a jump into a deleted channel).
  $effect(() => {
    const line = ui.notice
    if (!line) return
    untrack(() => {
      say(line)
      ui.notice = null
    })
  })
  // A jump to a message (lib/jump.ts) asked for its channel.
  $effect(() => {
    const id = ui.goTo
    if (!id) return
    untrack(() => {
      showChannel(id)
      // a jump or a notification into a voice channel's chat (#226): its panel opens to show it, in the right column
      // search results would otherwise hold; a search hit there keeps them behind the chat, to come back to (#230)
      if (app.state.channels[id]?.kind === 'voice') {
        if (search.open) search.behindChat = true
        setVoiceChat(true)
      }
      ui.goTo = null
    })
  })

  // Joined with an invite (#80): to the server.
  $effect(() => {
    const id = ui.goServer
    if (!id) return
    untrack(() => {
      if (app.state.servers.some((x) => x.id === id)) selectServer(id)
      ui.goServer = null
    })
  })

  // The watch in full view ended (stopped, the stream ended, voice left): no full view to go back to.
  $effect(() => {
    const f = callView.full
    if (f && !findWatch(f.channelId, f.streamer)) callView.full = null
  })
  // Your own stream ended (or moved): nothing of yours to show in full view (#609).
  $effect(() => {
    const own = callView.own
    if (own && stream.live?.channelId !== own) callView.own = null
  })

  // Join & watch: watch once the join has connected in that channel. A failed join, a join elsewhere
  // meanwhile, or the stream ending first drops it.
  $effect(() => {
    const p = callView.joinThenWatch
    if (!p) return
    const v = { channelId: voice.channelId, connection: voice.connection }
    const live = !!liveIn(app.state, p.channelId)[p.streamer]
    const stillJoining = voice.joining === p.channelId || v.channelId === p.channelId
    if (!live || !stillJoining || voice.joinFailed) {
      callView.joinThenWatch = null
      return
    }
    if (!pendingWatchReady(p, v)) return
    untrack(() => {
      callView.joinThenWatch = null
      void streamApi.watch(p.channelId, p.streamer)
      openFull(p)
    })
  })

  // Leaving voice (or losing the connection) while the Go Live dialog is open: drop the picked capture.
  $effect(() => {
    const p = goLiveUi.picked
    const here = voice.channelId === goLiveUi.channelId && voice.connection === 'connected'
    if (!here && (p || goLiveUi.channelId)) {
      // a picker error or capture from a call you've left must not come back later
      p?.track.stop()
      closeGoLive()
    }
  })

  /** The call the main area shows, if any: a voice channel's stage (its watches show in the grid), or a DM or group's
   *  stream in full view; the rest show in the mini-preview. */
  const shownCall = $derived(activeChannel?.kind === 'voice' && (!activeServerId || member) ? activeChannel.id : convoFull ? activeChannelId : null)
  // #62: one stream for the mini-preview: the focused one, else the one it showed before (it doesn't hop when another
  // starts), else the newest. Every watch is in one call, so it shows when that call isn't the one on screen.
  const miniKey = $derived(miniPick(stream.watching, callView.full, callView.mini))
  $effect(() => {
    // only while it's on screen: on the call itself nothing is kept for it, so leaving shows the newest
    const k = miniKey && miniKey.channelId !== shownCall ? miniKey : null
    untrack(() => {
      const was = callView.mini
      if (k?.channelId !== was?.channelId || k?.streamer !== was?.streamer) callView.mini = k && { channelId: k.channelId, streamer: k.streamer }
    })
  })
  const mini = $derived(
    miniKey && miniKey.channelId !== shownCall
      ? { channelId: miniKey.channelId, streamer: miniKey.streamer, key: `${miniKey.channelId}/${miniKey.streamer}`, more: stream.watching.length - 1 }
      : null,
  )

  // Launch lands on Home (a clean slate); only the person who creates a server is moved into it.

  function selectServer(id: string) {
    activeServerId = id
    // the top text channel, as the sidebar lists them (positions count within a category, #54)
    const l = sidebarLayout(app.state, id)
    const general = [...l.top, ...l.sections.flatMap((x) => x.channels)].find((c) => c.kind === 'text')
    activeChannelId = general?.id ?? null
  }

  // ---- the inbox (#306) ----
  let inboxButton = $state<HTMLButtonElement>()
  /** Closed by Esc or a press outside: Esc gives the focus back to its button. */
  function closeInboxPopover(e?: Event) {
    closeInbox()
    if (e instanceof KeyboardEvent) inboxButton?.focus()
  }
  // signed out (the shell goes): it starts closed next time
  $effect(() => () => untrack(closeInbox))

  // ---- the quick switcher (#309) ----
  let switcherOpen = $state(false)
  /** Places visited on this device, newest first (`s:<server>` / `c:<channel>`). */
  let recents = $state<string[]>(loadRecents())
  const here = $derived(activeChannelId ? `c:${activeChannelId}` : activeServerId ? `s:${activeServerId}` : null)
  $effect(() => {
    const key = here
    if (!key) return
    untrack(() => {
      recents = pushRecent(recents, key)
      saveRecents(recents)
    })
  })
  /** When an in-app key last opened or closed it, and when the global bind (#319) last fired with Pulse in front: a
   *  global bind on the in-app keys (Ctrl+K) reaches both, in either order, and is still one press. */
  let localSwitchAt = -Infinity
  let globalSwitchAt = -Infinity
  /** Ctrl+K anywhere toggles it; `/` opens it while nothing that takes text has focus (lib/quickSwitch.ts). Another
   *  dialog open keeps its keys. */
  function switcherKeys(e: KeyboardEvent) {
    const blocked = !switcherOpen && !!document.querySelector('[aria-modal="true"]')
    const does = switcherKey(e, { open: switcherOpen, blocked })
    if (!does) return
    e.preventDefault()
    if (performance.now() - globalSwitchAt < SAME_PRESS_MS) return
    switcherOpen = does === 'toggle' ? !switcherOpen : true
    localSwitchAt = performance.now()
  }
  /** The global keybind (#319): the core brought the window up; open the switcher, or close it when Pulse was already
   *  in front with it open (pressed again, as a launcher's key does). Another dialog open keeps the window as it is. */
  $effect(() => {
    const ask = ui.quickSwitch
    if (!ask) return
    untrack(() => {
      ui.quickSwitch = null
      if (ask.wasFocused) globalSwitchAt = performance.now()
      const blocked = !switcherOpen && !!document.querySelector('[aria-modal="true"]')
      switcherOpen = globalSwitch({ open: switcherOpen, wasFocused: ask.wasFocused, blocked, sinceLocalMs: performance.now() - localSwitchAt })
    })
  })
  /** A global keybind for leaving the call or Go Live (#72): as the call panel's buttons (lib/keybinds.ts says when). */
  $effect(() => {
    const a = ui.keybindAction
    if (!a) return
    untrack(() => {
      ui.keybindAction = null
      const does = pageActionFor(a, { inCall: !!voice.channelId, connected: voice.connection === 'connected', live: !!stream.live, canStream: isWindows() })
      if (does === 'leave') void voiceApi.leave()
      else if (does === 'goLive' && voice.channelId) void pickSource(voice.channelId)
    })
  })
  function switcherGo(p: Place, join: boolean) {
    if (p.kind === 'server') return selectServer(p.id)
    // a voice channel opens its stage; Join (Shift+Enter) joins it too, as the channel list's double click does
    showChannel(p.id)
    if (join && voice.channelId !== p.id && isMember(app.state, p.serverId ?? '')) void voiceApi.join(p.id)
  }
  /** Where the switcher's first Messages section (#320) searches: the server you're in (a member), else the DM or group
   *  you're in, else none. Your notes are none (#331): they're searched with everything else. */
  const quickScope = $derived.by(() => {
    const s = app.state
    const ch = activeChannelId ? s.channels[activeChannelId] : undefined
    return activeServerId
      ? member ? { serverId: activeServerId, channelId: null, label: activeServer?.name ?? '' } : null
      : ch && !ch.server_id && (ch.kind === 'dm' || ch.kind === 'group') && !isNotes(s, ch.id) ? { serverId: null, channelId: ch.id, label: conversationName(s, ch.id) } : null
  })
  /** The switcher's Messages section (#320) for `quickScope`: the same search route as the search box, its first page. */
  const quickMessages = $derived.by(() => {
    const scope = quickScope
    if (!scope) return null
    const { label, ...args } = scope
    return {
      label: `Messages in ${label}`,
      serverId: args.serverId,
      search: async (q: string) => (await api.searchMessages(args, toRequest(q, []))).hits,
      open: openHit,
    }
  })
  /** Its Builds section (#619): builds across your servers; one opens on its page, in its channel. */
  const quickBuilds = {
    search: (q: string, game: string | null, tag?: string) => api.searchBuilds(q, game ?? undefined, tag),
    open: (m: Message) => void openMessage(m),
  }
  /** Its "Messages everywhere" section (#331): every server you're in, your DMs, groups and notes, less `quickScope`. */
  const quickEverywhere = $derived.by(() => {
    const args = { serverId: quickScope?.serverId ?? null, channelId: quickScope?.channelId ?? null, everywhere: true }
    return {
      search: async (q: string) => (await api.searchMessages(args, toRequest(q, []))).hits,
      open: openHit,
    }
  })
  /** Its `recent:` (#835): your inbox's newest page (an item opens as it does from the inbox, and is read), and any
   *  other recent message opened where it lives. */
  const quickRecent = {
    inbox: async () => (await api.inbox(null, false, null)).items,
    openItem,
    open: openHit,
  }
  function quickContext(): ActionContext {
    const s = app.state
    const mine = memberServers(s)
    const serverName = new Map(s.servers.map((x) => [x.id, x.name]))
    const callCh = voice.channelId ? s.channels[voice.channelId] : undefined
    const connected = voice.connection === 'connected'
    const favs = new Map(s.soundFavourites.map((id, i) => [id, i]))
    const freq = new Map(s.frequentSounds.map((id, i) => [id, i]))
    const rank = (id: string) => (favs.has(id) ? favs.get(id)! : 1e4 + (freq.get(id) ?? 1e4))
    return {
      call: callCh ? { channelId: callCh.id, name: callCh.server_id ? (callCh.name ?? '') : conversationName(s, callCh.id), connected } : null,
      muted: voice.controls.muted,
      deafened: voice.controls.deafened,
      voiceChannels: Object.values(s.channels)
        .filter((c) => c.kind === 'voice' && !!c.server_id && mine.has(c.server_id))
        .sort((a, b) => (serverName.get(a.server_id!) ?? '').localeCompare(serverName.get(b.server_id!) ?? '') || a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name ?? '', server: serverName.get(c.server_id!) ?? '' })),
      sounds: Object.values(s.sounds).filter((x) => mine.has(x.server_id)).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name)),
      goLiveOff: !isWindows() ? "Streaming from Linux isn't supported yet" : !connected ? 'Wait until the call has connected' : stream.live ? "You're already live" : null,
      join: (id) => {
        showChannel(id)
        if (voice.channelId !== id) void voiceApi.join(id)
      },
      play: (sound) => void playToCall(sound).catch((e) => { if (!isRateLimited(e) && !isNotFound(e)) say(errorText(e)) }),
      toggleMute: () => void voiceApi.toggleMute(),
      toggleDeafen: () => void voiceApi.toggleDeafen(),
      leave: () => voiceApi.leave(),
      goLive: () => { if (voice.channelId) void pickSource(voice.channelId) },
      openSettings: (section) => openSettings(section),
      openProfileEditor: (section) => openProfileEditor(section),
      openNotes: s.me && !(notesId(s) && !s.hidden[notesId(s)!]) ? () => void messageUser(s.me!.id) : undefined,
      openInbox: () => openInbox(),
    }
  }

  async function logout() {
    await api.logout()
    onLogout()
  }
</script>

<svelte:window onkeydown={switcherKeys} />

{#snippet callBadge()}<span class="call-badge" aria-hidden="true"><Icon name="speaker" size={10} /></span>{/snippet}

<div class="app" {@attach settleIn}>
  <header data-tauri-drag-region>
    <!-- the logo egg (#49): 7 quick clicks; hidden on purpose, so no button or keyboard path -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <span class="logo" aria-hidden="true" onclick={() => logoClick()}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></svg>
    </span>
    <nav aria-label="Servers" use:railDrag={{ onDrop: (id, i) => moved(moveServerTo(id, i)), disabled: servers.length < 2 }}>
      <button class="tab" class:active={activeServerId === null} aria-label={callAt === 'home' ? "Home (you're in a call here)" : undefined} onclick={() => { activeServerId = null; activeChannelId = null }}>
        {#if callAt === 'home'}<span class="call-here call-home"><Icon name="home" size={16} />{@render callBadge()}</span>{:else}<Icon name="home" size={16} />{/if} Home{#if home > 0}<span class="count-pill" in:pillIn out:pillIn use:bumpOnRise={home}>{home > 99 ? '99+' : home}</span>{/if}
      </button>
      <span class="sep"></span>
      {#each servers as s (s.id)}
        {@const badge = serverBadge(app.state, s.id, nowIso)}
        {@const talking = inVoice(app.state, s.id)}
        <button class="tab" in:rise out:rise data-server={s.id} class:active={activeServerId === s.id} aria-label={callAt === s.id ? `${s.name} (you're in a call here)` : undefined} onclick={() => selectServer(s.id)}
          onkeydown={(e) => tabKeys(e, s.id)} oncontextmenu={(e) => { e.preventDefault(); serverMenu = { id: s.id, x: e.clientX, y: e.clientY, opener: e.currentTarget } }}>
          <!-- its icon (#55) when it has one, else its initial on its colour -->
          <span class="chip" class:call-here={callAt === s.id} class:pic={!!s.icon_hash} style:background={s.icon_hash ? undefined : avatarColor(s.id)}>{#if s.icon_hash}<ServerChip id={s.id} name={s.name} iconHash={s.icon_hash} still={s.icon_still} size={22} radius="var(--radius-xs)" />{:else}{initial(s.name)}{/if}{#if callAt === s.id}{@render callBadge()}{/if}{#if myStatusIn(app.state, s.id)}{@const st = myStatusIn(app.state, s.id)}<span class="own-status s-{st}" role="img" aria-label="Your status here: {STATUS_LABEL[st ?? 'online']}" data-tip="Your status here: {STATUS_LABEL[st ?? 'online']}"></span>{/if}</span>{s.name}
          <!-- the badge already says it for your own call's server -->
          {#if talking > 0 && callAt !== s.id}<span class="invc" aria-label="{talking} in voice" data-tip="{talking} in voice"><Icon name="speaker" size={14} /></span>{/if}
          {#if badge.mentions > 0}<span class="count-pill" in:pillIn use:bumpOnRise={badge.mentions}>{badge.mentions}</span>{:else if badge.dot}<span class="dot" aria-label="new messages"></span>{/if}
        </button>
      {/each}
      <button class="add" aria-label="Create a server" onclick={() => (creating = true)}><Icon name="plus" size={16} /></button>
    </nav>
    <div class="grow" data-tauri-drag-region></div>
    {#if connDown && connShown}
      <span class="conn" in:chipIn out:chipIn role="status"><ConnText /></span>
    {/if}
    {#if pickKeys}
      <span class="conn auto-report" in:chipIn out:chipIn role="status">Pick your mute and deafen keys. <button class="link" onclick={() => openSettings('keybinds')}>Choose</button> <button aria-label="Dismiss" onclick={dismissPickKeys}>×</button></span>
    {/if}
    <CrashReportPrompt />
    {#if ui.autoReported}
      <span class="conn auto-report" in:chipIn out:chipIn role="status">Something went wrong in Pulse last time, so we sent Greg a report. <button aria-label="Dismiss" onclick={() => (ui.autoReported = false)}>×</button></span>
    {/if}
    <!-- #155: icon only; the app-wide tooltip reads its aria-label -->
    <!-- #82: a newer Pulse is ready; aria-disabled, not disabled, in a call: a disabled button swallows the hover that shows the tooltip.
         #536: in a call it reads "Update ready" (it applies when you restart), and "Restart to update" once the call ends -->
    {#if updates.offer}
      <button class="win update" in:chipIn out:chipIn class:off={updateBlocked} aria-disabled={updateBlocked} data-tip={updateTip} onclick={restartToUpdate}>{updateBlocked ? 'Update ready' : 'Restart to update'}</button>
    {/if}
    <!-- #306: the inbox, your mentions and replies everywhere; its count of unread ones -->
    <span class="inbox-anchor">
      <button bind:this={inboxButton} class="win inbox" data-menu-toggle aria-haspopup="dialog" aria-expanded={inbox.open}
        aria-label={inboxBadge() > 0 ? `Inbox, ${inboxBadge()} unread` : 'Inbox'} data-tip="Inbox" onclick={toggleInbox}><Icon name="inbox" size={16} />{#if inboxBadge() > 0}<span class="count-pill" aria-hidden="true" in:pillIn out:pillIn use:bumpOnRise={inboxBadge()}>{badgeText(inboxBadge())}</span>{/if}</button>
      {#if inbox.open}<InboxPopover from={inboxButton} onClose={closeInboxPopover} />{/if}
    </span>
    <!-- #207: what's new; a dot until this release's notes are opened once on this device -->
    <button class="win notes" aria-label="Patch notes" onclick={openPatchNotes}><Icon name="scroll" size={16} />{#if patchNotesSeen.id !== patchNotes.id}<span class="new-dot" aria-hidden="true"></span>{/if}</button>
    <button class="win report" aria-label="Report a bug or suggest an idea" onclick={() => (reportOpen = true)}><Icon name="bug" size={16} /></button>
    <button class="win" aria-label="Minimise" onclick={() => win.minimize()}><Icon name="min" size={14} /></button>
    <button class="win" aria-label="Maximise" onclick={() => win.toggleMaximize()}><Icon name="square" size={14} /></button>
    <button class="win" aria-label="Close" onclick={() => win.close()}><Icon name="x" size={14} /></button>
  </header>

  <div class="body" bind:this={bodyEl} use:narrowerThan={{ px: NARROW_BODY, set: (v) => (narrowBody = v) }}>
    <aside id={PANEL_ID.left} class="panel side" use:reveal={{ side: 'left', hidden: hideLeft, space: !videoOnScreen }} bind:this={sidePanel} style:width="{fitted.left}px">
      <div class="panel-head">
        {#if activeServer && renamingServerId === activeServer.id}
          {@const sid = activeServer.id}
          <ServerNameEdit server={activeServer} onDone={(fromKey) => { if (renamingServerId === sid) renamingServerId = null; if (fromKey) void tick().then(() => serverToggle?.focus()) }} />
        {:else if activeServer}
          <button bind:this={serverToggle} class="head-btn" data-menu-toggle aria-haspopup="menu" aria-expanded={serverMenuOpen}
            onclick={() => (serverMenuOpen = !serverMenuOpen)}>{activeServer.name}<Icon name="chevron" size={14} /></button>
          {#if serverMenuOpen}
            <div class="menu head-menu menu-surface" in:popOut={{ from: serverToggle }} out:popOut={{ from: serverToggle }} role="menu" use:clickOutside={closeServerMenu}>
              <button class="menu-item" role="menuitem" onclick={() => { serverMenuOpen = false; serverSettingsId = activeServerId }}>Server settings</button>
              {#if member}
                <button class="menu-item" role="menuitem" onclick={() => { serverMenuOpen = false; renamingServerId = activeServerId }}>Rename</button>
              {/if}
              {#if member && activeServerId && app.state.layouts[activeServerId]}
                {@const sid = activeServerId}
                <button class="menu-item" role="menuitem" onclick={() => { serverMenuOpen = false; if (activeServerId) requestCreateCategory(activeServerId) }}>Create category</button>
                <!-- your own channel order (#304) -->
                {#if hasPersonalOrder(sid)}
                  <button class="menu-item" role="menuitem" onclick={() => { serverMenuOpen = false; resetPersonalOrder(sid).catch((e: unknown) => say(errorText(e))) }}>Reset to server order</button>
                {:else}
                  <button class="menu-item" role="menuitem" onclick={() => { serverMenuOpen = false; savePersonalOrder(sid, orderOf(sidebarLayout(app.state, sid))).catch((e: unknown) => say(errorText(e))) }}>Arrange channels just for me</button>
                {/if}
              {/if}
            </div>
          {/if}
        {:else}Direct messages{/if}
      </div>
      {#if activeServerId}
        <ChannelList serverId={activeServerId} {activeChannelId} voiceChannelId={voice.channelId} speaking={ringing}
          onSelect={(id) => (activeChannelId = id)}
          onJoinVoice={(id) => { activeChannelId = id; if (voice.channelId !== id && member) void voiceApi.join(id) }}
          onOpenChat={(id) => { activeChannelId = id; setVoiceChat(true, true) }}
          onMessage={messageUser} onVoiceSettings={() => openSettings('voice')} />
      {:else}
        <ConversationList activeId={activeChannelId} onOpen={openConversation} onNew={() => (picker = { mode: 'new' })}
          onLeft={(id) => { if (activeChannelId === id) activeChannelId = null }} />
      {/if}
      <VoiceStatus />
      <div class="me">
        <!-- your avatar and name: one click opens your own card, where your status and Settings are (#168); the same
             click again closes it (openCard toggles). Log out is at the bottom of Settings. -->
        <button bind:this={meButton} type="button" class="who-btn" aria-label={badgeStore.unseen > 0 ? 'Your profile (new badges)' : 'Your profile'} data-tip="Your profile"
          aria-haspopup="dialog" aria-expanded={myCardOpen} onclick={(e) => openCard(me.id, null, e.currentTarget)}>
          <span class="me-avatar"><Avatar id={me.id} name={baseName(me)} size={34} presence={presenceOf(app.state, me.id, clock.nowIso)} />{#if badgeStore.unseen > 0}<span class="new-dot" aria-hidden="true"></span>{/if}</span>
          <span class="who name-room"><Name userId={me.id} serverId={null} text={baseName(me)} interactive={false} surface="side" /><small>{connDown && connShown ? 'Offline' : presenceOf(app.state, me.id, clock.nowIso).label}</small></span>
        </button>
        {#if voice.channelId}
          {@const tips = myServerTips()}
          <button class="icon-btn me-btn" class:on={voice.controls.muted} class:server={!!tips.mute} data-tip={tips.mute ?? undefined} aria-pressed={voice.controls.muted} aria-label={(voice.controls.muted ? "Unmute" : "Mute") + (tips.mute ? ` (${tips.mute})` : "")} onclick={() => voiceApi.toggleMute()}>
            <Icon name={voice.controls.muted || tips.mute ? 'micOff' : 'mic'} />
          </button>
          <button class="icon-btn me-btn" class:on={voice.controls.deafened} class:server={!!tips.deafen} data-tip={tips.deafen ?? undefined} aria-pressed={voice.controls.deafened} aria-label={(voice.controls.deafened ? "Undeafen" : "Deafen") + (tips.deafen ? ` (${tips.deafen})` : "")} onclick={() => voiceApi.toggleDeafen()}>
            <Icon name={voice.controls.deafened || tips.deafen ? 'headphonesOff' : 'headphones'} />
          </button>
        {/if}
        <button class="icon-btn me-btn" aria-label="Settings" onclick={() => openSettings()}><Icon name="gear" /></button>
      </div>
    </aside>
    {#if showLeft}
      <ColumnHandle side="left" width={fitted.left} min={COLUMNS.left.min} max={fitted.maxLeft} controls={PANEL_ID.left}
        label="Resize the channel list" onResize={(w, done) => setColumn('left', w, done)} onReset={() => resetColumn('left')} />
    {/if}

    <main class="panel content">
      {#if activeServerId && member && !fullShown}<QotyBanner serverId={activeServerId} />{/if}
      {#if activeServerId && !member}
        <!-- a server you're not in is hidden (#80); this shows only for the moment it takes to go -->
        <p class="empty">Pick a channel.</p>
      {:else if activeChannel?.kind === 'voice' && activeChannelId}
        <VoicePanel channelId={activeChannelId} serverId={activeServerId} onMessage={messageUser} onVoiceSettings={() => openSettings('voice')} />
      {:else if activeChannel?.kind === 'clips' && activeServerId && activeChannelId}
        {#key activeChannelId}<ClipsChannel channelId={activeChannelId} serverId={activeServerId} />{/key}
      {:else if activeChannel?.kind === 'builds' && activeServerId && activeChannelId}
        {#key activeChannelId}<BuildsChannel channelId={activeChannelId} serverId={activeServerId} />{/key}
      {:else if convoFull && activeChannelId}
        {#key activeChannelId}<FullView channelId={activeChannelId} streamer={convoFull} serverId={null} onMessage={messageUser} onVoiceSettings={() => openSettings('voice')} />{/key}
      {:else if convoOwn && activeChannelId && app.state.me}
        {#key activeChannelId}<FullView channelId={activeChannelId} streamer={app.state.me.id} serverId={null} onMessage={messageUser} onVoiceSettings={() => openSettings('voice')} mine />{/key}
      {:else if activeChannel && activeChannelId}
        {#key activeChannelId}<TextChannel channelId={activeChannelId} serverId={activeServerId}
          onAddPeople={() => activeChannelId && (picker = { mode: 'add', channelId: activeChannelId })}
          onLeft={() => (activeChannelId = null)} onStartQoty={() => (qotyStart = activeServerId)} onVoiceSettings={() => openSettings('voice')} />{/key}
      {:else if activeServerId === null}
        <PeopleBoard onOpen={openConversation} onJoinVoice={(ch, srv) => { selectServer(srv); activeChannelId = ch; if (voice.channelId !== ch) void voiceApi.join(ch) }} />
      {:else}
        <p class="empty">Pick a channel.</p>
      {/if}
      {#each mini ? [mini] : [] as m (m.key)}<MiniPreview channelId={m.channelId} streamer={m.streamer} more={m.more} />{/each}
    </main>

    {#if showRight}
      <ColumnHandle side="right" width={fitted.right} min={rightMin} max={fitted.maxRight} controls={PANEL_ID.right}
        label={rightLabel} onResize={(w, done) => setColumn(rightColumn, w, done)} onReset={() => resetColumn(rightColumn)} />
    {/if}
    <!-- one line: nothing but the list inside, so an empty wrapper (Home) matches :empty and takes no gap. A saved
         width, or one narrowed to fit the window (the main area keeps its least width), reaches the list as --right-w;
         otherwise each list keeps its own default. -->
    <div id={PANEL_ID.right} class="right-panel" use:reveal={{ side: 'right', hidden: hideRight || !rightKind, space: !videoOnScreen }} bind:this={rightPanel} style:--right-w={rightSaved === null && !tabbed && fitted.right >= rightDefault ? null : `${fitted.right}px`}>{#if rightKind}{#if rightTabs.length > 1}<RightViewTabs views={rightTabs} current={rightKind} width={fitted.right} panelId={RIGHT_VIEW_ID} onPick={(id) => chooseRightView(rightPlace, id)} />{/if}<div class="right-view" id={RIGHT_VIEW_ID} tabindex="-1" role={rightTabs.length > 1 ? 'tabpanel' : undefined} aria-labelledby={rightTabs.length > 1 ? `right-tab-${rightKind}` : undefined}>{#if rightKind === 'search'}<SearchResults />{:else if rightKind === 'chat' && activeChannelId}<aside class="voice-chat" aria-label="Chat" in:slideEdge={{ side: 'right' }} out:slideEdge={{ side: 'right' }} onoutrostart={(e) => e.currentTarget.classList.add('leaving')} onintrostart={(e) => e.currentTarget.classList.remove('leaving')}>{#key activeChannelId}<TextChannel channelId={activeChannelId} serverId={activeServerId} panel={{ onClose: closeChat, shown: chatOnScreen }} />{/key}</aside>{:else if rightKind === 'build'}<PinnedBuild />{:else if activeServerId}<MemberList serverId={activeServerId} onMessage={messageUser} />{:else if activeChannel?.kind === 'group' && activeChannelId}<GroupMembers channelId={activeChannelId} onMessage={messageUser} />{/if}</div>{/if}</div>
  </div>
</div>
<StreamToast />
<CallRingPopover />
<BadgeToast />
<GroupIconCrop />
{#if settingsServer}<ServerSettings server={settingsServer} onClose={() => (serverSettingsId = null)} />{/if}
{#if ui.serverAction}<ServerActionDialog action={ui.serverAction} onClose={() => (ui.serverAction = null)} />{/if}
{#if ui.blockAsk}{#key ui.blockAsk}<BlockDialog userId={ui.blockAsk} onClose={() => (ui.blockAsk = null)} />{/key}{/if}
{#if inviteLinks.code}{#key inviteLinks.code}<InviteLinkDialog code={inviteLinks.code} onClose={() => (inviteLinks.code = null)} />{/key}{/if}
<!-- a build's link (#621): opens its page, or says it's in a server you're not in -->
<BuildLinkDenied />
{#if ui.inviteTo}{#key ui.inviteTo}<InviteDialog serverId={ui.inviteTo} onClose={() => (ui.inviteTo = null)} />{/key}{/if}
{#if settingsOpen}<Settings section={settingsSection} onLogout={logout} onClose={() => { settingsOpen = false; void checkKeybinds() }} />{/if}
{#if goLiveUi.picked && goLiveUi.channelId}<GoLiveDialog channelId={goLiveUi.channelId} bind:picked={goLiveUi.picked} onClose={closeGoLive} />{/if}
{#if stream.clash}<StreamClashDialog clash={stream.clash} />{/if}
{#if qotyStart}<QotyStart serverId={qotyStart} onClose={() => (qotyStart = null)} />{/if}
{#if reportOpen}<ReportBug onClose={() => (reportOpen = false)} />{/if}
{#if switcherOpen}<QuickSwitcher context={quickContext} {recents} {here} messages={quickMessages} everywhere={quickEverywhere} builds={quickBuilds} recent={quickRecent} onGo={switcherGo} onClose={() => (switcherOpen = false)} />{/if}
{#if notesOpen}<PatchNotes notes={patchNotes} previous={previousPatchNotes} onClose={() => (notesOpen = false)} />{/if}
<!-- Profiles: the quick card (one at a time), and the full profile's place (Task 12 renders it here) -->
<ProfileCardPopover />
{#if profileEditor.open}<ProfileEditor />{/if}
{#if profileUi.full}<FullProfile userId={profileUi.full.userId} serverId={profileUi.full.serverId} onClose={closeFull} />{/if}
{#if profileUi.rename}<NicknameDialog target={profileUi.rename} onClose={closeRename} />{/if}
{#if profileUi.customStatus}<CustomStatusDialog onClose={closeCustomStatus} />{/if}
{#if creating}
  <div class="overlay modal-overlay fade-in">
  <div class="backdrop modal-backdrop" role="presentation" data-backdrop onclick={() => (creating = false)}></div>
  <div class="modal dialog pop-in" role="dialog" aria-modal="true" aria-label="Create a server" tabindex="-1" use:modal={() => (creating = false)}><form class="dialog-form" onsubmit={createServer}>
    <h2 class="modal-title">Create a server</h2>
    <label>NAME <input class="input" bind:value={newName} maxlength="64" required placeholder="Game Night" /></label>
    {#if createError}<p class="error-text" in:rise out:rise>{createError}</p>{/if}
    <div class="dialog-actions">
      <button type="button" class="btn btn-lg btn-secondary" onclick={() => (creating = false)}>Cancel</button>
      <button class="btn btn-lg btn-primary" disabled={!newName.trim()}>Create</button>
    </div>
  </form></div>
  </div>
{/if}

{#if picker?.mode === 'new'}
  <PeoplePicker title="New message" hint="Pick one person for a DM, or several for a group." action="Start" onDone={pickerDone} onClose={() => (picker = null)} />
{:else if picker?.mode === 'add' && pickerTarget?.kind === 'dm'}
  {@const other = app.state.people[pickerOthers[0]] ? displayName(app.state, null, pickerOthers[0]) : 'them'}
  <PeoplePicker title="Add people" fixed={pickerOthers} action="Create group"
    hint="This starts a new group with you, {other} and the people you pick. Your DM with {other} stays as it is."
    onDone={pickerDone} onClose={() => (picker = null)} />
{:else if picker?.mode === 'add'}
  <PeoplePicker title="Add people" fixed={pickerOthers} hint="They'll see the group's history." action="Add"
    onDone={pickerDone} onClose={() => (picker = null)} />
{/if}
{#if notice}<div class="toast notice" role="status" in:slideEdge={{ side: 'top', past: 112 }} out:slideEdge={{ side: 'top', past: 112 }}>{notice}</div>{/if}
{#if serverMenu}
  {@const m = serverMenu}
  {@const srv = app.state.servers.find((x) => x.id === m.id)}
  {@const at = servers.findIndex((x) => x.id === m.id)}
  {#if srv}
    {#key m}
      <ServerMenu serverId={m.id} name={srv.name} x={m.x} y={m.y} opener={m.opener} onClose={() => (serverMenu = null)}
        onMoveLeft={at > 0 ? () => moved(stepServer(m.id, -1)) : undefined}
        onMoveRight={at >= 0 && at < servers.length - 1 ? () => moved(stepServer(m.id, 1)) : undefined}
        onSettings={() => (serverSettingsId = m.id)} onError={(msg) => say(msg)}
        onRename={() => { if (activeServerId !== m.id) selectServer(m.id); renamingServerId = m.id }}
        onCreateCategory={() => { if (activeServerId !== m.id) selectServer(m.id); requestCreateCategory(m.id) }} />
    {/key}
  {/if}
{/if}

<style>
  /* the dialog box is the div (role=dialog); the form inside lays out as its children */
  .dialog-form { display: contents; }
  .app { height: 100%; display: flex; flex-direction: column; background: var(--bg-0); }
  header { height: 52px; flex-shrink: 0; display: flex; align-items: center; gap: 6px; padding: 0 10px 0 12px; --call-gap: var(--bg-0); }
  /* Home's icon in your call's ring (#220): a little room inside, like a server's chip */
  .tab .call-home { padding: 3px; margin: -3px; }
  .tab:hover { --call-gap: var(--bg-2); }
  .tab.active { --call-gap: var(--bg-3); }
  .logo { width: 30px; height: 30px; border-radius: var(--radius-sm); background: var(--accent); color: var(--on-accent); display: grid; place-items: center; margin-right: 8px; }
  nav { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
  .tab { height: 36px; padding: 0 12px 0 10px; border-radius: var(--radius-md); border: 1px solid transparent; background: transparent; color: var(--text-2); display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; white-space: nowrap; }
  .tab:hover { background: var(--bg-2); }
  /* background and colour only: a bolder weight would widen the tab and nudge the ones after it */
  .tab.active { background: var(--bg-3); border-color: var(--bg-4); color: var(--text); }
  /* dragging a server tab (#185, lib/railDrag.ts): transforms only; the others slide aside, the lifted one follows the
     pointer */
  nav :global([data-server]) { transition: transform var(--dur) var(--ease); }
  nav:global(.dragging) { user-select: none; touch-action: none; }
  nav:global(.dragging) :global(*) { cursor: grabbing; }
  nav :global([data-server].lifted) { position: relative; z-index: 2; background: var(--bg-2); box-shadow: var(--shadow-1); transition: none; }
  nav:global(.settling) :global([data-server]) { transition: none !important; }
  /* a dot on its corner: your own status in that server (#154) */
  .own-status { position: absolute; right: -3px; bottom: -3px; width: 9px; height: 9px; border-radius: 50%; box-shadow: 0 0 0 2px var(--bg-0); }
  .own-status.s-online { background: var(--ok); }
  .own-status.s-dnd { background: var(--danger); }
  .own-status.s-invisible { background: var(--presence-off); }
  .chip { position: relative; width: 22px; height: 22px; border-radius: var(--radius-xs); color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; }
  .sep { width: 1px; height: 20px; background: var(--line); margin: 0 4px; }
  .grow { flex: 1; align-self: stretch; }
  .conn { font-size: 12px; font-weight: 600; color: var(--warn-text); padding: 4px 10px; border-radius: var(--radius-lg); background: var(--warn-soft); margin-right: 6px; }
  .win { width: 32px; height: 28px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-3); display: grid; place-items: center; }
  .win:hover { background: var(--bg-2); color: var(--text); }
  /* Report a bug (#155): the warn colour it had in the account menu, on hover */
  .win.report:hover, .win.report:focus-visible { color: var(--warn-text); }
  /* Patch notes (#207): the unseen dot sits on the icon's corner, cut out of the title bar (or its hover pill) */
  .win.notes { position: relative; --ring: var(--bg-0); }
  .inbox-anchor { position: relative; display: flex; }
  .win.inbox { position: relative; }
  .win.inbox[aria-expanded="true"] { background: var(--bg-2); color: var(--text); }
  /* the inbox's count (the shared .count-pill), tucked onto the icon's corner */
  .win.inbox .count-pill { position: absolute; top: 0; right: -2px; pointer-events: none; }
  .win.notes:hover { --ring: var(--bg-2); }
  .win.notes .new-dot { top: 3px; right: 6px; width: 8px; height: 8px; }
  /* Restart to update (#82): the same quiet title bar button, with words; dimmed (no hover) while in a call */
  .win.update { width: auto; padding: 0 10px; font-size: 12px; font-weight: 600; white-space: nowrap; }
  .win.update.off { opacity: .7; cursor: default; }
  .win.update.off:hover { background: transparent; color: var(--text-3); }
  .body { flex: 1; min-height: 0; display: flex; gap: 8px; padding: 0 8px 8px; }
  .panel { border-radius: var(--radius); overflow: hidden; }
  .side { width: 264px; flex-shrink: 0; background: var(--bg-1); display: flex; flex-direction: column; }
  /* hidden, not removed: what the panels hold (an open menu, a draft) survives full view */
  .side:global([hidden]) /* set by use:reveal (#845) */ { display: none; }
  /* a real box (aria-controls points at it; a display:contents one leaves the accessibility tree) */
  /* the switcher (#638) over the view; the view sets the column's width (the switcher's row adds none) */
  .right-panel { position: relative; display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; min-height: 0; }
  .right-view { position: relative; flex: 1; display: flex; min-height: 0; outline: none; }
  .right-panel:global([hidden]), .right-panel:empty { display: none; }
  /* a voice channel's chat (#226): a right column like the search results, holding the channel view; it slides in
     from the right over what was there and back out (slideEdge, #845: not under reduced motion, while streaming or
     unfocused), laid over the column as it goes, so what takes its place (the members list, the search results) is
     already there underneath, at its own width */
  .voice-chat { width: var(--right-w, 360px); flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; border-radius: var(--radius); background: var(--bg-1); overflow: hidden; }
  .voice-chat:global(.leaving) { position: absolute; top: 0; right: 0; bottom: 0; left: 0; z-index: 1; width: auto; pointer-events: none; }
  .panel-head { position: relative; height: 52px; flex-shrink: 0; padding: 0 16px; display: flex; align-items: center; font-size: 15px; font-weight: 600; border-bottom: 1px solid var(--line-soft); }
  /* the hover is a rounded pill inside the header, with the text where the padding put it */
  .head-btn { flex: 1; min-width: 0; height: 40px; margin: 0 -8px; padding: 0 8px; border-radius: var(--radius-md); display: flex; align-items: center; justify-content: space-between; gap: 8px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; }
  .head-btn:hover { background: var(--bg-2); }
  /* two classes: .menu (declared below) must not win `bottom` back */
  .menu.head-menu { left: 8px; right: 8px; top: calc(100% + 4px); bottom: auto; --pop-origin: top; }
  .me { padding: 10px 10px 10px 12px; background: var(--bg-inset); display: flex; align-items: center; gap: 10px; }
  .who { flex: 1; display: flex; flex-direction: column; font-size: 13px; font-weight: 600; }
  .who small { font-size: 12px; font-weight: 400; color: var(--text-3); }
  .add { width: 36px; height: 36px; flex-shrink: 0; border: 1px dashed var(--bg-4); border-radius: var(--radius-md); background: transparent; color: var(--text-3); display: grid; place-items: center; }
  .add:hover { color: var(--text); border-color: var(--text-3); }
  .me { position: relative; }
  .me-avatar { position: relative; flex-shrink: 0; display: flex; border-radius: 50%; }
  /* unseen badges (#49): a small dot until you open your trophy case */
  .new-dot { position: absolute; top: -1px; right: -1px; width: 10px; height: 10px; border-radius: 50%; background: var(--badge-new); box-shadow: 0 0 0 2px var(--ring); }
  /* the avatar sits in the button's hover pill with the name (#168); the negative margin keeps it where it was */
  .who-btn { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; margin-left: -6px; padding: 4px 6px; border: 0; border-radius: var(--radius-md); background: transparent; color: inherit; text-align: left; }
  .who-btn:hover { background: var(--bg-2); }
  .who-btn .who { overflow: hidden; }
  .menu { position: absolute; left: 8px; bottom: calc(100% + 6px); z-index: 10; min-width: 200px; }
  /* not the bold of the header it can sit under */
  .menu button { font-weight: 400; }
  .auto-report button { border: 0; background: none; color: inherit; font-size: 15px; line-height: 1; padding: 0 0 0 6px; }
  .auto-report button.link { font-size: inherit; font-weight: 600; text-decoration: underline; padding: 0 2px; }
  .overlay { position: fixed; inset: 0; z-index: 20; }
  .dialog { width: min(420px, calc(100vw - 32px)); gap: 14px; }
  .dialog label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--text-2); }
  .dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .me-btn { color: var(--text-2); }
  .me-btn.on, .me-btn.on:hover { color: var(--danger-text); }
  /* server muted / deafened (#140): filled, not just red */
  .me-btn.server, .me-btn.server:hover { background: var(--danger); color: var(--on-danger); }
  .content { position: relative; flex: 1; min-width: 0; background: var(--bg-2); display: flex; flex-direction: column; }
  .empty { margin: auto; color: var(--text-3); }
  .tab .count-pill { margin-left: 4px; }
  .tab .invc { color: var(--accent-text); display: grid; margin-left: -2px; }
  .tab .dot { margin-left: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--text); display: inline-block; }
  /* the shared .toast look, under the channel header (it covered the search box there), centred by margins, not a
     transform (WebKitGTK blurs transformed text) */
  .notice { position: fixed; top: 112px; left: 0; right: 0; z-index: 40; width: max-content; max-width: min(520px, 80vw); margin: 0 auto; }
</style>

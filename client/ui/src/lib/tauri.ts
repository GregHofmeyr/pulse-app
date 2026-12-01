// Typed wrappers over Tauri commands. The UI never calls the network itself.
import { invoke } from '@tauri-apps/api/core'
import type { User } from './protocol/User'
import type { ServerBan } from './protocol/ServerBan'
import type { ServerInvite } from './protocol/ServerInvite'
import type { InvitePreview } from './protocol/InvitePreview'
import type { CreateServerInviteRequest } from './protocol/CreateServerInviteRequest'
import type { UpdateServerInviteRequest } from './protocol/UpdateServerInviteRequest'
import type { MusicPlayer } from './protocol/MusicPlayer'
import type { ScheduledMessage } from './protocol/ScheduledMessage'
import type { MessageReminder } from './protocol/MessageReminder'
import type { MessageVersion } from './protocol/MessageVersion'
import type { MessageBookmark } from './protocol/MessageBookmark'
import type { Profile } from './protocol/Profile'
import type { SeenBadge } from './protocol/SeenBadge'
import type { UpdateProfileRequest } from './protocol/UpdateProfileRequest'
import type { NameArchivePage } from './protocol/NameArchivePage'
import type { BadgeCatalogue } from './protocol/BadgeCatalogue'
import type { CropRect } from './crop'
import type { ReportUi } from './report'
import type { Server } from './protocol/Server'
import type { Channel } from './protocol/Channel'
import type { BuildSort } from './protocol/BuildSort'
import type { BuildFacets } from './protocol/BuildFacets'
import type { BuildSnapshot } from './buildSnapshot'
import type { CreateBuildRequest } from './protocol/CreateBuildRequest'
import type { UpdateBuildRequest } from './protocol/UpdateBuildRequest'
import type { BulkArchiveRequest } from './protocol/BulkArchiveRequest'
import type { BulkArchiveResult } from './protocol/BulkArchiveResult'
import type { BuildsBatchResult } from './protocol/BuildsBatchResult'
import type { Category } from './protocol/Category'
import type { SaveLayoutRequest } from './protocol/SaveLayoutRequest'
import type { CreatePlanRequest } from './protocol/CreatePlanRequest'
import type { Plan } from './protocol/Plan'
import type { PlanForecast } from './protocol/PlanForecast'
import type { Rsvp } from './protocol/Rsvp'
import type { F1Prediction } from './protocol/F1Prediction'
import type { F1Status } from './protocol/F1Status'
import type { F1PicksClose } from './protocol/F1PicksClose'
import type { ServerLayout } from './protocol/ServerLayout'
import type { DeletedChannel } from './protocol/DeletedChannel'
import type { DeletedServer } from './protocol/DeletedServer'
import type { Member } from './protocol/Member'
import type { Status } from './protocol/Status'
import type { ServerStatus } from './protocol/ServerStatus'
import type { StartCallResponse } from './protocol/StartCallResponse'
import type { ServerVoiceMod } from './protocol/ServerVoiceMod'
import type { Message } from './protocol/Message'
import type { InboxPage } from './protocol/InboxPage'
import type { Gif } from './protocol/Gif'
import type { AttachmentKind } from './protocol/AttachmentKind'
import type { AttachmentUrl } from './protocol/AttachmentUrl'
import type { Pin } from './protocol/Pin'
import type { PinDuration } from './protocol/PinDuration'
import type { PinnedMessage } from './protocol/PinnedMessage'
import type { WatchParty } from './protocol/WatchParty'
import type { WatchPartyAction } from './protocol/WatchPartyAction'
import type { WatchSource } from './protocol/WatchSource'
import type { StageShare } from './protocol/StageShare'
import type { Wheel } from './protocol/Wheel'
import type { CreateWheelRequest } from './protocol/CreateWheelRequest'
import type { UpdateWheelRequest } from './protocol/UpdateWheelRequest'
import type { SpinWheelRequest } from './protocol/SpinWheelRequest'
import type { QuietSpin } from './protocol/QuietSpin'
import type { CreatePollRequest } from './protocol/CreatePollRequest'
import type { EditPollRequest } from './protocol/EditPollRequest'
import type { DmLayout } from './protocol/DmLayout'
import type { PersonDnd } from './protocol/PersonDnd'
import type { Block } from './protocol/Block'
import type { BlockMode } from './protocol/BlockMode'
import type { InboxFilter } from './protocol/InboxFilter'
import type { ViewOnceState } from './protocol/ViewOnceState'
import type { ChannelOrder } from './protocol/ChannelOrder'
import type { ChannelOrderRequest } from './protocol/ChannelOrderRequest'
import type { PersonDndRequest } from './protocol/PersonDndRequest'
import type { InboxThreads } from './protocol/InboxThreads'
import type { DmPlacementRequest } from './protocol/DmPlacementRequest'
import type { UpdateDmCategoryRequest } from './protocol/UpdateDmCategoryRequest'
import type { Poll } from './protocol/Poll'
import type { StreamInfo } from './protocol/StreamInfo'
import type { StreamSettings } from './protocol/StreamSettings'
import type { VoiceTokenResponse } from './protocol/VoiceTokenResponse'
import type { MediaInfo } from './protocol/MediaInfo'
import type { CustomEmoji } from './protocol/CustomEmoji'
import type { TwoFactorStatus } from './protocol/TwoFactorStatus'
import type { TwoFactorEnabledResponse } from './protocol/TwoFactorEnabledResponse'
import type { RecoveryCodesResponse } from './protocol/RecoveryCodesResponse'
import type { PostQuoteRequest } from './protocol/PostQuoteRequest'
import type { EditQuoteRequest } from './protocol/EditQuoteRequest'
import type { LinkSpeakerRequest } from './protocol/LinkSpeakerRequest'
import type { StartQotyRequest } from './protocol/StartQotyRequest'
import type { QotyEvent } from './protocol/QotyEvent'
import type { Leaderboard } from './protocol/Leaderboard'
import type { LeaderboardPeriod } from './protocol/LeaderboardPeriod'
import type { Game } from './protocol/Game'
import type { EditClipRequest } from './protocol/EditClipRequest'
import type { ClipUrl } from './protocol/ClipUrl'
import type { ClipFacets } from './protocol/ClipFacets'
import type { ClipView } from './protocol/ClipView'
import type { ClipStorage } from './protocol/ClipStorage'
import type { SearchRequest } from './protocol/SearchRequest'
import type { SearchResults } from './protocol/SearchResults'
import type { Sound } from './protocol/Sound'
import type { NotifyLevel } from './protocol/NotifyLevel'
import type { Notice } from './notify'
import type { EmbedProvider } from './protocol/EmbedProvider'
import type { SteamStatus } from './protocol/SteamStatus'
import type { SteamHours } from './protocol/SteamHours'
import type { SteamJoin } from './protocol/SteamJoin'
import type { DeadlockChannel } from './protocol/DeadlockChannel'
import type { SetDeadlockChannelRequest } from './protocol/SetDeadlockChannelRequest'
import type { DeadlockRanks } from './protocol/DeadlockRanks'
import type { DeadlockProfile } from './protocol/DeadlockProfile'
import type { AchievementsChannel } from './protocol/AchievementsChannel'
import type { SportsStatus } from './protocol/SportsStatus'
import type { SportsTeams } from './protocol/SportsTeams'
import type { SportsChannel } from './protocol/SportsChannel'
import type { SportsLeague } from './protocol/SportsLeague'
import type { Sound as StreamSound, SoundProbe, SoundStatus, WindowRef } from './stream/sound'

/** `login` / `login_mfa`: signed in, waiting for the second step, or (second step only) the ticket is gone. */
export type LoginResult = { status: 'ready'; user: User } | { status: 'mfa_required' } | { status: 'expired' }

/** The QR code as a square module matrix, row by row (true = dark); the quiet zone is not included. */
export type QrMatrix = { size: number; modules: boolean[] }
/** A sent bug report: its short id; `sample_dropped`: its mic sample was left off (an older server refused it, #782). */
export type SentReport = { id: string; sample_dropped: boolean }
/** Mirrors `clips::editor::ClipSource` (hand-written: it never crosses the server protocol). */
export type ClipSource = {
  id: string
  path: string
  file_name: string
  size: number
  duration_ms: number
  width: number
  height: number
  fps: number
  video_codec: string
  game_guess: string | null
  /** How the editor plays it: as is, copied into an MP4, or re-encoded small. */
  preview: 'direct' | 'remux' | 'encode'
}

/** Mirrors `clips::jobs::ClipJob` (hand-written: it never crosses the server protocol). Arrives whole as `clip://job`. */
export type ClipJob = {
  id: string
  channel_id: string
  stage: 'preparing' | 'uploading' | 'posting' | 'failed' | 'done'
  /** 0 to 1 within the stage. */
  progress: number
  /** The server's or the encoder's own words; null otherwise (the card says "Upload failed — Retry"). */
  error: string | null
  caption: string
  game_id: string | null
  kept_ms: number
  /** The local poster once made (load it with `convertFileSrc`). */
  thumb_path: string | null
  /** Set on `done` when it posted; null when it was cancelled. */
  message_id: string | null
}

/** What the editor sends: kept pieces in source milliseconds. */
export type SendClip = {
  source: string
  channelId: string
  spans: { start: number; end: number }[]
  preset: 'light' | 'sharp'
  caption: string
  gameId: string | null
}

/** Mirrors `attachments::Staged` (#57): a file queued in the composer, ready to upload. */
export type StagedFile = {
  id: string
  name: string
  size: number
  content_type: string
  kind: AttachmentKind
  width: number | null
  height: number | null
  /** A small PNG thumbnail of an image (a data URL). */
  preview: string | null
  /** More than one frame: the image editor (#290) leaves it alone. */
  animated?: boolean
  /** Marked as a spoiler in the composer (#289); the UI's own, not the core's. */
  spoiler?: boolean
  /** Marked view once in the composer (#311); the UI's own. */
  viewOnce?: boolean
}
/** Mirrors `attachments::StageResult`. */
export type StageResult =
  | { status: 'staged'; file: StagedFile }
  /** `folder`: a folder's path, which can be zipped and sent instead. */
  | { status: 'refused'; name: string; error: string; folder: string | null }
/** `attachments://progress`: bytes of a send's files stored so far. */
export type AttachmentProgress = { nonce: string; sent: number; total: number }
/** `download://progress` (#205): how far a save to disk is, by key (`clip:<message>`, `image:<hash>`, `file:<attachment>`); `total` null = the size isn't known. */
export type DownloadProgress = { key: string; received: number; total: number | null }

/** Mirrors `clips::ffmpeg::ClipSupport`. */
export type ClipSupport = { can_send: boolean; reason: string | null }
/** The manual key (grouped in fours) and the QR for the authenticator app. */
export type TwoFactorSetup = { secret: string; qr: QrMatrix }

/** What startup found: signed in, show login, or signed in but the server refused the connection. */
/** A newer Pulse the core can install (#82). */
/** One GIF in the GIF picker (#58), as GIPHY gave it (the core's `gifs::GifResult`): `preview` and `still` are GIPHY's URLs, untouched. */
export type GifResult = { id: string; title: string; url: string; width: number; height: number; preview: string; preview_width: number; preview_height: number; still: string }
/** A page of GIF results; `next`: the next page's offset, null at the end. */
export type GifPage = { gifs: GifResult[]; next: number | null }

export type UpdateOffer = { version: string }
/** The last install didn't finish (#460): "Couldn't update", with where to download it by hand. */
export type FailedUpdate = { version: string; downloadUrl: string | null }
/** What Settings shows about updates (#460): this app's version, whether it updates itself (release Windows builds), and
 *  whether its updates come from a package manager instead (Linux). */
export type UpdateInfo = { version: string; enabled: boolean; packageManager: boolean }
/** How far the installer download is (`pulse://update-progress`); `total` null = the size isn't known. */
export type UpdateProgress = { downloaded: number; total: number | null }
/** Strong (low delay)'s model, downloaded on first use (#77; also each `pulse://model` event). */
export type ModelStatus =
  | { state: 'missing' }
  | { state: 'downloading'; downloaded: number; total: number | null }
  | { state: 'ready' }
  | { state: 'failed'; error: string }
/** What a music player plays, as this device's media session tells it (#275, #322; the core's `activity::NowPlaying`). */
export type NowPlaying = { title: string; artist: string | null; album: string | null; spotify_id: string | null; player: MusicPlayer }
/** The "Share music from other players" switches (#322, the core's `activity::Sources`). */
export type MusicSources = { players: boolean; browsers: boolean }
/** Whether this device reads media, and what it last read (`pulse://media-activity`). */
export type MediaState = { reading: boolean; playing: NowPlaying | null }
/** A game added by hand (#380): the exe stays on this device, only the name is ever sent. */
export type ManualGame = { name: string; exe: string }
/** Settings → Game activity (#380), the core's `games::GameSettings`. */
export type GameSettings = {
  enabled: boolean
  art: boolean
  time: boolean
  games: ManualGame[]
  /** A linked Steam account shares achievements (#379): the app id goes even with art off, marked for the server only. */
  steam_achievements: boolean
}
/** Settings › Chat › Clip drop (#382), the core's `games::clipdrop::ClipDropSettings`: its own switch, apart from
 *  Game activity. `folders` null: the defaults under Videos (`clipDropDefaults`). */
export type ClipDropSettings = { on: boolean; folders: string[] | null }
/** `pulse://clip-drop` (#382): a recording that just finished in a watched folder. */
export type ClipOffer = { path: string; name: string }
/** Whether this device looks for games, and the one it sees (`pulse://game-activity`). */
export type GameState = { detecting: boolean; playing: string | null }
export type Restored = { status: 'ready'; user: User } | { status: 'logged_out' } | { status: 'refused' }

function uploadProfileMedia(cmd: string, bytes: Uint8Array, crop: CropRect | null) {
  if (!crop) return invoke<MediaInfo>(cmd, bytes)
  return invoke<MediaInfo>(cmd, bytes, { headers: { 'x-pulse-crop': `${crop.x},${crop.y},${crop.w},${crop.h}` } })
}

export const api = {
  createDm: (userIds: string[]) => invoke<Channel>('create_dm', { userIds }),
  addMembers: (channelId: string, userIds: string[]) => invoke<void>('add_members', { channelId, userIds }),
  removeMember: (channelId: string, userId: string) => invoke<void>('remove_member', { channelId, userId }),
  /** A group's name (null = back to the members' names), or a server channel's (always one). */
  renameChannel: (channelId: string, name: string | null) => invoke<Channel>('rename_channel', { channelId, name }),
  /** A voice channel's bitrate in kbps (#75), or null for Default; everyone hears ChannelUpdated. */
  setChannelBitrate: (channelId: string, bitrate: number | null) => invoke<Channel>('set_channel_bitrate', { channelId, bitrate }),
  /** A server channel, to its server's Recently deleted; everyone hears ChannelDeleted. */
  deleteChannel: (channelId: string) => invoke<void>('delete_channel', { channelId }),
  setChannelArchived: (channelId: string, archived: boolean) => invoke<Channel>('set_channel_archived', { channelId, archived }),
  listDeletedChannels: (serverId: string) => invoke<DeletedChannel[]>('list_deleted_channels', { serverId }),
  /** Back from Recently deleted, with everything in it; everyone hears ChannelRestored. */
  restoreChannel: (channelId: string) => invoke<Channel>('restore_channel', { channelId }),
  /** A channel in Recently deleted, for good (the server owner only). */
  purgeChannel: (channelId: string) => invoke<void>('purge_channel', { channelId }),
  /** Your server, to your Recently deleted (#184): `name` typed to confirm; everyone hears ServerDeleted. */
  deleteServer: (serverId: string, name: string) => invoke<void>('delete_server', { serverId, name }),
  /** Your own deleted servers, newest first. */
  listDeletedServers: () => invoke<DeletedServer[]>('list_deleted_servers'),
  /** Back from Recently deleted, whole; everyone hears ServerRestored. */
  restoreServer: (serverId: string) => invoke<Server>('restore_server', { serverId }),
  markRead: (channelId: string, messageId: string) => invoke<void>('mark_read', { channelId, messageId }),
  /** The channel menu's Mark as read (#111): the channel and its quote and clip reply threads. */
  markChannelRead: (channelId: string) => invoke<void>('mark_channel_read', { channelId }),
  setMute: (targetKind: 'server' | 'channel', targetId: string, until: string | null) => invoke<void>('set_mute', { targetKind, targetId, until }),
  clearMute: (targetKind: 'server' | 'channel', targetId: string) => invoke<void>('clear_mute', { targetKind, targetId }),
  /** Your notification level for a server or a server channel (#195); null = back to the default. */
  setNotifyLevel: (targetKind: 'server' | 'channel', targetId: string, level: NotifyLevel | null) =>
    invoke<void>('set_notify_level', { targetKind, targetId, level }),
  closeConversation: (channelId: string) => invoke<void>('close_conversation', { channelId }),
  login: (serverUrl: string, username: string, password: string) =>
    invoke<LoginResult>('login', { serverUrl, username, password }),
  loginMfa: (code: string) => invoke<LoginResult>('login_mfa', { code }),
  /** Back from the code step: the core forgets the pending ticket. */
  cancelLogin: () => invoke<void>('cancel_login'),
  register: (serverUrl: string, inviteCode: string, username: string, password: string, website = '') =>
    invoke<User>('register', { serverUrl, inviteCode, username, password, website }),
  /** The `pulse://invite/<code>` link that started the app, once (#476). */
  takeInviteLink: () => invoke<string | null>('take_invite_link'),
  restoreSession: () => invoke<Restored>('restore_session'),
  logout: () => invoke<void>('logout'),
  /** Sign out every other device of this account; resolves to how many were signed out. */
  logoutOthers: () => invoke<number>('logout_others'),
  /** Every other device is signed out on success. `code` only when two-factor is on. */
  changePassword: (currentPassword: string, newPassword: string, code: string | null) =>
    invoke<void>('change_password', { currentPassword, newPassword, code }),
  probe: () => invoke<void>('gateway_probe'),
  listServers: () => invoke<Server[]>('list_servers'),
  createServer: (name: string) => invoke<Server>('create_server', { name }),
  /** In `categoryId` (#54) at its bottom; without one, at the bottom of the uncategorised area. */
  createChannel: (serverId: string, kind: 'text' | 'quotes' | 'clips' | 'builds' | 'voice', name: string, categoryId?: string | null) =>
    invoke<Channel>('create_channel', categoryId ? { serverId, kind, name, categoryId } : { serverId, kind, name }),
  /** Categories (#54): everyone in the server hears LayoutChanged for each of these. */
  createCategory: (serverId: string, name: string) => invoke<Category>('create_category', { serverId, name }),
  renameCategory: (categoryId: string, name: string) => invoke<Category>('rename_category', { categoryId, name }),
  /** Its channels move to the top of the list, keeping their order. */
  deleteCategory: (categoryId: string) => invoke<void>('delete_category', { categoryId }),
  /** The server's whole order; refused when `layout.revision` isn't the server's current one. */
  saveLayout: (serverId: string, layout: SaveLayoutRequest) => invoke<ServerLayout>('save_layout', { serverId, layout }),
  /** Your server rail order (#185): every server id, first to last. */
  setServerOrder: (serverIds: string[]) => invoke<void>('set_server_order', { serverIds }),
  /** Plan reminders (#399): whether plans' reminder lines ping you, on every device. */
  setPlanReminders: (on: boolean) => invoke<void>('set_plan_reminders', { on }),
  // Scheduled messages (#299): text only; the server posts them at `sendAt` (RFC 3339).
  listScheduled: () => invoke<ScheduledMessage[]>('list_scheduled'),
  scheduleMessage: (channelId: string, content: string, replyToId: string | null, sendAt: string) =>
    invoke<ScheduledMessage>('schedule_message', { channelId, content, replyToId, sendAt }),
  editScheduled: (id: string, change: { content?: string; sendAt?: string }) =>
    invoke<ScheduledMessage>('edit_scheduled', { id, content: change.content ?? null, sendAt: change.sendAt ?? null }),
  /** Post it now; the message it became (its MessageCreated comes too). */
  sendScheduledNow: (id: string) => invoke<Message>('send_scheduled_now', { id }),
  deleteScheduled: (id: string) => invoke<void>('delete_scheduled', { id }),
  /** A message's versions (#301): the current text first, then the earlier ones, newest first. */
  messageEdits: (messageId: string) => invoke<MessageVersion[]>('message_edits', { messageId }),
  /** Forward a message (#302) to a chat you can post in, with your comment (may be empty); the forward (its
   *  MessageCreated comes too). One nonce per forward, so a retry lands once. */
  forwardMessage: (messageId: string, channelId: string, comment: string, nonce: string) =>
    invoke<Message>('forward_message', { messageId, channelId, comment, nonce }),
  // Saved messages (#315): private to you.
  listBookmarks: () => invoke<MessageBookmark[]>('list_bookmarks'),
  /** The one you already have when it was saved before. */
  saveMessage: (messageId: string, note: string | null = null) => invoke<MessageBookmark>('save_message', { messageId, note }),
  /** A new note; empty clears it. */
  editBookmark: (id: string, note: string) => invoke<MessageBookmark>('edit_bookmark', { id, note }),
  deleteBookmark: (id: string) => invoke<void>('delete_bookmark', { id }),
  // Message reminders (#300): private to you.
  listReminders: () => invoke<MessageReminder[]>('list_reminders'),
  createReminder: (messageId: string, remindAt: string) => invoke<MessageReminder>('create_reminder', { messageId, remindAt }),
  /** Cancel one still to come, or mark a due one done. */
  deleteReminder: (id: string) => invoke<void>('delete_reminder', { id }),
  /** A due one opened: read on every device. */
  reminderSeen: (id: string) => invoke<void>('reminder_seen', { id }),
  /** Claim telling you about a reminder missed while none of your devices was connected (#412): true for the one claim that wins. */
  reminderAlerted: (id: string) => invoke<boolean>('reminder_alerted', { id }),
  leaveServer: (serverId: string) => invoke<void>('leave_server', { serverId }),
  removeServerMember: (serverId: string, userId: string) => invoke<void>('remove_server_member', { serverId, userId }),
  /** Hand a server to another of its members (#418): its owner only. */
  transferServer: (serverId: string, userId: string) => invoke<void>('transfer_server', { serverId, userId }),
  /** A server's banner (#475): a banner-upload hash, or null to remove it. Its owner only. */
  setServerBanner: (serverId: string, hash: string | null) => invoke<Server>('set_server_banner', { serverId, hash }),
  /** Your status in one server (#154), or null for Same as everywhere. Your whole list back. */
  setServerStatus: (serverId: string, status: Status | null) => invoke<ServerStatus[]>('set_server_status', { serverId, status }),
  /** A server's icon (#55): an avatar-upload hash (the same square crop), or null to remove it. Its owner only. */
  setServerIcon: (serverId: string, hash: string | null) => invoke<Server>('set_server_icon', { serverId, hash }),
  /** Rename a server (#55). Its owner only. */
  renameServer: (serverId: string, name: string) => invoke<Server>('rename_server', { serverId, name }),
  /** The signed-in server's address (#80): invite links are made from it. Null when signed out. */
  serverOrigin: () => invoke<string | null>('server_origin'),
  /** Make an invite (#80): a link, or a direct invite for one person (`for_user`, also a card in your DM with them). */
  createServerInvite: (serverId: string, request: CreateServerInviteRequest) => invoke<ServerInvite>('create_server_invite', { serverId, request }),
  /** A server's invites (#80): the owner sees all of them, a member their own. */
  listServerInvites: (serverId: string) => invoke<ServerInvite[]>('list_server_invites', { serverId }),
  /** What an invite's card shows, as you see it (#80). Lookups are rate limited: cache it (lib/serverInvites.svelte). */
  invitePreview: (code: string) => invoke<InvitePreview>('invite_preview', { code }),
  /** Revoke an invite (#80): its maker or the server's owner. */
  /** Change a live invite link you made, keeping its code (#80): how long it lasts, its uses, its join text. */
  updateInvite: (code: string, request: UpdateServerInviteRequest) => invoke<ServerInvite>('update_invite', { code, request }),
  revokeInvite: (code: string) => invoke<void>('revoke_invite', { code }),
  /** Join a server with an invite (#80). */
  acceptInvite: (code: string) => invoke<Server>('accept_invite', { code }),
  /** Who's banned from a server (#80): its owner only. */
  listServerBans: (serverId: string) => invoke<ServerBan[]>('list_server_bans', { serverId }),
  /** Ban someone from a server, or lift it (`on` false) (#80): its owner only. */
  setServerBan: (serverId: string, userId: string, on: boolean) => invoke<void>('set_server_ban', { serverId, userId, on }),
  listChannels: (serverId: string) => invoke<Channel[]>('list_channels', { serverId }),
  listMembers: (serverId: string) => invoke<Member[]>('list_members', { serverId }),
  listMessages: (channelId: string, before?: string) =>
    invoke<Message[]>('list_messages', { channelId, before: before ?? null }),
  /** Queued in the Rust outbox; the confirmed message arrives as a MessageCreated event with this nonce. */
  sendMessage: (channelId: string, content: string, replyToId: string | null, nonce: string, gif: Gif | null = null) =>
    invoke<void>('send_message', { channelId, content, replyToId, nonce, gif }),
  editMessage: (messageId: string, content: string) => invoke<Message>('edit_message', { messageId, content }),
  /** Files (#57): queue files by path (picked or dropped), one result per path. */
  stageAttachmentPaths: (paths: string[]) => invoke<StageResult[]>('stage_attachment_paths', { paths }),
  /** A pasted file: the bytes are the body, its name a header. */
  stageAttachmentBytes: (name: string, bytes: Uint8Array) =>
    invoke<StagedFile>('stage_attachment_bytes', bytes, { headers: { 'x-name': encodeURIComponent(name) } }),
  unstageAttachment: (id: string) => invoke<void>('unstage_attachment', { id }),
  /** A queued still image's bytes (WebP), for the image editor (#290). */
  stagedImageBytes: (id: string) => invoke<ArrayBuffer>('staged_image_bytes', { id }),
  /** "Zip and send": zip a folder and queue the zip. */
  zipAttachmentFolder: (path: string) => invoke<StagedFile>('zip_attachment_folder', { path }),
  pickAttachmentFiles: () => invoke<string[]>('pick_attachment_files'),
  /** Uploads the files, then sends; the outcome arrives on `pulse://outbox` like `sendMessage`. The same nonce again
   *  after a failure uploads only what isn't stored yet. */
  sendWithAttachments: (a: {
    channelId: string
    content: string
    replyToId: string | null
    threadRootId: string | null
    nonce: string
    staged: string[]
    tempDays: number | null
    /** Staged ids marked as spoilers (#289). */
    spoilers: string[]
    /** Staged ids marked view once (#311). */
    viewOnce?: string[]
  }) => invoke<void>('send_with_attachments', a),
  cancelAttachmentSend: (nonce: string) => invoke<void>('cancel_attachment_send', { nonce }),
  attachmentUrls: (messageId: string) => invoke<AttachmentUrl[]>('attachment_urls', { messageId }),
  /** View-once files (#311): who opened them (the sender) or whether you did; and the one open, with their links. */
  viewOnceState: (messageId: string) => invoke<ViewOnceState>('view_once_state', { messageId }),
  openViewOnce: (messageId: string) => invoke<AttachmentUrl[]>('open_view_once', { messageId }),
  /** A small text file's contents for its inline preview (#318); null when it can't be previewed (too big, not UTF-8, binary). */
  attachmentText: (messageId: string, attachmentId: string) => invoke<string | null>('attachment_text', { messageId, attachmentId }),
  /** The saved path; null when the Save dialog or the download is cancelled (or this file is already downloading). Progress: `download://progress`, key `file:<attachment id>`. */
  saveAttachment: (messageId: string, attachmentId: string, name: string) =>
    invoke<string | null>('save_attachment', { messageId, attachmentId, name }),
  deleteMessage: (messageId: string) => invoke<void>('delete_message', { messageId }),
  /** Pins (#178): the change also arrives as MessagePinned / MessageUnpinned (and the pin's line as MessageCreated). */
  pinMessage: (messageId: string, duration: PinDuration) => invoke<Pin>('pin_message', { messageId, duration }),
  unpinMessage: (messageId: string) => invoke<void>('unpin_message', { messageId }),
  /** A chat's pins, newest pin first. */
  listPins: (channelId: string) => invoke<PinnedMessage[]>('list_pins', { channelId }),
  /** A page of your inbox (#306), newest first: older than `before`; only typed mentions with `mentions`. */
  inbox: (before: string | null, mentions: boolean, filter: InboxFilter | null = null) =>
    invoke<InboxPage>('inbox', filter ? { before, mentions, filter } : { before, mentions }),
  /** Replace your saved inbox filters (#307); answers with them as kept. */
  saveInboxFilters: (filters: InboxFilter[]) => invoke<InboxFilter[]>('save_inbox_filters', { filters }),
  /** Your own order of a server's channel list (#304), or back to the server's (null); answers with it as kept. */
  setChannelOrder: (serverId: string, request: ChannelOrderRequest | null) => invoke<ChannelOrder | null>('set_channel_order', { serverId, request }),
  /** How many inbox items are unread (#306). */
  inboxUnread: () => invoke<number>('inbox_unread'),
  /** Reply threads you're part of with replies you haven't seen (#326), and every thread you're part of. */
  inboxThreads: () => invoke<InboxThreads>('inbox_threads'),
  /** An inbox item was opened (#306); the change also arrives as InboxUpdated on every device. */
  inboxRead: (messageId: string) => invoke<void>('inbox_read', { messageId }),
  /** Mark all read (#306), up to the newest item shown (null: up to now). */
  inboxReadAll: (upto: string | null) => invoke<void>('inbox_read_all', { upto }),
  /** Share a Spotify link to a voice channel's stage (#234); you must be in its call. */
  shareToStage: (channelId: string, url: string) => invoke<StageShare>('share_to_stage', { channelId, url }),
  /** Start a YouTube watch party in a voice channel (#384), or change its video; you must be in its call. */
  startWatchParty: (channelId: string, source: WatchSource, videoId: string, title: string | null) =>
    invoke<WatchParty>('start_watch_party', { channelId, source, videoId, title }),
  /** One change to a voice channel's watch party (#384); it arrives back as WatchPartyChanged or WatchPartyEnded. */
  watchPartyAction: (channelId: string, action: WatchPartyAction) => invoke<void>('watch_party_action', { channelId, action }),
  /** End a voice channel's watch party for everyone (#384; the host only). */
  endWatchParty: (channelId: string) => invoke<void>('end_watch_party', { channelId }),
  /** Stop a stage share for everyone (#234). */
  stopStageShare: (channelId: string, shareId: string) => invoke<void>('stop_stage_share', { channelId, shareId }),
  /** Hides one link's preview on your own message, or all of them (`url` null); the update also arrives as MessageUpdated. */
  hideEmbed: (messageId: string, url: string | null) => invoke<Message>('hide_embed', { messageId, url }),
  /** Your message's removed previews back, for everyone (#94): those whose link is still in it. */
  showEmbeds: (messageId: string) => invoke<Message>('show_embeds', { messageId }),
  /** Our embed page's origin, only when signed in to the server the app's CSP allows framing; else null. */
  embedOrigin: () => invoke<string | null>('embed_origin'),
  /** Instagram plays in a capability-free pop-out window (one at a time). */
  /** `start`: a YouTube start time in seconds. `owner` (a watch party's `party:<channel>`, #409) tags the window so
   *  only its opener closes it. */
  openEmbedWindow: (provider: EmbedProvider, id: string, start: number | null = null, owner?: string) =>
    invoke<void>('open_embed_window', owner ? { provider, id, start, owner } : { provider, id, start }),
  /** Closes the pop-out if `owner` opened it and it's still open; whether it did (#409). */
  closeEmbedWindow: (owner: string) => invoke<boolean>('close_embed_window', { owner }),
  sendTyping: (channelId: string) => invoke<void>('send_typing', { channelId }),
  /** The raw file goes as the request body (a JSON number array would be slow at 2 MB). */
  uploadEmojiMedia: (bytes: Uint8Array) => invoke<MediaInfo>('upload_emoji_media', bytes),
  getProfile: (userId: string) => invoke<Profile>('get_profile', { userId }),
  updateProfile: (request: UpdateProfileRequest) => invoke<Profile>('update_profile', { request }),
  /** Every badge as you may see it, and how many people there are to have them. */
  getBadgeCatalogue: () => invoke<BadgeCatalogue>('get_badge_catalogue'),
  /** Up to 5 of your badges for your card, in order; empty goes back to the rarest five. */
  setBadgeShowcase: (keys: string[]) => invoke<void>('set_badge_showcase', { keys }),
  /** Your trophy case showed these [NEW] (at these tiers): they aren't now. */
  markBadgesSeen: (badges: SeenBadge[]) => invoke<void>('mark_badges_seen', { badges }),
  /** The "you're muted" detector fired (the server decides whether it counts). */
  reportMutedTalk: () => invoke<void>('report_muted_talk'),
  /** You found a hidden egg (`'logo'`). */
  reportEgg: (egg: string) => invoke<void>('report_egg', { egg }),
  /** Someone's nickname in a server (`null` resets it); anyone in the server may. */
  setNickname: (serverId: string, userId: string, nickname: string | null) => invoke<Member>('set_nickname', { serverId, userId, nickname }),
  /** Server mute / deafen someone in a server's voice (`false` undoes it; left out, unchanged). Anyone else in the server may (#140). */
  setServerVoice: (serverId: string, userId: string, change: { mute?: boolean; deafen?: boolean }) => invoke<ServerVoiceMod>('server_voice', { serverId, userId, mute: change.mute ?? null, deafen: change.deafen ?? null }),
  /** Take someone out of a server's voice call now (#140). */
  disconnectVoice: (serverId: string, userId: string) => invoke<void>('disconnect_voice', { serverId, userId }),
  /** The name only you see for someone (`null` clears it). */
  setPrivateNickname: (userId: string, nickname: string | null) => invoke<void>('set_private_nickname', { userId, nickname }),
  /** Your status (#45); `dndUntil` only with 'dnd' or 'invisible' (#153; null: until turned off). A StatusChanged follows to every session. */
  setStatus: (status: Status, dndUntil: string | null) => invoke<void>('set_status', { status, dndUntil }),
  /** Your custom status (#152): `until` is when it clears (null: never). */
  setCustomStatus: (text: string, emoji: string | null, until: string | null) => invoke<void>('set_custom_status', { text, emoji, until }),
  clearCustomStatus: () => invoke<void>('clear_custom_status'),
  /** Start a call in a DM or group, ringing the others, or join the one going on (#50: `rang` false). Then join its voice room. */
  startCall: (channelId: string) => invoke<StartCallResponse>('start_call', { channelId }),
  /** Stop a call ringing you, on all your devices; the caller isn't told (#50). */
  declineCall: (channelId: string) => invoke<void>('decline_call', { channelId }),
  /** The incoming-call ringtone on loop (#50), the one picked in Settings (#174), at a linear gain on the chosen output,
   * until `stopRingtone`. */
  startRingtone: (volume: number, output: string | null, ringtone: string) =>
    invoke<void>('start_ringtone', { volume, output, ringtone }).catch(() => {}),
  stopRingtone: () => invoke<void>('stop_ringtone').catch(() => {}),
  /** Appear offline to one person, or stop (#45). An AppearOfflineChanged follows to your sessions. */
  setAppearOffline: (userId: string, hidden: boolean) => invoke<void>('set_appear_offline', { userId, hidden }),
  /** "Read media activity" and "Show my activity" (#275): reading off runs no watcher at all. */
  setMediaActivity: (read: boolean, show: boolean, sources: MusicSources) => invoke<void>('set_media_activity', { read, show, sources }),
  /** Whether this device reads Spotify now, and what it last read. */
  mediaActivity: () => invoke<MediaState>('media_activity'),
  /** Settings → Game activity (#380): master off runs no poller at all. */
  setGameActivity: (settings: GameSettings) => invoke<void>('set_game_activity', { settings }),
  /** Whether this device looks for games now, and the one it sees. */
  gameActivity: () => invoke<GameState>('game_activity'),
  /** "Add a game": the system file dialog for an .exe; null when cancelled. */
  pickGameExe: () => invoke<{ exe: string; name: string } | null>('pick_game_exe'),
  /** Clip drop (#382): off watches nothing; runs whatever Game activity says. */
  setClipDrop: (settings: ClipDropSettings) => invoke<void>('set_clip_drop', { settings }),
  clipDropDefaults: () => invoke<string[]>('clip_drop_defaults'),
  pickClipFolder: () => invoke<string | null>('pick_clip_folder'),
  /** Get a notification when someone goes live, or stop (#60). A LiveNotifyChanged follows to your sessions. */
  setLiveNotify: (userId: string, on: boolean) => invoke<void>('set_live_notify', { userId, on }),
  /** Per-person Do Not Disturb (#310): on for someone (`request`), or off (null); answers with your whole list. */
  setPersonDnd: (userId: string, request: PersonDndRequest | null) => invoke<PersonDnd[]>('set_person_dnd', { userId, request }),
  /** Your Steam link and what this server can do with Steam (#379). */
  steamStatus: () => invoke<SteamStatus>('steam_status'),
  /** Opens Steam's sign-in in the browser; a SteamLinkChanged follows when it's done. */
  linkSteam: () => invoke<void>('link_steam'),
  unlinkSteam: () => invoke<SteamStatus>('unlink_steam'),
  setSteamShare: (on: boolean) => invoke<SteamStatus>('set_steam_share', { on }),
  /** "Share Steam hours" (#383). */
  setSteamHours: (on: boolean) => invoke<SteamStatus>('set_steam_hours', { on }),
  /** "Share Join" (#381). */
  setSteamJoin: (on: boolean) => invoke<SteamStatus>('set_steam_join', { on }),
  /** Steam opens on a friend's lobby or game server (#381); rejects with a message to show. */
  joinSteamGame: (join: SteamJoin) => invoke<void>('join_steam_game', { join }),
  // Hide what I'm playing (#436): your whole list back
  setActivityHidden: (userId: string, on: boolean) => invoke<string[]>('set_activity_hidden', { userId, on }),
  /** Block someone (#474) with how they show, or unblock them (null). Your whole list back. */
  setBlock: (userId: string, mode: BlockMode | null) => invoke<Block[]>('set_block', { userId, mode }),
  // Invite to game (#436): the invite's message; where to join is asked for only when Join is pressed
  sendGameInvite: (channelId: string) => invoke<Message>('send_game_invite', { channelId }),
  gameInviteJoin: (messageId: string) => invoke<SteamJoin>('game_invite_join', { messageId }),
  /** A server's Steam hours board (#383): who played the most over the last two weeks. */
  steamHours: (serverId: string) => invoke<SteamHours>('steam_hours', { serverId }),
  /** A server's Achievements channel (#379); the owner may pick one of its text channels, or none. */
  achievementsChannel: (serverId: string) => invoke<AchievementsChannel>('achievements_channel', { serverId }),
  setAchievementsChannel: (serverId: string, channelId: string | null) =>
    invoke<AchievementsChannel>('set_achievements_channel', { serverId, channelId }),
  /** One of your Deadlock switches (#390). */
  setDeadlockSwitch: (key: 'matches' | 'rank' | 'squad', on: boolean) => invoke<SteamStatus>('set_deadlock_switch', { key, on }),
  /** A server's Deadlock channel and which posts go there (#390). */
  deadlockChannel: (serverId: string) => invoke<DeadlockChannel>('deadlock_channel', { serverId }),
  setDeadlockChannel: (serverId: string, request: SetDeadlockChannelRequest) =>
    invoke<DeadlockChannel>('set_deadlock_channel', { serverId, request }),
  /** A server's members' Deadlock ranks, for the member list. */
  deadlockRanks: (serverId: string) => invoke<DeadlockRanks>('deadlock_ranks', { serverId }),
  /** A member's Deadlock section for their profile card. */
  deadlockProfile: (serverId: string, userId: string) => invoke<DeadlockProfile>('deadlock_profile', { serverId, userId }),
  /** A group's icon (#56): an avatar-pipeline media hash, or null for the members' faces. Any member may. */
  setGroupIcon: (channelId: string, hash: string | null) => invoke<Channel>('set_group_icon', { channelId, hash }),
  /** A page of someone's Name Archive in a server, newest first. */
  nameArchive: (serverId: string, userId: string, cursor: string | null) => invoke<NameArchivePage>('name_archive', { serverId, userId, cursor }),
  /** The raw file is the body; a crop rides in the `x-pulse-crop` header as `x,y,w,h`. */
  uploadAvatar: (bytes: Uint8Array, crop: CropRect | null) => uploadProfileMedia('upload_avatar_media', bytes, crop),
  uploadBanner: (bytes: Uint8Array, crop: CropRect | null) => uploadProfileMedia('upload_banner_media', bytes, crop),
  createEmoji: (serverId: string, name: string, mediaHash: string) =>
    invoke<CustomEmoji>('create_emoji', { serverId, name, mediaHash }),
  renameEmoji: (id: string, name: string) => invoke<CustomEmoji>('rename_emoji', { id, name }),
  deleteEmoji: (id: string) => invoke<void>('delete_emoji', { id }),
  /** App updates (#82): what the check that started with the app found (it waits up to 2 s for it); null = none. */
  updateLaunch: () => invoke<UpdateOffer | null>('update_launch'),
  /** A fresh check against the signed-in server now; null = no newer version (or signed out). */
  updateCheck: () => invoke<UpdateOffer | null>('update_check'),
  /** This app's version and whether it updates itself (#460), for Settings' "Check for updates". */
  updateInfo: () => invoke<UpdateInfo>('update_info'),
  /** Download and install the offer: Pulse closes and reopens on the new version. `restart` = asked for from the
   *  title bar, which the core refuses during a call. Rejects with why, and Pulse carries on as it was. */
  updateInstall: (restart: boolean) => invoke<void>('update_install', { restart }),
  /** Install the offer because Pulse was left alone with one waiting (#460). The core refuses during a call, while a
   *  clip uploads, or for a while after an install that failed. */
  updateInstallIdle: () => invoke<void>('update_install_idle'),
  /** Signed out: is a newer version published on `server` (#460)? Asks for the version only; null = no, or unknown. */
  updateSignedOut: (server: string) => invoke<UpdateOffer | null>('update_signed_out', { server }),
  /** The last install didn't finish (#460), once per launch that found it; null = nothing to say. */
  updateFailed: () => invoke<FailedUpdate | null>('update_failed'),
  /** Where Strong (low delay)'s model is (#77). */
  modelStatus: () => invoke<ModelStatus>('model_status'),
  /** Download it from the signed-in server (`pulse://model` events on the way); the status it ended in. */
  modelDownload: () => invoke<ModelStatus>('model_download'),
  /** One line in the app log (what happened and why, never what the user typed); best effort. A failure is `warn`. */
  uiLog: (line: string, level: 'warn' | 'info' = 'warn') => invoke<void>('ui_log', { line, info: level === 'info' }).catch(() => {}),
  /** A desktop notification (lib/notify.ts decided it); best effort, a refusal only dings. */
  notifyMessage: (notice: Notice) => invoke<void>('notify_message', { notice }).catch(() => {}),
  /** Take back a desktop notification shown with `tag` (#176), where the system allows it; best effort. */
  withdrawNotification: (tag: string) => invoke<void>('withdraw_notification', { tag }).catch(() => {}),
  /** `emoji`: a Unicode emoji or `custom:<id>`. */
  addReaction: (messageId: string, emoji: string) => invoke<void>('add_reaction', { messageId, emoji }),
  removeReaction: (messageId: string, emoji: string) => invoke<void>('remove_reaction', { messageId, emoji }),
  listReactors: (messageId: string, emoji: string) => invoke<string[]>('list_reactors', { messageId, emoji }),
  /** Returns the report's short id, and whether its mic sample was left off (#782: an older server refused it). */
  submitReport: (text: string, ui?: ReportUi, micSample = false) =>
    invoke<SentReport | string>('submit_report', { text, ...(ui ? { ui } : {}), ...(micSample ? { micSample } : {}) }).then(
      (r): SentReport => (typeof r === 'string' ? { id: r, sample_dropped: false } : r),
    ),
  /** When the last mic sample was saved (unix seconds); `null`: none to attach (#584). */
  micSampleSaved: () => invoke<number | null>('mic_sample_saved').catch(() => null),
  /** An idea (#218): only the text, no log or diagnostics. Returns its short id. */
  submitIdea: (text: string) => invoke<string>('submit_idea', { text }),
  /** Writes a .txt to Downloads; returns its path. `serverUrl` when not signed in. */
  saveReport: (text: string, serverUrl: string | null, ui?: ReportUi, micSample = false) =>
    invoke<string>('save_report', { text, serverUrl, ...(ui ? { ui } : {}), ...(micSample ? { micSample } : {}) }),
  /** "Send" on last session's held crash report; returns its short id. Fails (and keeps it) if not sent. */
  sendHeldReport: () => invoke<string>('send_held_report'),
  /** "Don't send": deletes the held crash report. */
  discardHeldReport: () => invoke<void>('discard_held_report'),
  getReportSettings: () => invoke<ReportSettings>('get_report_settings'),
  setReportSettings: (settings: ReportSettings) => invoke<ReportSettings>('set_report_settings', { settings }),
  // Quotes and Quote of the Year.
  /** `null`: no such message in that channel's list (deleted, a reply, another channel's). */
  listMessagesAround: (channelId: string, messageId: string) => invoke<Message[] | null>('list_messages_around', { channelId, messageId }),
  listMessagesAfter: (channelId: string, messageId: string) => invoke<Message[]>('list_messages_after', { channelId, messageId }),
  /** The raw file goes as the request body, as for `uploadEmojiMedia`. */
  uploadQuoteMedia: (bytes: Uint8Array) => invoke<MediaInfo>('upload_quote_media', bytes),
  /** Files dropped on a quote line (Tauri gives only their paths): the first image's bytes, read by the core with the
   *  same limits as an upload; none an image, or too big, is refused in the server's words. */
  readQuoteImage: async (paths: string[]) => new Uint8Array(await invoke<ArrayBuffer>('read_quote_image', { paths })),
  postQuote: (channelId: string, body: PostQuoteRequest) => invoke<Message>('post_quote', { channelId, body }),
  editQuote: (messageId: string, body: EditQuoteRequest) => invoke<Message>('edit_quote', { messageId, body }),
  /** Newest first; `before` pages back. */
  listReplies: (messageId: string, before?: string) => invoke<Message[]>('list_replies', { messageId, before: before ?? null }),
  /** Queued in the Rust outbox like `sendMessage` (retry, failed state); the confirmed reply arrives on `pulse://outbox` and as a MessageCreated event, with `thread_root_id` set.
   *  `replyToId`: an inline "replying to" inside the same thread. */
  sendReply: (channelId: string, rootId: string, content: string, replyToId: string | null, nonce: string, gif: Gif | null = null) =>
    invoke<void>('send_reply', { channelId, rootId, content, replyToId, nonce, gif }),
  /** GIFs (#58): a page of GIPHY results (`query` blank: trending) from `offset`; null when GIFs aren't set up on this server. */
  gifFeed: (query: string, offset = 0, stickers = false) => invoke<GifPage | null>('gif_feed', { query, offset, stickers }),
  /** Your favourite GIFs and stickers (#498, each marked `sticker`), newest first. */
  gifFavourites: () => invoke<Gif[]>('gif_favourites'),
  setGifFavourite: (gif: Gif, on: boolean) => invoke<void>('set_gif_favourite', { gif, on }),
  markRepliesSeen: (rootId: string, messageId: string) => invoke<void>('mark_replies_seen', { rootId, messageId }),
  giveAward: (lineId: string) => invoke<void>('give_award', { lineId }),
  takeAward: (lineId: string) => invoke<void>('take_award', { lineId }),
  linkSpeaker: (serverId: string, body: LinkSpeakerRequest) => invoke<void>('link_speaker', { serverId, body }),
  unlinkSpeaker: (serverId: string, nameKey: string) => invoke<void>('unlink_speaker', { serverId, nameKey }),
  /** `year` omitted = this year. */
  /** The quotes board for `period`, counted back from `today` (your local `YYYY-MM-DD`, #410). */
  leaderboard: (serverId: string, period: LeaderboardPeriod, today: string) => invoke<Leaderboard>('leaderboard', { serverId, period, today }),
  // Clips (the upload itself is the send_clip command, with the editor).
  addGame: (serverId: string, name: string) => invoke<Game>('add_game', { serverId, name }),
  editClip: (messageId: string, body: EditClipRequest) => invoke<Message>('edit_clip', { messageId, body }),
  /** A link that works for an hour; ask again on every play. */
  clipUrl: (messageId: string) => invoke<ClipUrl>('clip_url', { messageId }),
  /** The system Save dialog, named from the caption; the original file is written by the Rust core. The saved path; null when the dialog or the download is cancelled. Progress: `download://progress`, key `clip:<message id>`. */
  saveClip: (messageId: string, caption: string) => invoke<string | null>('save_clip', { messageId, caption }),
  /** Save image (#206): the same Save dialog for a stored image (its full file, never the still), named from the caption. The saved path; null when cancelled. */
  saveImage: (hash: string, caption: string) => invoke<string | null>('save_image', { hash, caption }),
  /** Stop a running save_clip / save_image / save_attachment (#205): the partial file is deleted and that call answers null. */
  cancelDownload: (key: string) => invoke<void>('cancel_download', { key }),
  /** Show in folder (#333): the file manager opens on a file a save above wrote this session (any other path is refused). */
  revealPath: (path: string) => invoke<void>('reveal_path', { path }),
  /** Puts the (frameless) main window in or out of full screen, with a clip's element fullscreen. Resolves to whether it was fullscreen before. */
  setFullscreen: (on: boolean) => invoke<boolean>('set_fullscreen', { on }),
  /** Newest first, 30 a page; `before` pages back. */
  listClips: (channelId: string, before?: string, game?: string, author?: string) =>
    invoke<Message[]>('list_clips', { channelId, before: before ?? null, game: game ?? null, author: author ?? null }),
  /** A clips channel's counts, each side narrowed by the other side's pick (#664): `author` the games, `game` the people. */
  clipFacets: (channelId: string, game?: string, author?: string) => invoke<ClipFacets>('clip_facets', { channelId, game, author }),
  setClipView: (channelId: string, view: ClipView) => invoke<void>('set_clip_view', { channelId, view }),
  /** A page of a builds channel's builds (30), newest first by when saved or in `sort` (#623); `before` (the last one
   *  before) pages on; `favourite`: only your starred ones (#617). */
  listBuilds: (
    channelId: string,
    f: { game?: string; archived?: boolean; q?: string; favourite?: boolean; sort?: BuildSort } = {},
    before?: string,
    /** `before`'s sort key as fetched (#786): a sorted list pages on from it even once that build is gone or changed. */
    beforeKey?: string | number | null,
  ) =>
    invoke<Message[]>('list_builds', {
      channelId,
      game: f.game ?? null,
      archived: f.archived ?? false,
      favourite: f.favourite ?? false,
      q: f.q ?? null,
      sort: f.sort ?? null,
      before: before ?? null,
      ...(before && beforeKey != null ? { beforeKey: String(beforeKey) } : {}),
    }),
  getBuild: (messageId: string) => invoke<Message>('get_build', { messageId }),
  /** A builds channel's counts per game; `q` counts only the builds its words find (#664). */
  buildFacets: (channelId: string, archived = false, q?: string) => invoke<BuildFacets>('build_facets', { channelId, archived, q: q?.trim() || undefined }),
  setBuildArchived: (messageId: string, archived: boolean) =>
    invoke<Message>('set_build_archived', { messageId, archived }),
  /** `dry_run` lists what it would archive without archiving. */
  bulkArchiveBuilds: (channelId: string, body: BulkArchiveRequest) =>
    invoke<BulkArchiveResult>('bulk_archive_builds', { channelId, body }),
  deleteBuild: (messageId: string) => invoke<void>('delete_build', { messageId }),
  /** Multi-select (#617): up to 100 of a channel's builds at once; the ones you may not change come back as `skipped`. */
  archiveManyBuilds: (channelId: string, messageIds: string[], archived: boolean) =>
    invoke<BuildsBatchResult>('archive_many_builds', { channelId, body: { message_ids: messageIds, archived } }),
  deleteManyBuilds: (channelId: string, messageIds: string[]) =>
    invoke<BuildsBatchResult>('delete_many_builds', { channelId, body: { message_ids: messageIds } }),
  /** Your own star on a build (favourites are personal); `BuildFavouriteChanged` updates every copy. */
  setBuildFavourite: (messageId: string, favourite: boolean) => invoke<void>('set_build_favourite', { messageId, favourite }),
  favouriteManyBuilds: (channelId: string, messageIds: string[], favourite: boolean) =>
    invoke<BuildsBatchResult>('favourite_many_builds', { channelId, body: { message_ids: messageIds, favourite } }),
  // the build pop-out (#620). The main window opens, updates and closes it; the pop-out itself may call only the last three
  openBuildWindow: (snapshot: BuildSnapshot, onTop: boolean) => invoke<void>('open_build_window', { snapshot, onTop }),
  updateBuildWindow: (snapshot: BuildSnapshot) => invoke<void>('update_build_window', { snapshot }),
  closeBuildWindow: (messageId: string) => invoke<boolean>('close_build_window', { messageId }),
  buildWindowSnapshot: () => invoke<BuildSnapshot | null>('build_window_snapshot'),
  buildWindowImageUrls: (messageId: string) => invoke<AttachmentUrl[]>('build_window_image_urls', { messageId }),
  /** Whether the pop-out can be kept on top here (false under Wayland: nothing was done). */
  setBuildWindowOnTop: (on: boolean) => invoke<boolean>('set_build_window_on_top', { on }),
  /** Save a new build (#618): the core uploads `staged` screenshots in order under `body.nonce` (after any ids
   *  `body.attachments` lists), then posts it. Retrying with the same nonce uploads nothing twice. */
  createBuild: (channelId: string, body: CreateBuildRequest, staged: string[] = []) =>
    invoke<Message>('create_build', { channelId, body, staged }),
  /** The author's edit: `order` is the screenshots' final order, `id:<attachment id>` for kept ones and
   *  `staged:<staged id>` for new ones (the core uploads those and writes `body.attachments`). */
  updateBuild: (messageId: string, channelId: string, body: UpdateBuildRequest, order: string[]) =>
    invoke<Message>('update_build', { messageId, channelId, body, order }),
  /** Give up a failed save (its form cancelled, quick add closed): what it uploaded is dropped. A new build's save goes
   *  by its `body.nonce`, an edit's by `build-edit:<message id>`. Staged files are the caller's to unstage. */
  cancelBuildSave: (nonce: string) => invoke<void>('cancel_build_save', { nonce }),
  /** Builds across every builds channel you can read; `game` is a game's normalised name. */
  searchBuilds: (q: string, game?: string) => invoke<Message[]>('search_builds', { q, game: game ?? null }),
  clipStorage: (serverId: string) => invoke<ClipStorage>('clip_storage', { serverId }),
  /** Whether this install can send clips (Windows, ffmpeg bundled); `reason` says why not. */
  clipSupport: () => invoke<ClipSupport>('clip_support'),
  /** Probe a video file and open it as an editor source; rejects with a message to show. */
  openClip: (path: string) => invoke<ClipSource>('open_clip', { path }),
  /** The system file dialog (videos only); null when cancelled. */
  pickClipFile: () => invoke<string | null>('pick_clip_file'),
  /** The file to play (the source itself when it plays as is). Progress arrives as `clip://preview` `{ source, percent }`. */
  preparePreview: (source: string) => invoke<string>('prepare_preview', { source }),
  /** One JPEG of `tiles` keyframe tiles, 72 px tall, loadable through the asset protocol. */
  clipFilmstrip: (source: string) => invoke<{ path: string; tiles: number }>('clip_filmstrip', { source }),
  /** Linux: a loopback http address to play open source `source`'s file or preview from (WebKitGTK won't play video
   *  over asset://); null elsewhere, for any other file, or once the source is closed (which ends the address). */
  videoUrl: (source: string, path: string) => invoke<string | null>('video_url', { source, path }),
  /** Deletes the preview and filmstrip temp files. */
  closeClipSource: (source: string) => invoke<void>('close_clip_source', { source }),
  /** Start sending a clip; progress arrives as `clip://job` events. Rejects with a message to show. */
  sendClip: (r: SendClip) =>
    invoke<ClipJob>('send_clip', {
      request: {
        source: r.source,
        channel_id: r.channelId,
        spans: r.spans.map((s) => ({ start_ms: s.start, end_ms: s.end })),
        preset: r.preset,
        caption: r.caption,
        game_id: r.gameId,
      },
    }),
  retryClip: (id: string) => invoke<ClipJob>('retry_clip', { id }),
  /** Stops it and deletes everything; a last `done` event follows (no `message_id`, unless a confirm already on its way posted it). */
  cancelClip: (id: string) => invoke<void>('cancel_clip', { id }),
  /** The jobs of this session (after a restart, the ones left over, failed). */
  clipJobs: () => invoke<ClipJob[]>('clip_jobs'),
  searchQuotes: (serverId: string, q: string) => invoke<Message[]>('search_quotes', { serverId, q }),
  /** Message search in one server (`serverId`) or one DM or group (`channelId`); with `everywhere` (#331), every
   *  channel you can read except that server and/or conversation (the switcher's first section). */
  searchMessages: (scope: { serverId: string | null; channelId: string | null; everywhere?: boolean }, query: SearchRequest) =>
    invoke<SearchResults>('search_messages', { ...scope, query }),
  startQoty: (serverId: string, body: StartQotyRequest) => invoke<QotyEvent>('start_qoty', { serverId, body }),
  voteQoty: (eventId: string, messageId: string) => invoke<QotyEvent>('vote_qoty', { eventId, messageId }),
  unvoteQoty: (eventId: string) => invoke<QotyEvent>('unvote_qoty', { eventId }),
  addQotyOption: (eventId: string, messageId: string) => invoke<QotyEvent>('add_qoty_option', { eventId, messageId }),
  endQoty: (eventId: string) => invoke<QotyEvent>('end_qoty', { eventId }),
  /** `minutes` omitted = open until ended. */
  reopenQoty: (eventId: string, minutes?: number) => invoke<QotyEvent>('reopen_qoty', { eventId, minutes: minutes ?? null }),
}

export const twoFactor = {
  status: () => invoke<TwoFactorStatus>('two_factor_status'),
  setup: (password: string) => invoke<TwoFactorSetup>('two_factor_setup', { password }),
  enable: (code: string) => invoke<TwoFactorEnabledResponse>('two_factor_enable', { code }),
  disable: (code: string) => invoke<void>('two_factor_disable', { code }),
  regenerate: (code: string) => invoke<RecoveryCodesResponse>('two_factor_regenerate', { code }),
}

/** Off: crash reports are saved on this computer and only sent if the user says so on the next launch. */
export type ReportSettings = { auto_send_crashes: boolean }

/** Screen-share commands (the `#v` ticket, live/watch bookkeeping, previews, and the Rust `#a` audio side). */
/** Ghost calls (watching from outside the voice channel) say so; the others look as they always have. */
const asGhost = (ghost: boolean) => (ghost ? { ghost: true } : {})

export const streamCmd = {
  ticket: (channelId: string, role: 'v' | 'a', ghost = false) => invoke<VoiceTokenResponse>('stream_ticket', { channelId, role, ...asGhost(ghost) }),
  goLive: (channelId: string, settings: StreamSettings) => invoke<StreamInfo>('stream_go_live', { channelId, settings }),
  /** Announces a stream we are still sending, after a server restart; retries while the server catches up. */
  reannounce: (channelId: string, settings: StreamSettings) => invoke<StreamInfo>('stream_reannounce', { channelId, settings }),
  stop: (channelId: string) => invoke<void>('stream_stop', { channelId }),
  /** `ghost`: counted, never named (you're not in that voice channel). */
  watch: (channelId: string, streamer: string, ghost = false) => invoke<void>('stream_watch', { channelId, streamer, ...asGhost(ghost) }),
  unwatch: (channelId: string, streamer: string) => invoke<void>('stream_unwatch', { channelId, streamer }),
  /** `imageBase64` (WebP, or JPEG/PNG where the webview can't encode WebP) without the `data:` prefix. */
  previewPut: (channelId: string, imageBase64: string) => invoke<void>('stream_preview_put', { channelId, imageBase64 }),
  /** A `data:` URL, or null when the streamer hasn't sent one yet. */
  previewGet: (channelId: string, userId: string) => invoke<string | null>('stream_preview_get', { channelId, userId }),
  /** One JSON object, no newlines; Rust prefixes `share: `. */
  log: (line: object) => invoke<void>('stream_log', { line: JSON.stringify(line) }).catch(() => {}),
  pickerWindow: (open: boolean) => invoke<void>('stream_picker_window', { open }),
  /** Publishes `muted` from the first frame (a separate mute would let a moment through). */
  /** `window`: the shared window (`null`: a screen, always everything but Pulse); `sound` where it comes from. */
  audioStart: (channelId: string, window: WindowRef | null, sound: StreamSound, muted: boolean) => invoke<void>('stream_audio_start', { channelId, window, sound, muted }),
  /** While choosing: can the window's app be told apart, and is it playing now. */
  audioProbe: (window: WindowRef) => invoke<SoundProbe>('stream_audio_probe', { window }),
  /** Switches the live stream's source without republishing. */
  audioSound: (sound: StreamSound) => invoke<void>('stream_audio_sound', { sound }),
  /** The live stream's source, `null` when nothing is published. */
  audioStatus: () => invoke<SoundStatus | null>('stream_audio_status'),
  audioStop: () => invoke<void>('stream_audio_stop'),
  /** `#a` leaves unless it is in `keep` (the voice channel now; `null` = no voice). */
  audioLeave: (keep: string | null) => invoke<void>('stream_audio_leave', { keep }),
  audioMute: (muted: boolean) => invoke<void>('stream_audio_mute', { muted }),
  /** A ghost's stream audio plays on `output` (no call to play through). */
  audioWatch: (channelId: string, streamer: string, on: boolean, ghost = false, output: string | null = null) =>
    invoke<void>('stream_audio_watch', { channelId, streamer, on, ...(ghost ? { ghost: true, output } : {}) }),
  setVolume: (userId: string, pct: number) => invoke<void>('set_stream_volume', { userId, pct }),
}

/** Soundboard commands. `output` is the chosen output device name (null = default). */
export type SoundPreview = { duration_ms: number; peaks: number[] }
export type SoundUpdate = { name?: string; emoji?: string | null; emoji_id?: string | null; volume?: number }
/** Hearing your own play to the call on click (#143): the levels its echo would play at, and you as its player. */
export type HearNow = { hash: string; callsPercent: number; soundboardPercent: number; soundPercent: number; player: string }
export const soundboardCmd = {
  support: () => invoke<{ can_send: boolean; reason: string | null }>('soundboard_support'),
  pickFile: () => invoke<string | null>('soundboard_pick_file'),
  open: (path: string) => invoke<SoundPreview>('soundboard_open', { path }),
  preview: (path: string, startMs: number, endMs: number, soundPercent: number, callsPercent: number, soundboardPercent: number, output: string | null) =>
    invoke<void>('soundboard_preview', { path, startMs, endMs, soundPercent, callsPercent, soundboardPercent, output }),
  upload: (path: string, startMs: number, endMs: number) => invoke<MediaInfo>('soundboard_upload', { path, startMs, endMs }),
  /** Local playback at Calls × Soundboard × the sound's own volume (percents; the core multiplies and caps). `player`:
   *  who played it into the call, whose previous sound it cuts off (#214); a preview has none and cuts nothing. */
  play: (hash: string, callsPercent: number, soundboardPercent: number, soundPercent: number, output: string | null, soundId: string | null = null, player: string | null = null) =>
    invoke<void>('soundboard_play', { hash, callsPercent, soundboardPercent, soundPercent, output, soundId, player }),
  /** Fetch these sounds into the disk cache ahead of their first play (joining a call). Returns at once. */
  warm: (hashes: string[]) => invoke<void>('soundboard_warm', { hashes }),
  /** The trimmer's play: the picked file from `fromMs` to `toMs`, here only. Resolves with the ms it will play. */
  trimPlay: (path: string, fromMs: number, toMs: number, callsPercent: number, soundboardPercent: number, output: string | null) =>
    invoke<number>('soundboard_trim_play', { path, fromMs, toMs, callsPercent, soundboardPercent, output }),
  trimStop: () => invoke<void>('soundboard_trim_stop'),
  create: (serverId: string, name: string, emoji: string | null, emojiId: string | null, mediaHash: string, volume: number) =>
    invoke<Sound>('create_sound', { serverId, name, emoji, emojiId, mediaHash, volume }),
  update: (id: string, request: SoundUpdate) => invoke<Sound>('update_sound', { id, request }),
  remove: (id: string) => invoke<void>('delete_sound', { id }),
  list: (serverId: string) => invoke<Sound[]>('list_sounds', { serverId }),
  /** Play to everyone in your call. `hearNow` (#143): you hear it at once rather than on its echo; the core stops it
   *  if the server refuses. Rejects with `{ message, code }` (`code: 'rate_limited'` for a 429). */
  playToCall: (id: string, hearNow: HearNow | null = null) =>
    invoke<void>('play_sound_to_call', hearNow ? { id, hearNow } : { id }),
  setFavourite: (id: string, on: boolean) => invoke<void>('set_sound_favourite', { id, on }),
  /** Your join sound in `serverId` (#121): one of its sounds, or null for the normal join cue. */
  setJoinSound: (serverId: string, soundId: string | null) => invoke<void>('set_join_sound', { serverId, soundId }),
}

/** The picker wheel (#158): saved wheels, spins, and Spin again from a spin's line. */
export const wheelCmd = {
  listServer: (serverId: string) => invoke<Wheel[]>('list_server_wheels', { serverId }),
  listMine: () => invoke<Wheel[]>('list_my_wheels'),
  /** In `serverId`, or Just me with none. */
  create: (serverId: string | null, name: string, options: string[]) =>
    invoke<Wheel>('create_wheel', { request: { ...(serverId ? { server_id: serverId } : {}), name, options } satisfies CreateWheelRequest }),
  update: (id: string, request: UpdateWheelRequest) => invoke<Wheel>('update_wheel', { id, request }),
  remove: (id: string) => invoke<void>('delete_wheel', { id }),
  /** A saved wheel by id, or a quick one from its options. Resolves with the spin's line. */
  spin: (channelId: string, request: SpinWheelRequest) => invoke<Message>('spin_wheel', { channelId, request }),
  spinAgain: (messageId: string, removeWinner: boolean) => invoke<Message>('spin_again', { messageId, removeWinner }),
  /** A spin the chat watches but nothing saves (#270). Resolves with the spin the server drew. */
  spinQuietly: (channelId: string, request: SpinWheelRequest) => invoke<QuietSpin>('spin_wheel_quietly', { channelId, request }),
}

/** Your conversation list's pins and categories (#305): every call answers with your whole layout. */
export const dmLayoutCmd = {
  create: (name: string) => invoke<DmLayout>('create_dm_category', { name }),
  update: (id: string, request: UpdateDmCategoryRequest) => invoke<DmLayout>('update_dm_category', { id, request }),
  remove: (id: string) => invoke<DmLayout>('delete_dm_category', { id }),
  place: (channelId: string, request: DmPlacementRequest) => invoke<DmLayout>('place_dm', { channelId, request }),
}

/** Polls (#157): post one, fetch your view of one, vote (your full set of choices; none takes it back), end yours,
 *  change yours (#265). */
export const pollCmd = {
  create: (channelId: string, request: CreatePollRequest) => invoke<Message>('create_poll', { channelId, request }),
  get: (messageId: string) => invoke<Poll>('get_poll', { messageId }),
  vote: (messageId: string, options: number[]) => invoke<Poll>('vote_poll', { messageId, options }),
  close: (messageId: string) => invoke<Poll>('close_poll', { messageId }),
  /** Change your open poll's question and options (#265). */
  edit: (messageId: string, request: EditPollRequest) => invoke<Poll>('edit_poll', { messageId, request }),
}

/** Plan something (#387): post one, fetch it, change or cancel yours, answer one (none takes it back), its forecast (the
 *  server asks Open-Meteo; the app never does), and Add to calendar (the system Save dialog, an `.ics` file the server
 *  makes; the saved path, or null when cancelled; progress `download://progress`, key `plan:<message id>`). */
export const planCmd = {
  create: (channelId: string, request: CreatePlanRequest) => invoke<Message>('create_plan', { channelId, request }),
  get: (messageId: string) => invoke<Plan>('get_plan', { messageId }),
  edit: (messageId: string, request: CreatePlanRequest) => invoke<Plan>('edit_plan', { messageId, request }),
  rsvp: (messageId: string, rsvp: Rsvp | null) => invoke<Plan>('rsvp_plan', { messageId, rsvp }),
  cancel: (messageId: string) => invoke<Plan>('cancel_plan', { messageId }),
  forecast: (messageId: string) => invoke<PlanForecast | null>('plan_forecast', { messageId }),
  saveIcs: (messageId: string, title: string) => invoke<string | null>('save_plan_ics', { messageId, title }),
}

/** F1 race weekends (#386): a server's status (its F1 channel, the next race weekend, the season's prediction table;
 *  the server asks Jolpica-F1, the app never does), its owner's pick of channel (or none), and your podium prediction
 *  on a weekend card (three driver ids, P1 first; null takes it back), answered with everyone's. */
export const f1Cmd = {
  status: (serverId: string) => invoke<F1Status>('f1_status', { serverId }),
  /** `picksClose` (#403): when predictions close; left out, it stays as it is. */
  setChannel: (serverId: string, channelId: string | null, picksClose?: F1PicksClose) =>
    invoke<F1Status>('set_f1_channel', { serverId, channelId, picksClose: picksClose ?? null }),
  predict: (messageId: string, picks: string[] | null) => invoke<F1Prediction[]>('f1_predict', { messageId, picks }),
}

/** Sports score pings (#385): your follows and switch, a league's teams (the server caches them; the app never calls
 *  API-Sports), and a server's Sports channel (its owner's pick, or none). */
export const sportsCmd = {
  status: () => invoke<SportsStatus>('sports_status'),
  setPings: (on: boolean) => invoke<SportsStatus>('set_sports_pings', { on }),
  follow: (league: SportsLeague, teamId: number) => invoke<SportsStatus>('follow_team', { league, teamId }),
  unfollow: (league: SportsLeague, teamId: number) => invoke<SportsStatus>('unfollow_team', { league, teamId }),
  teams: (league: SportsLeague) => invoke<SportsTeams>('sports_teams', { league }),
  channel: (serverId: string) => invoke<SportsChannel>('sports_channel', { serverId }),
  /** `leagues` (#406): the leagues that post there (every league = no limit); left out, they stay as they are. */
  setChannel: (serverId: string, channelId: string | null, leagues?: SportsLeague[]) =>
    invoke<SportsChannel>('set_sports_channel', { serverId, channelId, leagues: leagues ?? null }),
}

/** Tauri rejects with the command's error string. */
export function errorText(e: unknown): string {
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message
  // a coded core error (`{ message, code }`, e.g. play_sound_to_call)
  if (typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string') return (e as { message: string }).message
  return 'Something went wrong'
}

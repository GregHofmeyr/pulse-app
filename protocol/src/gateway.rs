//! WebSocket gateway frames.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{
    BookmarkId, CallId, ChannelId, LineId, MessageId, ReminderId, ScheduledId, ServerId, UserId,
};
use crate::rest::{
    Badge, Block, CallInfo, CallRing, CardProfile, Channel, ChannelOrder, ClipView, ClipViewPref,
    CustomEmoji, CustomStatus, DmLayout, Game, GameInvite, InboxFilter, InboxItem, Listening,
    ListeningUpdate, Member, Message, MessageBookmark, MessageReminder, Mute, MyCustomStatus,
    NotifyLevelPref, OwnStatus, Person, PersonDnd, PinnedMessage, Plan, Playing, PlayingUpdate,
    PresenceStatus, PrivateNickname, QotyEvent, QuietSpin, ReadState, RingEndReason,
    ScheduledMessage, Server, ServerLayout, ServerPresence, ServerStatus, ServerVoiceMod, Sound,
    SpeakerLink, StageShare, SteamStatus, StreamEndReason, StreamInfo, User, WatchParty, Wheel,
};

/// [`ClientFrame::Hello`]'s `compress` value for zstd (#575): Ready comes as one binary frame holding a zstd frame
/// of the same JSON the text frame would carry.
pub const COMPRESS_ZSTD: &str = "zstd";

// `Debug` is written out by hand below: `Hello` carries the session token.
#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(tag = "op", content = "d")]
pub enum ClientFrame {
    Hello {
        token: String,
        /// [`crate::PROTOCOL_VERSION`] of the client; absent (0) from pre-versioning clients.
        #[serde(default)]
        client_version: u32,
        /// Compressions this client can read a Ready in (#575), e.g. [`COMPRESS_ZSTD`]. A server that shares one
        /// sends Ready as a binary frame compressed with it; otherwise (and from servers before it, which ignore
        /// the field) as text. Absent from older clients: they get text, as always.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(as = "Option<Vec<String>>", optional)]
        compress: Vec<String>,
    },
    Heartbeat,
    Typing {
        channel_id: ChannelId,
    },
    /// Your own mute/deafen state while in a voice room.
    VoiceState {
        flags: VoiceFlags,
    },
    /// What this device's Spotify is playing (#275), `None` when nothing is (or reading stopped). `show`: others may
    /// see it as your activity; either way it feeds a Jam you put on the stage. Held per connection, gone with it;
    /// servers from before it ignore the frame.
    Listening {
        listening: Option<ListeningUpdate>,
        show: bool,
    },
    /// This device has had no input for a while (#53), or has again (`false`). Held per connection, gone with it:
    /// a person looks Idle only while every device of theirs says so. Servers from before it ignore the frame.
    Idle {
        idle: bool,
    },
    /// The game this device is playing (#380), `None` when none is (or game activity was turned off). Only what the
    /// person's switches allow. Held per connection, gone with it; servers from before it ignore the frame.
    Playing {
        playing: Option<PlayingUpdate>,
    },
}

impl std::fmt::Debug for ClientFrame {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Hello {
                client_version,
                compress,
                ..
            } => f
                .debug_struct("Hello")
                .field("token", &"<redacted>")
                .field("client_version", client_version)
                .field("compress", compress)
                .finish(),
            Self::Heartbeat => f.write_str("Heartbeat"),
            Self::Typing { channel_id } => f
                .debug_struct("Typing")
                .field("channel_id", channel_id)
                .finish(),
            Self::VoiceState { flags } => {
                f.debug_struct("VoiceState").field("flags", flags).finish()
            }
            // what someone listens to stays out of logs
            Self::Listening { listening, show } => f
                .debug_struct("Listening")
                .field("listening", &listening.as_ref().map(|_| "<playing>"))
                .field("show", show)
                .finish(),
            Self::Idle { idle } => f.debug_struct("Idle").field("idle", idle).finish(),
            // what someone plays stays out of logs
            Self::Playing { playing } => f
                .debug_struct("Playing")
                .field("playing", &playing.as_ref().map(|_| "<playing>"))
                .finish(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct VoiceFlags {
    pub muted: bool,
    pub deafened: bool,
}

/// What a listener needs to play someone's join sound (#121): played locally like a soundboard play.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct JoinSoundPlay {
    pub sound_id: String,
    pub media_hash: String,
    /// The sound's own gain in percent (10 to 200).
    pub volume: u16,
    pub duration_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct VoiceMember {
    pub user_id: UserId,
    pub flags: VoiceFlags,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct VoiceRoom {
    pub channel_id: ChannelId,
    pub members: Vec<VoiceMember>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Ready {
    pub me: User,
    pub servers: Vec<Server>,
    pub channels: Vec<Channel>,
    pub members: Vec<ServerMembers>,
    pub dm_members: Vec<DmMembers>,
    /// Who is in which voice room right now (only rooms you may see).
    pub voice: Vec<VoiceRoom>,
    /// The people you share a server, a DM or a group with, and you (#486), with presence. Anyone else is left out:
    /// a client looks up someone it meets in older messages by their id (`GET /users/{id}/profile`).
    pub people: Vec<Person>,
    /// Your private read points with unread/mention counts.
    pub read_states: Vec<ReadState>,
    pub mutes: Vec<Mute>,
    /// The notification levels you picked for servers and server channels (#195); absent = the defaults.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub notify_levels: Vec<NotifyLevelPref>,
    /// Conversations you closed (hidden from your list until a new message).
    pub hidden: Vec<ChannelId>,
    /// Latest message of each of your DMs/groups (list previews + sorting).
    pub latest: Vec<Message>,
    /// Streams live right now (only in channels you may see).
    #[serde(default)]
    pub streams: Vec<StreamInfo>,
    /// Every server's custom emoji, deleted ones (without a hash) included.
    #[serde(default)]
    pub custom_emoji: Vec<CustomEmoji>,
    /// Your most used emoji (standard as Unicode, custom as `custom:<id>`), best first.
    #[serde(default)]
    pub frequent_emoji: Vec<String>,
    /// Every server's Quote of the Year votes that are open, or ended and still reopenable.
    #[serde(default)]
    pub qoty: Vec<QotyEvent>,
    /// Every server's plain-name speaker links.
    #[serde(default)]
    pub speaker_links: Vec<SpeakerLink>,
    /// Your seen point in each quote thread where you currently have a counted reply mention, so
    /// clients can tell whether a deleted reply's mention was still in your count.
    #[serde(default)]
    pub thread_seen: Vec<ThreadSeenPoint>,
    /// Every server's game registry.
    #[serde(default)]
    pub games: Vec<Game>,
    /// Your chosen view of each clips channel you changed from the default.
    #[serde(default)]
    pub clip_views: Vec<ClipViewPref>,
    /// The names you gave people that only you see.
    #[serde(default)]
    pub private_nicknames: Vec<PrivateNickname>,
    /// Every server's soundboard.
    #[serde(default)]
    pub sounds: Vec<Sound>,
    /// Ids of the sounds you starred.
    #[serde(default)]
    pub sound_favourites: Vec<String>,
    /// Your most played sounds, best first.
    #[serde(default)]
    pub frequent_sounds: Vec<String>,
    /// Every server's server mutes / deafens in force.
    #[serde(default)]
    pub server_voice: Vec<ServerVoiceMod>,
    /// Your own status and DND end (#45).
    #[serde(default)]
    pub status: OwnStatus,
    /// Your own custom status, when it clears and your recent ones (#152). Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub my_custom_status: MyCustomStatus,
    /// The people you appear offline to (#45). Yours only; nobody else ever receives it.
    #[serde(default)]
    pub appear_offline_to: Vec<UserId>,
    /// The people whose going live you get a notification for (#60). Yours only.
    #[serde(default)]
    pub live_notify: Vec<UserId>,
    /// Calls going on in your DMs and groups (#50).
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub calls: Vec<CallInfo>,
    /// Calls ringing you right now (#50).
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub ringing: Vec<CallRing>,
    /// Every server's categories and layout revision (#54). The channels carry their own
    /// placement, so each layout's `channels` is empty here.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub layouts: Vec<ServerLayout>,
    /// The server's clock as this Ready was made (#258), so a client whose clock is off can still tell when a
    /// timed pin runs out. Absent from older servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub server_now: Option<String>,
    /// What's shared on each voice channel's stage (#234), in channels you may see.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub stage_shares: Vec<StageShare>,
    /// The YouTube watch parties on in voice channels you may see (#384).
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub watch_parties: Vec<WatchParty>,
    /// How many items in your inbox are unread (#306). Absent from older servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub inbox_unread: Option<u32>,
    /// The order you dragged the servers into in your server rail (#185). Yours only. Servers missing from it
    /// (new ones, or none ever dragged) follow it in their usual order. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub server_order: Vec<ServerId>,
    /// Whether plans' reminder lines ping you (#399), on every device; on unless you turned it off. Yours only.
    /// Absent from older servers (they ping everyone).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan_reminders: Option<bool>,
    /// Your scheduled messages (#299), soonest first, failed ones included. Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub scheduled: Vec<ScheduledMessage>,
    /// Your reminders (#300), soonest first: those still to come and those due (in your inbox) you haven't marked
    /// done. Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub reminders: Vec<MessageReminder>,
    /// Your saved messages (#315), newest first (one out of your reach has no message). Yours only. Absent from older
    /// servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub bookmarks: Vec<MessageBookmark>,
    /// Your conversation list's pins and categories (#305). Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub dm_layout: DmLayout,
    /// The people whose messages don't alert you (#310), run-out ones left out. Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub person_dnd: Vec<PersonDnd>,
    /// The people you hide what you're playing from (#436), in the order you added them. Yours only. Absent from older
    /// servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub activity_hidden: Vec<UserId>,
    /// Your own status in each server where it differs from your main one (#154). Yours only. Absent from older
    /// servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub server_statuses: Vec<ServerStatus>,
    /// The people you've blocked (#474), each with how they show, in the order you blocked them. Yours only. Absent
    /// from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub blocks: Vec<Block>,
    /// Your saved inbox filters (#307), in order. Yours only. Absent from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub inbox_filters: Vec<InboxFilter>,
    /// Your own channel list orders (#304), one per server you set one for (and are still in). Yours only. Absent
    /// from older servers.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub channel_orders: Vec<ChannelOrder>,
}

/// How far into a quote's thread you have read (`None`: not at all).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ThreadSeenPoint {
    pub root_id: MessageId,
    pub last_seen_id: Option<MessageId>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ServerMembers {
    pub server_id: ServerId,
    pub members: Vec<Member>,
}

/// A server as Ready would carry it: a restored one (#184, `ServerRestored`), or one you just joined (#80,
/// `ServerJoined`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct ServerSnapshot {
    pub server: Server,
    pub channels: Vec<Channel>,
    pub members: Vec<Member>,
    /// Its categories and revision (`channels` empty: the channels carry their placement).
    pub layout: ServerLayout,
    pub custom_emoji: Vec<CustomEmoji>,
    pub sounds: Vec<Sound>,
    pub games: Vec<Game>,
    pub speaker_links: Vec<SpeakerLink>,
    /// Its Quote of the Year votes that are open, or ended and still reopenable.
    pub qoty: Vec<QotyEvent>,
    pub server_voice: Vec<ServerVoiceMod>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct DmMembers {
    pub channel_id: ChannelId,
    pub user_ids: Vec<UserId>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "op", content = "d")]
pub enum ServerFrame {
    Ready(Ready),
    HeartbeatAck,
    Event(Event),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "t", content = "d")]
pub enum Event {
    MessageCreated {
        message: Message,
        nonce: Option<String>,
    },
    MessageUpdated {
        message: Message,
    },
    MessageDeleted {
        channel_id: ChannelId,
        message_id: MessageId,
        /// Who wrote it and whom it mentioned, so clients can take it back out of their
        /// unread and mention counts.
        author_id: Option<UserId>,
        mentions: Vec<UserId>,
        /// Set when the deleted message was a reply: the quote whose thread it was in.
        #[serde(default)]
        thread_root_id: Option<MessageId>,
    },
    ChannelCreated {
        channel: Channel,
    },
    ServerCreated {
        server: Server,
    },
    /// Its owner deleted a server (#184): it moves to their Recently deleted, where nobody else
    /// sees it, so it leaves its members' rails with all it holds (only its members, #80). A
    /// `ChannelDeleted` for each of its channels comes first, for clients from before this event,
    /// which skip it.
    ServerDeleted {
        server_id: ServerId,
    },
    /// Its owner restored a deleted server, whole (#184): what Ready would carry for it. Each
    /// member's own counts, mutes and clip views in it follow as their own events. A client
    /// without this event sees it on its next Ready.
    ServerRestored {
        snapshot: ServerSnapshot,
    },
    /// Only to its person's own sessions (#80): they joined a server (by an invite), and here is what Ready would carry
    /// for it, since servers you aren't in are hidden. Their counts in it start at "all read". Clients from before it
    /// skip it and see the server on their next Ready.
    ServerJoined {
        user_id: UserId,
        snapshot: ServerSnapshot,
        /// Who is in its voice rooms, its live streams, stage shares and watch parties right now, as Ready lists them.
        #[serde(default)]
        voice: Vec<VoiceRoom>,
        #[serde(default)]
        streams: Vec<StreamInfo>,
        #[serde(default)]
        stage_shares: Vec<StageShare>,
        #[serde(default)]
        watch_parties: Vec<WatchParty>,
    },
    MemberJoined {
        server_id: ServerId,
        member: Member,
    },
    /// Its owner handed a server to another of its members (#418). Only to its members (#80): the server's
    /// `owner_id` is now `owner_id`. Clients from before it skip it and catch up on their next Ready.
    ServerOwnerChanged {
        server_id: ServerId,
        owner_id: UserId,
        previous_owner_id: UserId,
    },
    /// Its owner changed how a server looks (#475, #55: its banner or icon set or removed, or its name). Only to the
    /// server's members: the server as it is now. Clients from before it skip it and catch up on their next Ready.
    ServerUpdated {
        server: Server,
    },
    /// Only to its person's own sessions (#80): the invites of `server_id` they can see changed (one was made, used,
    /// revoked or ended with a ban). Its maker and the server's owner each get one; an open Invites list asks again
    /// (`GET /servers/{id}/invites`). Clients from before it skip it.
    InvitesChanged {
        user_id: UserId,
        server_id: ServerId,
    },
    /// Only to its person's own sessions, a server's owner (#80): who is banned from their server changed. An open
    /// Bans list asks again (`GET /servers/{id}/bans`). Clients from before it skip it.
    BansChanged {
        user_id: UserId,
        server_id: ServerId,
    },
    /// Someone is no longer in a server (#371): they left, or its owner removed them (`removed_by`). Its members and
    /// the person themselves (#80): member lists drop them, and the person themselves sees the server as one they aren't in (its
    /// counts and calls go from their rail). Clients from before it skip it and catch up on their next Ready.
    MemberLeft {
        server_id: ServerId,
        user_id: UserId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        removed_by: Option<UserId>,
    },
    /// Someone's server nickname changed (its server's members, like `MemberJoined`).
    MemberUpdated {
        server_id: ServerId,
        member: Member,
    },
    /// Only to the owner's own sessions: they set (`Some`) or cleared a private nickname.
    PrivateNicknameChanged {
        user_id: UserId,
        target_id: UserId,
        nickname: Option<String>,
    },
    Typing {
        channel_id: ChannelId,
        user_id: UserId,
    },
    VoiceJoined {
        channel_id: ChannelId,
        user_id: UserId,
        /// The joiner's current mute/deafen (they may have declared it before the join landed).
        flags: VoiceFlags,
        /// Their join sound (#121), to play instead of the join cue. Only on a server voice channel's join, at most
        /// once per 30 s per person; absent otherwise (and from older servers).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        join_sound: Option<JoinSoundPlay>,
    },
    VoiceLeft {
        channel_id: ChannelId,
        user_id: UserId,
    },
    VoiceStateChanged {
        channel_id: ChannelId,
        user_id: UserId,
        flags: VoiceFlags,
    },
    /// A person's profile for someone who has no copy (#486): a new account, to the people it shares something with, or
    /// someone you just came to share a server, a DM or a group with (sent before their presence). A copy you have is
    /// replaced.
    UserCreated {
        user: User,
    },
    /// `user_id`'s presence as this receiver may see it (#45): each viewer gets their own.
    PresenceChanged {
        user_id: UserId,
        online: bool,
        last_seen_at: Option<String>,
        /// Absent from older servers: go by `online` then.
        #[serde(default)]
        status: PresenceStatus,
        /// Online with every device idle (#53); only ever with `status: Online`. Omitted when false, so older
        /// clients see plain Online.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(as = "Option<bool>", optional)]
        idle: bool,
        /// Their custom status (#152) as this receiver may see it: only while they look online to them. Omitted when
        /// there's none (and by older servers).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        custom_status: Option<CustomStatus>,
        /// How they look inside servers you share where they've set a status of their own (#154), the whole list.
        /// Omitted when none (and by older servers).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(as = "Option<Vec<ServerPresence>>", optional)]
        in_servers: Vec<ServerPresence>,
    },
    /// Only to its person's own sessions: their status in each server where it differs changed (#154), the whole new
    /// [`Ready::server_statuses`]. Clients from before it skip it.
    MyServerStatusesChanged {
        user_id: UserId,
        list: Vec<ServerStatus>,
    },
    /// Only to your own sessions: your custom status, its end or your recent ones changed (#152): you set or cleared
    /// it, or its timer ran out. Clients from before it skip it.
    MyCustomStatusChanged {
        user_id: UserId,
        status: MyCustomStatus,
    },
    /// Only to your own sessions: your status or DND end changed (you set it, or a DND timer ran out).
    StatusChanged {
        user_id: UserId,
        status: OwnStatus,
    },
    /// Only to the owner's own sessions: they started (`hidden`) or stopped appearing offline to
    /// `target_id`. The target is never told.
    AppearOfflineChanged {
        user_id: UserId,
        target_id: UserId,
        hidden: bool,
    },
    /// Only to the owner's own sessions: they started (`on`) or stopped getting a notification when
    /// `target_id` goes live (#60). The target is never told.
    LiveNotifyChanged {
        user_id: UserId,
        target_id: UserId,
        on: bool,
    },
    /// Only to the owner's own sessions: their Steam link changed (#379): linked from the browser, unlinked, a
    /// setting saved, or Steam's answers changed what Settings shows. Clients from before it skip it.
    SteamLinkChanged {
        user_id: UserId,
        status: SteamStatus,
    },
    /// Only to the owner's own sessions: their new server rail order (#185), the new [`Ready::server_order`].
    ServerOrderChanged {
        user_id: UserId,
        server_ids: Vec<ServerId>,
    },
    /// Only to the owner's own sessions: they turned plan reminders on or off (#399), the new
    /// [`Ready::plan_reminders`].
    PlanRemindersChanged {
        user_id: UserId,
        on: bool,
    },
    /// Only to the author's own sessions: a scheduled message was made, edited, or couldn't be posted when its time
    /// came (`failed` set: it stays in their list until they delete it) (#299).
    ScheduledSaved {
        user_id: UserId,
        scheduled: ScheduledMessage,
    },
    /// Only to the author's own sessions: a scheduled message is gone: deleted, or posted (`sent`: the message it
    /// became, whose own `MessageCreated` comes first) (#299).
    ScheduledRemoved {
        user_id: UserId,
        id: ScheduledId,
        #[serde(default)]
        sent: Option<MessageId>,
    },
    /// Only to its person's own sessions: a reminder was set, came due (`due`: it's in their inbox, and this is the
    /// moment to notify them; their inbox count follows as `InboxUpdated`), or was seen (#300).
    ReminderSaved {
        user_id: UserId,
        reminder: MessageReminder,
    },
    /// Only to its person's own sessions: a reminder was cancelled or marked done (#300).
    ReminderRemoved {
        user_id: UserId,
        id: ReminderId,
    },
    /// Only to its person's own sessions: a message was saved, or its note changed (#315).
    BookmarkSaved {
        user_id: UserId,
        bookmark: MessageBookmark,
    },
    /// Only to its person's own sessions: their conversation list's pins and categories changed (#305), the new
    /// [`Ready::dm_layout`]. Clients from before it skip it.
    DmLayoutChanged {
        user_id: UserId,
        layout: DmLayout,
    },
    /// Only to its person's own sessions: their per-person Do Not Disturb list changed (#310), the whole new
    /// [`Ready::person_dnd`]. Clients from before it skip it.
    PersonDndChanged {
        user_id: UserId,
        list: Vec<PersonDnd>,
    },
    /// Only to its person's own sessions: the people they hide what they're playing from changed (#436), the whole new
    /// [`Ready::activity_hidden`]. Clients from before it skip it.
    ActivityHiddenChanged {
        user_id: UserId,
        list: Vec<UserId>,
    },
    /// Only to its person's own sessions: the people they've blocked changed (#474), the whole new [`Ready::blocks`].
    /// Clients from before it skip it.
    BlocksChanged {
        user_id: UserId,
        list: Vec<Block>,
    },
    /// Only to its person's own sessions: their saved inbox filters changed (#307), the whole new
    /// [`Ready::inbox_filters`]. Clients from before it skip it.
    InboxFiltersChanged {
        user_id: UserId,
        filters: Vec<InboxFilter>,
    },
    /// Only to its person's own sessions: their own order of a server's channel list changed (#304); `None`: reset to
    /// the server's order. Clients from before it skip it.
    ChannelOrderChanged {
        user_id: UserId,
        server_id: ServerId,
        order: Option<ChannelOrder>,
    },
    /// Only to `user_id`'s own sessions, sent to the viewer and to the message's sender: `viewer_id` opened the
    /// view-once files of `message_id` (#311). Clients from before it skip it.
    ViewOnceOpened {
        user_id: UserId,
        channel_id: ChannelId,
        message_id: MessageId,
        viewer_id: UserId,
        viewed_at: String,
    },
    /// Only to its person's own sessions: a saved message was removed (#315).
    BookmarkRemoved {
        user_id: UserId,
        id: BookmarkId,
    },
    /// Someone saved their profile; to the people who share a server, a DM or a group with them (#486), like presence.
    ProfileUpdated {
        user: User,
        card: CardProfile,
    },
    GroupMembersChanged {
        channel_id: ChannelId,
        user_ids: Vec<UserId>,
    },
    ChannelUpdated {
        channel: Channel,
    },
    /// A server channel was deleted: moved to its server's Recently deleted, where nobody sees it
    /// (its server's members, #80: the channel can't be looked up by the time this is published, so
    /// it's scoped to the server, not the channel).
    ChannelDeleted {
        channel_id: ChannelId,
        server_id: ServerId,
    },
    /// A deleted server channel was restored, with all its history. Each member's counts in it
    /// follow as `ReadStateUpdated`. A client without this event sees it on its next Ready.
    ChannelRestored {
        channel: Channel,
    },
    /// A server's channel list layout changed (#54): a category made, renamed or deleted, a
    /// channel made, moved, deleted or restored. Carries the whole layout. Only to the server's
    /// members (#80), like `ChannelDeleted`.
    LayoutChanged {
        layout: ServerLayout,
    },
    /// Only to the removed/leaving user.
    ChannelRemoved {
        channel_id: ChannelId,
        user_id: UserId,
    },
    /// Only to the owner's own sessions (multi-device sync; no read receipts).
    ReadStateUpdated {
        user_id: UserId,
        channel_id: ChannelId,
        last_read_message_id: Option<MessageId>,
        /// The user's absolute mention count in the channel after this change (main list and
        /// quote replies, as the ready snapshot counts it). Absent from older servers.
        #[serde(default)]
        mentions: Option<u32>,
        /// The user's absolute unread count in the channel after this change, counted as the ready
        /// snapshot counts it (a client can't count it from a list that doesn't reach the latest).
        /// Absent from older servers.
        #[serde(default)]
        unread: Option<u32>,
    },
    MutesChanged {
        user_id: UserId,
        mutes: Vec<Mute>,
    },
    /// Your notification levels changed (#195): all of them, as `Ready.notify_levels`.
    NotifyLevelsChanged {
        user_id: UserId,
        levels: Vec<NotifyLevelPref>,
    },
    ConversationVisibility {
        user_id: UserId,
        channel_id: ChannelId,
        hidden: bool,
    },
    StreamStarted {
        stream: StreamInfo,
    },
    StreamUpdated {
        stream: StreamInfo,
    },
    StreamEnded {
        channel_id: ChannelId,
        user_id: UserId,
        reason: StreamEndReason,
    },
    ViewersChanged {
        channel_id: ChannelId,
        user_id: UserId,
        viewers: Vec<UserId>,
        /// The ghost count; who they are never leaves the server.
        #[serde(default)]
        ghosts: u32,
    },
    EmojiCreated {
        emoji: CustomEmoji,
    },
    EmojiUpdated {
        emoji: CustomEmoji,
    },
    /// Carries `hash: None`.
    EmojiDeleted {
        emoji: CustomEmoji,
    },
    /// `count` is the new absolute count, so repeated or crossed events can't drift.
    ReactionAdded {
        channel_id: ChannelId,
        message_id: MessageId,
        emoji: String,
        user_id: UserId,
        count: u32,
    },
    ReactionRemoved {
        channel_id: ChannelId,
        message_id: MessageId,
        emoji: String,
        user_id: UserId,
        count: u32,
    },
    /// Only to the user's own sessions, after a write that counted their emoji use: the new
    /// [`Ready::frequent_emoji`].
    FrequentEmoji {
        user_id: UserId,
        frequent_emoji: Vec<String>,
    },
    /// A quote line's awards changed. `count` and `awarders` are the new absolute state.
    QuoteAwardChanged {
        channel_id: ChannelId,
        message_id: MessageId,
        line_id: LineId,
        user_id: UserId,
        given: bool,
        count: u32,
        /// The counted awarders, oldest first.
        awarders: Vec<UserId>,
    },
    /// Only to the user's own sessions: something new in their inbox (#306), and their unread count after it.
    /// Sent after the events that caused it (the message's own event comes first), read from the server's state
    /// when sent: a read point, thread seen point or delete that came meanwhile may already have reached the
    /// client, which should check the item against them (and drop it if its chat is gone).
    InboxItemAdded {
        user_id: UserId,
        item: Box<InboxItem>,
        unread: u32,
    },
    /// Only to the user's own sessions: their inbox changed (#306). `unread` is the absolute unread count after
    /// it; `read` are items now read (opened on some device), `read_upto` marks every item up to it read (Mark all
    /// read), `removed` are items that are gone (their message was deleted). A read point or thread seen point
    /// that moved reads items too: clients mark those from that event itself.
    InboxUpdated {
        user_id: UserId,
        unread: u32,
        #[serde(default)]
        read: Vec<MessageId>,
        #[serde(default)]
        read_upto: Option<MessageId>,
        #[serde(default)]
        removed: Vec<MessageId>,
    },
    /// Only to the user's own sessions: they have read a quote's thread up to `last_seen_id`.
    ThreadSeen {
        user_id: UserId,
        channel_id: ChannelId,
        root_id: MessageId,
        last_seen_id: MessageId,
        /// How many of their unread mentions in that thread this cleared.
        mentions_cleared: u32,
        /// The user's absolute mention count in the channel after this change. Absent from older servers.
        #[serde(default)]
        mentions: Option<u32>,
    },
    SpeakerLinksChanged {
        server_id: ServerId,
        links: Vec<SpeakerLink>,
    },
    QotyStarted {
        event: QotyEvent,
    },
    QotyUpdated {
        event: QotyEvent,
    },
    QotyEnded {
        event: QotyEvent,
    },
    /// A game was added to a server's registry (its members).
    GameAdded {
        game: Game,
    },
    /// A game of a server's registry changed: its build notes template (#626) (its members).
    GameUpdated {
        game: Game,
    },
    /// A bulk archive in a builds channel (#616): these builds were archived, at once, by one person (the channel's
    /// audience).
    BuildsArchived {
        channel_id: ChannelId,
        message_ids: Vec<MessageId>,
        archived_at: String,
        archived_by: UserId,
    },
    /// Only to the user's own sessions (#617): they starred or unstarred these builds of a builds channel.
    BuildFavouriteChanged {
        user_id: UserId,
        channel_id: ChannelId,
        message_ids: Vec<MessageId>,
        favourite: bool,
    },
    /// Only to the user's own sessions: they chose a view of a clips channel.
    ClipViewChanged {
        user_id: UserId,
        channel_id: ChannelId,
        view: ClipView,
    },
    /// Only to the earner's own sessions: they reached a badge, or a new tier of one. `name` and
    /// `icon` are for the unlock toast.
    BadgeEarned {
        user_id: UserId,
        badge: Badge,
        name: String,
        icon: String,
    },
    SoundCreated {
        sound: Sound,
    },
    SoundUpdated {
        sound: Sound,
    },
    /// A saved picker wheel was made or changed (#158): a server wheel reaches its server's members (#80), a
    /// Just me wheel only its owner.
    WheelSaved {
        wheel: Wheel,
    },
    /// A saved picker wheel was deleted (#158); reaches whoever its [`Event::WheelSaved`] reached.
    WheelDeleted {
        wheel_id: String,
        #[serde(default)]
        server_id: Option<ServerId>,
        #[serde(default)]
        owner_id: Option<UserId>,
    },
    /// A sound was removed from a server's soundboard (its members).
    SoundDeleted {
        server_id: ServerId,
        sound_id: String,
    },
    /// Someone played a sound in a voice channel; sent to people who can see that channel. The
    /// hash and volume ride along so a listener can play it even if it was just deleted.
    SoundPlayed {
        channel_id: ChannelId,
        user_id: UserId,
        sound_id: String,
        media_hash: String,
        volume: u16,
        /// The sound's length, so listeners can show who is playing for as long as it plays
        /// (0 from an older server).
        #[serde(default)]
        duration_ms: u32,
    },
    /// Only to the user's own sessions: the new [`Ready::sound_favourites`].
    SoundFavourites {
        user_id: UserId,
        favourites: Vec<String>,
    },
    /// Only to the user's own sessions: the new [`Ready::frequent_sounds`].
    FrequentSounds {
        user_id: UserId,
        frequent: Vec<String>,
    },
    /// Someone server muted / deafened a member, or undid it (its server's members, like other
    /// server-level state). Both `None` means it is gone.
    ServerVoiceChanged {
        state: ServerVoiceMod,
    },
    /// Only to the disconnected user's own sessions: `by` disconnected them from `channel_id`'s
    /// call (the usual `VoiceLeft` follows for the channel's audience).
    VoiceDisconnected {
        channel_id: ChannelId,
        user_id: UserId,
        by: UserId,
    },
    /// A call began in a DM or group (#50): to its members.
    CallStarted {
        call: CallInfo,
    },
    /// The call ended (its room was empty for 30 s): to its members. Its line's update follows.
    CallEnded {
        channel_id: ChannelId,
        call_id: CallId,
    },
    /// You are being rung (#50). Sent only to the members being rung, never the caller.
    CallRinging {
        ring: CallRing,
    },
    /// Only to the rung user's own sessions: their ring stopped, so every device of theirs stops.
    CallRingEnded {
        channel_id: ChannelId,
        call_id: CallId,
        user_id: UserId,
        reason: RingEndReason,
    },
    /// A message was pinned (#178), with the message as it is now.
    MessagePinned {
        channel_id: ChannelId,
        pinned: PinnedMessage,
    },
    /// A pin was taken off, ran out, or went with its deleted message (#178).
    MessageUnpinned {
        channel_id: ChannelId,
        message_id: MessageId,
    },
    /// A poll's votes changed or it closed (#157). It carries nothing anyone may not see: each client that holds
    /// the poll fetches its own view (`GET /messages/{id}/poll`).
    PollChanged {
        channel_id: ChannelId,
        message_id: MessageId,
    },
    /// A plan was answered, changed or cancelled (#387), with the plan as it is now (everyone sees the same card).
    /// Clients from before it skip the frame.
    PlanChanged {
        channel_id: ChannelId,
        message_id: MessageId,
        plan: Box<Plan>,
    },
    /// An invite to play (#436) changed: it became joinable, or stopped being, or ended (its author left the game or
    /// lobby). Clients from before it skip the frame.
    GameInviteChanged {
        channel_id: ChannelId,
        message_id: MessageId,
        invite: Box<GameInvite>,
    },
    /// A quiet picker wheel spin (#270): the chat watches it land as with any spin, but nothing is saved (no line,
    /// no history), so it reaches only whoever is connected now. Clients from before it skip the frame.
    WheelSpunQuietly {
        spin: QuietSpin,
    },
    /// A Spotify link went up on a voice channel's stage (#234), replacing any share there (whose
    /// `StageShareCleared` comes first). Clients from before it skip the frame.
    StageShared {
        share: StageShare,
    },
    /// A stage share was stopped, its sharer left the call, or it ran out (#234).
    StageShareCleared {
        channel_id: ChannelId,
        share_id: String,
    },
    /// What `user_id` is listening to as this receiver may see it (#275): each viewer gets their own, from the same
    /// pass as `PresenceChanged`, so someone who looks offline to you has `None`. Never published to an audience.
    ListeningChanged {
        user_id: UserId,
        listening: Option<Listening>,
    },
    /// The game `user_id` is playing as this receiver may see it (#380): per viewer, from the same pass as
    /// `PresenceChanged`, like `ListeningChanged`. Never published to an audience. Clients from before it skip it.
    PlayingChanged {
        user_id: UserId,
        playing: Option<Playing>,
    },
    /// A Jam on the stage has a new "Now playing" (#275): its sharer's Spotify changed song. Clients from before it
    /// skip the frame.
    StageNowPlaying {
        channel_id: ChannelId,
        share_id: String,
        now_playing: Option<Listening>,
    },
    /// A voice channel's watch party started or changed (#384), whole. `server_now_ms` is the server's clock as it
    /// went out, for the receivers' clock offset. Clients from before it skip the frame.
    WatchPartyChanged {
        party: WatchParty,
        server_now_ms: i64,
    },
    /// A voice channel's watch party ended (#384): its last viewer left it or the call.
    WatchPartyEnded {
        channel_id: ChannelId,
    },
}

impl Event {
    /// The channel this event is scoped to, if any. Drives privacy fan-out.
    pub fn channel_id(&self) -> Option<ChannelId> {
        match self {
            Self::MessageCreated { message, .. } | Self::MessageUpdated { message } => {
                Some(message.channel_id)
            }
            Self::MessageDeleted { channel_id, .. }
            | Self::Typing { channel_id, .. }
            | Self::VoiceJoined { channel_id, .. }
            | Self::VoiceLeft { channel_id, .. }
            | Self::VoiceStateChanged { channel_id, .. }
            | Self::ReactionAdded { channel_id, .. }
            | Self::ReactionRemoved { channel_id, .. }
            | Self::QuoteAwardChanged { channel_id, .. }
            | Self::ThreadSeen { channel_id, .. }
            | Self::ClipViewChanged { channel_id, .. }
            | Self::BuildsArchived { channel_id, .. }
            | Self::BuildFavouriteChanged { channel_id, .. }
            | Self::SoundPlayed { channel_id, .. }
            | Self::VoiceDisconnected { channel_id, .. }
            | Self::CallEnded { channel_id, .. }
            | Self::CallRingEnded { channel_id, .. }
            | Self::MessagePinned { channel_id, .. }
            | Self::MessageUnpinned { channel_id, .. }
            | Self::PollChanged { channel_id, .. }
            | Self::PlanChanged { channel_id, .. }
            | Self::GameInviteChanged { channel_id, .. }
            | Self::StageShareCleared { channel_id, .. }
            | Self::StageNowPlaying { channel_id, .. }
            | Self::WatchPartyEnded { channel_id } => Some(*channel_id),
            Self::StageShared { share } => Some(share.channel_id),
            Self::WatchPartyChanged { party, .. } => Some(party.channel_id),
            Self::WheelSpunQuietly { spin } => Some(spin.channel_id),
            Self::CallStarted { call } => Some(call.channel_id),
            Self::CallRinging { ring } => Some(ring.channel_id),
            Self::ChannelCreated { channel } => Some(channel.id),
            Self::GroupMembersChanged { channel_id, .. }
            | Self::ChannelRemoved { channel_id, .. }
            | Self::ReadStateUpdated { channel_id, .. }
            | Self::ConversationVisibility { channel_id, .. } => Some(*channel_id),
            Self::ChannelUpdated { channel } | Self::ChannelRestored { channel } => {
                Some(channel.id)
            }
            Self::StreamStarted { stream } | Self::StreamUpdated { stream } => {
                Some(stream.channel_id)
            }
            Self::StreamEnded { channel_id, .. } | Self::ViewersChanged { channel_id, .. } => {
                Some(*channel_id)
            }
            Self::ServerCreated { .. }
            | Self::ServerDeleted { .. }
            | Self::ServerRestored { .. }
            | Self::ServerJoined { .. }
            | Self::ChannelDeleted { .. }
            | Self::LayoutChanged { .. }
            | Self::MemberJoined { .. }
            | Self::ServerOwnerChanged { .. }
            | Self::ServerUpdated { .. }
            | Self::MemberLeft { .. }
            | Self::MemberUpdated { .. }
            | Self::UserCreated { .. }
            | Self::PresenceChanged { .. }
            | Self::ListeningChanged { .. }
            | Self::PlayingChanged { .. }
            | Self::ProfileUpdated { .. }
            | Self::MutesChanged { .. }
            | Self::NotifyLevelsChanged { .. }
            // one user's own, across chats (#306)
            | Self::InboxItemAdded { .. }
            | Self::InboxUpdated { .. }
            | Self::EmojiCreated { .. }
            | Self::EmojiUpdated { .. }
            | Self::EmojiDeleted { .. }
            | Self::FrequentEmoji { .. }
            | Self::SpeakerLinksChanged { .. }
            | Self::QotyStarted { .. }
            | Self::QotyUpdated { .. }
            | Self::QotyEnded { .. }
            | Self::GameAdded { .. }
            | Self::GameUpdated { .. }
            | Self::SoundCreated { .. }
            | Self::SoundUpdated { .. }
            | Self::SoundDeleted { .. }
            | Self::WheelSaved { .. }
            | Self::WheelDeleted { .. }
            | Self::SoundFavourites { .. }
            | Self::FrequentSounds { .. }
            | Self::PrivateNicknameChanged { .. }
            | Self::ServerVoiceChanged { .. }
            | Self::StatusChanged { .. }
            | Self::MyCustomStatusChanged { .. }
            | Self::AppearOfflineChanged { .. }
            | Self::LiveNotifyChanged { .. }
            | Self::SteamLinkChanged { .. }
            | Self::ServerOrderChanged { .. }
            | Self::PlanRemindersChanged { .. }
            | Self::ScheduledSaved { .. }
            | Self::ScheduledRemoved { .. }
            | Self::ReminderSaved { .. }
            | Self::ReminderRemoved { .. }
            | Self::BookmarkSaved { .. }
            | Self::BookmarkRemoved { .. }
            | Self::DmLayoutChanged { .. }
            | Self::PersonDndChanged { .. }
            | Self::ActivityHiddenChanged { .. }
            | Self::MyServerStatusesChanged { .. }
            | Self::BlocksChanged { .. }
            | Self::InvitesChanged { .. }
            | Self::BansChanged { .. }
            | Self::InboxFiltersChanged { .. }
            | Self::ChannelOrderChanged { .. }
            | Self::ViewOnceOpened { .. }
            | Self::BadgeEarned { .. } => None,
        }
    }

    /// The server a server-level event (one without a channel) is about, whose members alone receive it (#80): servers
    /// are private, so nothing about one reaches anyone outside it. `None` for an event about no server (or one per
    /// person, or carried by a channel: see [`Self::channel_id`]). `ServerCreated` is here too, though only its creator
    /// is in it then.
    pub fn server_scope(&self) -> Option<ServerId> {
        match self {
            Self::ServerCreated { server } | Self::ServerUpdated { server } => Some(server.id),
            Self::ServerRestored { snapshot } | Self::ServerJoined { snapshot, .. } => {
                Some(snapshot.server.id)
            }
            Self::ServerDeleted { server_id }
            | Self::ChannelDeleted { server_id, .. }
            | Self::MemberJoined { server_id, .. }
            | Self::ServerOwnerChanged { server_id, .. }
            | Self::MemberLeft { server_id, .. }
            | Self::MemberUpdated { server_id, .. }
            | Self::SpeakerLinksChanged { server_id, .. }
            | Self::SoundDeleted { server_id, .. }
            | Self::InvitesChanged { server_id, .. }
            | Self::BansChanged { server_id, .. } => Some(*server_id),
            Self::LayoutChanged { layout } => Some(layout.server_id),
            Self::EmojiCreated { emoji }
            | Self::EmojiUpdated { emoji }
            | Self::EmojiDeleted { emoji } => Some(emoji.server_id),
            Self::QotyStarted { event }
            | Self::QotyUpdated { event }
            | Self::QotyEnded { event } => Some(event.server_id),
            Self::GameAdded { game } | Self::GameUpdated { game } => Some(game.server_id),
            Self::SoundCreated { sound } | Self::SoundUpdated { sound } => Some(sound.server_id),
            Self::WheelSaved { wheel } => wheel.server_id,
            Self::WheelDeleted { server_id, .. } => *server_id,
            Self::ServerVoiceChanged { state } => Some(state.server_id),
            _ => None,
        }
    }

    /// Per-user events go to that user's own sessions only (checked before channel audience).
    pub fn only_for(&self) -> Option<UserId> {
        match self {
            Self::ChannelRemoved { user_id, .. }
            | Self::ReadStateUpdated { user_id, .. }
            | Self::MutesChanged { user_id, .. }
            | Self::NotifyLevelsChanged { user_id, .. }
            | Self::FrequentEmoji { user_id, .. }
            | Self::ThreadSeen { user_id, .. }
            | Self::ClipViewChanged { user_id, .. }
            | Self::BuildFavouriteChanged { user_id, .. }
            | Self::SoundFavourites { user_id, .. }
            | Self::FrequentSounds { user_id, .. }
            | Self::PrivateNicknameChanged { user_id, .. }
            | Self::StatusChanged { user_id, .. }
            | Self::MyCustomStatusChanged { user_id, .. }
            | Self::AppearOfflineChanged { user_id, .. }
            | Self::LiveNotifyChanged { user_id, .. }
            | Self::SteamLinkChanged { user_id, .. }
            | Self::ServerOrderChanged { user_id, .. }
            | Self::PlanRemindersChanged { user_id, .. }
            | Self::ScheduledSaved { user_id, .. }
            | Self::ScheduledRemoved { user_id, .. }
            | Self::ReminderSaved { user_id, .. }
            | Self::ReminderRemoved { user_id, .. }
            | Self::BookmarkSaved { user_id, .. }
            | Self::BookmarkRemoved { user_id, .. }
            | Self::DmLayoutChanged { user_id, .. }
            | Self::PersonDndChanged { user_id, .. }
            | Self::ActivityHiddenChanged { user_id, .. }
            | Self::MyServerStatusesChanged { user_id, .. }
            | Self::BlocksChanged { user_id, .. }
            | Self::InvitesChanged { user_id, .. }
            | Self::BansChanged { user_id, .. }
            | Self::ServerJoined { user_id, .. }
            | Self::InboxFiltersChanged { user_id, .. }
            | Self::ChannelOrderChanged { user_id, .. }
            | Self::ViewOnceOpened { user_id, .. }
            | Self::ConversationVisibility { user_id, .. }
            | Self::VoiceDisconnected { user_id, .. }
            | Self::CallRingEnded { user_id, .. }
            | Self::BadgeEarned { user_id, .. }
            | Self::InboxItemAdded { user_id, .. }
            | Self::InboxUpdated { user_id, .. } => Some(*user_id),
            Self::WheelSaved { wheel } => wheel.owner_id,
            Self::WheelDeleted { owner_id, .. } => *owner_id,
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::CategoryId;
    use crate::rest::{
        Category, ChannelKind, ChannelPlacement, StreamRole, StreamSettings, StreamStatus,
    };

    /// Debug output can end up in logs: `Hello` never shows the session token.
    #[test]
    fn hello_debug_never_shows_the_token() {
        let hello = format!(
            "{:?}",
            ClientFrame::Hello {
                token: "SECRET-TOKEN".into(),
                client_version: 7,
                compress: vec![],
            }
        );
        assert!(!hello.contains("SECRET"), "{hello}");
        assert!(hello.contains("Hello") && hello.contains("7"), "{hello}");
        let typing = format!(
            "{:?}",
            ClientFrame::Typing {
                channel_id: ChannelId::new()
            }
        );
        assert!(typing.contains("Typing"), "{typing}");
    }

    #[test]
    fn hello_without_a_version_is_version_zero() {
        let f: ClientFrame = serde_json::from_str(r#"{"op":"Hello","d":{"token":"t"}}"#).unwrap();
        assert!(matches!(
            f,
            ClientFrame::Hello {
                client_version: 0,
                ..
            }
        ));
    }

    #[test]
    fn hello_ignores_unknown_fields() {
        // a newer client talking to this server still gets in
        let f: ClientFrame = serde_json::from_str(
            r#"{"op":"Hello","d":{"token":"t","client_version":9,"shiny":true}}"#,
        )
        .unwrap();
        assert!(matches!(
            f,
            ClientFrame::Hello {
                client_version: 9,
                ..
            }
        ));
    }

    /// An old client's Hello (no `compress`) still parses, asking for nothing; a new client's Hello carries it and
    /// an empty list stays off the wire, so a client that asks for nothing sends exactly what it sent before.
    #[test]
    fn hello_compress_is_optional_both_ways() {
        let old: ClientFrame =
            serde_json::from_str(r#"{"op":"Hello","d":{"token":"t","client_version":5}}"#).unwrap();
        assert!(matches!(old, ClientFrame::Hello { ref compress, .. } if compress.is_empty()));
        let none = ClientFrame::Hello {
            token: "t".into(),
            client_version: 5,
            compress: vec![],
        };
        assert_eq!(
            serde_json::to_string(&none).unwrap(),
            r#"{"op":"Hello","d":{"token":"t","client_version":5}}"#
        );
        let new = ClientFrame::Hello {
            token: "t".into(),
            client_version: 5,
            compress: vec![COMPRESS_ZSTD.into()],
        };
        let text = serde_json::to_string(&new).unwrap();
        assert!(text.contains(r#""compress":["zstd"]"#), "{text}");
        let back: ClientFrame = serde_json::from_str(&text).unwrap();
        assert!(matches!(back, ClientFrame::Hello { ref compress, .. } if compress == &["zstd"]));
    }

    fn stream_info(channel: ChannelId, user: UserId) -> StreamInfo {
        StreamInfo {
            channel_id: channel,
            user_id: user,
            settings: StreamSettings {
                height: 720,
                fps: 60,
                audio: true,
                allow_ghosts: true,
            },
            status: StreamStatus::Live,
            viewers: vec![],
            ghosts: 0,
            started_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    #[test]
    fn ready_without_streams_parses() {
        let mut v = serde_json::to_value(Ready {
            me: User {
                id: UserId::new(),
                username: "a".into(),
                display_name: "a".into(),
                avatar_hash: None,
                avatar_still: None,
                style: Default::default(),
                typing_text: None,
                ring_style: None,
                ring_color: None,
            },
            servers: vec![],
            channels: vec![],
            members: vec![],
            dm_members: vec![],
            voice: vec![],
            people: vec![],
            read_states: vec![],
            mutes: vec![],
            notify_levels: vec![],
            hidden: vec![],
            latest: vec![],
            streams: vec![],
            custom_emoji: vec![],
            frequent_emoji: vec![],
            qoty: vec![],
            speaker_links: vec![],
            thread_seen: vec![],
            games: vec![],
            clip_views: vec![],
            private_nicknames: vec![],
            sounds: vec![],
            sound_favourites: vec![],
            frequent_sounds: vec![],
            server_voice: vec![],
            status: Default::default(),
            my_custom_status: Default::default(),
            appear_offline_to: vec![],
            live_notify: vec![],
            server_order: vec![],
            plan_reminders: None,
            scheduled: vec![],
            reminders: vec![],
            bookmarks: vec![],
            dm_layout: Default::default(),
            person_dnd: vec![],
            activity_hidden: vec![],
            server_statuses: vec![],
            blocks: vec![],
            inbox_filters: vec![],
            channel_orders: vec![],
            calls: vec![],
            ringing: vec![],
            layouts: vec![],
            server_now: None,
            stage_shares: vec![],
            watch_parties: vec![],
            inbox_unread: None,
        })
        .unwrap();
        v.as_object_mut().unwrap().remove("streams");
        let ready: Ready = serde_json::from_value(v).unwrap();
        assert!(ready.streams.is_empty());
    }

    #[test]
    fn stream_events_are_channel_scoped() {
        let (c, u) = (ChannelId::new(), UserId::new());
        let events = [
            Event::StreamStarted {
                stream: stream_info(c, u),
            },
            Event::StreamUpdated {
                stream: stream_info(c, u),
            },
            Event::StreamEnded {
                channel_id: c,
                user_id: u,
                reason: StreamEndReason::Stopped,
            },
            Event::ViewersChanged {
                channel_id: c,
                user_id: u,
                viewers: vec![u],
                ghosts: 0,
            },
        ];
        for e in events {
            assert_eq!(e.channel_id(), Some(c), "{e:?}");
            assert_eq!(e.only_for(), None, "{e:?}");
        }
    }

    #[test]
    fn stream_role_is_a_letter() {
        assert_eq!(serde_json::to_string(&StreamRole::V).unwrap(), "\"v\"");
        assert_eq!(serde_json::to_string(&StreamRole::A).unwrap(), "\"a\"");
    }

    /// A pre-quotes server's `Ready` and `Message` (and a delete event) still parse.
    #[test]
    fn frames_without_the_quotes_fields_parse() {
        let mut v = serde_json::to_value(Ready {
            me: User {
                id: UserId::new(),
                username: "a".into(),
                display_name: "a".into(),
                avatar_hash: None,
                avatar_still: None,
                style: Default::default(),
                typing_text: None,
                ring_style: None,
                ring_color: None,
            },
            servers: vec![],
            channels: vec![],
            members: vec![],
            dm_members: vec![],
            voice: vec![],
            people: vec![],
            read_states: vec![],
            mutes: vec![],
            notify_levels: vec![],
            hidden: vec![],
            latest: vec![],
            streams: vec![],
            custom_emoji: vec![],
            frequent_emoji: vec![],
            qoty: vec![],
            speaker_links: vec![],
            thread_seen: vec![],
            games: vec![],
            clip_views: vec![],
            private_nicknames: vec![],
            sounds: vec![],
            sound_favourites: vec![],
            frequent_sounds: vec![],
            server_voice: vec![],
            status: Default::default(),
            my_custom_status: Default::default(),
            appear_offline_to: vec![],
            live_notify: vec![],
            server_order: vec![],
            plan_reminders: None,
            scheduled: vec![],
            reminders: vec![],
            bookmarks: vec![],
            dm_layout: Default::default(),
            person_dnd: vec![],
            activity_hidden: vec![],
            server_statuses: vec![],
            blocks: vec![],
            inbox_filters: vec![],
            channel_orders: vec![],
            calls: vec![],
            ringing: vec![],
            layouts: vec![],
            server_now: None,
            stage_shares: vec![],
            watch_parties: vec![],
            inbox_unread: None,
        })
        .unwrap();
        let o = v.as_object_mut().unwrap();
        o.remove("qoty");
        o.remove("speaker_links");
        o.remove("thread_seen");
        let ready: Ready = serde_json::from_value(v).unwrap();
        assert!(
            ready.qoty.is_empty() && ready.speaker_links.is_empty() && ready.thread_seen.is_empty()
        );

        let (c, m_id) = (ChannelId::new(), MessageId::new());
        let m: Message = serde_json::from_str(&format!(
            r#"{{"id":"{m_id}","channel_id":"{c}","author_id":null,"kind":"normal",
            "content":"hi","reply_to_id":null,"created_at":"2026-10-01T00:00:00.000Z",
            "edited_at":null,"deleted":false}}"#
        ))
        .unwrap();
        assert!(m.thread_root_id.is_none() && m.quote.is_none() && m.qoty_card.is_none());

        let e: Event = serde_json::from_str(&format!(
            r#"{{"t":"MessageDeleted","d":{{"channel_id":"{c}","message_id":"{m_id}",
            "author_id":null,"mentions":[]}}}}"#
        ))
        .unwrap();
        assert!(matches!(
            e,
            Event::MessageDeleted {
                thread_root_id: None,
                ..
            }
        ));
    }

    #[test]
    fn quote_events_are_scoped_like_reactions() {
        let (c, u) = (ChannelId::new(), UserId::new());
        let award = Event::QuoteAwardChanged {
            channel_id: c,
            message_id: MessageId::new(),
            line_id: LineId::new(),
            user_id: u,
            given: true,
            count: 1,
            awarders: vec![u],
        };
        assert_eq!((award.channel_id(), award.only_for()), (Some(c), None));
        let seen = Event::ThreadSeen {
            user_id: u,
            channel_id: c,
            root_id: MessageId::new(),
            last_seen_id: MessageId::new(),
            mentions_cleared: 2,
            mentions: Some(1),
        };
        assert_eq!((seen.channel_id(), seen.only_for()), (Some(c), Some(u)));
        let links = Event::SpeakerLinksChanged {
            server_id: ServerId::new(),
            links: vec![],
        };
        assert_eq!((links.channel_id(), links.only_for()), (None, None));
    }

    #[test]
    fn quotes_is_a_server_chat_kind() {
        use crate::rest::ChannelKind;
        assert_eq!(ChannelKind::parse("quotes"), Some(ChannelKind::Quotes));
        assert_eq!(ChannelKind::Quotes.as_str(), "quotes");
        assert!(ChannelKind::Quotes.is_server_chat() && ChannelKind::Text.is_server_chat());
        assert!(!ChannelKind::Voice.is_server_chat() && !ChannelKind::Dm.is_server_chat());
        assert!(!ChannelKind::Group.is_server_chat() && !ChannelKind::Quotes.is_private());
    }

    #[test]
    fn voice_has_a_chat_but_is_no_message_only_kind() {
        use crate::rest::ChannelKind;
        assert!(ChannelKind::Voice.has_chat() && !ChannelKind::Voice.is_server_chat());
        assert!(ChannelKind::Text.has_chat() && ChannelKind::Quotes.has_chat());
        assert!(ChannelKind::Clips.has_chat());
        assert!(!ChannelKind::Dm.has_chat() && !ChannelKind::Group.has_chat());
    }

    #[test]
    fn clips_is_a_server_chat_kind() {
        use crate::rest::ChannelKind;
        assert_eq!(ChannelKind::parse("clips"), Some(ChannelKind::Clips));
        assert_eq!(ChannelKind::Clips.as_str(), "clips");
        assert!(ChannelKind::Clips.is_server_chat() && !ChannelKind::Clips.is_private());
    }

    #[test]
    fn builds_is_a_server_chat_kind() {
        use crate::rest::ChannelKind;
        assert_eq!(ChannelKind::parse("builds"), Some(ChannelKind::Builds));
        assert_eq!(ChannelKind::Builds.as_str(), "builds");
        assert!(ChannelKind::Builds.is_server_chat() && ChannelKind::Builds.has_chat());
        assert!(!ChannelKind::Builds.is_private());
    }

    /// A kind added after this build reads as `Unknown` (#616) instead of failing the whole frame, and is never one
    /// a request may name.
    #[test]
    fn an_unknown_channel_kind_reads_as_unknown() {
        use crate::rest::ChannelKind;
        let k: ChannelKind = serde_json::from_str(r#""forum""#).unwrap();
        assert_eq!(k, ChannelKind::Unknown);
        assert_eq!(ChannelKind::parse("unknown"), None);
        assert!(!ChannelKind::Unknown.has_chat() && !ChannelKind::Unknown.is_private());
    }

    /// A pre-clips server's `Ready` and `Message` still parse.
    #[test]
    fn frames_without_the_clips_fields_parse() {
        let mut v = serde_json::to_value(Ready {
            me: User {
                id: UserId::new(),
                username: "a".into(),
                display_name: "a".into(),
                avatar_hash: None,
                avatar_still: None,
                style: Default::default(),
                typing_text: None,
                ring_style: None,
                ring_color: None,
            },
            servers: vec![],
            channels: vec![],
            members: vec![],
            dm_members: vec![],
            voice: vec![],
            people: vec![],
            read_states: vec![],
            mutes: vec![],
            notify_levels: vec![],
            hidden: vec![],
            latest: vec![],
            streams: vec![],
            custom_emoji: vec![],
            frequent_emoji: vec![],
            qoty: vec![],
            speaker_links: vec![],
            thread_seen: vec![],
            games: vec![],
            clip_views: vec![],
            private_nicknames: vec![],
            sounds: vec![],
            sound_favourites: vec![],
            frequent_sounds: vec![],
            server_voice: vec![],
            status: Default::default(),
            my_custom_status: Default::default(),
            appear_offline_to: vec![],
            live_notify: vec![],
            server_order: vec![],
            plan_reminders: None,
            scheduled: vec![],
            reminders: vec![],
            bookmarks: vec![],
            dm_layout: Default::default(),
            person_dnd: vec![],
            activity_hidden: vec![],
            server_statuses: vec![],
            blocks: vec![],
            inbox_filters: vec![],
            channel_orders: vec![],
            calls: vec![],
            ringing: vec![],
            layouts: vec![],
            server_now: None,
            stage_shares: vec![],
            watch_parties: vec![],
            inbox_unread: None,
        })
        .unwrap();
        let o = v.as_object_mut().unwrap();
        o.remove("games");
        o.remove("clip_views");
        let ready: Ready = serde_json::from_value(v).unwrap();
        assert!(ready.games.is_empty() && ready.clip_views.is_empty());

        let (c, m_id) = (ChannelId::new(), MessageId::new());
        let m: Message = serde_json::from_str(&format!(
            r#"{{"id":"{m_id}","channel_id":"{c}","author_id":null,"kind":"normal",
            "content":"hi","reply_to_id":null,"created_at":"2026-10-01T00:00:00.000Z",
            "edited_at":null,"deleted":false}}"#
        ))
        .unwrap();
        assert!(m.clip.is_none());
    }

    /// A pre-embeds server's `Message` still parses, with no previews.
    #[test]
    fn a_message_without_embeds_parses() {
        let (c, m_id) = (ChannelId::new(), MessageId::new());
        let m: Message = serde_json::from_str(&format!(
            r#"{{"id":"{m_id}","channel_id":"{c}","author_id":null,"kind":"normal",
            "content":"https://example.com","reply_to_id":null,
            "created_at":"2026-11-02T00:00:00.000Z","edited_at":null,"deleted":false}}"#
        ))
        .unwrap();
        assert!(m.embeds.is_empty());
    }

    #[test]
    fn clip_events_are_scoped() {
        use crate::rest::{ClipView, Game};
        let (c, u) = (ChannelId::new(), UserId::new());
        let view = Event::ClipViewChanged {
            user_id: u,
            channel_id: c,
            view: ClipView::Wall,
        };
        assert_eq!((view.channel_id(), view.only_for()), (Some(c), Some(u)));
        let game = Event::GameAdded {
            game: Game {
                id: crate::ids::GameId::new(),
                server_id: ServerId::new(),
                name: "Chess".into(),
                created_by: Some(u),
                created_at: "2026-10-01T00:00:00.000Z".into(),
                build_template: None,
                build_template_by: None,
                build_template_at: None,
            },
        };
        assert_eq!((game.channel_id(), game.only_for()), (None, None));
    }

    /// A pre-profiles `User` (no still, no style) still parses, with plain defaults.
    #[test]
    fn old_shapes_still_parse() {
        let id = UserId::new();
        let u: User = serde_json::from_value(
            serde_json::json!({ "id": id, "username": "a", "avatar_hash": null }),
        )
        .unwrap();
        assert_eq!(u.avatar_still, None);
        assert_eq!(u.style, crate::rest::NameStyle::default());
        assert!(u.style.font.is_none() && u.style.colors.is_empty());
        assert!(u.style.effect.is_none());
    }

    /// #468: a name effect rides in the style; none is left out of the JSON, and a style without
    /// one (an older peer's) reads as none.
    #[test]
    fn a_name_effect_round_trips_and_none_is_left_out() {
        let style = crate::rest::NameStyle {
            font: None,
            colors: vec![],
            effect: Some("ember".into()),
        };
        let v = serde_json::to_value(&style).unwrap();
        assert_eq!(v["effect"], "ember");
        assert_eq!(
            serde_json::from_value::<crate::rest::NameStyle>(v).unwrap(),
            style
        );
        let none = serde_json::to_value(crate::rest::NameStyle::default()).unwrap();
        assert!(none.get("effect").is_none());
        let old: crate::rest::NameStyle =
            serde_json::from_value(serde_json::json!({ "font": null, "colors": [] })).unwrap();
        assert_eq!(old.effect, None);
    }

    #[test]
    fn profile_updated_is_routed_by_person_not_channel() {
        let e = Event::ProfileUpdated {
            user: User {
                id: UserId::new(),
                username: "a".into(),
                display_name: "a".into(),
                avatar_hash: None,
                avatar_still: None,
                style: Default::default(),
                typing_text: None,
                ring_style: None,
                ring_color: None,
            },
            card: CardProfile {
                banner_hash: None,
                banner_still: None,
                theme_top: "#3a3d46".into(),
                theme_bottom: "#16171b".into(),
                pronouns: None,
                bio: None,
                glow: true,
            },
        };
        assert_eq!((e.channel_id(), e.only_for()), (None, None));
    }

    /// A private nickname is its owner's alone: its event never fans out to anyone else.
    #[test]
    fn private_nickname_changes_go_only_to_their_owner() {
        let owner = UserId::new();
        let e = Event::PrivateNicknameChanged {
            user_id: owner,
            target_id: UserId::new(),
            nickname: Some("Sammy".into()),
        };
        assert_eq!((e.channel_id(), e.only_for()), (None, Some(owner)));
    }

    /// #121: a join without a join sound reads and writes exactly as before, so old clients and servers agree.
    #[test]
    fn voice_joined_join_sound_is_optional_both_ways() {
        let (c, u) = (ChannelId::new(), UserId::new());
        let old = serde_json::json!({"t": "VoiceJoined", "d": {"channel_id": c, "user_id": u,
            "flags": {"muted": false, "deafened": false}}});
        let e: Event = serde_json::from_value(old).unwrap();
        assert!(matches!(
            e,
            Event::VoiceJoined {
                join_sound: None,
                ..
            }
        ));
        assert!(!serde_json::to_string(&e).unwrap().contains("join_sound"));
        let with = Event::VoiceJoined {
            channel_id: c,
            user_id: u,
            flags: VoiceFlags::default(),
            join_sound: Some(JoinSoundPlay {
                sound_id: "S1".into(),
                media_hash: "h".into(),
                volume: 120,
                duration_ms: 6000,
            }),
        };
        let back: Event = serde_json::from_str(&serde_json::to_string(&with).unwrap()).unwrap();
        assert!(
            matches!(back, Event::VoiceJoined { join_sound: Some(p), .. } if p.duration_ms == 6000)
        );
    }

    #[test]
    fn member_updates_go_to_the_server() {
        let server_id = ServerId::new();
        let e = Event::MemberUpdated {
            server_id,
            member: Member {
                user: User {
                    id: UserId::new(),
                    username: "a".into(),
                    display_name: "A".into(),
                    avatar_hash: None,
                    avatar_still: None,
                    style: Default::default(),
                    typing_text: None,
                    ring_style: None,
                    ring_color: None,
                },
                nickname: Some("n".into()),
                join_sound: None,
                joined_at: None,
            },
        };
        assert_eq!(e.server_scope(), Some(server_id));
        assert_eq!((e.channel_id(), e.only_for()), (None, None));
    }

    /// From an older server or client: no display name (the client shows the username), and a
    /// profile save without one keeps the current one.
    #[test]
    fn older_payloads_read_without_the_name_fields() {
        let u: User = serde_json::from_value(serde_json::json!({
            "id": UserId::new(), "username": "alex", "avatar_hash": null
        }))
        .unwrap();
        assert_eq!(u.display_name, "");
        let r: crate::rest::UpdateProfileRequest = serde_json::from_value(serde_json::json!({
            "avatar_hash": null, "banner_hash": null, "theme_top": "#000000",
            "theme_bottom": "#000000", "style": {"font": null, "colors": []},
            "pronouns": null, "bio": null
        }))
        .unwrap();
        assert_eq!(r.display_name, None);
    }

    #[test]
    fn call_events_are_scoped() {
        use crate::rest::{CallInfo, CallRing, RingEndReason};
        let (c, u, id) = (ChannelId::new(), UserId::new(), CallId::new());
        let call = CallInfo {
            id,
            channel_id: c,
            started_by: Some(u),
            started_at: "2026-11-05T10:00:00.000Z".into(),
            line_id: None,
        };
        let ring = CallRing {
            call_id: id,
            channel_id: c,
            caller_id: u,
            expires_at: "2026-11-05T10:00:30.000Z".into(),
        };
        for e in [
            Event::CallStarted { call },
            Event::CallEnded {
                channel_id: c,
                call_id: id,
            },
            Event::CallRinging { ring },
        ] {
            assert_eq!((e.channel_id(), e.only_for()), (Some(c), None), "{e:?}");
        }
        let ended = Event::CallRingEnded {
            channel_id: c,
            call_id: id,
            user_id: u,
            reason: RingEndReason::Declined,
        };
        assert_eq!((ended.channel_id(), ended.only_for()), (Some(c), Some(u)));
        assert_eq!(
            serde_json::to_string(&RingEndReason::TimedOut).unwrap(),
            "\"timed_out\""
        );
    }

    /// A message without a call (every message from an older server) parses, and sends none back.
    #[test]
    fn a_message_without_a_call_parses() {
        let (c, m_id) = (ChannelId::new(), MessageId::new());
        let m: Message = serde_json::from_str(&format!(
            r#"{{"id":"{m_id}","channel_id":"{c}","author_id":null,"kind":"system",
            "content":"hi","reply_to_id":null,"created_at":"2026-11-05T00:00:00.000Z",
            "edited_at":null,"deleted":false}}"#
        ))
        .unwrap();
        assert!(m.call.is_none());
        assert!(!serde_json::to_string(&m).unwrap().contains("\"call\""));
    }

    /// Picker wheels (#158): a server wheel's events reach its server, a Just me wheel's only its owner; a spin rides
    /// on its line's `MessageCreated` and an older message without `wheel` still parses.
    #[test]
    fn wheel_events_are_scoped() {
        use crate::rest::{Wheel, WheelScope, WheelSpin};
        let (u, sv) = (UserId::new(), ServerId::new());
        let wheel = |server_id: Option<ServerId>, owner_id: Option<UserId>| Wheel {
            id: "w".into(),
            scope: if owner_id.is_some() {
                WheelScope::Personal
            } else {
                WheelScope::Server
            },
            server_id,
            owner_id,
            name: "Games".into(),
            options: vec!["a".into(), "b".into()],
            updated_at: "2026-11-09T00:00:00.000Z".into(),
            weights: None,
            palette: None,
        };
        let shared = Event::WheelSaved {
            wheel: wheel(Some(sv), None),
        };
        assert_eq!((shared.channel_id(), shared.only_for()), (None, None));
        let mine = Event::WheelSaved {
            wheel: wheel(None, Some(u)),
        };
        assert_eq!((mine.channel_id(), mine.only_for()), (None, Some(u)));
        let gone = Event::WheelDeleted {
            wheel_id: "w".into(),
            server_id: None,
            owner_id: Some(u),
        };
        assert_eq!((gone.channel_id(), gone.only_for()), (None, Some(u)));
        let gone = Event::WheelDeleted {
            wheel_id: "w".into(),
            server_id: Some(sv),
            owner_id: None,
        };
        assert_eq!((gone.channel_id(), gone.only_for()), (None, None));

        let (c, m_id) = (ChannelId::new(), MessageId::new());
        let old: Message = serde_json::from_str(&format!(
            r#"{{"id":"{m_id}","channel_id":"{c}","author_id":null,"kind":"system",
            "content":"hi","reply_to_id":null,"created_at":"2026-11-09T00:00:00.000Z",
            "edited_at":null,"deleted":false}}"#
        ))
        .unwrap();
        assert!(old.wheel.is_none());
        assert!(!serde_json::to_string(&old).unwrap().contains("\"wheel\""));
        let spin = WheelSpin {
            spinner_id: Some(u),
            wheel_id: None,
            name: None,
            options: vec!["a".into(), "b".into()],
            winner: 1,
            angle: 90.0,
            weights: None,
            palette: None,
        };
        let m = Message {
            wheel: Some(Box::new(spin.clone())),
            ..old
        };
        let back: Message = serde_json::from_str(&serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(back.wheel, Some(Box::new(spin.clone())));

        // a quiet spin (#270) reaches its chat like a message, and is a frame older clients skip
        let quiet = Event::WheelSpunQuietly {
            spin: crate::rest::QuietSpin {
                id: "q".into(),
                channel_id: c,
                spin,
            },
        };
        assert_eq!((quiet.channel_id(), quiet.only_for()), (Some(c), None));
        let json = serde_json::to_string(&quiet).unwrap();
        assert!(json.contains(r#""t":"WheelSpunQuietly""#), "{json}");
    }

    #[test]
    fn sound_events_are_scoped() {
        let (c, u, sv) = (ChannelId::new(), UserId::new(), ServerId::new());
        let played = Event::SoundPlayed {
            channel_id: c,
            user_id: u,
            sound_id: "s".into(),
            media_hash: "h".into(),
            volume: 100,
            duration_ms: 1000,
        };
        assert_eq!(played.channel_id(), Some(c));
        assert_eq!(played.only_for(), None);
        let deleted = Event::SoundDeleted {
            server_id: sv,
            sound_id: "s".into(),
        };
        assert_eq!((deleted.channel_id(), deleted.only_for()), (None, None));
        let favs = Event::SoundFavourites {
            user_id: u,
            favourites: vec![],
        };
        let freq = Event::FrequentSounds {
            user_id: u,
            frequent: vec![],
        };
        for e in [favs, freq] {
            assert_eq!(e.channel_id(), None, "{e:?}");
            assert_eq!(e.only_for(), Some(u), "{e:?}");
        }
    }

    /// Stage shares (#234) go to their channel's audience, never to one person.
    #[test]
    fn stage_share_events_are_channel_scoped() {
        let ch = ChannelId::new();
        let cleared = Event::StageShareCleared {
            channel_id: ch,
            share_id: "x".into(),
        };
        assert_eq!(cleared.channel_id(), Some(ch));
        assert_eq!(cleared.only_for(), None);
        let v = serde_json::to_value(&cleared).unwrap();
        assert_eq!(v["t"], "StageShareCleared");
    }

    /// "Listening to" (#275): the frame's wire shape, its Debug keeps the song out of logs, and the events are scoped
    /// right (the activity per viewer, never an audience; the stage's to its channel).
    #[test]
    fn listening_frames_and_events() {
        let f: ClientFrame = serde_json::from_str(
            r#"{"op":"Listening","d":{"listening":{"title":"Song","artist":"Band","spotify_id":"track:4uLU6hMCjMI75M1A2tKUQC"},"show":true}}"#,
        )
        .unwrap();
        let ClientFrame::Listening {
            listening: Some(l),
            show: true,
        } = &f
        else {
            panic!("{f:?}")
        };
        assert_eq!((l.title.as_str(), l.album.as_deref()), ("Song", None));
        let dbg = format!("{f:?}");
        assert!(!dbg.contains("Song") && !dbg.contains("Band"), "{dbg}");
        let off: ClientFrame =
            serde_json::from_str(r#"{"op":"Listening","d":{"listening":null,"show":false}}"#)
                .unwrap();
        assert!(matches!(
            off,
            ClientFrame::Listening {
                listening: None,
                show: false
            }
        ));

        let u = UserId::new();
        let e = Event::ListeningChanged {
            user_id: u,
            listening: None,
        };
        assert_eq!((e.channel_id(), e.only_for()), (None, None));
        let ch = ChannelId::new();
        let np = Event::StageNowPlaying {
            channel_id: ch,
            share_id: "x".into(),
            now_playing: None,
        };
        assert_eq!((np.channel_id(), np.only_for()), (Some(ch), None));
    }

    /// "Playing" (#380): the frame's wire shape (optional fields may be left out), its Debug keeps the game out of
    /// logs, the event goes to no audience, and a person without one sends no `playing` field.
    #[test]
    fn playing_frames_and_events() {
        let f: ClientFrame = serde_json::from_str(
            r#"{"op":"Playing","d":{"playing":{"name":"Space Game","steam_app_id":570,"elapsed_secs":61}}}"#,
        )
        .unwrap();
        let ClientFrame::Playing { playing: Some(p) } = &f else {
            panic!("{f:?}")
        };
        assert_eq!(
            (p.name.as_str(), p.steam_app_id, p.elapsed_secs),
            ("Space Game", Some(570), Some(61))
        );
        assert!(!format!("{f:?}").contains("Space"), "{f:?}");
        let bare: ClientFrame =
            serde_json::from_str(r#"{"op":"Playing","d":{"playing":{"name":"Chess"}}}"#).unwrap();
        assert!(matches!(
            bare,
            ClientFrame::Playing {
                playing: Some(PlayingUpdate {
                    steam_app_id: None,
                    elapsed_secs: None,
                    ..
                })
            }
        ));
        let off: ClientFrame =
            serde_json::from_str(r#"{"op":"Playing","d":{"playing":null}}"#).unwrap();
        assert!(matches!(off, ClientFrame::Playing { playing: None }));

        let e = Event::PlayingChanged {
            user_id: UserId::new(),
            playing: None,
        };
        assert_eq!((e.channel_id(), e.only_for()), (None, None));
        assert_eq!(serde_json::to_value(&e).unwrap()["t"], "PlayingChanged");
    }

    /// A person and a share from an older server (no activity, no now playing) still parse, and a person with none
    /// sends no `listening` field to older clients.
    #[test]
    fn older_people_and_shares_parse() {
        let u = UserId::new();
        let p: Person = serde_json::from_str(&format!(
            r#"{{"user":{{"id":"{u}","username":"alex","display_name":"alex","avatar_hash":null}},"online":true,"last_seen_at":null}}"#
        ))
        .unwrap();
        assert_eq!(p.listening, None);
        assert!(serde_json::to_value(&p).unwrap().get("listening").is_none());
        assert_eq!(p.playing, None);
        assert!(serde_json::to_value(&p).unwrap().get("playing").is_none());
        assert!(!p.idle);
        assert!(serde_json::to_value(&p).unwrap().get("idle").is_none());
        assert_eq!(p.custom_status, None);
        assert!(
            serde_json::to_value(&p)
                .unwrap()
                .get("custom_status")
                .is_none()
        );
    }

    /// Custom status (#152): rides on PresenceChanged only when there is one; your own goes to you alone.
    #[test]
    fn custom_status_frames() {
        let u = UserId::new();
        let e = Event::PresenceChanged {
            user_id: u,
            online: true,
            last_seen_at: None,
            status: PresenceStatus::Online,
            idle: false,
            custom_status: Some(CustomStatus {
                text: "Gaming".into(),
                emoji: Some("🎮".into()),
            }),
            in_servers: vec![],
        };
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["d"]["custom_status"]["text"], "Gaming");
        let back: Event = serde_json::from_value(v).unwrap();
        assert_eq!(back, e);
        let mine = Event::MyCustomStatusChanged {
            user_id: u,
            status: MyCustomStatus::default(),
        };
        assert_eq!((mine.channel_id(), mine.only_for()), (None, Some(u)));
    }

    /// Idle (#53): the frame's wire shape, and `idle` rides next to Online only when true, so older clients (and
    /// older servers' payloads) keep parsing.
    #[test]
    fn idle_frame_and_flag() {
        let f: ClientFrame = serde_json::from_str(r#"{"op":"Idle","d":{"idle":true}}"#).unwrap();
        assert!(matches!(f, ClientFrame::Idle { idle: true }));
        assert_eq!(
            serde_json::to_string(&ClientFrame::Idle { idle: false }).unwrap(),
            r#"{"op":"Idle","d":{"idle":false}}"#
        );
        let u = UserId::new();
        let e = |idle| Event::PresenceChanged {
            user_id: u,
            online: true,
            last_seen_at: None,
            status: PresenceStatus::Online,
            idle,
            custom_status: None,
            in_servers: vec![],
        };
        let on = serde_json::to_value(e(true)).unwrap();
        assert_eq!(on["d"]["idle"], true);
        assert_eq!(on["d"]["status"], "online");
        assert!(
            serde_json::to_value(e(false)).unwrap()["d"]
                .get("idle")
                .is_none()
        );
        let older: Event = serde_json::from_str(&format!(
            r#"{{"t":"PresenceChanged","d":{{"user_id":"{u}","online":true,"last_seen_at":null,"status":"online"}}}}"#
        ))
        .unwrap();
        assert_eq!(older, e(false));
    }

    /// A `Ready` from an older server (no categories yet) parses with no layouts.
    #[test]
    fn a_ready_without_layouts_parses() {
        let u = UserId::new();
        let ready: Ready = serde_json::from_str(&format!(
            r#"{{"me":{{"id":"{u}","username":"alex","display_name":"alex",
            "avatar_hash":null}},"servers":[],"channels":[],"members":[],"dm_members":[],
            "voice":[],"people":[],"read_states":[],"mutes":[],"hidden":[],"latest":[]}}"#
        ))
        .unwrap();
        assert!(ready.layouts.is_empty());
        assert_eq!(ready.server_now, None, "nor the server's time (#258)");
        assert!(ready.stage_shares.is_empty(), "nor stage shares (#234)");
        assert!(ready.watch_parties.is_empty(), "nor watch parties (#384)");
    }

    /// Watch parties (#384): scoped to their channel, and the actions' wire shape.
    #[test]
    fn watch_party_events_and_actions() {
        use crate::rest::{WatchParty, WatchPartyAction};
        let (ch, u) = (ChannelId::new(), UserId::new());
        let party = WatchParty {
            channel_id: ch,
            host_id: u,
            source: crate::rest::WatchSource::Youtube,
            video_id: "dQw4w9WgXcQ".into(),
            title: None,
            position_ms: 0,
            playing: true,
            set_at_ms: 1,
            everyone_controls: false,
            viewers: vec![u],
            queue: vec![],
            added_by: None,
        };
        let changed = Event::WatchPartyChanged {
            party,
            server_now_ms: 2,
        };
        let ended = Event::WatchPartyEnded { channel_id: ch };
        for e in [&changed, &ended] {
            assert_eq!((e.channel_id(), e.only_for()), (Some(ch), None), "{e:?}");
        }
        let v = serde_json::to_value(&changed).unwrap();
        assert_eq!(v["t"], "WatchPartyChanged");
        assert!(v["d"]["party"].get("title").is_none());
        let a: WatchPartyAction =
            serde_json::from_str(r#"{"action":"seek","position_ms":90000}"#).unwrap();
        assert_eq!(a, WatchPartyAction::Seek { position_ms: 90000 });
        let a: WatchPartyAction = serde_json::from_str(r#"{"action":"next"}"#).unwrap();
        assert_eq!(a, WatchPartyAction::Next { from: None });
        // an old snapshot without `added_by` still reads
        let mut old = v["d"]["party"].clone();
        old.as_object_mut().unwrap().remove("added_by");
        assert!(serde_json::from_value::<WatchParty>(old).is_ok());
        let a: WatchPartyAction =
            serde_json::from_str(r#"{"action":"load","video_id":"dQw4w9WgXcQ"}"#).unwrap();
        assert!(matches!(
            a,
            WatchPartyAction::Load {
                title: None,
                source: crate::rest::WatchSource::Youtube,
                ..
            }
        ));
        let a: WatchPartyAction = serde_json::from_str(
            r#"{"action":"enqueue","source":"twitch_video","video_id":"123"}"#,
        )
        .unwrap();
        assert!(matches!(
            a,
            WatchPartyAction::Enqueue {
                source: crate::rest::WatchSource::TwitchVideo,
                ..
            }
        ));
        use crate::rest::WatchSource as S;
        assert!(S::TwitchVideo.valid_id("2012345678") && !S::TwitchVideo.valid_id("v123"));
        assert!(S::TwitchChannel.valid_id("alex_1") && !S::TwitchChannel.valid_id("Alex"));
        assert!(S::TwitchClip.valid_id("FunnyClip-abc_12") && !S::TwitchClip.valid_id("a/b"));
        assert!(!S::Youtube.valid_id("123"));
    }

    /// A server's layout reaches its members (#80), as `ChannelDeleted` does.
    #[test]
    fn layout_changed_goes_to_the_server() {
        let server_id = ServerId::new();
        let e = Event::LayoutChanged {
            layout: ServerLayout {
                server_id,
                revision: 1,
                categories: vec![Category {
                    id: CategoryId::new(),
                    server_id,
                    name: "Text Channels".into(),
                    position: 0,
                    default_kind: Some(ChannelKind::Text),
                }],
                channels: vec![ChannelPlacement {
                    channel_id: ChannelId::new(),
                    category_id: None,
                    position: 0,
                }],
            },
        };
        assert_eq!(e.server_scope(), Some(server_id));
        assert_eq!((e.channel_id(), e.only_for()), (None, None));
    }
}

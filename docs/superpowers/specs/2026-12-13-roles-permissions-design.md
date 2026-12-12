# Roles and permissions (#79), with role pings (#199)

Status: design, not approved. The issue says "Owner: keep deferring"; this is the design to pick up when that changes,
so nothing here is queued yet. Folds in #199 (@mention a role; role pings mutable apart from personal @mentions),
which builds on notification levels (#195).

Written against `origin/develop` at the time of writing. File:line references are to that tree.

## Why

Today a server has exactly two kinds of people: its **owner** (whoever made it, `servers.created_by`) and **everyone
else**. Everyone else can do almost everything (rename the server, delete channels, server-mute anyone), and the
owner alone can do a short list of things (remove, ban, archive, hand over). That fits a friend group of eight until
one of these happens:

- the owner wants a second person to remove or ban someone while they're away, without handing the server over;
- the group wants a **colour** for "the raid team" or "admins" in chat and the member list (the cosmetic roles the
  first design promised, `2026-10-01-pulse-design.md:218`, and the profile design already wired the client for,
  `2026-10-22-profiles-design.md:91`);
- someone wants to ping **"everyone who plays Deadlock"** without typing five names (#199);
- the owner wants to take a power away from everyone (say, deleting channels) without taking it from the people
  they trust.

Roles answer all four with one small mechanism: a role is a name, a colour and a set of switches; a member's powers
are the switches of the roles they hold. The owner keeps a few things no role can grant.

**Note:** the issue body (#79) still says "any signed-in user can read every server (`access::channel_for`)". That
stopped being true with private servers (#80): reading needs membership (`server/src/access.rs:179`). This design
starts from the #80 world.

## Today's access model (measured from the code)

### The rules that exist

- **One read rule.** `access::can_read` (`server/src/access.rs:179`): a server channel is readable by the server's
  members, a DM or group by its members. `channel_for` (`access.rs:188`) answers 404 for both "missing" and "not
  yours". Everything that reads a channel goes through it (history, search, pins, threads, polls, plans, clips).
- **Membership for writes.** `require_member_of` / `member_of_in` (`access.rs:139`, `access.rs:150`) for channel-scoped
  writes; `servers::routes::require_member` / `is_server_member` / `visible_to` (`server/src/servers/routes.rs:104`,
  `:118`, `:125`) for server-scoped ones. 105 call sites across the server.
- **Owner checks.** "Owner" is `servers.created_by`. It is read by **five private copies** of the same query:
  `owner_of` in `servers/channels.rs:445`, `servers/membership.rs:45`, `servers/invites.rs:148`; `require_owner` in
  `servers/bans.rs:32`; `is_owner_in` in `servers/routes.rs:89`; plus inline `SELECT created_by FROM servers` in
  `steam/routes.rs:257`, `deadlock/routes.rs:76`, `servers/deleted.rs` and `servers/membership.rs:113`. 28 call sites.
- **Author checks.** `messages::routes::own_message` (`server/src/messages/routes.rs:799`) and inline
  `author_id != Some(me)` in polls, plans, builds.
- **Archived channels** (`access::require_open`, `access.rs:112`) are read-only for everyone, owner included; the one
  write allowed is deleting your own message (#418).
- **No private or hidden channels.** Every channel of a server is visible to all its members. Channel kinds: text,
  voice, quotes, clips, builds (server); dm, group (conversations; notes is a one-person dm). `Unknown` for kinds a
  client doesn't know (`protocol/src/rest.rs:634`).
- **Roles tables already exist and are empty.** `roles` and `member_roles` were created in `0001_init.sql:76-92`
  (name, `color TEXT NOT NULL`, position, hoist, `permissions INTEGER DEFAULT -1`) and nothing in `server/src` reads or
  writes them. The client has a `roleColors` map that is always empty (`client/ui/src/lib/state.ts:150`,
  `selectors.ts:254`) feeding the name-style resolver (`lib/nameStyle.ts:63`).

### Who may do what today

"Member" means anyone in the server. "Owner" means `created_by`. Every row is a server route; DMs and groups have
their own rules and are out of scope.

| # | Action | Who may today | Where (file:line) |
|---|---|---|---|
| 1 | Read any channel, its history, search, pins, threads | member | `access.rs:179` (`can_read`) |
| 2 | Send, react, reply, post polls/plans/quotes/clips/builds, spin wheels | member | `access.rs:139`; `wheels/routes.rs:261` |
| 3 | Edit own message / quote / clip / build; hide own link previews | author (and still a member) | `messages/routes.rs:817`, `quotes/routes.rs:192`, `clips/routes.rs:500`, `embeds/routes.rs:34` |
| 4 | Delete own message (even after leaving, even if archived) | author | `messages/routes.rs:965` (#418) |
| 5 | Delete **someone else's** message | nobody, except a comment on a build (below) | `messages/routes.rs:966` |
| 6 | Edit / close a poll; edit / cancel a plan | author | `polls/routes.rs:328`, `:422`; `plans/routes.rs:282` |
| 7 | Archive / restore / delete anyone's build, and its comments | build author, or owner | `builds/archive.rs:50`, `:63`; `builds/mod.rs:302` |
| 8 | Pin / unpin any message (any pin, not just your own) | member | `pins/routes.rs:42` |
| 9 | Create a channel | member | `servers/routes.rs:606` |
| 10 | Rename / delete a channel (to Recently deleted), set a voice bitrate | member | `servers/channels.rs:46` (`server_channel_for`), `:100` |
| 11 | Restore a deleted channel | owner, or whoever deleted it | `servers/channels.rs:534` |
| 12 | "Delete now" (purge a deleted channel for good) | owner | `servers/channels.rs:744` |
| 13 | Archive / unarchive a text channel | owner | `servers/channels.rs:174` |
| 14 | Create / rename / delete categories; save the channel layout | member | `servers/categories.rs:245`, `:279`, `:308`, `:363` |
| 15 | Rename the server; set its icon or banner | member (see note) | `servers/overview.rs:51`; `servers/banner.rs:81` |
| 16 | Pick the Achievements channel | owner | `steam/routes.rs:262` |
| 17 | Pick the Deadlock channel | owner | `deadlock/routes.rs:80` |
| 18 | Set **anyone's** server nickname | member | `servers/nicknames.rs:42` |
| 19 | Custom emoji: add / rename / delete | member | `emoji/routes.rs:49`, `:65` |
| 20 | Soundboard sounds: add / edit / delete | member | `sounds/routes.rs:79`, `:119` |
| 21 | Server wheels: create / edit / delete | member | `wheels/routes.rs:80`, `:120` |
| 22 | Add a game (clips/builds tags); link a quote speaker to a member | member | `clips/games.rs:86`; `quotes/links.rs:46` |
| 23 | Quote of the Year: start, end early, reopen | member | `qoty/routes.rs:43` |
| 24 | Server-mute, server-deafen, disconnect **anyone** in voice (not yourself) | member | `voice/moderation.rs:209` |
| 25 | Stop someone's Spotify stage share | anyone in the call (constant) | `stage/routes.rs:172`, `stage/mod.rs:38` |
| 26 | End a watch party | its host | `watch/routes.rs:282` |
| 27 | Make an invite, within member limits (7 days, 25 uses) | member | `servers/invites.rs:302`, `limits.rs:63-65` |
| 28 | Make an invite with any expiry or uses ("never", "no limit") | owner | `servers/invites.rs:302` (`limits_for(.., owner, ..)`) |
| 29 | See the invites list | owner sees all; member sees own | `servers/invites.rs:590` |
| 30 | Revoke an invite | its maker, or owner | `servers/invites.rs:624` |
| 31 | Change an invite link | its maker only | `servers/invites.rs:668` |
| 32 | Remove someone from the server | owner | `servers/membership.rs:81` |
| 33 | Ban / unban / see bans | owner | `servers/bans.rs:37` (`require_owner`) |
| 34 | Leave | anyone but the owner | `servers/membership.rs:63` |
| 35 | Hand the server over | owner | `servers/membership.rs:118` |
| 36 | Delete / restore the server | owner | `servers/deleted.rs:53`, `:191` |
| 37 | Mute a server or channel; set its notification level | yourself, for yourself | `dms/routes.rs:654`, `:762` |

**Doc drift found while mapping:** the protocol comments say the server's name, icon and banner are "Its owner only"
(`protocol/src/rest.rs` on `SetServerBannerRequest`, `SetServerIconRequest`, `RenameServerRequest`), but the server
lets any member (`overview.rs:4`, `banner.rs:4`, and the tests in `server_overview.rs` / `server_banners.rs`). The code
is the truth here; the comments should be fixed whichever way roles go. (Not fixed in this run: no source edits.)

### Mutes and notifications today (for #199)

- One table, `notification_prefs (user_id, target_kind, target_id, muted, muted_until, level)`
  (`0001_init.sql:130`, `0002_dms.sql`, `0023_notify_levels.sql`). Target is a server or a channel.
- Level (#195): All / Only @mentions / Nothing; a channel's level falls back to its server's (`NotifyLevel`,
  `protocol/src/rest.rs:2545`; client `lib/conversations.ts:41`).
- A mute lets only mentions through (`shouldAlert`, `lib/conversations.ts:136`). The decision is the **client's**:
  sound and desktop notification are local.
- Mention **counts** (badges) and the **inbox** are the server's, from the `mentions` table
  (`reads.rs:131-139`, `inbox/mod.rs:43-67`). `mentions.explicit` (1 = typed `@you`, 0 = a reply's ping,
  `0036_inbox.sql`) already lets a muted chat count only typed mentions in the inbox.
- Mentions are by **username**, parsed from the text on send (`messages/mentions.rs:13`) and resolved only to people
  who can see the channel. There is no @everyone, @here or @role.

## Goals

- Roles per server: a name, an optional colour, "show separately in the member list", "can be @mentioned", and a set
  of permission switches.
- **One helper** decides every server permission, replacing the five owner copies and the inline checks.
- **Nothing changes for an existing server** on upgrade: the default role carries exactly today's member powers, the
  owner keeps everything.
- The owner can hand moderation (remove, ban, archive, moderate chat) to others.
- Role colours in chat and the member list; hoisted roles group the member list.
- @mention a role (#199), with role pings switchable **apart from personal mentions**, per server and per channel.

## Non-goals

- **Private channels / per-channel overrides** in v1 (see "Channel overrides" for why and what later looks like).
- **Discord-scale permissions**: no "Administrator" bit, no per-channel deny/allow matrix, no "view audit log", no
  "manage webhooks", no 30 bits. The set below is 11.
- **@everyone / @here.** Not in v1. If they come, they ride the same role-pings switch (that is the Discord mistake
  #199 calls out, so it's worth deciding together; see Open questions).
- **Timeouts** (temporary mute in chat), an **audit log**, **role icons**, gradient role colours: later issues.
- Roles in **DMs and groups**: they have no server and keep their own rules.
- Bots or integrations holding roles.

## Anti-goals

- **A permission surprise on upgrade.** The migration must reproduce the table above bit for bit (with one flagged
  addition: the owner gains "delete others' messages", which nobody has today).
- **Slower hot paths.** Sending a message, reading history and the gateway audience must not pay for roles: send
  already checks membership; permissions are only checked on the rarer management writes.
- **A role-holder who can lock the owner out.** The owner is above every role and can't be removed, banned or
  stripped by anyone.

## The model

### People

- **Owner**: `servers.created_by`, as today. Has every permission, always, plus the owner-only actions. Not a role.
- **Everyone**: a built-in role every member holds without it being assigned. Can't be deleted, renamed or given a
  colour. Its switches are "what a plain member may do".
- **Other roles**: made by the owner (or anyone with Manage roles), ordered by position (higher = more senior).

A member's permissions = Everyone's switches OR the switches of every role they hold. Owner = all.

### The permission set (derived from the table)

Grouped the way the settings screen will show them. "Default" is the Everyone role's switch on a fresh or upgraded
server, chosen so the table above holds unchanged.

| Bit | Name (UI label) | What it allows | Today's rows | Everyone default |
|---|---|---|---|---|
| 0 | `MANAGE_CHANNELS` "Manage channels" | create, rename, delete channels; voice bitrate; categories; the channel layout | 9, 10, 14 | **on** |
| 1 | `EDIT_SERVER` "Edit server name and look" | server name, icon, banner | 15 | **on** |
| 2 | `MANAGE_EXPRESSIONS` "Manage emoji, sounds and wheels" | custom emoji, soundboard sounds, server wheels, games list | 19-22 | **on** |
| 3 | `MANAGE_NICKNAMES` "Change others' nicknames" | set or reset someone else's nickname (your own is always yours) | 18 | **on** |
| 4 | `MODERATE_VOICE` "Server-mute, deafen and disconnect" | voice moderation of others | 24 | **on** |
| 5 | `PIN_MESSAGES` "Pin messages" | pin and unpin | 8 | **on** |
| 6 | `CREATE_INVITES` "Invite people" | make invites within member limits | 27 | **on** |
| 7 | `MODERATE_CHAT` "Moderate chat" | delete others' messages; archive / restore / delete others' builds and comments; archive / unarchive channels; restore a channel someone else deleted | 5, 7, 11, 13 | off |
| 8 | `MANAGE_INVITES` "Manage invites" | any expiry or use limit; see and revoke every invite | 28-30 | off |
| 9 | `REMOVE_MEMBERS` "Remove and ban people" | remove, ban, unban, see bans | 32, 33 | off |
| 10 | `MANAGE_SERVER` "Server settings" | pick the Achievements and Deadlock channels; future server-wide settings | 16, 17 | off |
| 11 | `MANAGE_ROLES` "Manage roles" | create, edit, delete, reorder roles; give and take roles (below their own) | new | off |

**Owner-only, no bit:** delete and restore the server (36), hand it over (35), "Delete now" a channel for good (12).
They are irreversible or change who owns the place. **My call.**

**Ungated (no bit, any member, as today):** everything in rows 1-4, 6, 23, 25-26, 31, 34, 37. Posting, reacting,
your own stuff, Quote of the Year, stopping a stage share, your own watch party. **My call:** a friend group doesn't
need "may send messages" until there are private channels; QOTY could get a bit later if it's ever abused.

Why these splits and not fewer:

- `EDIT_SERVER` vs `MANAGE_SERVER`: name/icon/banner are everyone's today, the feed-channel picks are the owner's.
  One bit for both would either widen the picks or narrow the look on upgrade.
- `MODERATE_CHAT` bundles the owner's existing chat-moderation powers (archive, build moderation, restore) with the
  one new power (delete others' messages). That's the bit the owner hands to a trusted friend.
- `CREATE_INVITES` vs `MANAGE_INVITES` mirrors the member/owner invite limits that already exist (#80).

**The one behaviour change:** row 5. Today nobody can delete someone else's message (outside builds). With roles the
owner can, and so can anyone given Moderate chat. **My call:** include it in v1; the first thing a delegated moderator
needs is to remove a bad message. The owner can veto (Open question 1).

### Hierarchy (kept tiny)

Roles have a position. Three rules, nothing more:

1. **You can't give what you don't have.** Someone with Manage roles can only switch on bits they hold themselves.
2. **You can only touch roles below your top role**: edit, delete, give or take them. The owner is above all.
3. **Remove, ban, and taking roles from someone** need your top role to be above theirs; nobody can do these to the
   owner.

Voice moderation and nicknames do **not** follow the hierarchy: today anyone can do them to anyone (friends
renaming each other is a feature, #48), and that stays. **My call.** If it's ever a problem, rule 3 can be extended to
them without a model change.

### Data model and migration

Next free migration: `0095_roles.sql`. The old tables are provably empty (no code writes them), so the migration
replaces them rather than altering `color NOT NULL` in place. It keeps the house rules: the foreign-keys-OFF guard
(`0036_inbox.sql`), rehearse on a prod copy, rollback = restore the pre-deploy backup.

```sql
-- guard: run with foreign keys OFF, and refuse if anyone ever wrote a role
CREATE TEMP TABLE migration_guard (ok INTEGER NOT NULL CHECK (ok = 0));
INSERT INTO migration_guard SELECT foreign_keys FROM pragma_foreign_keys;
INSERT INTO migration_guard SELECT COUNT(*) FROM roles;
INSERT INTO migration_guard SELECT COUNT(*) FROM member_roles;
DROP TABLE migration_guard;

DROP TABLE member_roles;
DROP TABLE roles;

CREATE TABLE roles (
    id          TEXT PRIMARY KEY,
    server_id   TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,                 -- 1-32 chars; 'Everyone' for the default
    color       TEXT,                          -- '#rrggbb' or NULL (no colour)
    position    INTEGER NOT NULL,              -- 0 = Everyone, higher = more senior
    hoist       INTEGER NOT NULL DEFAULT 0,    -- show separately in the member list
    mentionable INTEGER NOT NULL DEFAULT 1,    -- #199: members may @mention it
    permissions INTEGER NOT NULL DEFAULT 0,    -- bit set, see the table
    is_default  INTEGER NOT NULL DEFAULT 0,    -- the Everyone role, one per server
    created_at  TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX roles_one_default ON roles(server_id) WHERE is_default = 1;
CREATE INDEX roles_server ON roles(server_id, position);

CREATE TABLE member_roles (
    server_id TEXT NOT NULL,
    user_id   TEXT NOT NULL,
    role_id   TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (server_id, user_id, role_id),
    FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX member_roles_role ON member_roles(role_id);

-- every server, deleted ones included, gets its Everyone role with today's member powers (bits 0-6 = 127)
INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, created_at)
SELECT <id expression>, id, 'Everyone', NULL, 0, 127, 1, <now> FROM servers;
```

- Ids: the migration needs ids in the server's id format. If SQL can't mint them, seed lazily instead: the helper
  treats "no default row" as `DEFAULT_EVERYONE = 127` and the first roles write inserts it. **Builder's call;** the
  lazy path also covers a server restored from an old backup.
- `create_server` (`servers/routes.rs:239`) inserts the Everyone row in its transaction.
- Leaving or removal drops the member's roles through the `server_members` cascade; `membership::take_out` must be
  checked to delete the row in a way that fires it (the purge code sometimes deletes in batches by hand,
  `servers/purge.rs`). A test covers "leave, rejoin by invite: no roles".
- Caps (`limits::caps`): `ROLES_PER_SERVER = 50`, role name 1-32 characters.

### The one helper

New in `server/src/access.rs` (the file that already says "the single access rule"):

```rust
pub struct Perms(u32);              // in protocol, shared with the client
pub enum Perm { ManageChannels, EditServer, /* ... */ ManageRoles }

/// What `user` may do in `server`: the owner everything, a member Everyone | their roles, anyone else nothing.
pub async fn perms_in(db: impl SqliteExecutor, server: ServerId, user: UserId) -> AppResult<Option<Perms>>;

/// 404 when not a member (servers are private, #80); 403 with words when a member lacks `perm`.
pub async fn require_perm(db: &SqlitePool, server: ServerId, user: UserId, perm: Perm) -> AppResult<()>;
/// The same inside a write transaction, so a role change that committed after the early check wins.
pub async fn perm_in(tx: &mut SqliteConnection, server: ServerId, user: UserId, perm: Perm) -> AppResult<()>;

pub async fn is_owner_in(...);      // the one copy; the five private ones go
pub async fn outranks(tx, server, actor, target) -> AppResult<bool>;   // hierarchy rule 3
```

- `perms_in` is one query: `created_by` plus the OR of the member's role bits, folded in Rust (SQLite has no bitwise
  aggregate). Two indexed lookups; no cache. **My call:** these checks only guard management writes; a cache would
  need invalidating on every role event for no measurable gain.
- The 403 words follow the existing style: "You need Moderate chat to do that." (the client shows them).
- Every owner check and every member check on a gated row is replaced: 28 owner sites, about 25 of the 105 member
  sites (the rest stay `require_member`, ungated). Same early-check-then-in-transaction pattern the code already uses
  (`member_of_in`, `server_live_in`).
- `builds::owns` (`builds/archive.rs:61`) becomes `has(MODERATE_CHAT)`; `messages::routes::remove`'s fallback
  (`messages/routes.rs:966`) generalises from "a build comment the owner removes" to "any message, with Moderate chat
  in its server". Deleting someone else's message in an archived channel stays refused (archive is read-only).

### Channel overrides: no, for v1

**Recommendation: no per-channel overrides in v1.** Later, if wanted, **private channels as an allow-list** ("only
these roles can see this channel"), never Discord's allow/deny matrix.

Why not now:

- Channel visibility is the read rule. `can_read` is behind history, search (and "everywhere" search,
  `access.rs:205`), the inbox, mentions resolution (`messages/mentions.rs:55`), mention counts, the gateway's channel
  audience, voice and stream tokens, ghost viewers, pins, threads, clips, builds and badges. #80 needed an access
  matrix test (`server/tests/access_matrix.rs`) and a protocol bump to make one boundary airtight; a second boundary
  inside a server is that job again.
- For eight friends the real ask is one "admins only" channel. Moderators can already be given everything they need
  without hiding channels.
- Overrides on *write* (who may post where) without overrides on read buy little: an announcements-style read-only
  channel is mostly "archived" already.

If private channels come: `channel_roles (channel_id, role_id)`; a channel with rows is readable only by the owner and
holders of those roles; `can_read` gains one `EXISTS`; the access matrix grows a "member without the role" column.
That's its own design and issue.

## What it looks like (structural; the visuals come from the designer)

### Server settings › Roles (new tab, beside Overview, Invites, Bans)

- Shown to the owner and anyone with Manage roles; read-only list for everyone else (knowing who the moderators are is
  useful in a friend group). **My call.**
- **Role list**, most senior first, Everyone pinned at the bottom. Each row: colour dot, name, member count. Drag to
  reorder (only below your own top role). "Create role" at the top.
- **Role editor** (one role at a time), three sections:
  1. *Display*: name, colour (palette + custom hex + "no colour"), "Show separately in the member list", "Allow anyone
     to @mention this role".
  2. *Permissions*: the 11 switches in the table's groups (Channels; Chat; Voice; People; Server), each with its
     one-line description. Switches you don't hold are disabled with a tooltip ("You don't have this").
  3. *Members*: who has it; "Add people" opens the member picker; remove with ✕.
- **Everyone** opens the same editor with Display locked; its heading says "What every member can do".
- Delete role: confirm dialog naming how many people hold it.

### Elsewhere

- **Member list**: hoisted roles become groups ("Raid team — 3"), in role order, then everyone else, online/offline as
  today within each group. A person shows once, under their most senior hoisted role.
- **Names**: in a server, a member's name takes the colour of their most senior *coloured* role and keeps their font
  (the profiles rule, `2026-10-22-profiles-design.md:51`). Already wired: the client fills `roleColors`
  (`state.ts:150`) from roles and member role ids; `resolveNameStyle` does the rest.
- **Profile quick card** (in a server): role chips under the name. With Manage roles, a "+" on the chips row opens a
  checklist of roles you can give.
- **Member right-click menu**: "Roles ›" checklist (Manage roles); "Remove" / "Ban" shown for anyone with Remove and
  ban people who outranks the target (today: owner only, `MemberMenu.svelte`).
- **Every owner-only button becomes a permission check.** The client gates on `owner_id` in 11 places
  (`AchievementsChannelSettings`, `ChannelMenu`, `DeadlockChannelSettings`, `InviteDialog`, `MemberMenu`,
  `ServerInvites`, `ServerMembers`, `ServerMenu`, `ServerSettings`, `lib/builds.ts`, `lib/state.ts`). They switch to one
  selector, `can(state, serverId, perm)`, computed from state the client already has (owner, roles, member role ids).
  Buttons for permissions you lack are hidden, not disabled. **My call:** a friend shouldn't see a wall of greyed-out
  admin actions. The server stays the authority (403 with words if a stale client tries).

## @role mentions (#199)

### Sending

- Typing `@` offers members **and** mentionable roles (roles after people, with their colour dot). Picking a role
  inserts `@Raid team` into the text.
- The client sends the ids it picked: `SendMessageRequest.role_mentions: Vec<RoleId>` (new, optional). **My call:**
  role names have spaces and can clash with usernames, so the server doesn't parse role names out of text; the
  autocomplete is the only way to ping a role. The server accepts an id only if:
  - the role is in this channel's server, is not Everyone, and
  - it is mentionable, or the sender has Manage roles, and
  - the text contains `@<role name>` (so a ping can't be hidden in an innocent-looking message).
  Others are silently dropped (the message still posts).
- **Who is pinged:** every member holding the role when it's sent, minus the author and anyone who has blocked the
  author (the existing block rules). Someone mentioned by name **and** by role counts as mentioned by name.
- **Edits never add role pings.** **My call:** pinging by editing an old message is a spam path, and today's edit
  handler (`messages/routes.rs:823`) never touches mentions either.
- Rate limit: one role ping per role per server per 30 s per sender; a role with more than 25 holders needs Manage
  roles to ping. **My call,** numbers to tune; a friend server will never hit them.
- Old clients see `@Raid team` as plain text and are not alerted (see Back-compat).

### Storing

- `message_role_mentions (message_id, role_id)`: which roles the message pinged (for rendering and for
  `Message.role_mentions`). Purged with messages (`servers::purge::messages` gets one more table).
- `mentions` gains `role_id TEXT NULL`: a row per pinged person as today, with the role it came through. `NULL` = by
  name (or a reply's ping, `explicit = 0`). No foreign key: deleting a role leaves old pings as role pings.
- `Message` gains `role_mentions: Vec<RoleId>` (skipped when empty). `Message.mentions` stays **people pinged by
  name only**, so every existing client rule ("mentioned = `mentions.includes(me)`") keeps meaning "by name".

### The role-pings switch (the point of #199)

A new per-person setting next to the notification level, per server and per channel:

> **Role pings:** *Alert me* (default) · *Treat as a normal message*

- Stored in `notification_prefs` as a new column `role_pings TEXT CHECK (role_pings IN ('on','off'))`, `NULL` = the
  default: a channel follows its server, a server is `on`. Same row, same "drop the row when empty" rule
  (`dms/routes.rs:742`).
- New route `PUT /role-pings` `{ target_kind, target_id, on: Option<bool> }` (`None` = back to the default). **My
  call:** a separate route rather than a new field on `PUT /notify-levels`, because an older client sending that
  request without the field must not reset it.
- Event `RolePingsChanged { user_id, prefs }` to your own sessions (as `NotifyLevelsChanged`), and `role_pings` in
  Ready.

What it does, in one rule: **a role ping you have switched on counts exactly like a mention by name; one you have
switched off counts exactly like an ordinary message.**

| Your level | Role pings on | Role pings off |
|---|---|---|
| All messages | alerts; mention badge; inbox item | alerts (it's a message); no mention badge; no inbox item |
| Only @mentions | alerts; mention badge; inbox item | silent; unread dot only |
| Nothing | silent; mention badge; inbox item (as a name mention is today) | silent; unread dot only |
| Muted | alerts (a mute lets mentions through) | silent; unread dot only |

Personal @mentions are never affected by the switch. That separation is the whole ask: Discord ties role suppression
to @everyone; here they are independent.

Where it is applied:

- **Client alert** (`shouldAlert`, `lib/conversations.ts:136`): `mentioned = mentions.includes(me) || (rolePingsOn &&
  role_mentions ∩ myRoles ≠ ∅)`. `myRoles` is current state: someone who lost the role after the send isn't alerted
  for it later; harmless.
- **Mention counts** (`reads.rs:131`) and **inbox items** (`inbox/mod.rs:43`): one more predicate, "`mn.role_id IS
  NULL` or role pings are on for this channel/server", written the way the inbox already looks up mutes in
  `notification_prefs`. Switching it updates badges through the existing read-state republish.
- The mention **highlight** in chat (the message's tint) follows the same rule, so a switched-off role ping looks like
  an ordinary message too.

**Later:** per-role switches ("mute @Raid team pings, keep @Movie night"). The column would become a small table
`role_ping_prefs (user_id, role_id, on)`; the table above doesn't change. Kept out of v1 (Open question 4).

## Gateway events

All server-scoped (members of the server only, #80): add them to `Event::server_scope`
(`protocol/src/gateway.rs:1095`). Absolute state, published in commit order under `hub.in_order()`, as the codebase
does for layouts and emoji.

| Event | Carries | When |
|---|---|---|
| `RolesChanged { server_id, roles: Vec<Role> }` | the server's whole role list (≤ 50) | create, edit, delete, reorder |
| `MemberUpdated` (existing) | `Member` with its new `role_ids` | a role given or taken |
| `RolePingsChanged { user_id, prefs }` | your role-ping prefs | your own sessions only (`only_for`) |

- `Role { id, name, color, position, hoist, mentionable, permissions, is_default }` (ts-rs exported).
- `Member` gains `role_ids: Vec<RoleId>` (serde default, skipped when empty). `ServerSnapshot` and Ready's server data
  gain `roles: Vec<Role>`.
- Deleting a role: one `RolesChanged`; clients drop it from every member themselves (no per-member flood).
- **Live permission loss**: nothing to push beyond the above. Every gated action is checked at request time; there is
  no permission held in a session (voice moderation, for instance, is per request). The one exception to check is
  anything long-lived granted by a permission: today there is none (voice tokens depend on membership only).

## Protocol and back-compat

- **No protocol bump.** Every addition is an optional field or a new event:
  - old clients skip unknown event types (`client/src-tauri/src/gateway.rs:626` drops a frame it can't parse);
  - unknown fields on `Member`, `Message`, `Ready` are ignored (no `deny_unknown_fields` in `protocol/`);
  - `role_mentions` absent from an old client's send = no role pings.
- **What an old client gets wrong, and why that's acceptable:**
  - it shows owner-only buttons by `owner_id` and hides them from a delegated moderator: the moderator updates. The
    owner's buttons still work.
  - it shows plain members buttons that a role change has now forbidden: the server answers 403 with words.
  - no role colours or groups in the member list.
  - role pings never alert it (it only checks `Message.mentions`). This is the safe direction: an old client can't
    ignore a switch it doesn't know, so it errs on "quiet". Badge counts come from the server and are right anyway.
- If the owner wants old clients gone first, raising the server's minimum version is the existing tool
  (`min_client_version.rs` tests, close 4005). Not needed for correctness.

## Test plan

Server (integration tests in `server/tests/`, the existing harness in `tests/common`):

1. **Upgrade is a no-op** (`roles_upgrade.rs`): load a pre-0095 database, migrate, then replay the whole "Who may do
   what" table for owner / member / outsider and assert the same answers as before (row 5 is the only one allowed to
   differ, for the owner). Migration guard refuses a non-empty `roles` table and foreign keys on.
2. **Permission matrix** (`permission_matrix.rs`, modelled on `access_matrix.rs`): every gated route lists the bit it
   needs; for each, a member **without** it gets 403, **with** it gets success, an outsider gets 404. A
   `every_write_is_classified` test reads every registered route and fails for one that is neither gated nor listed
   as ungated, so a new route can't skip the question.
3. **Hierarchy**: can't grant a bit you lack; can't edit/give/take a role at or above your top role; can't remove,
   ban or de-role the owner or a peer; the owner can do all of it. Reordering can't lift a role above your own.
4. **Races**: a role taken away between the early check and the write transaction refuses the write (the
   `channel_delete_race.rs` pattern); two reorders: the second is refused or applies whole.
5. **Lifecycle**: leave, removal and ban drop roles; rejoin has none; deleting a role removes it from members and
   leaves old pings counted as role pings; deleting and restoring a server keeps its roles; purge removes them.
6. **Events**: `RolesChanged` and `MemberUpdated` reach members only (never outsiders), in commit order; Ready and
   `ServerJoined` carry roles.
7. **Role mentions**: an unmentionable role is dropped unless the sender has Manage roles; a role id from another
   server is dropped; an id whose `@name` isn't in the text is dropped; the author and blockers aren't pinged; name +
   role = by name; edits don't add pings; the rate limit.
8. **Role-pings switch**: badge counts and inbox items for each row of the table above, server- and channel-level,
   channel falling back to server; switching republishes read states.

Client (vitest, `client/ui/src/lib/*.test.ts`):

- `can()` selector against fixtures (owner, Everyone only, stacked roles).
- `shouldAlert` for every cell of the role-pings table, plus "mentioned by name and role".
- Member-list grouping by hoisted role; name colour = most senior coloured role (fixture already exists in the
  name-style tests).
- Headless Playwright pass over Server settings › Roles (create, colour, switch, give to a member) once the designer's
  screens land.

## Recommendation: v1 and later

**v1 (one milestone, behind no flag):**

- The model, migration, `perms_in` / `require_perm`, all existing checks moved onto it with identical defaults.
- The 11 permissions, the tiny hierarchy, role CRUD + assignment, events, Ready.
- Client: Roles tab, member menu and quick card role editing, `can()` gating, role colours, hoisted groups.
- `MODERATE_CHAT`'s new power: delete others' messages.
- #199: @role mentions and the per-server / per-channel role-pings switch.

**Later (each its own issue when this is queued):**

- Private channels (role allow-list), with an access-matrix extension.
- Per-role ping switches.
- @everyone / @here, deciding with the owner whether they share the role-pings switch or get their own.
- Timeouts; an audit log of moderation actions (who removed, banned, deleted whose message); role icons.
- A QOTY permission, if ever needed.

## Open questions for the owner

1. **Delete others' messages.** OK for the owner (and Moderate chat holders) to gain this? It's the one thing that
   isn't "nothing changes".
2. **Should the Everyone defaults narrow anything on upgrade?** The design keeps today's openness (any member can
   delete channels, rename the server, server-mute anyone). The protocol comments suggest name/icon/banner were meant
   to be owner-only; flipping `EDIT_SERVER` off by default is a one-number change if you want it.
3. **Mute vs role pings.** In the table, a muted server still alerts for role pings that are switched on (they count
   as mentions, and a mute lets mentions through). Or should a mute silence role pings regardless?
4. **Per-role ping switches** in v1, or is per server / per channel enough to start?
5. **Who sees the Roles tab**: everyone read-only (design) or only role managers?
6. **Private channels**: wanted soon enough to design now, or genuinely later?

## Build order and sizes

| Step | What | Size |
|---|---|---|
| 1 | Migration 0095 + protocol `Role`, `Perms`, `RoleId`; `access::perms_in` / `require_perm` / `perm_in` / `outranks`; the five owner copies folded into one; every gated check moved; upgrade no-op test + permission matrix test. Behaviour identical. | M |
| 2 | Role routes (`POST/PATCH/DELETE /servers/{id}/roles`, `PUT /servers/{id}/roles/order`, `PUT/DELETE /servers/{id}/members/{user}/roles/{role}`), hierarchy, caps, events, Ready/snapshot. | M |
| 3 | Client state + `can()` selector; replace the 11 `owner_id` gates; role colours into `roleColors`; hoisted member list. | M |
| 4 | Client: Server settings › Roles, role editor, member menu / quick card role editing (structure first; visuals when the designer delivers). | M-L |
| 5 | Moderate chat: delete others' messages (server route + message menu item). | S |
| 6 | #199 send path: `role_mentions` on send, `message_role_mentions`, `mentions.role_id`, autocomplete + rendering, rate limit. | M |
| 7 | #199 switch: `notification_prefs.role_pings`, `PUT /role-pings`, event, `shouldAlert`, mention-count and inbox predicates, settings UI. | S-M |

Steps 1-2 can merge and deploy before any client work: they change nothing anyone sees. Steps 6-7 need step 2 and are
independent of 3-5.

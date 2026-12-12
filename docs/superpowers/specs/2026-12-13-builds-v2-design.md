# Builds v2: tags, version history, per-game fields (#624, #625, #626)

Status: design, for the owner to review. Not approved yet. Follows `2026-11-24-builds-channel-design.md` (the "builds
spec" below), whose non-goals (§1) and deferred list (§8) parked all three. Written from `origin/develop` as of
2026-12-13 (builds up to #644, the cover thumbnail, and #786, the sort cursor).

## Why

The builds spec named three problems: builds get messy, people are lazy, and games patch. v1 fixed the first two well
enough. These three issues are what is left:

- **#624 tags.** The game is the only way to slice a channel. Inside one game the group wants "boss", "farming",
  "PvP", "endgame", "beginner" and character names ("Bunny", "Haze"). Today that lives in the title or the notes,
  where search finds it but the panel can't count it or filter by it.
- **#625 version history.** "Games patch" is the third problem in the builds spec. Today an edit replaces the build,
  so the author either overwrites the old loadout (and loses it) or posts a second build (and we're back to telling
  old from new by date). Neither is good.
- **#626 per-game fields.** Item slots and stats as real fields rather than free text. This is the big one, and this
  doc's honest answer is "not yet, do something smaller" (section 3).

## How builds work today (what this builds on)

Facts from the code, so the design below fits it:

- A build is a `messages` row in a `builds` channel plus a `builds` row keyed by `message_id`
  (`server/migrations/0082_builds.sql:75`). Screenshots are the message's attachments, in `position` order. Comments
  are thread replies. Favourites are `build_favourites` (0083). The cover is `builds.cover_id` (0094), an attachment
  id, `ON DELETE SET NULL`.
- **Search** has no triggers of its own: the message's `content` is the build as plain text, made by
  `render_content(title, game, link_title, notes)` (`server/src/builds/mod.rs:157`), and the message search index
  (FTS5, `unicode61`, `0011_search.sql:26`) indexes it. Three places call it: create (`routes.rs:139`), edit
  (`routes.rs:519`) and the link unfurl that fills the title later (`unfurl.rs:138`).
- **List** (`GET /channels/{id}/builds`, `routes.rs:335`): filters `game`, `archived`, `q` (FTS), `favourite`, a
  `sort` (newest, updated, comments, title) and a keyed cursor (#786). Query strings go through axum's `Query`
  (serde_urlencoded), which can't read a repeated key into a list.
- **Facets** (`GET /channels/{id}/builds/facets`, `archive.rs:484`): `total` and per-game counts, following
  `archived` and `q`. They don't follow the selected game (nothing else to count yet) or `favourite`.
- **Edit** (`PUT /builds/{id}`, `routes.rs:426`): author only, and it **replaces every field**. Fields added since v1
  are optional with "absent means keep" (`game` #618, `cover` #644), so an older client's edit doesn't wipe them.
  Anything new here must follow that rule.
- Screenshots removed by an edit are detached and their objects deleted at once
  (`attachments::set_message_files`, `attachments/mod.rs:578`, then `remove_objects`, `:680`).
- Images are converted to WebP (quality 90, longest side 4096) on the sender's machine before upload
  (`client/src-tauri/src/attachments/prepare.rs:13`).
- The client keeps one feed per filter (`buildFeedKey`, `client/ui/src/lib/builds.ts:99`) and places live events into
  matching feeds with `matchesBuildFilter` (`builds.ts:106`). The right panel is `BuildsPanel.svelte` on top of the
  shared `GameFilterPanel.svelte` (also used by clips).
- Chat messages already have an edit history (#301, `server/src/messages/history.rs`): `message_edits`, newest 20
  kept (`MAX_EDIT_VERSIONS`, `protocol/src/rest.rs:2658`), `GET /messages/{id}/edits`, and `EditHistoryDialog.svelte`.
  **Build edits don't use it**: `edit` writes `messages.content` directly and never calls `history::record`. A build is
  a `normal` message, so `GET /messages/{id}/edits` on one answers with just its current text.
- The Tauri core ignores gateway frames it can't parse (`client/src-tauri/src/gateway.rs:626`), so a new event type is
  safe for older clients.

---

## 1. Tags (#624)

### What it looks like

- **Form.** A **Tags** field under Game in the full form (add and edit). Type a tag and press Enter or comma; it
  becomes a removable token. A dropdown suggests this channel's tags, most used first, filtered as you type. Not in
  quick add (the anti-goal: nothing beyond paste + Enter).
- **On a build.** Tags show as plain muted text, `#boss  #farming`, never pills (the owner's rule for the game caption
  and the filter: "never a pill", "no filter pills"). On a card: one line under the title, cut with "…" when it
  doesn't fit. On a list row: after the meta line. On the build page: under the meta line. Clicking a tag on the
  build page filters the browse view by it.
- **Right panel.** A **Tags** section under Games: each tag used in the current view with its count. Click to
  select, click again to clear; several can be selected. The top 12 show, then "Show all (N)". A "Clear" link when any
  are selected.
- **Header.** When tags are selected, the header's title reads `The First Descendant · #boss #farming`, so the filter
  is visible with the panel closed.

```
 ┌ header: The First Descendant · #boss   (14)  [search]  [Gallery|List]  [+ Add build]  [▥] ┐
 │ ┌────────┐ ┌────────┐ ┌────────┐                               │ GAMES                     │
 │ │  img   │ │  img   │ │  img   │                               │  All games          41    │
 │ │THE FIRST│ │THE FIRST│ │THE FIRST│                              │  The First Descendant 14 │
 │ │Raven…  │ │Bunny…  │ │Haze…   │                               │ TAGS                Clear │
 │ │#boss … │ │#boss #… │ │#boss   │                               │ ✓ boss              14    │
 │ └────────┘ └────────┘ └────────┘                               │   farming            6    │
 │                                                                 │   bunny              3    │
 └─────────────────────────────────────────────────────────────────┴───────────────────────────┘
```

### Options

| | Scope of the tag list | Registry table | Pros | Cons |
|---|---|---|---|---|
| **A** | Per server, like games | `build_tag_names` (id, server, name, key) + `build_tags` (build, tag id) | One list across channels; rename is one row | Create/rename/delete endpoints, events, Ready payload, a manage UI. Tags no build uses linger, as games do |
| **B** | Per channel | Same, keyed by channel | Suggestions only from this channel | Same weight as A |
| **C** | Per channel, **no registry**: the list is "tags used on live builds here" | `build_tags` only (build, key, name) | No create/delete flow, no new event, a tag vanishes when nothing uses it, nothing to put in Ready | Rename is an UPDATE over rows (rare; an owner action later) |

**My call: C.** A friend group with one or two builds channels per server doesn't need a managed vocabulary, and a
registry would need a UI nobody will maintain. Per channel because the panel counts are per channel anyway and
"boss" in a Deadlock channel and a gacha channel needn't share spellings. Ctrl+K can still match a tag across
channels by its key.

### Data model (migration 0095)

```sql
CREATE TABLE build_tags (
    message_id TEXT NOT NULL REFERENCES builds(message_id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,   -- name_key(name): lowercased, inner whitespace collapsed
    name       TEXT NOT NULL,   -- as shown
    position   INTEGER NOT NULL,
    PRIMARY KEY (message_id, key)
) STRICT, WITHOUT ROWID;
CREATE INDEX build_tags_channel ON build_tags(channel_id, key, message_id);
```

A new table only: nothing copied or rebuilt; rollback is "leave it" (an older server never reads it). Referencing
`builds(message_id)` covers both a build's delete (its `builds` row goes, `archive.rs:253`) and a purge, as
`build_favourites` does.

### Rules

- **Who:** the author, as part of an edit (builds spec §5.1: only the author edits). **My call.** Crowd tagging is an
  open question below.
- **Limits:** at most **8** tags per build; a tag is 1 to **24** characters after trimming; letters, digits, spaces,
  `-`, `+`, `'` and `.` only (so no `,` or `#`, which the input and the query string use). Duplicates by key are
  dropped silently. At most **200** distinct tags per channel: a new tag past that is refused ("This channel has too
  many tags").
- **Spelling snaps to the channel's.** Saving `pvp` where the channel already has `PvP` stores `PvP`. One spelling per
  tag per channel, with no registry to keep it. (The first spelling wins; renaming is later.)
- Tags carry over when a build is archived; archived builds count in the panel only with Show archived on, as games do.

### Filtering, facets, search

- **List:** `GET /channels/{id}/builds?tags=boss,farming` (keys, comma-joined, because `Query` can't read repeats).
  Several tags are **AND** (each narrows): **my call**, it's what "boss + farming" means, and OR across tags is rarely
  what someone clicking a second tag wants. SQL: `b.message_id IN (SELECT message_id FROM build_tags WHERE channel_id
  = ? AND key IN (…) GROUP BY message_id HAVING COUNT(*) = n)`.
- **Facets:** `BuildFacets` gains `tags: Vec<TagCount { key, name, count }>` (most first, then by key, at most 50).
  The facets request gains `game` and `tags`. Each facet counts **with every other filter applied but its own**:
  game counts follow the selected tags; tag counts follow the selected game and the other selected tags. So a number
  always means "what clicking this shows". Selected tags with a zero count still show (as the picked game does in
  `GameFilterPanel`).
- **Search:** `render_content` gains the tags as one line (`boss farming`). FTS then finds a build by its tag with no
  new index, and the panel's counts under a search keep working. All three callers pass the tags (the unfurl one
  reads them from `build_tags` in its write). No backfill: no build has tags before this ships.
- **Ctrl+K:** `builds: #boss` (and `builds: tfd #boss`) filters by tag key across servers. `GET /builds/search` gains
  `tag`. Without `#`, a tag still matches as a word through FTS.
- **Client:** `BuildFilter` gains `tags?: string[]` (keys, sorted). `buildFeedKey` includes them; `matchesBuildFilter`
  checks every selected key is on the build. The client's key function mirrors `quotes::name_key` (lowercase,
  collapse whitespace). Remembered per channel on this device like the game, Gallery/List and sort.

### Protocol and back-compat

- `Build` gains `tags: Vec<String>` (names, in order) with `#[serde(default, skip_serializing_if = "Vec::is_empty")]`
  and optional in TypeScript, as `cover` was done.
- `CreateBuildRequest` gains `tags: Vec<String>` (default empty).
- `UpdateBuildRequest` gains `tags: Option<Vec<String>>`: **absent keeps the tags** (an older client's PUT must not
  wipe them), `Some([])` clears them.
- `BuildFacets.tags` defaults to empty. A new client that gets facets without a `tags` key (an older server) hides
  the Tags section and the form's Tags field (feature detection, no version check).
- Older clients ignore `tags` on a build (serde ignores unknown fields; TS has it optional). No new gateway event:
  tag changes ride on `MessageUpdated`.
- Tauri core: `list_builds`, `build_facets` and `search_builds` (`client/src-tauri/src/builds.rs`) pass the new
  parameters through.

### Extras (small, separate PR)

- **Bulk tag** in the selection bar (`BuildsSelectBar.svelte`): "Add tag…" / "Remove tag…" over selected builds,
  only those the caller authored (as bulk archive skips others). `POST /channels/{id}/builds/tag-many`
  `{ message_ids, add: [..], remove: [..] }` → `BuildsBatchResult`. This is how an existing pile of builds gets tagged
  without opening each.

### Tests

- Server (`server/tests/builds_tags.rs`): create with tags; edit sets, reorders and clears; an edit without `tags`
  keeps them; limits (9 tags, 25 chars, a comma, a blank tag) are 400; duplicate keys collapse; spelling snaps to the
  channel's existing one; the 201st distinct tag is refused; list `tags=a` and `tags=a,b` (AND); facets per tag follow
  the game and other tags, and a game's count follows the tags; FTS finds a build by a tag and the content line is
  right after create, edit and unfurl; search route's `tag` across two servers only returns readable channels;
  another person can't change tags (403); delete removes the rows; migration 0095 runs on a 0094 database.
- Unit: `render_content` with tags; the tag cleaner.
- Client: the form's token input (Enter, comma, backspace removes the last, suggestions most-used first, the limit
  message); card and row show `#tags` as text and cut long lines without overflow; panel selection, counts, "Show
  all", Clear; `matchesBuildFilter` with tags; `buildFeedKey` differs by tags; an old-server facets response hides
  Tags; Ctrl+K `builds: #boss` parsing in `quickBuilds.ts`.

---

## 2. Version history (#625)

### What it looks like

- The build page's meta line, "alex · saved 3 Nov · updated 2 Dec", gains **"· 3 earlier versions"** as a link when
  there are any. It opens a **History** dialog.
- **History dialog:** a list down the left, newest first: "Now", then each earlier version with its date and its
  "what changed" note if one was given ("Season 3 patch: swapped reactor"). The right shows the picked version **as a
  diff against the one after it** (the change it made), with a toggle "Compare with now".
  - Title, game, link: shown only when changed, as `old → new`.
  - Tags: added `+#pvp` and removed `−#boss`.
  - Notes: a line diff, removed lines struck in red tint, added lines in green tint, unchanged lines collapsed to
    "… 12 unchanged lines" past 3 of context.
  - Screenshots: "+1 screenshot, −2 screenshots". With screenshot retention (option C below) these become thumbnails.
- **Restore** (author only), on any earlier version: opens the Edit form filled with that version's fields and a
  banner: "Restoring the version from 2 Dec. Check it and Save." Saving is an ordinary edit, so a restore is itself
  versioned and nothing is lost. **My call:** no restore endpoint, the form is the restore; it reuses every check and
  shows the author what they're about to save.
- **"What changed" note:** an optional one-line field at the bottom of the Edit form only ("What changed? e.g. patch
  1.4 changes", at most 120 characters). Never required. This is what turns "games patch" into a readable history.

### What's snapshotted (options)

| | Snapshot | Storage | Restore | Effort |
|---|---|---|---|---|
| **A** | Reuse `message_edits`: just the rendered `content` text | Free (exists) | Impossible: title, notes and game are one blob | S: one call plus setting `edited_at` |
| **B** | A `build_versions` row per edit with every field as JSON: title, game, link url and fetched title, notes, tags, cover, the note, and the screenshots **as a list** (id, name, size) | ~0.2 to 16 KB a version | Every field; screenshots only if still on the build | M |
| **C** | B, and screenshots removed by an edit are **kept** while a version refers to them | B plus the images | Everything | M on top of B |

**My call: B now, C parked behind a real need.** A is a trap: it looks free, but a diff of rendered text can't say
"the game changed" and can't restore anything. C's cost isn't money, it's the attachments pipeline (below).

**Storage, B** (estimates, not measured): notes are at most 4000 characters, so the worst version is ~16 KB of UTF-8
and a typical one is under 2 KB. 20 versions × 500 builds × 2 KB = ~20 MB of SQLite, worst case ~160 MB. In practice
most builds are never edited more than a couple of times.

**Storage, C** (estimates): screenshots are WebP at quality 90, longest side ≤ 4096; a 1440p game screenshot is
probably 0.3 to 1 MB (not measured). If 300 builds each drop one screenshot over their life, that's ~0.1 to 0.3 GB,
cents a month on R2. The real cost is code: a removed screenshot today gets `message_id = NULL` and is deleted at once
(`attachments/mod.rs:578`); the sweep deletes any row with no message after an hour (`sweep.rs`); and the attachment
link route authorises by the message. Keeping them means a new state for an attachment ("retired, held by build
versions"), excluded from the 31 `FROM attachments` reads that assume "on a message = shown", plus a link route for
version shots, plus deleting them when the last version referring to them is trimmed. That's a careful M with a real
risk of a file leak or a wrongly shown file, for a feature nobody has asked for yet.

### Data model (migration 0096)

```sql
ALTER TABLE builds ADD COLUMN change_note TEXT;  -- the current state's "what changed"
CREATE TABLE build_versions (
    id          INTEGER PRIMARY KEY,
    message_id  TEXT NOT NULL REFERENCES builds(message_id) ON DELETE CASCADE,
    snapshot    TEXT NOT NULL,     -- JSON, see BuildSnapshot
    written_at  TEXT NOT NULL,     -- when this state was saved (the create, or the edit that made it)
    replaced_at TEXT NOT NULL      -- the edit that replaced it
) STRICT;
CREATE INDEX build_versions_build ON build_versions(message_id, id);
```

The snapshot is JSON (`BuildSnapshot`, a protocol type with a `v: 1` field) rather than columns, so tags, fields
(section 3) and anything later go in without another migration. The game is stored by id **and** name, so an old
version reads right even if the game is renamed one day. SQLite JSON is never queried, only read whole.

### Rules

- **When a version is kept:** inside `edit`'s transaction, before the UPDATE, the row as it stands is snapshotted,
  unless the edit changes nothing (title, game, link, notes, tags, screenshot list and cover all equal, as #301 skips
  same-text edits). The link unfurl filling in a title or thumbnail is **not** an edit and keeps no version.
- **Coalescing:** an edit within **10 minutes** of the last kept version, by the same author, keeps no new version:
  the one kept at the start of the burst already holds the state before it. **My call:** saving three times while
  fixing typos shouldn't make three versions. The note of the newest edit wins for the current state.
- **Cap:** the newest **20** versions per build (the same `MAX_EDIT_VERSIONS` as chat), oldest trimmed in the same
  transaction.
- **Who sees history:** anyone who can read the channel, as #301 decided for chat ("it was all said in the chat").
- **Who restores:** the author only (only the author edits). The server owner can archive or delete a build, never
  edit it, so never restore it.
- **Delete** removes the versions with the build (`ON DELETE CASCADE` from `builds`; the soft-deleted message keeps
  nothing).
- **Restore and screenshots (B):** the form keeps the build's **current** screenshots, and the banner lists any the
  old version had that are gone ("2 screenshots from that version weren't kept"). A screenshot the old version had
  that is still on the build is put back in the old order.

### API and protocol

- `GET /builds/{id}/versions` → `Vec<BuildVersion>`, newest first, the current state first of all (as `GET
  /messages/{id}/edits` does). `BuildVersion { written_at, replaced_at: Option<String>, snapshot: BuildSnapshot }`.
  `BuildSnapshot { v, title, game_id, game_name, link_url, link_title, notes, tags, cover: Option<AttachmentId>,
  shots: Vec<VersionShot { id, name, width, height, kept: bool }>, change_note }`; `kept` says whether that
  screenshot is still on the build (so the dialog can show its thumbnail through the normal attachment link). 404
  for anyone who can't read the channel. Rate limited like search.
- `Build` gains `versions: u32` (earlier versions; `serde(default)`, optional in TS) and `change_note:
  Option<String>` (optional), for the meta line link and the current note.
- `UpdateBuildRequest` gains `change_note: Option<String>` (≤ 120 characters; absent means none for this edit; it
  describes the new state, so "keep" would be wrong).
- No new gateway event: the count rides on `MessageUpdated`. The dialog refetches when it's open and the build
  updates.
- Back-compat: an older client's edits are versioned like any other (with no note). An older server has no route: a
  new client hides the link when `versions` is absent.
- Also: **stop `GET /messages/{id}/edits` answering for builds** (404 when the message has a `builds` row), so nothing
  ever shows the rendered text as a "version". Today it's harmless (the client never asks for a build) but misleading.

### Tests

- Server (`server/tests/builds_versions.rs`): an edit keeps the previous state with every field; a no-change edit
  keeps none; edits within 10 minutes coalesce (clock via `db::now` override or a written timestamp, whichever the
  test harness already uses); the 21st version trims the oldest; the unfurl filling a title keeps none; the list is
  current-first with `kept` right after a screenshot is removed; a non-member gets 404; delete removes versions;
  `change_note` limits; an old client's PUT (no `tags`, no `change_note`) is versioned and keeps tags;
  `/messages/{id}/edits` on a build is 404; migration 0096.
- Client: meta line shows "N earlier versions" and hides at 0 or when absent; the dialog's diff (title change, tag
  add/remove, notes line diff with context collapsing, screenshot counts); "Compare with now"; Restore opens the form
  filled, with the banner and the missing-screenshot count, and is hidden for non-authors; the note field is only on
  Edit, not on add or quick add; the dialog fits a narrow window (diff wraps, never overflows).
- Unit: the notes line diff (LCS over lines; notes are ≤ 4000 characters, so a plain O(n·m) table is fine).

---

## 3. Per-game structured fields (#626)

### The honest question

The builds spec's anti-goal: "A heavy form that people skip." The group plays a dozen very different games
(The First Descendant, Minecraft modpacks, Wynncraft, Deadlock, Borderlands, Warframe, gacha games). Structured
fields only pay off if someone defines a schema per game and keeps it up to date across patches, and everyone fills
the fields in. The same people describe themselves as too lazy to sort a YouTube link. So the question isn't "how do
we build schemas" but "what do they actually need that tags and notes don't give".

Looking at what "structured" would buy:

1. **A consistent layout** to read (Weapon, Modules, Reactor, …). Notes with a per-game **template** give this.
2. **Filtering by a dimension** (by character, by weapon). **Tags** give this for the dimension that matters most
   (the character), as long as people tag.
3. **Comparison or calculation** (stats, DPS). Nobody has asked, and it needs game data Pulse doesn't have
   (an explicit non-goal of the builds spec).

### Options

| | What | Who defines | Filter | Size |
|---|---|---|---|---|
| **A** | Real per-game schemas: fields of type text, number, choice, multi-choice, link; a table on the build page; choice fields become facets | A schema editor per game (owner or members) | Yes, per field | **L**: schema editor, validation on every create and edit, what happens to old builds when a schema changes, facets per field, search, form generation |
| **B** | **Notes templates per game:** a game can have a markdown template ("**Descendant:**\n**Weapon:**\n**Modules:**\n**Reactor:**"); picking that game in the form with empty notes fills it in | Any member, from the panel's game list | Through tags and search | **S** |
| **C** | Free key/value pairs per build ("Descendant: Bunny"), suggested keys from the same game's other builds, no schema | Nobody | Possible, but values are free text, so counts split on spelling | **M** |

**Recommendation: B, with tags (section 1) as the filter. Keep A parked.** B gives the consistent layout at almost no
cost and adds nothing to the save path: an untouched template is not notes. C looks like a middle ground but gets the
worst of both: more form, and facets that split on "Bunny" vs "bunny build". A is a product in itself; it should only
come back if, after tags and templates have been used for a month or two, the channels show a pattern only fields can
serve (for example, every TFD build tagged with a descendant **and** a weapon, and people asking to filter by both
at once). Templates written as `**Key:** value` lines also make a future migration to A possible: the lines parse.

### B in detail

- **Data (migration 0097):** `ALTER TABLE games ADD COLUMN build_template TEXT` (nullable, ≤ 1000 characters). The
  games table is shared with clips; a nullable column is invisible to them. No rebuild.
- **Who:** any member of the server can set or clear a game's template. **My call:** anyone can already add games to
  the registry, and the group is small. Open question below. The last editor and time are shown in the editor.
- **Where it's edited:** right-click a game in the builds panel's Games list (or its "⋯"): **Build template…**, a
  small dialog with a notes-style text area and a preview. Also reachable from the form: "Edit template" beside the
  "Template from <game>" line.
- **In the form:** when the person picks a game (or a guessed game is kept) and Notes is empty, Notes fills with the
  template and a line under it reads "Template from The First Descendant · Clear". Changing game again with the
  template untouched swaps it for the new game's. Never touches notes someone typed.
- **Quick drops:** notes equal to the game's template (trimmed) are saved as **no notes**, checked on the server, so
  an untouched template never ends a quick drop or fills search with empty labels. **My call:** the server check
  covers every client.
- **Protocol:** `Game` gains `build_template: Option<String>` (`serde(default)`, optional in TS) and comes in Ready
  as games already do (`for_ready`). `PUT /games/{id}/build-template { body: Option<String> }`. New event
  `GameUpdated { game }` to the server's members (older clients drop the unknown frame, `gateway.rs:626`).
- **Tests:** server: set, clear, limit, non-member 403, `GameUpdated` reaches members only, Ready carries it, a build
  saved with notes equal to the template is saved with none and stays a quick drop, notes that differ are kept;
  client: the template fills only empty notes, swaps on a game change only while untouched, Clear empties it, the
  dialog and its preview.

---

## Combined build order

Each step is its own PR, with its own issue comment or issue (per `CLAUDE.md`). Sizes as the repo's labels.

| # | What | Size | Depends on | Notes |
|---|---|---|---|---|
| 1 | **Tags core**: migration 0095, protocol, create/edit, render_content, list `tags`, facets with cross-filtering, form token input, card/row/page text, panel section, header text | **M** | — | Closes most of #624 |
| 2 | **Tags extras**: bulk tag in the selection bar, Ctrl+K `#tag`, search route `tag` | **S** | 1 | Closes #624 |
| 3 | **Version history (B)**: migration 0096, snapshot on edit, coalescing, cap, versions route, meta line link, History dialog with diff, restore-into-form, "What changed" note, 404 on `/messages/{id}/edits` for builds | **M** | 1 (so tags are in the snapshot from day one) | Closes #625 |
| 4 | **Notes templates per game (B)**: migration 0097, route, event, panel dialog, form fill, server "untouched template is no notes" | **S** | — (can go before 3) | Answers #626; re-label #626 as "templates shipped, schemas parked" or close it and open a fresh parked issue for A |
| 5 | Version screenshots kept (C) | **M** | 3 | Parked; only if someone misses an old screenshot |
| 6 | Structured per-game schemas (A) | **L** | 1, 4 | Parked; revisit on the trigger in section 3 |

Rough total for 1 to 4: one M, one M, two S. Steps 1 and 4 are independent and could run in parallel; 3 should follow
1.

Issues to open or update when these merge (the `CLAUDE.md` rule): #624 closed by 2; #625 closed by 3; #626 updated or
replaced as in row 4; new parked issues for step 5, tag rename/merge (owner action), and crowd tagging if the owner
says "later" to it.

## Open questions for the owner

1. **Who can tag?** My call is the author only, like every other field. Letting anyone add tags (not remove others')
   would help a lazy author's pile get sorted by friends. Worth it, or keep "only the author edits"?
2. **Tags as `#text`, not pills.** You've said no pills for the game and the filter. Is muted `#boss #farming` text
   right for tags on cards too?
3. **Several tags selected: AND or OR?** My call is AND.
4. **Hashtags in quick add?** Typing "Raven crit #boss" in quick add could save the tag. It's fast, but a `#` in a
   real title would surprise someone. My call: no, for now.
5. **History visible to everyone?** My call follows chat (#301): anyone who can see the build sees its history.
6. **Keep old screenshots in history (C)?** My call: not now. Say if losing a replaced screenshot would bother the
   group.
7. **Who edits a game's template?** My call: any member, as anyone can add games. Owner only instead?
8. **Structured fields (#626):** happy to park schemas behind templates + tags, with the trigger in section 3?

## Non-goals

- A managed tag registry (create/rename/delete screens), tag colours or icons, tag hierarchies.
- Tags on clips or quotes (the shared `GameFilterPanel` would make it possible later; not asked for).
- Restoring someone else's build, or the server owner editing one.
- A separate "new version" item beside the old build (posting a second build still works for that).
- Version history of comments (they're chat messages and already have #301's edit history).
- Diffing screenshots visually.
- Stat calculators, item databases, importing from build planners (the builds spec's non-goals stand).
- Per-game schemas (option A) in this round.

## Anti-goals

- Any new required field. Tags, the change note and templates are all optional, and quick add is untouched.
- An old client's edit wiping tags (every new field on `UpdateBuildRequest` is "absent means keep", except the change
  note, which only describes the new edit).
- Tag text or a long diff spilling out of its card, row, panel or dialog at any width (the UI-fit rule).

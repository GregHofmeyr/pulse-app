# UI sections review (2026-11-30)

The owner asked for a pass over every menu and screen with text walls, or long flat lists of buttons, toggles or
options, to section them so they read better. No setting is removed and nothing changes what it does.

## How it was surveyed

The visual harness (`just visual`, `client/ui/visual/`) gained three views so these surfaces can be screenshotted
headless with fixture data:

- `view=settings&section=<voice|keybinds|chat|wheels|notifications|privacy|sports|deleted|advanced|about>`
- `view=server&section=<nav label>` (you own the server, so every owner page shows)
- `view=menu&menu=<participant|member|message|conversation>`

Each was taken at 1280 px and 560 px wide. Panes that need live data (Sports, Wheels, a few server feed-channel pages)
show a fixture error in the harness. Those were read from source instead.

## What the survey found, and the fix

| # | Place | Problem | Fix | Done |
|---|-------|---------|-----|------|
| 1 | Settings and Server settings nav, narrow | Below 640 px the nav becomes a row that is clipped by the window: Server settings shows 6 of 18 pages, Settings 7 of 11, and the rest can't be reached. Labels wrap ("Voice / & / Audio"). | The row scrolls sideways, and each label stays on one line. | yes |
| 2 | Server settings nav | 18 pages in one flat list. | Short group labels (Extras, Feed channels, Manage, People), styled like the window title, and a line before Leave / Transfer / Delete (as Settings' Log out). The nav scrolls if the window is short. Labels are hidden in the narrow row. | yes |
| 3 | Person right-click menu in a call (ParticipantMenu) | Up to 20 entries with one line in them: volume, mutes, stream, server voice, nicknames, privacy and Block all run together. Message is lost in the middle. | Lines between groups: profile/message/invites, their sound, their stream, your call controls, server voice, watch party host, nicknames and per-person settings, Block. Message moves under View profile, as in every other person menu. | yes |
| 4 | Person menu (MemberMenu: member list, message author, profile card) | 13 entries with one line. | Lines before the server voice items and before Block. | yes |
| 5 | Message menu | Up to 11 entries, no lines. | Lines between keep (pin, remind, save, forward), edit (history, poll, plan) and the rest (previews, quotes). | yes |
| 6 | DM right-click menu (ConversationMenu) | Invites, Block and Close were mixed into the per-person run. | Invites first, then nickname and per-person settings, then Block, then Close conversation, each group after a line. | yes |
| 7 | Settings › Chat | 7 fields in a row, each with a 2 or 3 line helper. | Groups under headings (Messages, Calls, Plans, F1). Each helper is one short line (with its "This device only" / "Every device" scope); the old detail is the line's tooltip (`data-tip`). The Clip drop helper is cut the same way. | yes |
| 8 | Settings › Voice & Audio | The longest pane: devices, processing, mic test, toggles, two sound lists and the mixer with no headings until "Sounds". | Headings: Devices, Your mic (noise suppression, echo cancellation, clarity EQ, gain control), Mic check, What you hear (even out voices, classic rings). Echo, "Hear yourself" and classic-rings helpers cut to one line, detail in the tooltip. | yes |
| 9 | Settings › Notifications | Three 2-line helpers at the top with no heading; long helpers on Go-live and Do Not Disturb. | A Desktop heading over the first three; every helper one line, detail in the tooltip. | yes |
| 10 | Settings › Privacy (Activity, Game activity, Steam, Deadlock, the people lists) | 2 to 3 line helpers on nearly every switch and list. With Steam linked the Game activity block is a wall. | One-line helpers, detail in the tooltip, for Activity, Game activity, Steam achievements / hours / join, the Deadlock switches, Hide what I'm playing, Games added by hand, Appear offline to and Blocked people. | yes |

A menu's group line is always written before its group. A shared rule in app.css hides a line at either edge of the
menu, and the earlier of two lines that end up next to each other. This covers items that only show some of the time,
like Join game, Block on yourself, or a watch party host.

New shared styles: `.settings-group` (a heading and its fields, 16 px apart) and the menu line rule. Everything else
reuses `.settings-section-title`, `.menu-sep`, `.nav-sep` and the app's `data-tip` tooltip.

## Deferred

- **Sounds and Ringtone pickers (Voice & Audio)**: 12 tall cards, each with a description. A compact picker (a
  `Select`, or one-line rows with the description in a tooltip) would halve the pane. It is a redesign of a control,
  not just sectioning.
- **Volume mixer starts expanded**: five groups open, 20 sliders. Starting them collapsed would change what people
  see first, so it needs the owner's call. Also, the "Stream sounds" group title is cut off ("Stream soun…") at every
  width.
- **Settings nav grouping**: 11 entries. Possible groups are You (Profile, Privacy, Notifications), App (Voice, Keybinds,
  Chat, Wheels, Sports) and System (Recently deleted, Advanced, About). It isn't urgent at this length.
- **Channel menu (9 entries, 2 lines) and Server menu (10 entries, 2 lines)**: these already have lines. Worth another
  look once they grow.
- **Quote line menu (LineMenu)**: up to 7 entries and no lines (award, copy, save, pin, remind, link). It is short,
  but it could split into "this line" and "the whole quote".
- **Volume mixer intro and Sounds footer lines**: these could be cut to tooltips like the others.

## Follow-up (#754, #756)

- Sounds and Ringtone are one-line picks, as many to a row as fit (one or two at the narrowest), the ▶ preview first in
  each; a pick's description is its tooltip (and still read out to a screen reader).
- The Settings nav is in three groups: You (Profile, Privacy, Notifications), App (Voice & Audio, Keybinds, Chat,
  Wheels, Sports) and System (Recently deleted, Advanced, About), labelled as Server settings' nav.
- The quote line menu: this line (award, Save image, link a name), a line, then the whole quote (Copy, Pin, Remind me).
- The Volume mixer intro and the Sounds footer are an (i) after their heading, the text in its tooltip (`.info-tip`).
- The harness has `view=menu&menu=line`.

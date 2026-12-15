// The patch notes shown from the title bar (#207), with the release before collapsed beneath them (#235: two releases
// can land before someone opens the notes). At each release:
//   1. move the current notes to previous: replace the whole `previousPatchNotes` object with `patchNotes` as it
//      stands (its version and all; the older notes drop off);
//   2. `just bump-version X.Y.Z` (it only touches `patchNotes`), then write the new notes in `patchNotes`.
// A new `id` brings the dot back on everyone's icon until they open the notes once. Empty sections are left out of the
// dialog; the previous release shows only its New / Bug fixes / Quality of life (its roadmap and sign-off are stale).
// The repository is public, so no friends' names (or anything else private) go in here.

export type PatchNotes = {
  /** Unique per release; what "seen on this device" is remembered by. */
  id: string
  /** The app version these notes are for: `[workspace.package] version` in Cargo.toml (`just bump-version` sets both). */
  version: string
  /** The release date as people read it. */
  date: string
  new: string[]
  fixes: string[]
  qol: string[]
  /** Coming soon (#224): a light roadmap, not a promise. Up to 5 bullets; more are cut off. Optional, hidden when empty. */
  soon?: string[]
  /** The sign-off at the bottom; may hold a line break. */
  message: string
}

export const patchNotes: PatchNotes = {
  id: '0.2.31',
  version: '0.2.31',
  date: '15 December 2026',
  new: [
    'Builds: copy a build\'s link and it shows as a card in chat',
    'Builds: pick one of a build\'s screenshots as its thumbnail',
    'Builds: tag your builds and filter by tags, or search for one with Ctrl+K',
    'Builds: each game can have a notes template that new builds start from',
    'Drag a DM category\'s heading to reorder your categories',
    'Hide channels you don\'t use: they move to a Hidden group at the bottom of the list',
  ],
  fixes: [
    'After a reconnect, voice waits for stalled audio and video to settle before picking them up again',
    'Quitting Pulse shows you offline to everyone straight away',
  ],
  qol: [
    'A stream\'s live preview keeps its quality label readable over bright video',
    'Connecting to the server sends much less data, so you\'re in sooner on a slow connection',
    'Your inbox and unread mentions load faster',
  ],
  message: 'Builds get tags, templates, cards and thumbnails 💜',
}

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.30',
  version: '0.2.30',
  date: '10 December 2026',
  new: [
    'Conversations slide to the top as messages arrive, and people slide between Online and Offline',
    'The stream mini-preview has its own mute button',
  ],
  fixes: [
    'Stopping all your streams no longer sharpens one of them for a moment on its way out',
    'A stream\'s right-click menu in full view\'s bar closes when that stream leaves the bar',
    'Full view\'s bar lists streams in the same order as the call',
  ],
  qol: [
    'Editing a message opens and closes the edit box smoothly instead of jumping the chat',
    'Switching servers, or between your DMs and a server, fades the channel list in',
    'The app fades in when you sign in',
  ],
  message: 'The last of the smoothing, plus some stream polish 💜',
}

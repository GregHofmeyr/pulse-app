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

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.29',
  version: '0.2.29',
  date: '9 December 2026',
  new: [
    'Dialogs, menus and popovers close smoothly now: they shrink back into what opened them instead of vanishing',
    'Things you remove shrink away and the rest close the gap: builds, clips, pins, saved and scheduled messages, settings lists',
    'Channel and DM categories open and close row by row',
    'Switching channels, settings sections and panel tabs settles in instead of cutting, and the picked tab slides across',
    'Starring a build flies it into Favourites. Stars, awards and mention counts give a little bounce',
  ],
  fixes: [],
  qol: [
    'The builds filter panel slides in from the side',
    'Plans, polls and wheels grow out of the + and shrink back into it',
    'Errors, notices and warnings open smoothly instead of popping in',
    'Pictures and avatars fade in as they load',
    'Messages and clips you delete close up their space',
    'Call notices (muted, echo, quiet mic) slide in above the call card',
  ],
  message: 'The whole app got smoothed out ✨\nTell us if anything feels slow or off 💜',
}

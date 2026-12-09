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

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.28',
  version: '0.2.28',
  date: '8 December 2026',
  new: [
    'Watch up to four streams at once: they all play side by side in the call, with sound',
    'Click a stream to focus it: the other streams keep playing in the bar underneath, then everyone in the call. Click one to switch',
    'Watch more streams straight from that bar without leaving the one you\'re focused on',
    'Hide the bar to make the focused stream bigger (the hidden streams keep playing)',
    'Every stream has its own mute button, and unmuting brings back the volume it had',
    'Everything moves now: images grow out of the message and shrink back, panels slide in from their side, the profile card unfolds from the avatar you clicked',
    'New messages rise into place, new reactions slide in, and a reaction getting another tap gives a little bounce',
  ],
  fixes: [],
  qol: [
    'Full screen stays on when you switch to another stream',
    'Stop the stream you\'re focused on and Pulse moves you to the next one you\'re watching',
    'The mini-preview shows the stream you were focused on, with "+2" for the others. Its ✕ stops them all',
    'At four streams, Watch tells you which stream it will stop to make room',
    'A stream grows out of its tile when you focus it, and the bar\'s streams rise in underneath',
    'Toasts and the mini-preview slide in from their corner. Reduce motion (or going live) turns all of it off',
  ],
  message: 'Squad streams night 📺📺 and everything got smooth ✨\nTell us how it runs with four 💜',
}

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
  id: '0.2.26',
  version: '0.2.26',
  date: '3 December 2026',
  new: [
    'Forward a build to a chat: it shows as a card that opens the build\'s page',
    'Skill Issue badge: edit the same quote three times in two minutes. We see you',
    'If voice can\'t fix itself, a "Can\'t hear someone? Rejoin" button shows up',
  ],
  fixes: [
    'A new build shows up in the builds list straight away, even while you\'re searching',
    'In the forward picker the build\'s title is no longer hidden behind the search bar',
    'Animated profile pictures and banners on cards play on hover on Linux',
    'The launch animation is quicker, and still plays if you click away',
  ],
  qol: [
    'Much less text everywhere: explanations moved into small ⓘ tips you can hover',
    'Every on/off setting looks the same: name on the left, switch on the right',
    'Buttons, tabs, titles, labels and error messages look the same across the app',
    'Tabs that switch a panel share one look; picked options share another',
    'Go Live\'s resolution and frame rate are quick pill buttons, and the arrow keys work in every row of pills',
    'Dialogs close one way: Cancel, or the X when there\'s no Cancel',
    'Video controls are easier to read over bright streams and clips',
    'One loading spinner, one unread count and one LIVE badge everywhere',
    'The volume mixer opens with only Calls expanded',
  ],
  message: 'Less reading, more Pulse ✨\nThanks for testing, keep the reports coming 💜',
}

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.25',
  version: '0.2.25',
  date: '1 December 2026',
  new: [],
  fixes: [
    'Profiles open smoothly on Linux: name effects, animated banners and avatars play for a few seconds, then rest. Hover to play them again',
    'Speaking rings on Linux stay lit but still while someone talks, so voice uses far less CPU',
    'In a narrow window the call buttons fit and click where they look, and Go Live turns into an icon',
    'The side columns make room in a small window, so the voice stage never gets squeezed',
    'Invite cards shine for a moment, then rest',
  ],
  qol: [
    'F1, Sports and the Podium Prophet and Squad Win badges are gone, to keep Pulse focused',
  ],
  message: 'Smoother on Linux 🐧\nAnd a tidier Pulse',
}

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
  id: '0.2.27',
  version: '0.2.27',
  date: '8 December 2026',
  new: [
    'Voices are louder and clearer: everyone is heard at a fuller, more even level',
    'Your mic now evens out your own voice before it\'s sent, so you sound right from your first word',
    'Harsh "s" sounds are softened (part of Voice clarity EQ)',
    'Type recent: in the quick switcher (Ctrl+K) to see your newest mentions, replies and messages',
  ],
  fixes: [
    'Bug reports name the mic you picked in Settings, even when you\'re not in a call',
    'A recorded mic sample remembers which mic and settings it was made with',
  ],
  qol: [
    'Automatic gain control is now on for everyone. You can still turn it off in Voice settings',
    'Voice clarity EQ trims boominess more and adds a touch more clarity',
    'Input gain is now a small trim: Pulse sets how loud you\'re sent',
  ],
  message: 'Louder, clearer voices 🎙️\nTell us how everyone sounds 💜',
}

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.26',
  version: '0.2.26',
  date: '3 December 2026',
  new: [
    'Forward a build to a chat: it shows as a card that opens the build\'s page',
    'The Skill Issue badge can now be earned. How? Figure it out 😏',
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

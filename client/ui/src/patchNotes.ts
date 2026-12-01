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
  id: '0.2.24',
  version: '0.2.24',
  date: '1 December 2026',
  new: [
    'A "you sound quiet" hint in voice, with a one-click button to turn on auto gain',
    'An "echo detected" hint when your mic is picking up your speakers',
    'Bug reports can include your mic sample from Voice settings (only if you tick it), so we can hear what went wrong',
    'Put your pinned DMs in your own order: drag them, or Move up / Move down in their menu',
    'Squad Win badge: win Deadlock matches alongside people from your servers. A slow burn all the way to Mythical',
    'Right-click a person anywhere for their menu, including in who reacted to a message',
    'Builds: sort the list, forward comments, and play in the pop-out. A build\'s author can remove comments on it',
  ],
  fixes: [
    'Voice heals itself: if someone\'s audio stalls, Pulse quietly reconnects you',
    'Deafening stops downloading everyone\'s audio, streams you\'re watching included',
    'Unwatching and quickly rewatching a stream plays its sound again',
    'Going live uses less CPU',
    'Menus and pop-ups are no longer cut off at the edge of a panel',
    'A screen that hits an error can no longer freeze the window',
  ],
  qol: [
    'Long settings pages and menus are split into sections, with shorter help text',
    'The Settings list is grouped, and the Sounds and Ringtone pickers are more compact',
    'Keyboard focus no longer gets stuck on hidden controls',
  ],
  message: 'Voice that looks after itself 🎧\nPlus a pile of polish',
}

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.23',
  version: '0.2.23',
  date: '30 November 2026',
  new: [],
  fixes: [
    'Speaking rings rest while Pulse is in the background, so voice uses less CPU while you game',
    'Pulse no longer wakes up on every mouse move unless you\'ve bound a mouse button',
    'Voice uses less CPU at idle and while you\'re deafened',
    'Images in chat use a fraction of the memory: they show a sharp, right-sized copy, and open full size when you click',
    'Avatars use far less memory in big servers',
    'The emoji picker opens using about 90% less memory',
    'Pulse hands memory back after you leave voice',
  ],
  qol: [],
  message: 'Lighter and faster ⚡\nLess CPU, less memory',
}

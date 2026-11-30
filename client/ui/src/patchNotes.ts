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
  id: '0.2.22',
  version: '0.2.22',
  date: '30 November 2026',
  new: [
    'A whole new profile editor: open it from Edit profile on your card (or Settings → Profile). Type your name, pronouns and bio right on your card, and change your avatar or banner with the pencil',
    'Name style, card theme and speaking ring each open in their own window with a live preview, so you can try things before you apply them',
    '"Where you show up" under your card previews you in voice, in chat and typing, as you edit',
    'Badges: a roomy grid of everything you\'ve earned. Drag your favourite five onto your card, or let Pulse pick your rarest',
    'Card stats: choose which stats your card shows (member since, voice time, Steam) and in what order',
    'App appearance (theme, tint and accent) now lives in the profile editor too',
    'A launch screen: Pulse shows its logo while it starts instead of a blank window',
  ],
  fixes: [
    'Styled names are never cut off any more: tall, slanted and wide fonts, and every effect, fit wherever your name shows',
    'Card themes show real previews instead of empty tiles',
    'The Neon effect stays crisp instead of going blurry as it glows',
    'The Pop effect keeps the spaces in your name',
    'Speaking ring colours look sharp instead of fuzzy',
    'Full profile: tidier stats and name history, and the scrollbar no longer sits on top of the content',
  ],
  qol: [
    'The card Glow toggle is easier to spot',
    'Names with effects line up properly on leaderboards',
  ],
  message: 'A brand new profile editor ✨\nMake your card yours',
}

/** The release before `patchNotes` (#235), shown collapsed below them; `null` = none. */
export const previousPatchNotes: PatchNotes | null = {
  id: '0.2.21',
  version: '0.2.21',
  date: '27 November 2026',
  new: [
    'Speaking rings: pick how your avatar lights up when you talk (Settings → Profile → Speaking ring). Eleven styles and nine colours, and Liquid, Wave of dots and Bars round the ring move with your voice. Prefer it calm? "Show everyone\'s rings as Classic" is in Voice settings',
    'Set your own typing text in Profile settings: instead of "is typing…", everyone sees "<you> is cooking", "is plotting" or whatever you like (pick a suggestion or write your own)',
    'Clips channels get a games panel on the right, like Builds: filter clips by game, with counts that follow your other filters',
    '"Hear yourself as others do" in the mic test: plays your voice back after the same compression everyone else hears, so you know exactly how you sound',
    'A "Light" noise suppression level, for mics that already clean up their own sound (Sonar, NVIDIA Broadcast and others)',
    'Voice settings warn you when your mic is clipping, and tell you where to turn it down',
  ],
  fixes: [
    'Voice: deep voices keep their low end (the mic no longer cuts bass twice)',
    'Voice: the start and end of words are no longer clipped when your mic opens and closes',
    'Streams: game and video audio is sent in proper stereo quality',
    'Builds: popping a build out twice no longer leaves the window saying the build is gone',
    'Builds: the pop-out\'s "On top" button is labelled, and hidden where your system can\'t keep windows on top',
    'Builds: big images show a loading state, and the next and previous ones load ahead',
    'Typing: someone typing straight after sending a message shows up again, and switching chats no longer leaves the old typing line behind',
    'Voice: calls can never fall back to phone-quality audio',
    'Blocking: an invite preview no longer shows the profile of someone who blocked you',
    'Clips: an editor left open through a failed update keeps working',
  ],
  qol: [
    'One date picker everywhere: plans, scheduled messages and reminders, and it won\'t let you pick a day in the past',
    'Filter counts in Clips and Builds stay on screen while they update, instead of blinking',
  ],
  message: 'Speaking rings 💫 and typing text\nAnd a clearer mic 🎙️',
}

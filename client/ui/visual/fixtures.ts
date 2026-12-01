// Fixture data for the visual harness (#727): you, a few test people with worst-case name styles, a profile with a long
// bio, Steam stats and a Name Archive in mixed fonts and effects. Test people only. The query string picks your own
// look: `font`, `effect`, `colors` (none | solid | gradient), `name` (short | long | swash), `glow` (off for no card glow),
// `banner` / `avatar` (a media hash, with `bstill` / `astill` its still: an animated banner or picture, served from
// pulse-media:// by whatever loads the page, as the app's core does; none ships with the repo).
import type { Badge } from '../src/lib/protocol/Badge'
import type { BadgeCatalogue } from '../src/lib/protocol/BadgeCatalogue'
import type { Leaderboard } from '../src/lib/protocol/Leaderboard'
import type { NameArchivePage } from '../src/lib/protocol/NameArchivePage'
import type { Person } from '../src/lib/protocol/Person'
import type { Profile } from '../src/lib/protocol/Profile'
import type { User } from '../src/lib/protocol/User'

const q = new URLSearchParams(location.search)
const opt = (k: string) => {
  const v = q.get(k)
  return v && v !== 'none' ? v : null
}

const NAMES = { short: 'jo', long: 'jo the Magnificent Wanderer', swash: 'Jo the Gruff' } as const
const COLORS = { solid: ['#ff8a6b'], gradient: ['#ff5f6d', '#4fa8ff'] } as const

export const me: User = {
  id: 'U1', username: 'jo', display_name: NAMES[(q.get('name') as keyof typeof NAMES) ?? 'long'] ?? NAMES.long, avatar_hash: opt('avatar'), avatar_still: opt('astill'),
  style: { font: opt('font'), colors: [...(COLORS[q.get('colors') as keyof typeof COLORS] ?? COLORS.gradient)], effect: opt('effect') },
  typing_text: 'plotting something big',
  ring_style: q.get('ring') ?? 'classic',
  ring_color: 'profile',
}

const person = (id: string, name: string, font: string | null, colors: string[], effect: string | null): User => ({
  id, username: name.toLowerCase().replace(/\W+/g, ''), display_name: name, avatar_hash: null, avatar_still: null, style: { font, colors, effect },
})
export const others: User[] = [
  person('U2', 'sam', 'pacifico', ['#ffd43b'], 'neon'),
  person('U3', 'Kim the Long-Named', 'press-start-2p', ['#47e6a0', '#4fa8ff'], 'glitch'),
  person('U4', 'alex', 'kaushan-script', ['#ff5f6d'], 'ember'),
  person('U5', 'KIM BOLD', 'bungee', [], 'toon'),
  person('U6', 'sam elegant', 'cormorant-garamond', ['#b16cff', '#ff7fb0'], 'shimmer'),
  person('U7', 'alex scribbles', 'caveat', ['#4dabf7'], 'pop'),
  person('U8', 'jo orbit', 'orbitron', ['#ffa94d'], 'gummy'),
]

/** `view=rows`: someone else styled as you are (the query's font, effect, colours and name), so your look shows in
 *  the places only other people's names sit: a voice row, a stage tile, a DM's header and list row. */
export const twin: User = { ...me, id: 'U9', username: 'jotwin' }

export const people: Record<string, Person> = Object.fromEntries(
  [me, ...others, twin].map((user) => [user.id, { user, online: true, last_seen_at: null, status: 'online' } as Person]),
)

export const servers = [
  { id: 'S1', name: 'Main', icon_hash: null },
  { id: 'S2', name: 'The Extremely Long Server Name Of Games', icon_hash: null },
]

const badge = (key: string, rarity: Badge['rarity'], tier = 1): Badge => ({ key, earned_at: '2026-10-10T10:00:00Z', first_earner: key === 'night-owl', tier, rarity, first_tiers: [], count: 0, hidden: false, seen: true })
const badges: Badge[] = [badge('night-owl', 'legendary'), badge('chatterbox', 'epic', 2), badge('voice-veteran', 'rare', 3), badge('quoter', 'uncommon'), badge('early-bird', 'common'), badge('streamer', 'rare')]

export const catalogue: BadgeCatalogue = {
  people: 40,
  badges: badges.map((b, i) => ({
    key: b.key, name: ['Night Owl', 'Chatterbox', 'Voice Veteran', 'Quoter', 'Early Bird', 'Streamer'][i], description: 'A test badge.', icon: ['🦉', '💬', '🎙️', '📜', '🐦', '📺'][i],
    hidden: false, hand_given: false, one_of_a_kind: false, stacking: false, unit: 'count', tiers: [{ threshold: 1, rarity: b.rarity, holders: 3 + i }], progress: null, parts: [], art: null, hint: null,
  })),
}

const BIO = 'Long-time lurker, occasional **speedrunner** and full-time snack critic. I host the Friday quiz and keep the quotes channel honest. Ask me about _sourdough_ 🍞'

export const profile: Profile = {
  user: me,
  card: { banner_hash: opt('banner'), banner_still: opt('bstill'), theme_top: '#4a3f8c', theme_bottom: '#1b1630', pronouns: 'she/her', bio: BIO, glow: q.get('glow') !== 'off' } as Profile['card'],
  stats: {
    voice_seconds: 412 * 3600, member_since: '2025-03-14T00:00:00Z', top_reaction: '😂', times_renamed: 7,
    steam_completion: 39.24, steam_perfect_games: 4, steam_recent_minutes: 1290,
  },
  badges,
  showcase: ['night-owl', 'chatterbox', 'voice-veteran'],
  showcase_chosen: true,
  name_archive: [
    { server_id: 'S1', name: 'jo the Magnificent Wanderer', changed_by: 'U1', changed_at: '2026-11-20T10:00:00Z' },
    { server_id: 'S2', name: 'jo', changed_by: 'U3', changed_at: '2026-11-02T10:00:00Z' },
    { server_id: 'S1', name: 'Quizmaster of Fridays', changed_by: 'U2', changed_at: '2026-10-11T10:00:00Z' },
    { server_id: 'S2', name: 'snack critic', changed_by: 'U4', changed_at: '2026-09-01T10:00:00Z' },
    { server_id: 'S1', name: 'jojo', changed_by: 'U5', changed_at: '2026-08-15T10:00:00Z' },
    { server_id: 'S1', name: 'Jo-Jo', changed_by: 'U6', changed_at: '2026-07-04T10:00:00Z' },
    { server_id: 'S2', name: 'keyboard nerd', changed_by: 'U7', changed_at: '2026-06-01T10:00:00Z' },
  ],
}

/** The server's Name Archive for you in S1 (the full profile opened in a server), resets included. */
export const serverArchive: NameArchivePage = {
  entries: [
    { name: 'jo the Magnificent Wanderer', changed_by: 'U1', changed_at: '2026-11-20T10:00:00Z' },
    { name: 'Quizmaster of Fridays', changed_by: 'U2', changed_at: '2026-10-11T10:00:00Z' },
    { name: null, changed_by: 'U8', changed_at: '2026-09-21T10:00:00Z' },
    { name: 'jojo', changed_by: 'U5', changed_at: '2026-08-15T10:00:00Z' },
    { name: 'Jo-Jo', changed_by: 'U6', changed_at: '2026-07-04T10:00:00Z' },
  ],
  total: 5,
  next_cursor: null,
}

/** The quotes leaderboard (Leaderboard.svelte): the worst-case names on the podium and in the rows. */
export const leaderboard: Leaderboard = {
  winners: [], top_year: [], top_all_time: [], top: [],
  most_quoted: [me, ...others].map((u, i) => ({ user_id: u.id, name: null, count: 40 - i * 4 })),
  most_awarded: [...others].reverse().map((u, i) => ({ user_id: u.id, name: null, count: 12 - i })),
}
export const steamHours = { entries: [me, ...others].slice(0, 5).map((u, i) => ({ user_id: u.id, minutes: 3000 - i * 400 })) }

/** The build the pop-out shows (#627): a YouTube link, no screenshots. */
export const buildSnapshot = {
  message_id: 'M1', title: 'Bunny crit: endgame reactor farm with a very long title that has to ellipsise', game_name: 'The First Descendant',
  game_guessed: false, author_name: 'sam', saved_at: '2026-10-01T10:00:00.000Z', updated_at: '2026-10-03T10:00:00.000Z',
  notes: 'Max crit, **bunny** spam.\n- swap the module at 40%\n- reload cancel',
  link: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Bunny guide', thumb: null, provider: 'youtube', provider_id: 'dQw4w9WgXcQ' },
  screenshots: [], archived: false, quick_drop: false,
}

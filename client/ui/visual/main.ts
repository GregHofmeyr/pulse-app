// Visual harness (#727): mounts the profile editor (each section), its Name style and Speaking ring popovers, "Where
// you show up", the full profile and the quotes leaderboard over a mocked Tauri core (as perf/ does), with fixture data and worst-case name
// styles. The query string picks what shows: view, theme, font, effect, colors, name, ring (see Harness.svelte).
// Dev only: `just visual`, then open http://localhost:14727/visual/.
import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import '../src/fonts.css'
import '../src/nameFonts.css'
import '../src/app.css'
import { mount } from 'svelte'
import { catalogue, leaderboard, profile, serverArchive, steamHours } from './fixtures'

mockWindows('main')
mockConvertFileSrc('linux')
mockIPC(
  (cmd) => {
    switch (cmd) {
      case 'get_badge_catalogue':
        return catalogue
      case 'get_profile':
        return profile
      case 'leaderboard':
        return leaderboard
      case 'steam_hours':
        return steamHours
      case 'name_archive':
        return serverArchive
      default:
        return null
    }
  },
  { shouldMockEvents: true },
)

const { default: Harness } = await import('./Harness.svelte')
mount(Harness, { target: document.getElementById('app')! })

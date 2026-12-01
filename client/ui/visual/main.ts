// Visual harness (#727): mounts the profile editor (each section), its Name style and Speaking ring popovers, "Where
// you show up", the full profile and the quotes leaderboard over a mocked Tauri core (as perf/ does), with fixture data and worst-case name
// styles. The query string picks what shows: view, theme, font, effect, colors, name, ring (see Harness.svelte).
// Dev only: `just visual`, then open http://localhost:14727/visual/.
import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import '../src/fonts.css'
import '../src/nameFonts.css'
import '../src/app.css'
import { mount } from 'svelte'
import { markEngine } from '../src/lib/engine'
import { buildSnapshot, catalogue, leaderboard, me, profile, serverArchive, steamHours } from './fixtures'

// the engine's class as the app sets it, so WebKitGTK shows (and measures) what the Linux app does
markEngine()
mockWindows('main')
mockConvertFileSrc('linux')
mockIPC(
  (cmd, args) => {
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
      // the build pop-out (#627): its build, and where the player's page loads from
      case 'build_window_snapshot':
        return buildSnapshot
      case 'build_window_image_urls':
        return []
      case 'set_build_window_on_top':
        return true
      case 'embed_origin':
        return 'https://pulsechat.co.za'
      // view=invite (#806): SEALED is someone else's invite to you (a pack to open), OPEN is your own (the card)
      case 'invite_preview': {
        const code = (args as { code: string }).code
        return { code, server_id: 'S9', name: 'Night Shift', member_count: 42, online_count: 7, faces: [], inviter_id: code === 'OPEN' ? me.id : 'U2', inviter_name: 'sam', state: 'valid' }
      }
      // the window is focused (animated pictures and banners play only then; the mock's null read as unfocused)
      case 'plugin:window|is_focused':
        return true
      default:
        return null
    }
  },
  { shouldMockEvents: true },
)

const { default: Harness } = await import('./Harness.svelte')
mount(Harness, { target: document.getElementById('app')! })

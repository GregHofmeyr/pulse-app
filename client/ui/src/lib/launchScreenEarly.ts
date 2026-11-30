// Imported FIRST by main.ts (#722): arms the splash's click-skip and error hiding before any other module loads, so
// a later import that throws can't leave the splash up. The build pop-out never shows it.
import { armLaunchScreen, hideOnPageErrors, removeLaunchScreen } from './launchScreen'
import { windowKind } from './windowKind'

if (windowKind(location) === 'build') removeLaunchScreen()
else {
  armLaunchScreen()
  hideOnPageErrors()
}

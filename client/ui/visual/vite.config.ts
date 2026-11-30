// Visual harness (#727): the profile editor, its popovers and the full profile in a real browser, over a mocked Tauri
// core and fixture data, so layout (clipping, overlap, alignment) can be looked at, which jsdom can't. Dev only:
// `just visual` (or `pnpm exec vite -c visual/vite.config.ts`), then open http://localhost:14727/visual/.
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig } from 'vite'
import base from '../vite.config.ts'

export default mergeConfig(base, defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { port: 14727, strictPort: false, open: false },
}))

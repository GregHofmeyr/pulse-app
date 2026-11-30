# Launch screen (#722)

## Intent
Pulse opens to a blank window until the JS bundle loads and the app draws. Show a branded launch screen from the very first frame, and get out of the way the moment real content is on screen.

## Behaviour
- Plain HTML + CSS inline in `client/ui/index.html`, so it paints without waiting for any bundle. It has **no background**: it sits on the window colour Rust already paints in the user's last theme (`create_main_window` / `window_bg.rs`), so every theme matches with no flash.
- Animation ("Dot to wave", about 1s, CSS keyframes, played once): five dots appear, stretch into the waveform (centre bar first, neighbours 50ms apart, overshoot easing), then the tile fills in behind them (opacity and scale) and the bars turn dark. "Pulse" fades in beside the mark at the end.
- Still loading after that: the bars do a slow, soft pulse (1.6s cycle, centre first) so it never looks frozen.
- Hide: when the app has drawn its first real screen, fade out over 200ms, then remove from the DOM. It never adds wait time: ready mid-animation fades right then.
- A click on the splash removes it immediately.
- `prefers-reduced-motion: reduce`: the final static logo, no animation, no pulse.
- The build pop-out window removes it immediately (it never shows it).
- Fixed, centred, `aria-hidden`, no layout impact. Only the click skip needs pointer events; once fading, `pointer-events: none`.

## Hook
`App.svelte` already has the "first real screen painted" effect (`screen !== 'boot'`, then `requestAnimationFrame`) that reports `ui_painted` to the core. The splash hides from the same callback, so the splash and the startup timeline agree on what "first real screen" means. It is after the Shell, login, waiting or update screen has rendered, not before. The logic lives in `lib/launchScreen.ts`; `main.ts` arms the click skip (or removes the splash for the pop-out) synchronously.

## Approaches considered
- **Inline CSS in index.html (chosen):** paints in frame one, no JS, fits the CSP.
- **Native splash window:** rejected as heavier (second window, handoff, focus and flash issues).
- **Svelte component:** rejected; it shows only after the bundle loads, so the blank screen stays.

## Calls made
- CSP has no `script-src`, so `default-src 'self'` blocks inline scripts. There is none; the hide logic is in `main.ts`/`launchScreen.ts`. Inline style is allowed (`style-src 'unsafe-inline'`).
- Wordmark is included, in a system font stack (Onest isn't loaded at first paint). Its colour is a fixed mid grey `#7d8091`: the theme isn't applied at first paint, and it reads on dark and light window colours (large 36px text, roughly 4.6:1 on `#141519`, 3.5:1 on light pastels).
- The mark stays put while the wordmark fades in (its space is reserved), so nothing jumps.
- Under reduced motion the fade-out still runs (200ms opacity only).
- Tests: markup (no background, no inline script, reduced-motion rule) and hide logic (`lib/launchScreen.test.ts`).

// The bundled name fonts (plan reconciliation 9, six more in #142). `key` equals the server's NAME_FONTS;
// `scale` is the per-font size factor so names line up. A null key means the app font.
export type NameFont = { key: string; label: string; family: string; weight: number; scale: number; tall?: boolean; slant?: boolean; hook?: boolean }
/** Vertical room (em) a tall font gets round its name, so ascenders, swashes and descenders never clip (#727). */
export const TALL_NAME_PAD = 0.24
/** Side room (em) a tall font gets: its script swashes reach past the first and last letter (#727). */
export const TALL_NAME_PAD_X = 0.16
/** Side room (em) a slanted font gets (#727): its leaning letters reach well past their advance (Brush's last `f`
 *  about .31em to the right, Script's `j` .23em to the left), and an effect's shadow or glow is added on top. */
export const SLANT_NAME_PAD_X = 0.34
/** Side room (em) a font gets whose `j` hooks back past its own start (Racing's .22em, Techy's .19em, Retro's .15em):
 *  a name starting with one lost the hook (#727). */
export const HOOK_NAME_PAD_X = 0.26

const stack = (family: string) => `'${family}', 'Onest', system-ui, sans-serif`

export const NAME_FONTS: NameFont[] = [
  { key: 'cormorant-garamond', label: 'Elegant', family: stack('Cormorant Garamond'), weight: 600, scale: 1.15, tall: true },
  { key: 'fredoka', label: 'Rounded', family: stack('Fredoka'), weight: 500, scale: 1.0 },
  { key: 'press-start-2p', label: 'Pixel', family: stack('Press Start 2P'), weight: 400, scale: 0.68 },
  { key: 'pacifico', label: 'Script', family: stack('Pacifico'), weight: 400, scale: 0.95, tall: true, slant: true },
  { key: 'caveat', label: 'Handwritten', family: stack('Caveat'), weight: 600, scale: 1.2, tall: true, slant: true },
  { key: 'space-grotesk', label: 'Grotesque', family: stack('Space Grotesk'), weight: 600, scale: 1.0 },
  { key: 'bricolage-grotesque', label: 'Quirky', family: stack('Bricolage Grotesque'), weight: 600, scale: 1.0 },
  { key: 'orbitron', label: 'Techy', family: stack('Orbitron'), weight: 600, scale: 0.86, hook: true },
  // #142. Scales: starting points from each face's cap and x-height (and width) against Onest's.
  { key: 'bungee', label: 'Bold', family: stack('Bungee'), weight: 400, scale: 0.82 },
  { key: 'silkscreen', label: '8-bit', family: stack('Silkscreen'), weight: 400, scale: 0.85 },
  { key: 'audiowide', label: 'Racing', family: stack('Audiowide'), weight: 400, scale: 0.92, hook: true },
  { key: 'righteous', label: 'Retro', family: stack('Righteous'), weight: 400, scale: 1.0, hook: true },
  { key: 'kaushan-script', label: 'Brush', family: stack('Kaushan Script'), weight: 400, scale: 1.1, tall: true, slant: true },
  { key: 'black-ops-one', label: 'Stencil', family: stack('Black Ops One'), weight: 400, scale: 0.92 },
]

export function fontByKey(key: string | null): NameFont | null {
  return NAME_FONTS.find((f) => f.key === key) ?? null
}

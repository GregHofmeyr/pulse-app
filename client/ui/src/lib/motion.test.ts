// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chipIn, DUR_BOUNCE, DUR_EXIT_MOVE, DUR_SHARED, DUR_SLIDE, EASE_BOUNCE, bounce, flipDelta, fromOrigin, isFresh, mayMove, rise, shrinkTo, slideEdge } from './motion'
import { motion } from './animate.svelte'
import { windowFocus } from './windowFocus.svelte'

const withAnimate = () => {
  const el = document.createElement('div')
  const animate = vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve() }))
  Object.assign(el, { animate })
  return { el, animate }
}
const IN = { direction: 'in' as const }
const OUT = { direction: 'out' as const }

afterEach(() => {
  motion.reducedMotion = false
  motion.streaming = false
  windowFocus.focused = true
})

describe('motion tokens (#845)', () => {
  it('app.css carries the same timings', () => {
    const css = readFileSync(resolve(__dirname, '../app.css'), 'utf8')
    expect(css).toContain(`--dur-shared: ${DUR_SHARED}ms;`)
    expect(css).toContain(`--dur-slide: ${DUR_SLIDE}ms;`)
    expect(css).toContain(`--dur-exit-move: ${DUR_EXIT_MOVE}ms;`)
    expect(css).toContain(`--dur-bounce: ${DUR_BOUNCE}ms;`)
    expect(css).toContain(`--ease-bounce: ${EASE_BOUNCE};`)
  })
})

describe('flipDelta', () => {
  it('is where the source sits relative to the target, and how much smaller it is', () => {
    expect(flipDelta({ left: 10, top: 20, width: 100, height: 50 }, { left: 0, top: 0, width: 400, height: 200 })).toEqual({ dx: 10, dy: 20, sx: 0.25, sy: 0.25 })
  })
})

describe('the motion gate', () => {
  it('no motion under reduced motion, while live, in the background, or without element.animate', () => {
    const { el } = withAnimate()
    expect(mayMove(el)).toBe(true)
    motion.reducedMotion = true
    expect(mayMove(el)).toBe(false)
    motion.reducedMotion = false
    motion.streaming = true
    expect(mayMove(el)).toBe(false)
    motion.streaming = false
    windowFocus.focused = false
    expect(mayMove(el)).toBe(false)
    windowFocus.focused = true
    expect(mayMove(document.createElement('div'))).toBe(false)
  })

  it('every transition is instant when motion is off', () => {
    const plain = document.createElement('div')
    for (const t of [slideEdge(plain, { side: 'right' }, IN), rise(plain, {}, IN), chipIn(plain, {}, IN), fromOrigin(plain, { x: 0, y: 0 }, IN)]) expect(t.duration).toBe(0)
    motion.reducedMotion = true
    expect(slideEdge(withAnimate().el, { side: 'left' }, IN).duration).toBe(0)
  })

  it('shrinkTo resolves at once when it cannot move, and growFrom/bounce do nothing', async () => {
    const plain = document.createElement('div')
    await expect(shrinkTo(plain, new DOMRect(0, 0, 10, 10))).resolves.toBeUndefined()
    bounce(plain)
  })
})

describe('transitions', () => {
  it('enter over their entrance time and leave quicker', () => {
    const { el } = withAnimate()
    expect(slideEdge(el, { side: 'right' }, IN).duration).toBe(DUR_SLIDE)
    expect(slideEdge(el, { side: 'right' }, OUT).duration).toBe(DUR_EXIT_MOVE)
    expect(rise(el, {}, IN).duration).toBe(DUR_SLIDE)
    expect(chipIn(el, {}, OUT).duration).toBe(DUR_EXIT_MOVE)
    expect(fromOrigin(el, { x: 5, y: 6 }, IN).duration).toBe(DUR_SHARED)
  })

  it('an edge slide starts its full size off that edge', () => {
    const { el } = withAnimate()
    expect(slideEdge(el, { side: 'right' }, IN).css!(0, 1)).toContain('translateX(100%)')
    expect(slideEdge(el, { side: 'left' }, IN).css!(0, 1)).toContain('translateX(-100%)')
    expect(slideEdge(el, { side: 'bottom' }, IN).css!(0, 1)).toContain('translateY(100%)')
    expect(slideEdge(el, { side: 'right' }, IN).css!(1, 0)).toContain('translateX(0%)')
  })

  it('bounce scales up and settles', () => {
    const { el, animate } = withAnimate()
    bounce(el)
    const [frames, opts] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions]
    expect(frames.map((f) => f.transform)).toEqual(['scale(1)', 'scale(1.22)', 'scale(1)'])
    expect(opts.duration).toBe(DUR_BOUNCE)
  })
})

describe('isFresh', () => {
  it('a message from the last 10 s is fresh', () => {
    const now = Date.parse('2026-12-08T15:00:10Z')
    expect(isFresh('2026-12-08T15:00:05Z', now)).toBe(true)
    expect(isFresh('2026-12-08T14:59:00Z', now)).toBe(false)
  })
})

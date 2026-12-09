// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fadeOnLoad, slidePick, dialogLeaves, menuLeaves, fillIn, unfold, noteBox, settleThenGrow, pillIn, removals, onlyMarkedMoved, closeBack, bumpWhen, dropIn, hasMotion, markMotion, popBack, popFrom, popOut, shrinkAway, chipIn, noteSource, takeSource, originIn, reveal, shouldRise, DUR_BOUNCE, DUR_EXIT_MOVE, DUR_SHARED, DUR_SLIDE, EASE_BOUNCE, bounce, flipDelta, fromOrigin, isFresh, mayMove, rise, shrinkTo, slideEdge } from './motion'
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

describe('reveal: a panel shown and hidden in place (#845)', () => {
  const panel = () => {
    const el = document.createElement('aside')
    let finish: () => void = () => {}
    const calls: Keyframe[][] = []
    const animate = vi.fn((frames: Keyframe[]) => {
      calls.push(frames)
      const finished = new Promise<void>((r) => (finish = r))
      return { cancel: () => {}, finished }
    })
    Object.assign(el, { animate })
    return { el, calls, done: () => finish() }
  }

  it('starts hidden or shown as asked, and slides in from its edge', () => {
    const { el, calls } = panel()
    const r = reveal(el, { side: 'right', hidden: true })
    expect(el.hidden).toBe(true)
    r.update({ side: 'right', hidden: false })
    expect(el.hidden).toBe(false)
    expect(calls[0][0].translate).toBe('100% 0')
  })

  it('stays hidden until its exit has played, and a show mid-exit wins', async () => {
    const { el, done } = panel()
    const r = reveal(el, { side: 'left', hidden: false })
    r.update({ side: 'left', hidden: true })
    expect(el.hidden).toBe(false)
    r.update({ side: 'left', hidden: false })
    done()
    await Promise.resolve(); await Promise.resolve()
    expect(el.hidden).toBe(false)
  })

  it('makes room on the side away from its edge, unless told not to', () => {
    const { el, calls } = panel()
    Object.defineProperty(el, 'offsetWidth', { value: 240 })
    const r = reveal(el, { side: 'left', hidden: true })
    r.update({ side: 'left', hidden: false })
    expect(calls[0][0].marginRight).toBe('-240px')
    r.update({ side: 'left', hidden: true, space: false })
    r.update({ side: 'left', hidden: false, space: false })
    expect(calls.at(-1)![0].marginRight).toBeUndefined()
  })

  it('without motion it just shows and hides', () => {
    const el = document.createElement('aside')
    const r = reveal(el, { side: 'right', hidden: false })
    r.update({ side: 'right', hidden: true })
    expect(el.hidden).toBe(true)
  })
})

describe('slideEdge space', () => {
  it('a left panel gives back its room on its right', () => {
    const { el } = withAnimate()
    Object.defineProperty(el, 'offsetWidth', { value: 200 })
    expect(slideEdge(el, { side: 'left', space: true }, IN).css!(0, 1)).toContain('margin-right: -200px')
  })
})

describe('shouldRise (#845)', () => {
  const now = Date.parse('2026-12-08T15:00:10Z')
  it("someone else's message that just arrived rises; history doesn't; yours rises once, as you send it", () => {
    expect(shouldRise({ created_at: '2026-12-08T15:00:08Z', author_id: 'U2' }, 'U1', now)).toBe(true)
    expect(shouldRise({ created_at: '2026-12-01T10:00:00Z', author_id: 'U2' }, 'U1', now)).toBe(false)
    // your own confirmed message replaces its pending row, which already rose
    expect(shouldRise({ created_at: '2026-12-08T15:00:08Z', author_id: 'U1' }, 'U1', now)).toBe(false)
  })
})

describe('rise can be switched off', () => {
  it('on: false is instant', () => {
    expect(rise(withAnimate().el, { on: false }, IN).duration).toBe(0)
    expect(rise(withAnimate().el, { on: true }, IN).duration).toBe(DUR_SLIDE)
  })
})

describe('originIn (#845)', () => {
  it("is the opener's centre in the card's own box", () => {
    expect(originIn({ left: 100, top: 200, width: 40, height: 40 }, { left: 150, top: 190 })).toEqual({ x: -30, y: 30 })
  })
})

describe('slideEdge past its margin', () => {
  it('a toast starts its own width plus its margin off the edge', () => {
    expect(slideEdge(withAnimate().el, { side: 'right', past: 18 }, IN).css!(0, 1)).toContain('translateX(calc(100% + 18px))')
    expect(slideEdge(withAnimate().el, { side: 'left', past: 18 }, IN).css!(0, 1)).toContain('translateX(calc(-100% - 18px))')
  })
})

describe('handing a source over (#845)', () => {
  it('a noted source is taken once, by its key', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(10, 20, 160, 90)
    noteSource('C1:sam', el)
    expect(takeSource('C1:kim')).toBeNull()
    expect(takeSource('C1:sam')).toMatchObject({ left: 10, top: 20, width: 160, height: 90 })
    expect(takeSource('C1:sam')).toBeNull()
  })

  it('a stale note is dropped', () => {
    vi.useFakeTimers()
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10)
    noteSource('C1:jo', el)
    vi.advanceTimersByTime(2000)
    expect(takeSource('C1:jo')).toBeNull()
    vi.useRealTimers()
  })
})

describe('slideEdge delay', () => {
  it('waits its turn in a stagger', () => {
    expect(slideEdge(withAnimate().el, { side: 'bottom', delay: 80 }, IN).delay).toBe(80)
  })
})

describe('rise grows the row, clipped (#845 review)', () => {
  it("opens the row's height from 0 with its content clipped, no transform (a transform would count in the list's scroll height)", () => {
    const { el } = withAnimate()
    Object.defineProperty(el, 'offsetHeight', { value: 48 })
    const css = rise(el, {}, IN).css!(0, 1)
    expect(css).toContain('height: 0px')
    expect(css).toContain('overflow: hidden')
    expect(css).not.toContain('transform')
    expect(rise(el, {}, IN).css!(1, 0)).toContain('height: 48px')
  })
})

describe('part 2 (#845): builds, plans, polls and wheels', () => {
  const box = (el: HTMLElement, r: { left: number; top: number; width: number; height: number }) =>
    Object.assign(el, { getBoundingClientRect: () => ({ ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON() {} }) })

  it('marks last a few seconds, then expire', () => {
    vi.useFakeTimers()
    try {
      markMotion(['fav:a', 'fav:b'], 1000)
      expect(hasMotion('fav:a')).toBe(true)
      expect(hasMotion('fav:c')).toBe(false)
      vi.advanceTimersByTime(1001)
      expect(hasMotion('fav:a')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('popOut grows from the centre of what opened it, and leaves quicker', () => {
    const { el } = withAnimate()
    box(el, { left: 100, top: 200, width: 300, height: 400 })
    const from = box(document.createElement('button'), { left: 380, top: 160, width: 20, height: 20 })
    const t = popOut(el, { from }, IN)
    expect(t.duration).toBe(DUR_SLIDE)
    expect(t.css!(0, 1)).toContain('transform-origin: 290px -30px')
    expect(t.css!(0, 1)).toMatch(/scale\(0\.2\)/)
    expect(t.css!(1, 0)).toMatch(/scale\(1\)/)
    expect(popOut(el, { from }, OUT).duration).toBe(DUR_EXIT_MOVE)
    expect(popOut(document.createElement('div'), { from }, IN).duration).toBe(0)
  })

  it('popFrom plays a WAAPI entrance from the anchor; popBack plays it back and resolves', async () => {
    const { el, animate } = withAnimate()
    box(el, { left: 0, top: 0, width: 200, height: 100 })
    const from = box(document.createElement('button'), { left: 10, top: 110, width: 20, height: 20 })
    document.body.append(el)
    popFrom(el, from)
    // it waits a frame (its position is set after it mounts), hidden meanwhile so it never shows full size first
    expect(el.style.opacity).toBe('0')
    await new Promise((r) => requestAnimationFrame(r))
    expect(el.style.opacity).toBe('')
    const [frames, opts] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions]
    expect(frames[0]).toMatchObject({ opacity: 0, scale: '0.2', transformOrigin: '20px 120px' })
    expect(frames.at(-1)).toMatchObject({ opacity: 1, scale: '1' })
    expect(opts.duration).toBe(DUR_SLIDE)
    await expect(popBack(el, from)).resolves.toBeUndefined()
    const [back, backOpts] = animate.mock.calls[1] as unknown as [Keyframe[], KeyframeAnimationOptions]
    expect(back[0]).toMatchObject({ opacity: 1, scale: '1' })
    expect(back.at(-1)).toMatchObject({ opacity: 0, scale: '0.2' })
    expect(backOpts).toMatchObject({ duration: DUR_EXIT_MOVE, fill: 'forwards' })
  })

  it('without motion popFrom does nothing and popBack resolves at once', async () => {
    const { el, animate } = withAnimate()
    motion.reducedMotion = true
    popFrom(el, document.createElement('button'))
    await expect(popBack(el, document.createElement('button'))).resolves.toBeUndefined()
    expect(animate).not.toHaveBeenCalled()
  })

  it('dropIn comes down from the top edge, clipped to its own box', () => {
    const { el } = withAnimate()
    const css = dropIn(el, {}, IN).css!(0, 1)
    expect(css).toContain('translateY(-100%)')
    expect(css).toContain('clip-path: inset(100% 0 0 0)')
    expect(dropIn(el, {}, IN).css!(1, 0)).toContain('translateY(0%)')
    expect(dropIn(el, {}, OUT).duration).toBe(DUR_EXIT_MOVE)
  })

  it('shrinkAway scales down as it goes', () => {
    const { el } = withAnimate()
    const t = shrinkAway(el, {}, OUT)
    expect(t.duration).toBe(DUR_EXIT_MOVE)
    // the scale property, not transform: Svelte keeps a leaving list item in place with an inline transform
    expect(t.css!(0, 1)).toContain('scale: 0.8;')
    expect(t.css!(0, 1)).not.toContain('transform')
    expect(t.css!(0, 1)).toContain('opacity: 0')
  })

  it('bumpWhen bounces when it turns on, and on arrival when marked', () => {
    const a = withAnimate()
    const act = bumpWhen(a.el, { on: false, key: 'fav:x' })
    act.update({ on: true, key: 'fav:x' })
    expect(a.animate).toHaveBeenCalledTimes(1)
    act.update({ on: false, key: 'fav:x' })
    expect(a.animate).toHaveBeenCalledTimes(1)
    const b = withAnimate()
    bumpWhen(b.el, { on: true, key: 'fav:y' })
    expect(b.animate).not.toHaveBeenCalled()
    markMotion(['fav:z'])
    const c = withAnimate()
    bumpWhen(c.el, { on: true, key: 'fav:z' })
    expect(c.animate).toHaveBeenCalledTimes(1)
  })
})

describe('closeBack: a portalled popover closes at once; a stand-in plays its exit (#845 part 2)', () => {
  it('without motion it closes at once and leaves nothing behind', () => {
    const parent = document.createElement('div')
    const el = parent.appendChild(document.createElement('div'))
    const done = vi.fn()
    closeBack(el, null, done)
    expect(done).toHaveBeenCalledTimes(1)
    expect(parent.children.length).toBe(1)
  })

  it('with motion it closes at once too (nothing can post twice or close a reopened one); a copy shrinks in its place, then goes', async () => {
    // portalled: a child of the body, as `use:portal` leaves it
    const el = document.body.appendChild(document.createElement('div'))
    el.id = 'pop'
    el.innerHTML = '<input id="field"><div class="scroll"></div>'
    ;(el.querySelector('input') as HTMLInputElement).value = 'typed'
    const animate = vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve() }))
    Object.assign(el, { animate })
    const realClone = el.cloneNode.bind(el)
    vi.spyOn(el, 'cloneNode').mockImplementation((deep?: boolean) => Object.assign(realClone(deep) as HTMLElement, { animate }))
    const done = vi.fn(() => el.remove())
    closeBack(el, null, done)
    closeBack(el, null, done)
    expect(done).toHaveBeenCalledTimes(1)
    const ghost = document.body.lastElementChild as HTMLElement
    expect(ghost).not.toBe(el)
    expect(ghost.inert).toBe(true)
    expect(ghost.getAttribute('aria-hidden')).toBe('true')
    expect(ghost.querySelector('[id]')).toBeNull()
    expect(ghost.id).toBe('')
    expect((ghost.querySelector('input') as HTMLInputElement).value).toBe('typed')
    expect(animate).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(ghost.isConnected).toBe(false)
  })

  it('a popover that isn\'t portalled: its copy is drawn over the page, so its parent going can\'t take it (review)', () => {
    const parent = document.body.appendChild(document.createElement('div'))
    const el = parent.appendChild(document.createElement('div'))
    const animate = vi.fn(() => ({ cancel: () => {}, finished: new Promise(() => {}) }))
    Object.assign(el, { animate })
    const realClone = el.cloneNode.bind(el)
    vi.spyOn(el, 'cloneNode').mockImplementation((deep?: boolean) => Object.assign(realClone(deep) as HTMLElement, { animate }))
    closeBack(el, null, () => parent.remove())
    const ghost = document.body.lastElementChild as HTMLElement
    expect(ghost.inert).toBe(true)
    expect(ghost.style.position).toBe('fixed')
    ghost.remove()
  })
})

describe('overnight review fixes (#845)', () => {
  it('chipIn ends at the chip\'s own right margin, not 0', () => {
    const el = document.body.appendChild(document.createElement('span'))
    el.style.marginRight = '6px'
    Object.assign(el, { animate: () => {} })
    const t = chipIn(el, {}, IN)
    expect(t.css!(1, 0)).toContain('margin-right: 6px')
    el.remove()
  })

  it('noteBox keeps a box measured earlier, and ignores an empty one', () => {
    noteBox('k', { left: 1, top: 2, width: 30, height: 40 })
    expect(takeSource('k')).toEqual({ left: 1, top: 2, width: 30, height: 40 })
    noteBox('k', { left: 0, top: 0, width: 0, height: 0 })
    expect(takeSource('k')).toBeNull()
  })
})

describe('part 2 review fixes (#845)', () => {
  it('the WebKitGTK fade-only exit runs from shown to gone, not all at its end', async () => {
    vi.resetModules()
    vi.doMock('./engine', () => ({ onWebKitGtk: () => true }))
    const m = await import('./motion')
    const { el, animate } = withAnimate()
    await m.popBack(el, null)
    const [frames] = animate.mock.calls[0] as unknown as [Keyframe[]]
    expect(frames).toEqual([{ opacity: 1, offset: 0 }, { opacity: 0, offset: 1 }])
    vi.doUnmock('./engine')
  })

  it('onlyMarkedMoved: the gap closes only when every build that came or went is one you acted on', () => {
    const marked = (id: string) => id === 'a' || id === 'b'
    expect(onlyMarkedMoved(new Set(['r:a', 'r:x']), new Set(['f:a', 'r:x']), marked)).toBe(true)
    expect(onlyMarkedMoved(new Set(['r:a', 'r:x']), new Set(['f:a', 'r:y']), marked)).toBe(false)
    expect(onlyMarkedMoved(new Set(['r:x']), new Set(['r:x']), marked)).toBe(false)
    expect(onlyMarkedMoved(new Set(['r:b', 'r:x']), new Set(['r:x']), marked)).toBe(true)
  })
})

describe('slideEdge from the top (#845 overnight)', () => {
  it('a top toast starts above its edge, past its margin', () => {
    const { el } = withAnimate()
    expect(slideEdge(el, { side: 'top', past: 112 }, IN).css!(0, 1)).toContain('translateY(calc(-100% - 112px))')
    expect(slideEdge(el, { side: 'top' }, IN).css!(0, 1)).toContain('translateY(-100%)')
  })
})

describe('removals: a list where you remove items (#845 overnight)', () => {
  const r = { from: new DOMRect(0, 40, 100, 20), to: new DOMRect(0, 20, 100, 20) }
  it('an item you removed shrinks away; one that went otherwise just goes', () => {
    const list = removals()
    const { el } = withAnimate()
    markMotion(['gone:p1'])
    expect(list.out(el, { key: 'p1' }, OUT).duration).toBe(DUR_EXIT_MOVE)
    expect(list.out(el, { key: 'p2' }, OUT).duration).toBe(0)
  })

  it('the rest slide into the gap only when the change is just what you removed', () => {
    const list = removals()
    const { el } = withAnimate()
    list.see(['a', 'b', 'c'])
    markMotion(['gone:b'])
    list.see(['a', 'c'])
    expect(list.gap(el, r).duration).toBe(DUR_SLIDE)
    list.see(['a', 'x'])
    expect(list.gap(el, r).duration).toBe(0)
  })
})

describe('pillIn: a count that appears pops in past its size and settles (#845 overnight)', () => {
  it('grows from nothing, overshoots, and goes quicker', () => {
    const { el } = withAnimate()
    const t = pillIn(el, {}, IN)
    expect(t.duration).toBe(DUR_BOUNCE)
    expect(t.css!(0, 1)).toContain('scale: 0;')
    expect(t.css!(1, 0)).toContain('scale: 1;')
    expect(t.easing!(0.6)).toBeGreaterThan(1)
    expect(pillIn(el, {}, OUT).duration).toBe(DUR_EXIT_MOVE)
    expect(pillIn(document.createElement('span'), {}, IN).duration).toBe(0)
  })
})

describe('reveal, smoother (#846)', () => {
  const panel = () => {
    const parent = document.createElement('div')
    parent.style.columnGap = '8px'
    const el = parent.appendChild(document.createElement('aside'))
    const calls: Keyframe[][] = []
    const animate = vi.fn((frames: Keyframe[]) => {
      calls.push(frames)
      return { cancel: () => {}, finished: new Promise<void>(() => {}) }
    })
    Object.assign(el, { animate })
    Object.defineProperty(el, 'offsetWidth', { value: 240 })
    return { el, calls }
  }

  it('gives back the gap beside it too, so nothing pops 8px at either end', () => {
    const { el, calls } = panel()
    const real = window.getComputedStyle
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((e: Element) => (e === el.parentElement ? ({ columnGap: '8px' } as CSSStyleDeclaration) : real(e)))
    try {
      const r = reveal(el, { side: 'left', hidden: true })
      r.update({ side: 'left', hidden: false })
    } finally {
      spy.mockRestore()
    }
    expect(calls[0][0].marginRight).toBe('-248px')
  })

  it('a toggle mid-slide turns back from where the panel is, not from the far end', () => {
    const { el, calls } = panel()
    const r = reveal(el, { side: 'right', hidden: false })
    r.update({ side: 'right', hidden: true })
    const real = window.getComputedStyle
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((e: Element) => {
      const cs = real(e)
      return e === el ? ({ ...cs, translate: '40% 0px', marginLeft: '-99px', columnGap: cs.columnGap } as CSSStyleDeclaration) : cs
    })
    try {
      r.update({ side: 'right', hidden: false })
    } finally {
      spy.mockRestore()
    }
    const back = calls.at(-1)!
    expect(back[0]).toMatchObject({ translate: '40% 0px', marginLeft: '-99px' })
    expect(back.at(-1)).toMatchObject({ translate: '0% 0', marginLeft: '0px' })
  })
})

describe('shrinkTo mid-grow (#846)', () => {
  it('turns back from where the grow had got to, measured without it', async () => {
    const { el, animate } = withAnimate()
    const grow = { cancel: vi.fn() }
    let growing = true
    Object.assign(el, {
      getAnimations: () => (growing ? [grow] : []),
      getBoundingClientRect: () => (growing ? new DOMRect(50, 50, 100, 100) : new DOMRect(0, 0, 400, 400)),
    })
    grow.cancel.mockImplementation(() => (growing = false))
    const real = window.getComputedStyle
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((e: Element) => (e === el ? ({ translate: '50px 50px', scale: '0.25 0.25' } as CSSStyleDeclaration) : real(e)))
    try {
      await shrinkTo(el, new DOMRect(10, 10, 40, 40))
    } finally {
      spy.mockRestore()
    }
    expect(grow.cancel).toHaveBeenCalled()
    const [frames] = animate.mock.calls[0] as unknown as [Keyframe[]]
    expect(frames[0]).toMatchObject({ translate: '50px 50px', scale: '0.25 0.25' })
    // measured at its laid-out size: the target is 10/400 of the way in, a tenth of its size
    expect(frames[1]).toMatchObject({ translate: '10px 10px', scale: '0.1 0.1' })
  })
})

describe('settleThenGrow: back from full view, the stream shrinks into its grid tile (#846)', () => {
  const frame = () => new Promise((r) => requestAnimationFrame(r))
  it('hides the tile until the grid has placed it (its box holds still for a frame), then grows it from the stage', async () => {
    const { el, animate } = withAnimate()
    document.body.append(el)
    let box = new DOMRect(0, 0, 0, 0)
    Object.assign(el, { getBoundingClientRect: () => box })
    settleThenGrow(el, new DOMRect(0, 0, 800, 450))
    expect(el.style.opacity).toBe('0')
    await frame()
    box = new DOMRect(100, 100, 200, 112)
    await frame()
    expect(animate).not.toHaveBeenCalled()
    await frame()
    await frame()
    expect(el.style.opacity).toBe('')
    expect(animate).toHaveBeenCalledTimes(1)
    el.remove()
  })

  it('without a source or motion it does nothing', () => {
    const { el, animate } = withAnimate()
    settleThenGrow(el, null)
    expect(el.style.opacity).toBe('')
    motion.reducedMotion = true
    settleThenGrow(el, new DOMRect(0, 0, 10, 10))
    expect(el.style.opacity).toBe('')
    expect(animate).not.toHaveBeenCalled()
  })
})

describe('#852 leftovers', () => {
  it('fillIn grows a bar to its share', () => {
    const el = document.createElement('span')
    Object.assign(el, { animate: () => {} })
    const t = fillIn(el, { to: 0.4 }, { direction: 'in' })
    expect(t.css!(1, 0)).toContain('scaleX(0.4)')
    expect(t.css!(0, 1)).toContain('scaleX(0)')
  })

  it('unfold closes the body before the details shuts, and leaves it alone without motion', () => {
    const d = document.body.appendChild(document.createElement('details'))
    d.innerHTML = '<summary>s</summary><div>body</div>'
    d.open = true
    const a = unfold(d)
    // no motion (jsdom): the click toggles natively
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    d.querySelector('summary')!.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    a.destroy()
    d.remove()
  })
})

describe('dialogs and cursor menus play an exit (#845, day 2)', () => {
  const anim = () => vi.fn(() => ({ cancel: () => {}, finished: new Promise<void>(() => {}) }))
  it('a dialog Svelte has taken off goes back where it was, inert, without ids, roles or entrances, beneath a later one; its scroll kept', async () => {
    const home = document.body.appendChild(document.createElement('div'))
    Object.assign(home, { animate: anim() })
    const later = home.appendChild(document.createElement('div'))
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay fade-in'
    overlay.innerHTML = '<div class="modal pop-in"><input id="x"><div class="scroll"></div></div>'
    const box = overlay.querySelector<HTMLElement>('.modal')!
    const scroller = overlay.querySelector('.scroll')!
    Object.assign(overlay, { animate: anim() })
    Object.assign(box, { animate: anim() })
    overlay.setAttribute('role', 'presentation')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    dialogLeaves(overlay, home, box, () => later, new Map([[scroller, 0]]))
    // a microtask on, so a dialog opened in the same tick has mounted
    expect(overlay.isConnected).toBe(false)
    await Promise.resolve()
    expect(box.getAttribute('role')).toBeNull()
    expect(box.getAttribute('aria-modal')).toBeNull()
    expect(overlay.classList.contains('leaving')).toBe(true)
    expect(overlay.nextElementSibling).toBe(later)
    expect(overlay.inert).toBe(true)
    expect(overlay.getAttribute('aria-hidden')).toBe('true')
    expect(overlay.querySelector('[id]')).toBeNull()
    expect(overlay.classList.contains('fade-in')).toBe(false)
    expect(box.classList.contains('pop-in')).toBe(false)
    expect(box.animate).toHaveBeenCalled()
    home.remove()
  })

  it('not one still on the page, one that played a Svelte outro (inert), or one whose home is gone', async () => {
    const home = document.createElement('div')
    Object.assign(home, { animate: anim() })
    const overlay = document.createElement('div')
    Object.assign(overlay, { animate: anim() })
    dialogLeaves(overlay, home, overlay, () => null)
    await Promise.resolve()
    expect(overlay.isConnected).toBe(false)
    document.body.appendChild(home)
    overlay.inert = true
    dialogLeaves(overlay, home, overlay, () => null)
    await Promise.resolve()
    expect(overlay.isConnected).toBe(false)
    home.remove()
  })

  it('a cursor menu only if it opened with .pop-in', () => {
    const home = document.body.appendChild(document.createElement('div'))
    Object.assign(home, { animate: anim() })
    const plain = document.createElement('div')
    Object.assign(plain, { animate: anim() })
    menuLeaves(plain, home)
    expect(plain.isConnected).toBe(false)
    const menu = document.createElement('div')
    menu.className = 'menu pop-in'
    Object.assign(menu, { animate: anim() })
    menuLeaves(menu, home)
    expect(menu.parentElement).toBe(home)
    expect(menu.inert).toBe(true)
    home.remove()
  })
})

describe('day two: picks slide, images fade in (#845)', () => {
  const anim = () => vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve(), onfinish: null, oncancel: null }))
  it('slidePick lays a stand-in under the labels and holds the new option\'s own look until it lands', () => {
    const row = document.body.appendChild(document.createElement('div'))
    const a = row.appendChild(document.createElement('button'))
    const b = row.appendChild(document.createElement('button'))
    b.style.backgroundColor = 'rgb(1, 2, 3)'
    const run: { onfinish: null | (() => void); oncancel: null | (() => void); cancel: () => void } = { onfinish: null, oncancel: null, cancel() {} }
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => run, configurable: true, writable: true })
    slidePick(row, a, b)
    const thumb = row.firstElementChild as HTMLElement
    expect(thumb.tagName).toBe('SPAN')
    expect(thumb.style.background).toContain('rgb(1, 2, 3)')
    expect(b.style.background).not.toBe('') // held off (jsdom reads transparent back as none)
    run.onfinish!()
    expect(run.onfinish).toBeNull()
    expect(row.querySelector('span')).toBeNull()
    expect(b.style.background).toBe('')
    delete (HTMLElement.prototype as { animate?: unknown }).animate
    row.remove()
  })

  it('slidePick does nothing on first show or without motion', () => {
    const row = document.createElement('div')
    const b = row.appendChild(document.createElement('button'))
    slidePick(row, null, b)
    expect(row.children.length).toBe(1)
  })

  it('fadeOnLoad leaves a cached image alone, and never leaves a failed one hidden', () => {
    const img = document.createElement('img')
    Object.defineProperty(img, 'complete', { value: false })
    Object.assign(img, { animate: anim() })
    fadeOnLoad(img)
    expect(img.style.opacity).toBe('0')
    img.dispatchEvent(new Event('error'))
    expect(img.style.opacity).toBe('')
    const cached = document.createElement('img')
    Object.defineProperty(cached, 'complete', { value: true })
    Object.assign(cached, { animate: anim() })
    fadeOnLoad(cached)
    expect(cached.style.opacity).toBe('')
  })
})

describe('day two review fixes (#845)', () => {
  it('a menu keeps its --pop-origin as it leaves', () => {
    const home = document.body.appendChild(document.createElement('div'))
    const anim = () => ({ cancel() {}, finished: new Promise<void>(() => {}) })
    Object.assign(home, { animate: anim })
    const menu = document.createElement('div')
    menu.className = 'menu pop-in'
    menu.setAttribute('role', 'menu')
    menu.style.setProperty('--pop-origin', 'top left')
    Object.assign(menu, { animate: anim })
    menuLeaves(menu, home)
    expect(menu.style.transformOrigin).toMatch(/^(top left|left top)$/) // jsdom normalises the order
    expect(menu.getAttribute('role')).toBeNull()
    home.remove()
  })
})

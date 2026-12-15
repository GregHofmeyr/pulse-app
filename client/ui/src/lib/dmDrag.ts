// Drag a conversation onto a section of your list (#419): one of your categories, Pinned, or the main list. Within a
// category or the main list conversations stay newest first, so a drag only changes where one sits; within Pinned it
// also picks the place (#185): a line (`insert-before` / `insert-after` on a pinned row) shows where it goes. Hand-built on
// pointer events like the rail's drag (lib/railDrag.ts): a press becomes a drag only past DRAG_THRESHOLD, so a click
// still opens the conversation and right-click still opens its menu; the click a drag ends with is swallowed. The
// lifted row follows the pointer; the section under it is marked (`drop-here` on its `[data-drop]` element). Escape
// or a lost pointer puts it back. The right-click menu's Move to category stays the keyboard's way.
//
// A category's heading (`[data-cat]`) drags the same way to reorder your categories (#764): a line shows the place it
// goes among the others, above the heading it lands before, or under the last category when it goes last. Its menu's
// Move up / Move down stay the keyboard's way.
import { DRAG_THRESHOLD } from './drag'
import { capturePointer } from './pointerCapture'

/** Where a conversation can be dropped: a category of yours (by id), Pinned, or the main list. */
export type DropTarget = { kind: 'category'; id: string } | { kind: 'pinned'; index?: number } | { kind: 'rest' }

export type Placement = { pinned: boolean; category_id: string | null }

/** A `[data-drop]` value as a target: `category:<id>`, `pinned` or `rest`. */
export function parseDrop(v: string | null | undefined): DropTarget | null {
  if (v === 'pinned' || v === 'rest') return { kind: v }
  if (v?.startsWith('category:') && v.length > 9) return { kind: 'category', id: v.slice(9) }
  return null
}

/** The placement a drop asks for, or null when it changes nothing. Into a category: shown there, so not pinned
 *  (Pinned wins over a category). Onto Pinned: pinned, its category kept. Onto the main list: out of both. */
export function dropPlacement(now: Placement, target: DropTarget): Placement | null {
  const next: Placement =
    target.kind === 'category' ? { pinned: false, category_id: target.id }
    : target.kind === 'pinned' ? { pinned: true, category_id: now.category_id }
    : { pinned: false, category_id: null }
  return next.pinned === now.pinned && next.category_id === now.category_id ? null : next
}

export type ConvDragOptions = {
  /** `id` was dropped on `target`. Not called for a drop outside every section. */
  onDrop: (id: string, target: DropTarget) => void
  /** A category was dropped at `index` among your categories (#764). Not called for a drop that leaves it where it was. */
  onCategoryDrop?: (id: string, index: number) => void
  /** A conversation's drag started (true) or ended (false), to show the drop sections that are empty. A category's
   *  drag doesn't call it: those sections aren't places a category goes. */
  onLift?: (lifted: boolean) => void
  /** No dragging (nowhere to drop: no categories and nothing pinned). */
  disabled?: boolean
  /** What's under a point, top first (`document.elementsFromPoint`; tests pass their own). */
  hitTest?: (x: number, y: number) => Element[]
}

type Drag = {
  id: string
  /** a category's heading (#764), not a conversation */
  cat: boolean
  pointerId: number
  startX: number
  startY: number
  row: HTMLElement
  live: boolean
  over: HTMLElement | null
  /** over Pinned (#185): the place among the other pinned rows, and the row its line is drawn on */
  index: number | null
  line: HTMLElement | null
}

/** Over Pinned (#185): where among `rows` (the other pinned rows, top to bottom) a pointer at `y` drops: before the
 *  first whose middle is below it. */
export function pinnedSlot(rows: { top: number; height: number }[], y: number): number {
  const i = rows.findIndex((r) => y < r.top + r.height / 2)
  return i < 0 ? rows.length : i
}

export function convDrag(node: HTMLElement, options: ConvDragOptions) {
  let opts = options
  let drag: Drag | null = null

  const hit = (x: number, y: number) => (opts.hitTest ?? ((a: number, b: number) => document.elementsFromPoint?.(a, b) ?? []))(x, y)

  function mark(el: HTMLElement | null) {
    if (!drag || drag.over === el) return
    drag.over?.classList.remove('drop-here')
    el?.classList.add('drop-here')
    drag.over = el
  }

  function line(index: number | null, rows: HTMLElement[]) {
    if (!drag) return
    drag.line?.classList.remove('insert-before', 'insert-after')
    drag.index = index
    drag.line = index === null ? null : (rows[index] ?? rows.at(-1) ?? null)
    drag.line?.classList.add(index !== null && index < rows.length ? 'insert-before' : 'insert-after')
  }

  /** A category's place (#764): `index` among the other headings; the line goes above that heading, or under the
   *  last shown element of the last category when it goes last. */
  function catLine(index: number | null, heads: HTMLElement[]) {
    if (!drag) return
    drag.line?.classList.remove('insert-before', 'insert-after')
    drag.index = index
    if (index === null || !heads.length) return void (drag.line = null)
    if (index < heads.length) {
      drag.line = heads[index]
      drag.line.classList.add('insert-before')
      return
    }
    const block = heads.at(-1)!.closest<HTMLElement>('[data-drop]')
    const shown = [...(block?.children ?? [])].filter((el): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0)
    drag.line = shown.at(-1) ?? heads.at(-1)!
    drag.line.classList.add('insert-after')
  }

  function clear() {
    if (drag?.live && !drag.cat) opts.onLift?.(false)
    if (drag) {
      drag.row.classList.remove('lifted')
      drag.row.style.transform = ''
      drag.over?.classList.remove('drop-here')
      drag.line?.classList.remove('insert-before', 'insert-after')
    }
    node.classList.remove('dragging')
    drag = null
    window.removeEventListener('keydown', escape, true)
  }

  function start(d: Drag) {
    d.live = true
    node.classList.add('dragging')
    d.row.classList.add('lifted')
    try {
      capturePointer(d.row, d.pointerId)
    } catch {
      // a synthetic pointer (tests) can't be captured: the node still gets its moves
    }
    window.addEventListener('keydown', escape, true)
    if (!d.cat) opts.onLift?.(true)
  }

  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    if (!drag.live) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      start(drag)
    }
    if (drag.cat) {
      // a heading only moves up and down
      drag.row.style.transform = `translate(0px, ${dy}px)`
      const row = drag.row
      const all = [...node.querySelectorAll<HTMLElement>('[data-cat]')]
      const heads = all.filter((h) => h !== row)
      const slot = pinnedSlot(heads.map((h) => h.getBoundingClientRect()), e.clientY)
      // where it is now: no line, and no drop
      catLine(slot === all.indexOf(row) ? null : slot, heads)
      return
    }
    drag.row.style.transform = `translate(${dx}px, ${dy}px)`
    // what's under the lifted row (it's on top, and keeps the pointer capture, so it isn't made pointer-transparent)
    const row = drag.row
    const below = hit(e.clientX, e.clientY).find((el) => !row.contains(el))
    const under = below?.closest<HTMLElement>('[data-drop]') ?? null
    mark(under && node.contains(under) ? under : null)
    if (drag.over?.dataset.drop === 'pinned') {
      const rows = [...drag.over.querySelectorAll<HTMLElement>('[data-conv]')].filter((r) => r !== row)
      line(pinnedSlot(rows.map((r) => r.getBoundingClientRect()), e.clientY), rows)
    } else line(null, [])
  }

  function up(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return
    const d = drag
    if (!d.live) {
      drag = null
      return
    }
    // the click this press ends with is the drag's, not a click on the conversation
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
    if (d.cat) {
      const index = d.index
      const from = [...node.querySelectorAll<HTMLElement>('[data-cat]')].indexOf(d.row)
      clear()
      if (index !== null && index !== from) opts.onCategoryDrop?.(d.id, index)
      return
    }
    const parsed = parseDrop(d.over?.dataset.drop)
    const target = parsed?.kind === 'pinned' && d.index !== null ? { ...parsed, index: d.index } : parsed
    clear()
    if (target) opts.onDrop(d.id, target)
  }

  function swallow(e: MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
  }

  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !drag?.live) return
    e.preventDefault()
    e.stopPropagation()
    clear()
  }

  function down(e: PointerEvent) {
    if (opts.disabled || e.button !== 0 || drag) return
    const head = (e.target as Element).closest?.<HTMLElement>('[data-cat]')
    if (head && node.contains(head) && opts.onCategoryDrop) {
      drag = { id: head.dataset.cat!, cat: true, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, row: head, live: false, over: null, index: null, line: null }
      return
    }
    const row = (e.target as Element).closest?.<HTMLElement>('[data-conv]')
    if (!row || !node.contains(row)) return
    drag = { id: row.dataset.conv!, cat: false, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, row, live: false, over: null, index: null, line: null }
  }

  function cancel(e: PointerEvent) {
    if (drag && e.pointerId === drag.pointerId) clear()
  }

  node.addEventListener('pointerdown', down)
  node.addEventListener('pointermove', move)
  node.addEventListener('pointerup', up)
  node.addEventListener('pointercancel', cancel)
  return {
    update(o: ConvDragOptions) {
      opts = o
      if (o.disabled && drag) clear()
    },
    destroy() {
      clear()
      window.removeEventListener('click', swallow, { capture: true })
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', cancel)
    },
  }
}

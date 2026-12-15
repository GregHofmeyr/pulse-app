// Pointer capture that never throws. Capturing (or releasing) a pointer that is no longer active throws NotFoundError
// in browsers (a release after pointerup, a pen lifted mid-press) and in jsdom for synthetic test pointers; losing the
// capture then is harmless, so it's ignored.

/** Capture `id` on `el` if it can be; nothing if the pointer is gone. */
export function capturePointer(el: Element | null | undefined, id: number): void {
  try {
    el?.setPointerCapture?.(id)
  } catch {
    // the pointer is gone already
  }
}

/** Release `id` from `el` if it holds it. */
export function releasePointer(el: Element | null | undefined, id: number): void {
  try {
    if (el?.hasPointerCapture?.(id) ?? true) el?.releasePointerCapture?.(id)
  } catch {
    // released already
  }
}

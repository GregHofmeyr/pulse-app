import { errorText } from './tauri'

/** What the page knows that Rust doesn't, sent with a bug report (#605). Only these fields: never a window title. */
export type ReportUi = {
  stream: {
    live: { height: number; fps: number; audio: boolean; sound: string | null; source: string | null; reconnecting: boolean } | null
    watching: number
    watching_ghost: number
  }
  /** #607: the page's own memory (absent from an older page). */
  page?: PageUi
  /** The devices Settings has saved (`null` = system default): out of a call, the report says which mic Pulse uses. */
  audio?: AudioUi
}

export type AudioUi = { input: string | null; output: string | null }

/** Only the saved settings' two device choices go with a report (a missing or empty one is the system default). */
export function audioUi(cfg: { input?: string | null; output?: string | null }): AudioUi {
  return { input: cfg.input || null, output: cfg.output || null }
}

/** JS heap in MB where the engine says (WebView2 does, WebKit doesn't), and the DOM's size. */
export type PageUi = {
  js_heap_used_mb: number | null
  js_heap_total_mb: number | null
  js_heap_limit_mb: number | null
  dom_nodes: number | null
}

type HeapLike = { usedJSHeapSize?: number; totalJSHeapSize?: number; jsHeapSizeLimit?: number }

const mb = (b: number | undefined) => (typeof b === 'number' && Number.isFinite(b) ? Math.round(b / (1024 * 1024)) : null)

/** `perf`/`doc`: the page's `performance` and `document` (passed in for tests). */
export function pageUi(
  perf: { memory?: HeapLike } | undefined = globalThis.performance as { memory?: HeapLike } | undefined,
  doc: { getElementsByTagName(t: string): { length: number } } | undefined = globalThis.document,
): PageUi {
  let dom: number | null = null
  try {
    dom = doc ? doc.getElementsByTagName('*').length : null
  } catch {
    dom = null
  }
  const m = perf?.memory
  return {
    js_heap_used_mb: mb(m?.usedJSHeapSize),
    js_heap_total_mb: mb(m?.totalJSHeapSize),
    js_heap_limit_mb: mb(m?.jsHeapSizeLimit),
    dom_nodes: dom,
  }
}

type LiveLike = { res: number; fps: number; audio: boolean; sound?: string; reconnecting?: boolean }

/** `surface`: the capture track's `displaySurface` (monitor / window / browser), if it says. */
export function reportUi(live: LiveLike | null, watching: { ghost?: boolean }[], surface: string | null | undefined): ReportUi {
  return {
    stream: {
      live: live && {
        height: live.res,
        fps: live.fps,
        audio: live.audio,
        sound: live.audio ? (live.sound ?? 'app') : null,
        source: surface ?? null,
        reconnecting: !!live.reconnecting,
      },
      watching: watching.length,
      watching_ghost: watching.filter((w) => w.ghost).length,
    },
  }
}

export type ReportStep = 'edit' | 'sending' | 'sent' | 'failed' | 'saving' | 'saved'
/** `note`: a second line once sent (#782: the mic sample couldn't go with it). */
export type ReportState = { step: ReportStep; message: string; note?: string }

/** The Rust side already retried once on a network blip; a failure here is final. `submit` answers with the short id,
 *  or (a bug report) the id and whether its mic sample was left off. */
export async function submitFlow(
  text: string,
  /** `noun`: what the thanks calls it ("Report", or "Idea" for #218). */
  deps: { submit: (t: string) => Promise<string | { id: string; sample_dropped?: boolean }>; onStep: (s: ReportState) => void; noun?: string },
): Promise<ReportState> {
  deps.onStep({ step: 'sending', message: '' })
  try {
    const r = await deps.submit(text)
    const short = typeof r === 'string' ? r : r.id
    const message = `Thanks! ${deps.noun ?? 'Report'} #${short} sent.`
    return typeof r !== 'string' && r.sample_dropped ? { step: 'sent', message, note: 'Sent without your mic sample.' } : { step: 'sent', message }
  } catch (e) {
    const msg = errorText(e)
    const unreachable = msg.startsWith("can't reach the server") || msg.startsWith('the server is having trouble')
    return { step: 'failed', message: unreachable ? "Couldn't reach the server." : msg }
  }
}

export async function saveFlow(text: string, deps: { save: (t: string) => Promise<string> }): Promise<ReportState> {
  try {
    const path = await deps.save(text)
    return { step: 'saved', message: `Saved to ${path} — send it to Greg.` }
  } catch (e) {
    return { step: 'failed', message: `Couldn't save the report: ${errorText(e)}` }
  }
}

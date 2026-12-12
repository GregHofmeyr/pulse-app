// Opening a build's link (#621): its page in its builds channel, when it's in a server you're in. One from outside a
// server you're in says so (BuildLinkDenied), as nothing here can show it. The core passes on links from other apps
// (the `build-link` event, or `take_build_link` for the one that started the app).
import { listen } from '@tauri-apps/api/event'
import { api } from './tauri'
import { app, ui } from './store.svelte'
import { parseBuildRef, type BuildRef } from './buildLinks'
import { heldCopy } from './builds'
import type { Message } from './protocol/Message'

export const buildLinks = $state({
  denied: false,
  /** A link from outside, waiting for the shell (signed in, your servers known: BuildLinkDenied opens it). */
  pending: null as BuildRef | null,
})

/** Open `ref`'s page; false (and `denied` set) when its channel isn't one of yours. */
export function openBuildLink(ref: BuildRef): boolean {
  const ch = app.state.channels[ref.channelId]
  if (!ch || ch.kind !== 'builds') {
    buildLinks.denied = true
    return false
  }
  ui.goTo = ch.id
  ui.openBuild = { channelId: ch.id, messageId: ref.messageId }
  return true
}

function opened(raw: string | null | undefined) {
  const ref = parseBuildRef(raw)
  if (ref) buildLinks.pending = ref
}

/** Listen for build links, then take the one that started the app, if any. */
export async function startBuildLinks(): Promise<() => void> {
  const off = await listen<string>('build-link', (e) => opened(e.payload))
  opened(await api.takeBuildLink().catch(() => null))
  return off
}

/** A linked build as a chat card shows it: loading, the build, or gone (not yours to see, or deleted). */
export type LinkedBuild = { status: 'loading' } | { status: 'ok'; message: Message } | { status: 'gone' }

/** Builds asked of the server for chat cards, kept for the session so a card never asks in a loop. */
export const linkedBuilds = $state<Record<string, LinkedBuild>>({})

/** Load `ref`'s build for a card: a copy already held, else once from the server (which checks you may see it). */
export function loadLinkedBuild(ref: BuildRef): void {
  const key = `${ref.channelId}/${ref.messageId}`
  if (linkedBuilds[key]) return
  const held = heldCopy(app.state, ref.channelId, ref.messageId)
  if (held) {
    linkedBuilds[key] = { status: 'ok', message: held }
    return
  }
  if (!app.state.channels[ref.channelId]) {
    linkedBuilds[key] = { status: 'gone' }
    return
  }
  linkedBuilds[key] = { status: 'loading' }
  api.getBuild(ref.messageId).then(
    (m) => {
      linkedBuilds[key] = m.channel_id === ref.channelId && m.build && !m.deleted ? { status: 'ok', message: m } : { status: 'gone' }
    },
    () => { linkedBuilds[key] = { status: 'gone' } },
  )
}

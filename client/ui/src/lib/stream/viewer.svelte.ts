// Viewer UI state: the call view (which watch is in full view, where the shell should go next, a
// Join & watch waiting for its join), and the "<name> is live" toasts.
import { liveIn } from "../selectors";
import { app } from "../store.svelte";
import { voice, voiceApi } from "../voice.svelte";
import { stream, streamApi } from "./stream.svelte";
import { watchHooks } from "./watchHooks";
import {
  dropToast,
  miniPick,
  nextFocus,
  pushToast,
  TOAST_MS,
  watchMode,
  type Toast,
  type WatchKey,
} from "./viewer";
import { toastShown } from "../toastPrefs.svelte";

export type { WatchKey } from "./viewer";

const BAR_KEY = "pulse.fullbar";

export const callView = $state({
  /** The watch in full view. Kept while you're elsewhere, so the mini-preview takes you back to it. */
  full: null as WatchKey | null,
  /** The channel whose own stream (yours) is in full view (#609), in place of a watch: one or the other. */
  own: null as string | null,
  /** A channel the shell should show next (it clears this once it has). */
  goTo: null as string | null,
  /** A Join & watch whose join hasn't connected yet: the shell watches once it has. */
  joinThenWatch: null as WatchKey | null,
  /** Full views on screen (not just remembered for the mini-preview): the shell makes room while > 0. A count,
   *  so swapping the stream (one unmounts as the next mounts, in one flush) never reads as leaving. */
  fullViews: 0,
  /** The stream the mini-preview showed last (#62): it stays on it while it's watched, see `miniWatch`. */
  mini: null as WatchKey | null,
  /** Full view is fullscreen (#62): here, not in FullView, so swapping the focused stream keeps it. */
  screen: false,
  /** Full view's bottom bar is hidden (#62), remembered. */
  barHidden: loadBarHidden(),
});

function loadBarHidden(): boolean {
  try {
    return localStorage.getItem(BAR_KEY) === "hidden";
  } catch {
    return false;
  }
}

/** Full view's "Hide the bar" toggle (#62). */
export function toggleBar() {
  callView.barHidden = !callView.barHidden;
  try {
    if (callView.barHidden) localStorage.setItem(BAR_KEY, "hidden");
    else localStorage.removeItem(BAR_KEY);
  } catch {
    // no storage: it holds for this session
  }
}

const same = (a: WatchKey | null, b: WatchKey | null) =>
  !!a && !!b && a.channelId === b.channelId && a.streamer === b.streamer;

/** The stream the mini-preview shows (#62): the focused one, else the one it showed before, else the newest. */
export function miniWatch(): WatchKey | null {
  const k = miniPick(stream.watching, callView.full, callView.mini);
  const pick = k && { channelId: k.channelId, streamer: k.streamer };
  if (!same(pick, callView.mini) && (pick || callView.mini))
    callView.mini = pick;
  return pick;
}

// the cap never drops the focused stream or the mini-preview's (#62)
watchHooks.keep = (w) => same(w, callView.full) || same(w, callView.mini);
// the focused stream ending (stopped here, or by its streamer) moves focus to the newest other watch, or to none
watchHooks.ended = (gone) => {
  if (!same(gone, callView.full)) return;
  const next = nextFocus(stream.watching, gone);
  callView.full = next && {
    channelId: next.channelId,
    streamer: next.streamer,
  };
  if (next) streamApi.setView(next.channelId, next.streamer, "full");
};

export const toasts = $state({ list: [] as Toast[] });

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const key = (channelId: string, streamer: string) => `${channelId}/${streamer}`;

export function showToast(t: Toast) {
  if (!toastShown("live")) return;
  const k = key(t.channelId, t.streamer);
  clearTimeout(timers.get(k));
  toasts.list = pushToast(toasts.list, t);
  timers.set(
    k,
    setTimeout(() => removeToast(t.channelId, t.streamer), TOAST_MS),
  );
}

export function removeToast(channelId: string, streamer: string) {
  const k = key(channelId, streamer);
  clearTimeout(timers.get(k));
  timers.delete(k);
  toasts.list = dropToast(toasts.list, channelId, streamer);
}

/** Puts `k` in full view (the high layer under Auto). */
export function openFull(k: WatchKey) {
  const prev = callView.full;
  // one stream in full view: the one there before goes back to a preview
  if (prev && (prev.channelId !== k.channelId || prev.streamer !== k.streamer))
    streamApi.setView(prev.channelId, prev.streamer, "preview");
  callView.own = null;
  callView.full = { channelId: k.channelId, streamer: k.streamer };
  streamApi.setView(k.channelId, k.streamer, "full");
}

/** Your own stream in `channelId` in full view (#609), to check what you're sending: the watch in full view (if any)
 *  goes back to a preview. */
export function openOwnFull(channelId: string) {
  closeFull();
  callView.own = channelId;
}

/** Back from your own stream's full view. */
export function closeOwnFull() {
  callView.own = null;
}

/** Back to the grid: the stream keeps playing as a preview. */
export function closeFull() {
  const f = callView.full;
  callView.full = null;
  if (f) streamApi.setView(f.channelId, f.streamer, "preview");
}

/** How Watch would watch this stream for you now (see `watchMode`). */
export function watchModeFor(channelId: string, streamer: string) {
  const allowGhosts = !!liveIn(app.state, channelId)[streamer]?.settings
    .allow_ghosts;
  return watchMode({ voiceChannelId: voice.channelId, channelId, allowGhosts });
}

/** Watch from a toast or the LIVE popover: the call view opens in full view on that stream. Out of
 *  the call, as a ghost when the stream allows it; else by joining the call first. */
export function watchStream(channelId: string, streamer: string) {
  if (watchModeFor(channelId, streamer) === "join")
    return joinAndWatch(channelId, streamer);
  // live in your call: watching here would end it, so that's asked first (and this runs again on yes)
  if (
    streamApi.watchClashes(channelId, streamer, () =>
      watchStream(channelId, streamer),
    )
  )
    return;
  removeToast(channelId, streamer);
  void streamApi.watch(channelId, streamer);
  openFull({ channelId, streamer });
  callView.goTo = channelId;
}

/** A stream in a voice channel you're not in: join it (leaving yours), then watch once connected. */
export function joinAndWatch(channelId: string, streamer: string) {
  removeToast(channelId, streamer);
  callView.joinThenWatch = { channelId, streamer };
  callView.goTo = channelId;
  // a second click while that join is in flight doesn't restart it
  if (voice.joining !== channelId) void voiceApi.join(channelId);
}

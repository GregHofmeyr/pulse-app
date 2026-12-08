// Screen-share state and actions: going live, watching, and keeping both in step with voice and
// the gateway. The `#v` connection is `StreamRoom`; stream audio is the Rust `#a` side.
import type { LocalVideoTrack } from "livekit-client";
import type { Event } from "../protocol/Event";
import type { Ready } from "../protocol/Ready";
import type { StreamEndReason } from "../protocol/StreamEndReason";
import type { StreamInfo } from "../protocol/StreamInfo";
import { displayName } from "../selectors";
import type { AppState } from "../state";
import { app } from "../store.svelte";
import { api, errorText, streamCmd } from "../tauri";
import { voice } from "../voice.svelte";
import { clampVolume, loadAudioConfig, playSound } from "../voiceui";
import { diag, startDiagnostics } from "./diag.svelte";
import type { Fps, Res } from "./encodings";
import {
  loadAudioMuted,
  loadGoLive,
  loadStreamVolumes,
  saveAudioMuted,
  saveGoLive,
  saveStreamVolumes,
  type GoLive,
} from "./prefs";
// `livekit-client` (and `./room`) load only when a stream is watched or started: not at boot
import type { StreamRoom } from "./room";
import { motion } from "../animate.svelte";
import { watchHooks } from "./watchHooks";
import {
  admit,
  followAlert,
  layerFor,
  muteToggle,
  liveEndSound,
  liveQuiet,
  toastFor,
  voiceOnlyStreamer,
  type Layer,
  type Quality,
  type View,
} from "./viewer";
import { observeFit } from "./fit";
import { frameOf } from "./ownCapture";
import { removeToast, showToast } from "./viewer.svelte";
import { liveNotice, liveWhere } from "../notify";
import { notifyPrefs } from "../notifyPrefs.svelte";
import { windowFocus } from "../windowFocus.svelte";
import {
  windowHandle,
  type Sound,
  type SoundStatus,
  type WindowRef,
} from "./sound";

/** `sound`: where stream audio comes from while `audio` is on (switchable live; unset reads as This app).
 *  `reconnecting`: the `#v` connection was lost and the share is being republished on a new one (#343). */
type Live = {
  channelId: string;
  res: Res;
  fps: Fps;
  audio: boolean;
  allowGhosts: boolean;
  audioMuted: boolean;
  label: string;
  encoderWarning: boolean;
  sound?: Sound;
  reconnecting?: boolean;
};
/** `ghost`: watched from outside that voice channel, under an anonymous identity (counted, never named). */
export type Watching = {
  channelId: string;
  streamer: string;
  quality: Quality;
  view: View;
  ghost?: boolean;
};

/**
 * A stream action that would end another of yours, put to you first (#339): one `#v` connection
 * either shares in your call or watches elsewhere as a ghost, never both. `watch`: you're live in
 * `liveIn`, and watching `streamer` in `channelId` would end it. `live`: you watch `streamer` in
 * `channelId` as a ghost, and going live in `liveIn` would end that. `run` is the action itself,
 * run once you choose to stop the other.
 */
export type StreamClash = {
  kind: "watch" | "live";
  liveIn: string;
  channelId: string;
  streamer: string;
  run: () => unknown;
};

/** How many streams you can watch at once; at the cap, a new watch stops the oldest first. */
export const MAX_WATCHED = 4;

export const stream = $state({
  room: null as StreamRoom | null,
  live: null as Live | null,
  /** Oldest first. An entry exists from the Watch click on, before its video is up. */
  watching: [] as Watching[],
  error: "",
  /** A failed watch, shown by the viewer's toast (`error` belongs to Go Live). */
  watchError: "",
  /** A neutral one-liner for the viewer, e.g. "<name> stopped streaming". */
  notice: "",
  /** The channel our own Stop just ended a share in, until the server's list drops us (not "live elsewhere"). */
  stopping: null as string | null,
  /** Stream playback volume per streamer (percent), remembered on this device: tiles and full view read it. */
  volumes: loadStreamVolumes() as Record<string, number>,
  /** While live with stream audio: the source heard and whether it has been (from Rust, every `SOUND_POLL_MS`). */
  sound: null as SoundStatus | null,
  /** A choice waiting on you before an action ends another stream of yours (the shell asks). */
  clash: null as StreamClash | null,
});

const SOUND_POLL_MS = 2_000;

/** After a server restart Ready lacks our stream (streams live in server memory): announce it again. */
export function needsReannounce(
  meId: string,
  live: { channelId: string } | null,
  readyStreams: StreamInfo[],
): boolean {
  if (!live) return false;
  return !readyStreams.some(
    (s) => s.channel_id === live.channelId && s.user_id === meId,
  );
}

/**
 * Tokens for async calls that a later call (or a cancel) supersedes: after every `await`, a call
 * checks `current(token)` and backs out if something newer has started since.
 */
export function generation() {
  let n = 0;
  return {
    next: () => ++n,
    current: (token: number) => token === n,
    cancel: () => void ++n,
  };
}

const PREVIEW_W = 480;
const PREVIEW_H = 270;
/** How long a preview shot waits for the capture's frame before skipping this one. */
const PREVIEW_FRAME_WAIT_MS = 2_000;
const PREVIEW_FIRST_MS = 1_000;
const PREVIEW_EVERY_MS = 15_000;
/**
 * LiveKit closing `#a` more often than this is a fight, not bad luck (the same account signed in
 * twice: each `#a` join kicks the other's): stop reconnecting, or the two clients loop forever.
 */
const AUDIO_RECONNECTS_MAX = 3;
const AUDIO_RECONNECT_WINDOW_MS = 60_000;
/**
 * A share whose `#v` connection LiveKit gave up on is republished on a new one (#343): tries with backoff from
 * `firstMs` up to `maxMs` apart, for `windowMs` (inside the 60 s the server keeps it Reconnecting). Mutable for tests.
 */
export const RESUME = { firstMs: 1_000, maxMs: 8_000, windowMs: 50_000 };
/** A stream a server restart dropped from Ready and that comes back within this is re-announced, not new. */
const BACK_WITHIN_MS = 60_000;

// Not reactive: handles the UI never reads.
let roomChannel: string | null = null;
/** The `#v` connection is a ghost's (anonymous, subscribe only). */
let roomGhost = false;
let connecting: {
  channelId: string;
  ghost: boolean;
  p: Promise<StreamRoom>;
} | null = null;
/** A ghost connection LiveKit dropped: where, and when (the voice-only notice may come after). */
let ghostLost: { channelId: string; at: number } | null = null;
const GHOST_LOST_WINDOW_MS = 10_000;
/**
 * Ghost watches a server restart dropped (#150): ghost identities live only in the server's memory, so its startup
 * join check removes our ghost connection while the gateway is down. They're watched again, with a fresh ghost
 * connection, once the server is back and the stream is too (within `BACK_WITHIN_MS` of the Ready).
 */
let restartLost: Watching[] = [];
let restartGiveUp: ReturnType<typeof setTimeout> | null = null;
const LOST = "Stopped watching: the connection was lost";
const VOICE_ONLY = (name: string) => `${name} switched to voice-only`;
/** A ghost who joined the call waits this long for it to connect before watching as themselves. */
const UPGRADE_WAIT_MS = 15_000;
let liveTrack: LocalVideoTrack | null = null;
/** The shared window while live with stream audio (`null`: a screen), for an audio restart. */
let liveWindow: WindowRef | null = null;
let stopSoundPoll: (() => void) | null = null;

/** Keeps `stream.sound` current for `live` until stopped (or that share is over). */
function startSoundPoll(live: Live): () => void {
  const poll = async () => {
    const s = await streamCmd.audioStatus().catch(() => null);
    if (stream.live === live) stream.sound = s;
  };
  void poll();
  const t = setInterval(poll, SOUND_POLL_MS);
  return () => clearInterval(t);
}
/** When LiveKit last closed `#a` under us, within `AUDIO_RECONNECT_WINDOW_MS`. */
let audioClosedAt: number[] = [];
/** Streams we knew that the last Ready left out (`channel/user` → when): a server restart. */
const vanished = new Map<string, number>();
const streamKey = (channelId: string, userId: string) =>
  `${channelId}/${userId}`;
let stopPreview: (() => void) | null = null;
let stopOutDiag: (() => void) | null = null;
/** Inbound diagnostics sample the watch shown in full view: its key, and the stop function. */
let inDiag: { key: string; stop: () => void } | null = null;
/** One `<video>` per watch, owned here so it moves between hosts without restarting. */
const videos = new Map<string, HTMLVideoElement>();
/** Per watch: the layer its `<video>` needs as a preview, from its size on screen (#582), and the observer's stop. */
const fits = new Map<string, { layer: Layer; stop: () => void }>();
/** Watches whose video is up (`room.watch` resolved) → their time to the first frame, in ms. */
const up = new Map<string, number>();
/** Per watch: a later watch of the same stream, or its end, supersedes the calls in flight. */
const watchGens = new Map<string, ReturnType<typeof generation>>();
/** Go Live in flight (a second click joins it) and its channel. */
let pendingLive: { channelId: string; p: Promise<void> } | null = null;
const liveGen = generation();

const logError = (ev: string) => (e: unknown) =>
  streamCmd.log({ ev, error: errorText(e) });
const meId = () => app.state.me?.id ?? "";

// Forget `stopping` once the server's list no longer has our stream there (it follows app state, mounted or not).
$effect.root(() => {
  $effect(() => {
    const ch = stream.stopping;
    if (ch && !app.state.streams[ch]?.[meId()]) stream.stopping = null;
  });
});

function nameOf(channelId: string, userId: string): string {
  return displayName(
    app.state,
    app.state.channels[channelId]?.server_id ?? null,
    userId,
  );
}

/** Which `#v` connection is current (by identity: the store's copy may be a reactive proxy). */
let roomGen = 0;

/** The `#v` connection for `channelId` (as a ghost or as yourself), connecting (once) if needed.
 *  Another channel's, or the other kind, goes first, and the watches on it with it. */
async function ensureRoom(
  channelId: string,
  ghost = false,
): Promise<StreamRoom> {
  if (
    stream.room &&
    roomChannel === channelId &&
    roomGhost === ghost &&
    stream.room.connected
  )
    return stream.room;
  if (connecting?.channelId === channelId && connecting.ghost === ghost)
    return connecting.p;
  if (stream.room) {
    const was = { channelId: roomChannel, ghost: roomGhost };
    // what we watch on a connection of another kind or channel goes with it (not a dropped one's)
    if (was.channelId !== channelId || was.ghost !== ghost) {
      await endWatches(
        (w) => w.channelId === was.channelId && !!w.ghost === was.ghost,
        true,
      );
    }
    await disconnect();
  }
  const p = import("./room").then(({ StreamRoom }) =>
    StreamRoom.connect(channelId, ghost),
  );
  connecting = { channelId, ghost, p };
  try {
    const room = await p;
    stream.room = room;
    roomChannel = channelId;
    roomGhost = ghost;
    const mine = ++roomGen;
    room.onLost(() => void roomLost(mine));
    return room;
  } finally {
    if (connecting?.p === p) connecting = null;
  }
}

async function disconnect() {
  roomGen++; // what LiveKit reports about the old connection from here on is our own doing
  const room = stream.room;
  stream.room = null;
  roomChannel = null;
  roomGhost = false;
  await room?.disconnect().catch(logError("disconnect_error"));
}

/**
 * LiveKit gave up on the `#v` connection: what we share and watch on it is dead, so end it (and
 * the live freeze with it) rather than sit "live" with nothing going out. `mine` is the
 * connection's generation: our own `disconnect()` (or a newer connection) moves it on, so it never counts.
 */
async function roomLost(mine: number) {
  if (mine !== roomGen || !stream.room) return;
  const was = { channelId: roomChannel, ghost: roomGhost };
  stream.room = null;
  roomChannel = null;
  roomGhost = false;
  streamCmd.log({
    ev: "room_lost",
    live: !!stream.live,
    watching: stream.watching.length,
    ghost: was.ghost,
  });
  if (!stream.live && !stream.watching.length) return;
  if (was.ghost && was.channelId) {
    // the server removed us: we joined that call (watch again as ourselves), or ghosts were
    // switched off (say so, now or when the event that says why arrives)
    const channelId = was.channelId;
    if (voice.channelId === channelId) return upgrade(channelId);
    if (app.state.conn !== "connected") {
      // the gateway is down too: a server restart (or our network), so watch again once it's back
      restartLost = stream.watching
        .filter((w) => w.channelId === channelId && w.ghost)
        .map((w) => ({ ...w }));
      streamCmd.log({
        ev: "ghost_lost_in_restart",
        watches: restartLost.length,
      });
      await endWatches((w) => w.channelId === channelId && !!w.ghost, false);
      return;
    }
    const blocker = voiceOnlyStreamer(app.state.streams[channelId]);
    ghostLost = blocker ? null : { channelId, at: Date.now() };
    stream.notice = blocker ? VOICE_ONLY(nameOf(channelId, blocker)) : LOST;
    await endWatches((w) => w.channelId === channelId && !!w.ghost, false);
    return;
  }
  // only what was on the lost connection: a watch started on a new one meanwhile stays
  const lost = new Set(
    stream.watching.map((w) => streamKey(w.channelId, w.streamer)),
  );
  if (lost.size) stream.notice = LOST;
  // our share survives a blip (#343): the capture carries on, and goes out again on a new connection
  if (stream.live) void resumeLive(stream.live);
  await endWatches((w) => lost.has(streamKey(w.channelId, w.streamer)), true);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Republishes `live`'s capture on a new `#v` connection after LiveKit gave up on the old one (#343), trying with
 * backoff for `RESUME.windowMs`; the server shows it Reconnecting meanwhile and Live again once `#v` is back. Stop, a
 * voice change, the server ending it or the capture ending call it off; out of time, the share ends and says so.
 */
async function resumeLive(live: Live) {
  const token = liveGen.next();
  const going = () => liveGen.current(token) && stream.live === live;
  live.reconnecting = true;
  streamCmd.log({ ev: "live_resume_start" });
  const deadline = Date.now() + RESUME.windowMs;
  let backoff = RESUME.firstMs;
  for (let attempt = 1; going(); attempt++) {
    const track = liveTrack;
    if (!track || track.mediaStreamTrack.readyState === "ended")
      return onTrackEnded();
    try {
      const room = await ensureRoom(live.channelId);
      if (!going()) return stopIfOrphaned(track);
      await room.publish(track, live.res, live.fps);
      if (!going()) {
        // stopped while publishing: that stop's unpublish may have run before this publish landed
        if (stream.live !== live)
          await room.unpublish().catch(logError("unpublish_error"));
        await releaseIfIdle();
        return stopIfOrphaned(track);
      }
      live.reconnecting = false;
      streamCmd.log({ ev: "live_resumed", attempt });
      stopOutDiag?.();
      stopOutDiag = startDiagnostics(
        "out",
        () => room.localStats(),
        live.fps,
        (warn) => {
          if (stream.live) stream.live.encoderWarning = warn;
        },
      );
      return;
    } catch (e) {
      logError("live_resume_error")(e);
    }
    if (Date.now() + backoff > deadline) break;
    await wait(backoff);
    backoff = Math.min(backoff * 2, RESUME.maxMs);
  }
  if (!going()) return;
  streamCmd.log({ ev: "live_resume_given_up" });
  stream.notice = "Streaming stopped: the connection was lost";
  liveGen.cancel();
  await endLive(true);
}

/** A capture a resume was holding when its share ended meanwhile: nothing will publish it again, so it stops. */
function stopIfOrphaned(track: LocalVideoTrack) {
  if (liveTrack !== track) track.stop();
}

/** Watch again what a restart dropped, for each of `streams` (now listed, or just started) it was on. */
async function rewatchAfterRestart(streams: StreamInfo[]) {
  for (const s of streams) {
    const i = restartLost.findIndex(
      (w) => w.channelId === s.channel_id && w.streamer === s.user_id,
    );
    if (i < 0) continue;
    const [w] = restartLost.splice(i, 1);
    if (!restartLost.length && restartGiveUp) {
      clearTimeout(restartGiveUp);
      restartGiveUp = null;
    }
    if (voice.channelId !== w.channelId && !s.settings.allow_ghosts) {
      stream.notice = VOICE_ONLY(nameOf(w.channelId, w.streamer));
      continue;
    }
    if (stream.watching.length >= MAX_WATCHED) continue; // they picked something else meanwhile
    streamCmd.log({ ev: "ghost_rewatch_after_restart" });
    await watch(w.channelId, w.streamer);
    const now = findWatch(w.channelId, w.streamer);
    if (now) {
      now.quality = w.quality;
      now.view = w.view;
      applyLayer(now);
      syncInDiag();
    }
  }
}

/** Nothing to publish or watch: let the connection go. */
async function releaseIfIdle() {
  if (!stream.live && !stream.watching.length && !connecting && !pendingLive)
    await disconnect();
}

function onTrackEnded() {
  streamCmd.log({ ev: "track_ended" });
  liveGen.cancel();
  void endLive(true);
}

/**
 * While we're live the UI holds still (emoji show their first frame, app.css `.streaming` pauses
 * CSS animation) so it doesn't cost game frames; it follows `stream.live`, so every way a share
 * ends (Stop, the capture ending, the server or a voice change ending it) lifts it. Call once
 * (the shell does, so it outlives the voice panel); the returned stop lifts it too.
 */
export function followLiveFreeze(): () => void {
  return $effect.root(() => {
    $effect(() => {
      if (!stream.live) return;
      document.body.classList.add("streaming");
      motion.streaming = true;
      return () => {
        document.body.classList.remove("streaming");
        motion.streaming = false;
      };
    });
  });
}

/**
 * Every 15 s while live: a 480×270 WebP (JPEG where the webview has no WebP) of what we share, for the LIVE popover.
 * The capture is attached to a `<video>` only for each shot (#766): a hidden one playing it the whole share took every
 * frame of it, at full size, between shots.
 */
function startPreview(channelId: string, track: MediaStreamTrack): () => void {
  let stopped = false;
  const canvas = document.createElement("canvas");
  canvas.width = PREVIEW_W;
  canvas.height = PREVIEW_H;
  const ctx = canvas.getContext("2d");

  const shot = async () => {
    if (stopped || !ctx) return;
    const video = await frameOf(track, PREVIEW_FRAME_WAIT_MS);
    if (!video) return;
    try {
      if (stopped) return;
      const scale = Math.min(
        PREVIEW_W / video.videoWidth,
        PREVIEW_H / video.videoHeight,
      );
      const w = video.videoWidth * scale;
      const h = video.videoHeight * scale;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, PREVIEW_W, PREVIEW_H);
      ctx.drawImage(video, (PREVIEW_W - w) / 2, (PREVIEW_H - h) / 2, w, h);
    } finally {
      video.srcObject = null;
    }
    const blob = await previewBlob(canvas);
    if (blob && !stopped)
      await streamCmd.previewPut(channelId, await blobBase64(blob));
  };
  const run = () => void shot().catch(logError("preview_error"));
  const first = setTimeout(run, PREVIEW_FIRST_MS);
  const every = setInterval(run, PREVIEW_EVERY_MS);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(every);
  };
}

/** The canvas as WebP; where the webview can't encode WebP (it hands back PNG, which for a busy
 *  frame can pass the server's 100 KB cap), as JPEG instead. */
export async function previewBlob(
  canvas: HTMLCanvasElement,
): Promise<Blob | null> {
  const encode = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.7));
  const webp = await encode("image/webp");
  if (!webp || webp.type === "image/webp") return webp;
  return encode("image/jpeg");
}

/** Base64 of a blob, without the `data:` prefix. */
function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () =>
      resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Ends our local share; `announce` false when the server already ended it. */
async function endLive(announce: boolean) {
  const live = stream.live;
  if (!live) return;
  stream.live = null;
  // from the moment the share is gone here: audio_stop below can take a while
  if (announce) stream.stopping = live.channelId;
  const track = liveTrack;
  liveTrack = null;
  track?.mediaStreamTrack.removeEventListener("ended", onTrackEnded);
  stopOutDiag?.();
  stopOutDiag = null;
  stopSoundPoll?.();
  stopSoundPoll = null;
  stream.sound = null;
  stopPreview?.();
  stopPreview = null;
  // stream sound winds down alongside (its capture teardown can take a while): viewers stop
  // seeing the share, and the server hears of it, without waiting for it
  const sound = live.audio
    ? streamCmd.audioStop().catch(logError("audio_stop_error"))
    : undefined;
  // the server call never holds up the local stop
  const server = announce
    ? streamCmd.stop(live.channelId).catch((e) => {
        // the server still lists us: say so again rather than hide it
        if (stream.stopping === live.channelId) stream.stopping = null;
        logError("stop_error")(e);
      })
    : Promise.resolve();
  await stream.room?.unpublish().catch(logError("unpublish_error"));
  await Promise.all([server, sound]);
  streamCmd.log({ ev: "stopped" });
  await releaseIfIdle();
}

/** The watch of `streamer` in `channelId`, if any. */
export function findWatch(
  channelId: string,
  streamer: string,
): Watching | undefined {
  return stream.watching.find(
    (w) => w.channelId === channelId && w.streamer === streamer,
  );
}

/** The watch's `<video>` (not reactive: read it where a watch is known to exist), or null. */
export function videoOf(
  channelId: string,
  streamer: string,
): HTMLVideoElement | null {
  return videos.get(streamKey(channelId, streamer)) ?? null;
}

/** Inbound diagnostics (and the first-frame time) follow the watch in full view, once its video is up. */
function syncInDiag() {
  const full = stream.watching.find(
    (w) => w.view === "full" && up.has(streamKey(w.channelId, w.streamer)),
  );
  const key = full && streamKey(full.channelId, full.streamer);
  diag.firstFrameMs = key ? (up.get(key) ?? null) : null;
  if (inDiag?.key === key) return;
  inDiag?.stop();
  inDiag = null;
  if (!full || !key) return;
  const { streamer } = full;
  inDiag = {
    key,
    stop: startDiagnostics(
      "in",
      () => stream.room?.remoteStats(streamer) ?? Promise.resolve(undefined),
      0,
    ),
  };
}

/** Asks the room for the layer `w`'s view and quality call for; with several watched, a preview tops out at medium (#62). */
function applyLayer(w: Watching) {
  const fit = fits.get(streamKey(w.channelId, w.streamer))?.layer;
  stream.room?.setLayer(
    w.streamer,
    layerFor(w.view, w.quality, fit, stream.watching.length > 1),
  );
}

/** The watch count changed (#62): every watch whose video is up re-aims (a tile's medium cap comes or goes). */
function reaimAll() {
  for (const w of stream.watching)
    if (up.has(streamKey(w.channelId, w.streamer))) applyLayer(w);
}

/** Which watches the cap must not drop (#62); `viewer.svelte` sets the real rule through `watchHooks`. */
export function setWatchKeep(f: (w: Watching) => boolean) {
  watchHooks.keep = (w) => {
    const x = findWatch(w.channelId, w.streamer);
    return !!x && f(x);
  };
}

/** The volume a stream had before its mute button muted it (#62), for this session. */
const mutedFrom = new Map<string, number>();

/**
 * Stops watching locally; `announce` false when the stream is already gone on the server. Supersedes
 * the watch's calls in flight, and its `<video>` goes (out of the DOM, `srcObject` cleared).
 */
async function endWatch(
  channelId: string,
  streamer: string,
  announce: boolean,
) {
  const k = streamKey(channelId, streamer);
  if (!findWatch(channelId, streamer)) return;
  stream.watching = stream.watching.filter(
    (w) => streamKey(w.channelId, w.streamer) !== k,
  );
  watchHooks.ended({ channelId, streamer });
  reaimAll();
  watchGens.get(k)?.cancel();
  watchGens.delete(k);
  up.delete(k);
  stream.room?.unwatch(streamer);
  const el = videos.get(k);
  videos.delete(k);
  fits.get(k)?.stop();
  fits.delete(k);
  if (el) {
    el.srcObject = null;
    el.remove();
  }
  syncInDiag();
  await Promise.all([
    streamCmd
      .audioWatch(channelId, streamer, false)
      .catch(logError("audio_watch_error")),
    announce
      ? streamCmd.unwatch(channelId, streamer).catch(logError("unwatch_error"))
      : undefined,
  ]);
}

/**
 * A ghost who joined the call they were watching from outside: the ghost connections go (the
 * server removes them too) and the same streams are watched again as themselves, once the call
 * is connected (the stream ticket needs the server to know they're in it). One 👻 becomes a name.
 */
let upgrading: string | null = null;
async function upgrade(channelId: string) {
  if (upgrading === channelId) return;
  upgrading = channelId;
  try {
    const again = stream.watching
      .filter((w) => w.channelId === channelId && w.ghost)
      .map((w) => ({ ...w }));
    streamCmd.log({ ev: "ghost_upgrade", watches: again.length });
    await endWatches((w) => w.channelId === channelId && !!w.ghost, true);
    if (roomGhost && roomChannel === channelId) await disconnect();
    const t0 = Date.now();
    while (
      voice.channelId === channelId &&
      voice.connection !== "connected" &&
      Date.now() - t0 < UPGRADE_WAIT_MS
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (voice.channelId !== channelId) return;
    for (const w of again) {
      if (!app.state.streams[channelId]?.[w.streamer]) continue; // ended meanwhile
      await watch(channelId, w.streamer);
      const now = findWatch(channelId, w.streamer);
      if (now) {
        now.quality = w.quality;
        now.view = w.view;
        applyLayer(now);
        syncInDiag();
      }
    }
  } finally {
    upgrading = null;
  }
}

/** A stream in `channelId` went voice-only (or a voice-only one started there): our ghost watches
 *  there end with "<name> switched to voice-only" (the server is removing the connections). */
async function voiceOnly(channelId: string, streamer: string) {
  const lostHere =
    ghostLost?.channelId === channelId &&
    Date.now() - ghostLost.at < GHOST_LOST_WINDOW_MS;
  const watchingHere = stream.watching.some(
    (w) => w.channelId === channelId && w.ghost,
  );
  if (!watchingHere && !lostHere) return;
  ghostLost = null;
  stream.notice = VOICE_ONLY(nameOf(channelId, streamer));
  await endWatches((w) => w.channelId === channelId && !!w.ghost, false);
  await releaseIfIdle();
}

/** A snapshot of the watches matching `pred`, ended one by one. */
async function endWatches(pred: (w: Watching) => boolean, announce: boolean) {
  for (const { channelId, streamer } of stream.watching.filter(pred))
    await endWatch(channelId, streamer, announce);
}

/** Watches `streamer` in `channelId`: as yourself in that call, else as a ghost (the caller has
 *  checked the stream allows ghosts). */
async function watch(channelId: string, streamer: string): Promise<void> {
  if (findWatch(channelId, streamer)) return; // a second click
  if (watchClashes(channelId, streamer, () => watch(channelId, streamer)))
    return;
  const ghost = voice.channelId !== channelId;
  const k = streamKey(channelId, streamer);
  const gen = generation();
  watchGens.set(k, gen);
  const token = gen.next();
  const current = () => gen.current(token);
  stream.watchError = "";
  stream.notice = "";
  const el = document.createElement("video");
  el.autoplay = true;
  el.playsInline = true;
  el.muted = true; // stream audio plays from the Rust `#a` side
  videos.set(k, el);
  fits.get(k)?.stop();
  const fit = { layer: "low" as Layer, stop: () => {} };
  fits.set(k, fit);
  // a preview asks for a bigger layer as soon as it's bigger on screen than the one it has, and a smaller one a moment
  // after it shrinks; full view and Data saver don't follow it (layerFor)
  fit.stop = observeFit(el, (layer) => {
    if (fits.get(k) !== fit) return;
    fit.layer = layer;
    const w = findWatch(channelId, streamer);
    if (w?.view === "preview" && up.has(k)) applyLayer(w);
  });
  const entry: Watching = {
    channelId,
    streamer,
    quality: "auto",
    view: "preview",
    ...(ghost ? { ghost } : {}),
  };
  const { list, dropped } = admit<Watching>(
    stream.watching,
    entry,
    MAX_WATCHED,
    (w) => watchHooks.keep(w),
  );
  // the cap: the oldest watches stop first (their calls in flight back out)
  const ending = dropped.map((d) => endWatch(d.channelId, d.streamer, true));
  stream.watching = list;
  reaimAll();
  await Promise.all(ending);
  if (!current()) return;
  try {
    const room = await ensureRoom(channelId, ghost);
    if (!current()) return;
    await streamCmd.watch(channelId, streamer, ghost);
    if (!current()) return;
    if (ghost) streamCmd.log({ ev: "ghost_watch" });
    const output = ghost ? (loadAudioConfig().output ?? null) : null;
    await streamCmd
      .audioWatch(channelId, streamer, true, ghost, output)
      .catch(logError("audio_watch_error"));
    if (!current()) {
      // stopped meanwhile, and that endWatch's "off" ran before this "on" landed
      if (!findWatch(channelId, streamer))
        await streamCmd
          .audioWatch(channelId, streamer, false)
          .catch(logError("audio_watch_error"));
      return;
    }
    const firstFrameMs = await room.watch(streamer, el);
    if (!current()) return;
    up.set(k, firstFrameMs);
    const w = findWatch(channelId, streamer);
    if (w) applyLayer(w);
    void streamCmd
      .setVolume(streamer, stream.volumes[streamer] ?? 100)
      .catch(logError("stream_volume_error"));
    syncInDiag();
  } catch (e) {
    if (!current()) return;
    stream.watchError = errorText(e);
    streamCmd.log({ ev: "watch_error", error: stream.watchError });
    await endWatch(channelId, streamer, true);
    await releaseIfIdle();
  }
}

/** The channel we're live in, or going live in. */
const liveChannel = () =>
  stream.live?.channelId ?? pendingLive?.channelId ?? null;

/** Watching `streamer` in `channelId` would be a ghost's watch and end the stream we're live with
 *  (or going live with) in our call: ask first (`stream.clash`, with `run` to run on Stop & watch). */
function watchClashes(
  channelId: string,
  streamer: string,
  run: () => unknown,
): boolean {
  const liveIn = liveChannel();
  if (!liveIn || liveIn === channelId || voice.channelId === channelId)
    return false;
  stream.clash = { kind: "watch", liveIn, channelId, streamer, run };
  return true;
}

const CAPTURE_ENDED = "The shared window or screen closed";

/** The server lists a stream of ours, in the call this client is in, that we aren't sending and
 *  aren't starting: e.g. its end reached us after a re-announce had overtaken it, so we stopped,
 *  and the server (rightly) sends the stream again. Nobody would ever see it end: stop it. (Not in
 *  that call: another of our devices may be the one streaming.) */
function stopGhost(info: StreamInfo) {
  const { channel_id: channelId, user_id: user } = info;
  if (user !== meId() || voice.channelId !== channelId) return;
  if (stream.live?.channelId === channelId || pendingLive) return;
  streamCmd.log({ ev: "ghost_stop" });
  void streamCmd.stop(channelId).catch(logError("ghost_stop_error"));
}

async function goLive(
  token: number,
  channelId: string,
  track: LocalVideoTrack,
  label: string,
  settings: GoLive,
) {
  stream.error = "";
  const { res, fps, audio, allowGhosts } = settings;
  const ended = () => track.mediaStreamTrack.readyState === "ended";
  let room: StreamRoom | null = null;
  let announced = false;
  try {
    if (ended()) throw new Error(CAPTURE_ENDED);
    room = await ensureRoom(channelId);
    if (!liveGen.current(token)) throw new Error("cancelled");
    await room.publish(track, res, fps);
    if (!liveGen.current(token)) throw new Error("cancelled");
    await streamCmd.goLive(channelId, {
      height: res,
      fps,
      audio,
      allow_ghosts: allowGhosts,
    });
    announced = true;
    if (!liveGen.current(token)) throw new Error("cancelled");
  } catch (e) {
    const cancelled = !liveGen.current(token);
    pendingLive = null; // this attempt is over: let releaseIfIdle drop the connection
    if (announced)
      await streamCmd.stop(channelId).catch(logError("stop_error"));
    // cancelled = Stop or a voice change meanwhile: the capture goes too; a plain failure keeps it for Retry
    await room?.unpublish(cancelled).catch(() => {});
    await releaseIfIdle();
    if (cancelled) {
      // cancelled before publishing: unpublish had nothing to stop, and the dialog has handed it over
      track.stop();
      return;
    }
    stream.error = errorText(e);
    streamCmd.log({ ev: "go_live_error", error: stream.error });
    throw e;
  }
  liveTrack = track;
  audioClosedAt = []; // a new share gets its own reconnects
  // muted stays muted from the last Go Live
  const audioMuted = audio && loadAudioMuted();
  const sound: Sound = settings.sound ?? "app";
  stream.live = {
    channelId,
    res,
    fps,
    audio,
    allowGhosts,
    audioMuted,
    label,
    encoderWarning: false,
    sound,
    reconnecting: false,
  };
  stream.sound = null;
  streamCmd.log({
    ev: "live",
    res,
    fps,
    audio,
    allowGhosts,
    ...(audio ? { sound } : {}),
  });
  // the shared window closed (or the capture otherwise ended); it may already have, before we listened
  track.mediaStreamTrack.addEventListener("ended", onTrackEnded);
  if (ended()) return onTrackEnded();
  if (audio) {
    const s = track.mediaStreamTrack.getSettings();
    // the capture source's own window handle where the webview gives one; the title is the fallback
    liveWindow =
      s.displaySurface === "window"
        ? { hwnd: windowHandle(s.deviceId), title: label }
        : null;
    // Video carries on without it; Rust retries the capture itself.
    await streamCmd
      .audioStart(channelId, liveWindow, sound, audioMuted)
      .catch(logError("audio_start_error"));
    if (liveTrack !== track) {
      // stopped meanwhile: that stop's audio_stop ran before this start landed
      await streamCmd.audioStop().catch(logError("audio_stop_error"));
      return;
    }
    // a mute clicked while starting reached Rust before there was a track to mute
    const muted = stream.live?.audioMuted ?? audioMuted;
    if (muted !== audioMuted)
      await streamCmd.audioMute(muted).catch(logError("audio_mute_error"));
    if (stream.live) {
      stopSoundPoll?.();
      stopSoundPoll = startSoundPoll(stream.live);
    }
  }
  stopPreview = startPreview(channelId, track.mediaStreamTrack);
  const r = room;
  stopOutDiag = startDiagnostics(
    "out",
    () => r.localStats(),
    fps,
    (warn) => {
      if (stream.live) stream.live.encoderWarning = warn;
    },
  );
}

/** The captured track while live, for the local preview (not reactive state: a track must not be proxied). */
export const liveMediaTrack = (): MediaStreamTrack | null =>
  liveTrack?.mediaStreamTrack ?? null;

export const streamApi = {
  /**
   * Publishes the picked `track` and tells everyone. Throws (and sets `stream.error`) on failure;
   * the track is left running for a retry. A second call while one is in flight joins it; while
   * live it does nothing.
   */
  goLive(
    channelId: string,
    track: LocalVideoTrack,
    label: string,
    settings: GoLive,
  ): Promise<void> {
    if (pendingLive) return pendingLive.p;
    if (stream.live) return Promise.resolve();
    const p = goLive(liveGen.next(), channelId, track, label, settings).finally(
      () => {
        if (pendingLive?.p === p) pendingLive = null;
        // a share that ended meanwhile skipped this (the attempt was still pending)
        void releaseIfIdle();
      },
    );
    pendingLive = { channelId, p };
    return p;
  },

  stop() {
    liveGen.cancel();
    return endLive(true);
  },

  /**
   * Watches `streamer` into a `<video>` this store owns (`videoOf`); a second call for the same
   * stream does nothing. At `MAX_WATCHED` the oldest watch stops first. Errors land in `stream.watchError`.
   * While we're live, a ghost's watch elsewhere asks first instead (`stream.clash`).
   */
  watch,

  /** Whether a watch of `streamer` in `channelId` must ask first (and now does); `run` runs on Stop & watch. */
  watchClashes,

  /** Going live in `channelId` would end a ghost watch elsewhere: ask first (`stream.clash`) and say
   *  so (true); `run` (going live) runs on Stop & go live. */
  goLiveClashes(channelId: string, run: () => unknown): boolean {
    const w = stream.watching.find((x) => x.ghost && x.channelId !== channelId);
    if (!w) return false;
    stream.clash = {
      kind: "live",
      liveIn: channelId,
      channelId: w.channelId,
      streamer: w.streamer,
      run,
    };
    return true;
  },

  /** The answer to `stream.clash`: `go` stops the other stream and runs the action; else nothing changes. */
  async resolveClash(go: boolean): Promise<void> {
    const c = stream.clash;
    stream.clash = null;
    if (!c || !go) return;
    streamCmd.log({ ev: "stream_clash", kind: c.kind });
    if (c.kind === "watch") {
      liveGen.cancel();
      await endLive(true);
      await c.run();
      return;
    }
    // straight from the click (the picker wants it), with the ghost watches ending alongside
    const ending = endWatches(
      (w) => !!w.ghost && w.channelId !== c.liveIn,
      true,
    );
    await Promise.all([ending.then(releaseIfIdle), c.run()]);
  },

  async unwatch(channelId: string, streamer: string): Promise<void> {
    await endWatch(channelId, streamer, true);
    await releaseIfIdle();
  },

  async unwatchAll(): Promise<void> {
    await endWatches(() => true, true);
    await releaseIfIdle();
  },

  setQuality(channelId: string, streamer: string, q: Quality) {
    const w = findWatch(channelId, streamer);
    if (!w) return;
    w.quality = q;
    applyLayer(w);
  },

  /** Grid tile or mini-preview (`preview`), or the main area (`full`): the layer and diagnostics follow. */
  setView(channelId: string, streamer: string, view: View) {
    const w = findWatch(channelId, streamer);
    if (!w) return;
    w.view = view;
    applyLayer(w);
    syncInDiag();
  },

  /** Remembered per streamer, and applied now (and each time a watch of them is up). */
  /** A stream's mute button (#62): to 0, remembering the volume; again, back to it. */
  toggleMute(streamer: string) {
    const t = muteToggle(
      stream.volumes[streamer] ?? 100,
      mutedFrom.get(streamer),
    );
    if (t.remembered === undefined) mutedFrom.delete(streamer);
    else mutedFrom.set(streamer, t.remembered);
    this.setStreamVolume(streamer, t.volume);
  },

  setStreamVolume(streamer: string, pct: number) {
    const v = clampVolume(pct);
    stream.volumes = { ...stream.volumes, [streamer]: v };
    saveStreamVolumes(stream.volumes);
    void streamCmd
      .setVolume(streamer, v)
      .catch(logError("stream_volume_error"));
  },

  /** Allow ghost viewers, mid-stream: the stream goes on. Off, the server removes the ghosts
   *  (their clients say "<name> switched to voice-only"). Remembered for the next Go Live. */
  async setAllowGhosts(on: boolean) {
    const live = stream.live;
    if (!live || live.allowGhosts === on) return;
    live.allowGhosts = on;
    saveGoLive({ ...loadGoLive(), allowGhosts: on });
    try {
      await streamCmd.goLive(live.channelId, {
        height: live.res,
        fps: live.fps,
        audio: live.audio,
        allow_ghosts: on,
      });
      streamCmd.log({ ev: "allow_ghosts", on });
    } catch (e) {
      logError("allow_ghosts_error")(e);
      if (stream.live === live) {
        live.allowGhosts = !on;
        stream.notice = on
          ? "Couldn't allow ghost viewers"
          : "Couldn't switch to voice-only";
      }
    }
  },

  /** The live stream's sound now comes from `sound` (the "no sound yet" note's one click); kept for an audio restart. */
  async switchSound(sound: Sound) {
    const live = stream.live;
    if (!live?.audio || live.sound === sound) return;
    const was = live.sound;
    live.sound = sound;
    streamCmd.log({ ev: "sound_switch", sound });
    try {
      await streamCmd.audioSound(sound);
    } catch (e) {
      // Rust kept the old source: so does an audio restart
      if (live.sound === sound) live.sound = was;
      logError("audio_sound_error")(e);
    }
    const s = await streamCmd.audioStatus().catch(() => null);
    if (stream.live === live) stream.sound = s;
  },

  async setAudioMuted(muted: boolean) {
    if (!stream.live?.audio) return;
    stream.live.audioMuted = muted;
    saveAudioMuted(muted);
    await streamCmd.audioMute(muted).catch(logError("audio_mute_error"));
  },

  /** Voice channel changed (`null` = left voice): a stream never outlives your voice channel, nor
   *  does what you watch as yourself. Ghost watches elsewhere carry on; ghost watches in the call
   *  you joined become watches as yourself. */
  async onVoiceChanged(channelId: string | null) {
    if (pendingLive && pendingLive.channelId !== channelId) liveGen.cancel();
    if (stream.live && stream.live.channelId !== channelId) {
      liveGen.cancel();
      await endLive(true);
    }
    await endWatches((w) => w.channelId !== channelId && !w.ghost, true);
    const ghostElsewhere = roomGhost && roomChannel !== channelId;
    if (stream.room && roomChannel !== channelId && !roomGhost)
      await disconnect();
    // voice can end without leave_voice (rejoin given up, a failed join): `#a` goes with it
    await streamCmd
      .audioLeave(ghostElsewhere ? roomChannel : channelId)
      .catch(logError("audio_leave_error"));
    if (
      channelId &&
      stream.watching.some((w) => w.channelId === channelId && w.ghost)
    )
      await upgrade(channelId);
  },

  /** LiveKit closed the `#a` connection under us: connect again once, for what we share and watch (up to `AUDIO_RECONNECTS_MAX` a minute). */
  async onAudioClosed(channelId: string) {
    streamCmd.log({ ev: "audio_closed" });
    const now = Date.now();
    audioClosedAt = [
      ...audioClosedAt.filter((t) => now - t < AUDIO_RECONNECT_WINDOW_MS),
      now,
    ];
    if (audioClosedAt.length > AUDIO_RECONNECTS_MAX) {
      streamCmd.log({ ev: "audio_reconnect_given_up" });
      const ours = stream.live?.channelId === channelId && stream.live.audio;
      if (ours || stream.watching.some((w) => w.channelId === channelId))
        stream.notice = "Stream audio stopped";
      return;
    }
    const live = stream.live;
    if (live?.channelId === channelId && live.audio) {
      const muted = live.audioMuted;
      try {
        await streamCmd.audioStart(
          channelId,
          liveWindow,
          live.sound ?? "app",
          muted,
        );
        const now = stream.live;
        if (!now?.audio) {
          // stopped (or live again without audio) meanwhile: that stop's audio_stop ran before this start landed
          await streamCmd.audioStop().catch(logError("audio_stop_error"));
        } else if (now !== live) {
          // stopped and live again with audio: this start may have replaced the new share's
          // (another window, another mute), so start that one again
          await streamCmd
            .audioStart(
              now.channelId,
              liveWindow,
              now.sound ?? "app",
              now.audioMuted,
            )
            .catch(logError("audio_start_error"));
        } else if (live.audioMuted !== muted) {
          await streamCmd
            .audioMute(live.audioMuted)
            .catch(logError("audio_mute_error"));
        }
      } catch (e) {
        logError("audio_restart_error")(e);
        if (stream.live === live) stream.notice = "Stream audio stopped";
      }
    }
    for (const { streamer } of stream.watching.filter(
      (w) => w.channelId === channelId,
    )) {
      const ghost = !!findWatch(channelId, streamer)?.ghost;
      const output = ghost ? (loadAudioConfig().output ?? null) : null;
      await streamCmd
        .audioWatch(channelId, streamer, true, ghost, output)
        .catch(logError("audio_watch_error"));
      // stopped meanwhile: that endWatch's "off" ran before this "on" landed
      if (!findWatch(channelId, streamer))
        await streamCmd
          .audioWatch(channelId, streamer, false)
          .catch(logError("audio_watch_error"));
    }
  },

  /** A `StreamEnded` from the gateway. */
  async onStreamEnded(
    channelId: string,
    userId: string,
    reason: StreamEndReason,
  ) {
    if (findWatch(channelId, userId)) {
      await endWatch(channelId, userId, false);
      stream.notice = `${nameOf(channelId, userId)} stopped streaming`;
      await releaseIfIdle();
    }
    // the server ended ours (e.g. timed out): stop sending into nothing
    if (userId === meId() && stream.live?.channelId === channelId) {
      streamCmd.log({ ev: "ended_by_server", reason });
      liveGen.cancel();
      await endLive(false);
    }
  },

  /** Every gateway event: stream starts toast the people in that voice channel, ends close the viewer. */
  onEvent(e: Event) {
    if (e.t === "StreamStarted" || e.t === "StreamUpdated") {
      stopGhost(e.d.stream);
      if (!e.d.stream.settings.allow_ghosts)
        void voiceOnly(e.d.stream.channel_id, e.d.stream.user_id);
    }
    if (e.t === "StreamStarted") {
      const { channel_id: channelId, user_id: streamer } = e.d.stream;
      const k = streamKey(channelId, streamer);
      const back = Date.now() - (vanished.get(k) ?? -Infinity) < BACK_WITHIN_MS;
      vanished.delete(k);
      // a stream re-announced after a server restart isn't news; Do Not Disturb (#45), yours or yours for the streamer
      // (#426), skips the toasts, the sound and the desktop notification
      const quiet =
        back ||
        liveQuiet(app.state, channelId, streamer, new Date().toISOString());
      const inCall = toastFor({ channelId, streamer }, voice.channelId, meId());
      if (!quiet && inCall) {
        showToast({ channelId, streamer, name: nameOf(channelId, streamer) });
        playSound("live");
      }
      // someone you follow (#60), anywhere you can see: the live toast (naming the channel when it isn't your call) and,
      // while Pulse isn't in focus, a desktop notification, like messages
      if (!quiet && followAlert(streamer, meId(), app.state.liveNotify)) {
        if (!inCall)
          showToast({
            channelId,
            streamer,
            name: nameOf(channelId, streamer),
            where: liveWhere(app.state, channelId) || undefined,
          });
        if (notifyPrefs.enabled && !windowFocus.focused)
          void api.notifyMessage(liveNotice(app.state, channelId, streamer));
      }
      // only a restart re-starts a stream we watch (a real stop ends the watch first): the
      // restarted server lost its viewers, so list us again
      const w = findWatch(channelId, streamer);
      if (w)
        void streamCmd
          .watch(channelId, streamer, !!w.ghost)
          .catch(logError("rewatch_error"));
      void rewatchAfterRestart([e.d.stream]);
    } else if (e.t === "StreamEnded") {
      removeToast(e.d.channel_id, e.d.user_id);
      // before onStreamEnded ends the watch
      const watching = !!findWatch(e.d.channel_id, e.d.user_id);
      const ending = {
        channelId: e.d.channel_id,
        userId: e.d.user_id,
        reason: e.d.reason,
      };
      if (
        liveEndSound(ending, {
          voiceChannelId: voice.channelId,
          meId: meId(),
          watching,
        })
      )
        playSound("live_end");
      void streamApi.onStreamEnded(e.d.channel_id, e.d.user_id, e.d.reason);
    }
  },

  /** After every gateway `Ready`; `before` is the streams we knew until it came. */
  async onReady(ready: Ready, before: AppState["streams"] = {}) {
    const now = Date.now();
    for (const [k, at] of vanished)
      if (now - at >= BACK_WITHIN_MS) vanished.delete(k);
    for (const [channelId, byUser] of Object.entries(before)) {
      for (const userId of Object.keys(byUser)) {
        if (
          !ready.streams.some(
            (s) => s.channel_id === channelId && s.user_id === userId,
          )
        )
          vanished.set(streamKey(channelId, userId), now);
      }
    }
    // the streamer got back to the restarted server before us: its Ready lists the stream we
    // watch without us, and no StreamStarted comes
    for (const w of [...stream.watching]) {
      if (!findWatch(w.channelId, w.streamer)) continue; // ended while an earlier one was re-listed
      const watched = ready.streams.find(
        (s) => s.channel_id === w.channelId && s.user_id === w.streamer,
      );
      // a ghost can't tell from the count whether it's among it: listing it again is harmless (idempotent)
      if (watched && (w.ghost || !watched.viewers.includes(ready.me.id)))
        await streamCmd
          .watch(w.channelId, w.streamer, !!w.ghost)
          .catch(logError("rewatch_error"));
    }
    if (restartLost.length) {
      // what isn't back yet may come with its streamer's re-announce; past that, say what happened
      if (restartGiveUp) clearTimeout(restartGiveUp);
      restartGiveUp = setTimeout(() => {
        restartGiveUp = null;
        if (!restartLost.length) return;
        restartLost = [];
        stream.notice = LOST;
        void releaseIfIdle();
      }, BACK_WITHIN_MS);
      await rewatchAfterRestart(ready.streams);
    }
    const live = stream.live;
    if (!live || !needsReannounce(ready.me.id, live, ready.streams)) return;
    streamCmd.log({ ev: "reannounce" });
    try {
      await streamCmd.reannounce(live.channelId, {
        height: live.res,
        fps: live.fps,
        audio: live.audio,
        allow_ghosts: live.allowGhosts,
      });
    } catch (e) {
      logError("reannounce_error")(e);
      if (stream.live !== live) return; // stopped meanwhile
      // nobody can see it: stop sending into nothing, and say so
      stream.notice = "Your stream stopped: the server couldn't take it back";
      liveGen.cancel();
      await endLive(false);
    }
  },
};

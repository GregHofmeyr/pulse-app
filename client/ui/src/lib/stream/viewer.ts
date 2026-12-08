// Pure decisions for watching: who gets the "is live" toast, why Watch is disabled, the toast stack,
// which simulcast layer a watch asks for, and the watch cap.

import type { StreamEndReason } from "../protocol/StreamEndReason";
import type { StreamInfo } from "../protocol/StreamInfo";
import type { AppState } from "../state";
import { quietFrom } from "../personDnd";
import { dndActive } from "../status";

/** `where`: the channel ("#gaming"), on a toast for someone you follow going live outside your call (#60). */
export type Toast = {
  channelId: string;
  streamer: string;
  name: string;
  where?: string;
};

export const TOAST_MS = 4_000;
export const MAX_TOASTS = 3;

/** The toast goes to people in that voice channel, never to the streamer. */
export function toastFor(
  s: { channelId: string; streamer: string },
  voiceChannelId: string | null,
  meId: string,
): boolean {
  return voiceChannelId === s.channelId && s.streamer !== meId;
}

/** "Notify me when they go live" (#60): someone on your list started a stream (never you). */
export function followAlert(
  streamer: string,
  meId: string,
  liveNotify: readonly string[],
): boolean {
  return streamer !== meId && liveNotify.includes(streamer);
}

/** A stream start that alerts nobody here (no toast, no sound, no desktop notification): you're on Do Not Disturb (#45),
 *  or the streamer is on your per-person Do Not Disturb (#426), "Only in DMs" counting for a DM or group call. */
export function liveQuiet(
  s: AppState,
  channelId: string,
  streamer: string,
  nowIso: string,
): boolean {
  if (dndActive(s, nowIso)) return true;
  const ch = s.channels[channelId];
  return quietFrom(
    s.personDnd,
    streamer,
    !!ch && ch.server_id === null,
    nowIso,
  );
}

/** Why Watch can't be used right now, or null when it can. Linux first: joining voice would not help there.
 *  Out of the call, a stream that allows ghosts can still be watched (as a ghost). */
export function watchDisabledReason(a: {
  windows: boolean;
  voiceChannelId: string | null;
  channelId: string;
  allowGhosts?: boolean;
}): string | null {
  if (!a.windows) return "Watching from Linux isn't supported yet";
  if (a.voiceChannelId !== a.channelId && !a.allowGhosts)
    return "Join voice to watch";
  return null;
}

/** How a Watch click watches: as yourself in that call, as a ghost from outside it when the stream
 *  allows ghosts (counted, never named), or by joining the call first. */
export type WatchMode = "self" | "ghost" | "join";
export function watchMode(a: {
  voiceChannelId: string | null;
  channelId: string;
  allowGhosts: boolean;
}): WatchMode {
  if (a.voiceChannelId === a.channelId) return "self";
  return a.allowGhosts ? "ghost" : "join";
}

/** A stream in this channel that is voice-only: while there is one, no ghost may stay in the
 *  channel's stream room (the server removes them). Its streamer, or null. */
export function voiceOnlyStreamer(
  streams: Record<string, StreamInfo> | undefined,
): string | null {
  for (const s of Object.values(streams ?? {}))
    if (!s.settings.allow_ghosts) return s.user_id;
  return null;
}

/** The ghost count as shown next to the viewers ("👻 2"); empty with none. */
export function ghostCount(n: number | undefined): string {
  return n ? `👻 ${n}` : "";
}

const same = (a: Toast, b: { channelId: string; streamer: string }) =>
  a.channelId === b.channelId && a.streamer === b.streamer;

/** Newest last; the same stream replaces its older toast; at most `MAX_TOASTS` stay. */
export function pushToast(list: Toast[], t: Toast): Toast[] {
  return [...list.filter((x) => !same(x, t)), t].slice(-MAX_TOASTS);
}

export function dropToast(
  list: Toast[],
  channelId: string,
  streamer: string,
): Toast[] {
  return list.filter((x) => !same(x, { channelId, streamer }));
}

/** A stream ended: ours only plays when the server ended it in our channel; someone else's when we watch it or share its channel. */
export function liveEndSound(
  e: { channelId: string; userId: string; reason: StreamEndReason },
  s: { voiceChannelId: string | null; meId: string; watching: boolean },
): boolean {
  const inMyChannel = s.voiceChannelId === e.channelId;
  if (e.userId === s.meId)
    return (e.reason === "timed_out" || e.reason === "crashed") && inMyChannel;
  return s.watching || inMyChannel;
}

/** Where a watched stream shows: a grid tile or the mini-preview (`preview`), or the main area (`full`). */
export type View = "preview" | "full";
/** The viewer's pick: Auto asks for the full layer in full view, Data saver never does. */
export type Quality = "auto" | "saver";

/** A simulcast layer a watch asks for: 640 x 360, 720p (where the share sends it), or the share's own resolution. */
export type Layer = "low" | "medium" | "high";

/** Data saver always takes the low layer. Under Auto, full view takes the high one and a preview the one that fits
 *  its size on screen (`fit`, see fit.ts: #582). */
export function layerFor(
  view: View,
  quality: Quality,
  fit: Layer = "low",
  many = false,
): Layer {
  if (quality === "saver") return "low";
  if (view === "full") return "high";
  // several streams watched (#62): a tile tops out at medium, so four tiles cost about one full view
  return many && fit === "high" ? "medium" : fit;
}

/** Adds `next` to `list`; past `max`, the oldest entries `keep` doesn't hold on to go first (#62: the focused stream
 *  and the mini-preview's). `next` itself always stays. */
export function admit<T>(
  list: T[],
  next: T,
  max: number,
  keep: (t: T) => boolean = () => false,
): { list: T[]; dropped: T[] } {
  let over = list.length + 1 - max;
  const dropped: T[] = [];
  const kept = list.filter((t) => {
    if (over > 0 && !keep(t)) {
      over--;
      dropped.push(t);
      return false;
    }
    return true;
  });
  return { list: [...kept, next], dropped };
}

/** One watched stream: the streamer in a voice channel. */
export type WatchKey = { channelId: string; streamer: string };

const sameWatch = (a: WatchKey | null, b: WatchKey | null) =>
  !!a && !!b && a.channelId === b.channelId && a.streamer === b.streamer;

/** #62: where focus goes when `gone` stops: the most recently watched other stream, or none. */
export function nextFocus(
  watching: WatchKey[],
  gone: WatchKey,
): WatchKey | null {
  return [...watching].reverse().find((w) => !sameWatch(w, gone)) ?? null;
}

/** #62: the stream the mini-preview shows: the focused one, else the one it showed before (it doesn't hop when
 *  another starts), else the most recently watched. */
export function miniPick(
  watching: WatchKey[],
  full: WatchKey | null,
  stuck: WatchKey | null,
): WatchKey | null {
  const watched = (k: WatchKey | null) =>
    watching.find((w) => sameWatch(w, k)) ?? null;
  return watched(full) ?? watched(stuck) ?? watching.at(-1) ?? null;
}

/** #62: full view's bar: the live streams other than the focused one, the watched ones first, each group in the
 *  grid's order. */
export function barStreams(
  live: string[],
  watched: (streamer: string) => boolean,
  focused: string,
): { streamer: string; watched: boolean }[] {
  const others = live
    .filter((s) => s !== focused)
    .map((streamer) => ({ streamer, watched: watched(streamer) }));
  return [
    ...others.filter((o) => o.watched),
    ...others.filter((o) => !o.watched),
  ];
}

/** #62: a stream's mute button: muting remembers the volume it had, unmuting brings it back (100 % if none). */
export function muteToggle(
  volume: number,
  remembered: number | undefined,
): { volume: number; remembered: number | undefined } {
  return volume > 0
    ? { volume: 0, remembered: volume }
    : { volume: remembered ?? 100, remembered: undefined };
}

/** A Join & watch can start watching: the join landed and is connected in that stream's channel. */
export function pendingWatchReady(
  p: WatchKey | null,
  v: { channelId: string | null; connection: string },
): boolean {
  return !!p && v.channelId === p.channelId && v.connection === "connected";
}

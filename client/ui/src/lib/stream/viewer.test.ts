import { describe, expect, it } from "vitest";
import type { StreamInfo } from "../protocol/StreamInfo";
import { emptyState } from "../state";
import {
  admit,
  barStreams,
  dropToast,
  ghostCount,
  layerFor,
  liveEndSound,
  liveQuiet,
  MAX_TOASTS,
  miniPick,
  muteToggle,
  nextFocus,
  pendingWatchReady,
  pushToast,
  toastFor,
  voiceOnlyStreamer,
  watchDisabledReason,
  watchMode,
  type Toast,
  type WatchKey,
} from "./viewer";

describe("toastFor", () => {
  it("only_people_in_that_voice_channel_get_the_toast", () => {
    expect(toastFor({ channelId: "c1", streamer: "u2" }, "c1", "me")).toBe(
      true,
    );
    expect(toastFor({ channelId: "c1", streamer: "u2" }, "c2", "me")).toBe(
      false,
    );
    expect(toastFor({ channelId: "c1", streamer: "u2" }, null, "me")).toBe(
      false,
    );
  });
  it("you_do_not_get_a_toast_for_your_own_stream", () => {
    expect(toastFor({ channelId: "c1", streamer: "me" }, "c1", "me")).toBe(
      false,
    );
  });
});

describe("watchDisabledReason", () => {
  it("needs_windows_and_the_same_voice_channel", () => {
    expect(
      watchDisabledReason({
        windows: true,
        voiceChannelId: "c1",
        channelId: "c1",
      }),
    ).toBeNull();
    expect(
      watchDisabledReason({
        windows: true,
        voiceChannelId: "c2",
        channelId: "c1",
      }),
    ).toBe("Join voice to watch");
    expect(
      watchDisabledReason({
        windows: true,
        voiceChannelId: null,
        channelId: "c1",
      }),
    ).toBe("Join voice to watch");
    expect(
      watchDisabledReason({
        windows: false,
        voiceChannelId: "c1",
        channelId: "c1",
      }),
    ).toBe("Watching from Linux isn't supported yet");
  });
  it("linux_wins_over_join_voice_because_joining_would_not_help", () => {
    expect(
      watchDisabledReason({
        windows: false,
        voiceChannelId: null,
        channelId: "c1",
      }),
    ).toBe("Watching from Linux isn't supported yet");
  });
  it("out_of_the_call_a_stream_that_allows_ghosts_can_be_watched", () => {
    expect(
      watchDisabledReason({
        windows: true,
        voiceChannelId: null,
        channelId: "c1",
        allowGhosts: true,
      }),
    ).toBeNull();
    expect(
      watchDisabledReason({
        windows: true,
        voiceChannelId: "c2",
        channelId: "c1",
        allowGhosts: false,
      }),
    ).toBe("Join voice to watch");
    expect(
      watchDisabledReason({
        windows: false,
        voiceChannelId: null,
        channelId: "c1",
        allowGhosts: true,
      }),
    ).toBe("Watching from Linux isn't supported yet");
  });
});

describe("watchMode", () => {
  it("in_the_call_you_watch_as_yourself_whatever_the_stream_allows", () => {
    expect(
      watchMode({ voiceChannelId: "c1", channelId: "c1", allowGhosts: true }),
    ).toBe("self");
    expect(
      watchMode({ voiceChannelId: "c1", channelId: "c1", allowGhosts: false }),
    ).toBe("self");
  });
  it("out_of_the_call_you_watch_as_a_ghost_or_join_first", () => {
    expect(
      watchMode({ voiceChannelId: null, channelId: "c1", allowGhosts: true }),
    ).toBe("ghost");
    expect(
      watchMode({ voiceChannelId: "c2", channelId: "c1", allowGhosts: true }),
    ).toBe("ghost");
    expect(
      watchMode({ voiceChannelId: null, channelId: "c1", allowGhosts: false }),
    ).toBe("join");
  });
});

describe("ghost helpers", () => {
  const info = (user: string, allow: boolean): StreamInfo => ({
    channel_id: "c1",
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: allow },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  it("a_voice_only_stream_in_the_channel_is_found", () => {
    expect(voiceOnlyStreamer(undefined)).toBeNull();
    expect(voiceOnlyStreamer({ alex: info("alex", true) })).toBeNull();
    expect(
      voiceOnlyStreamer({ alex: info("alex", true), kim: info("kim", false) }),
    ).toBe("kim");
  });
  it("the_ghost_count_shows_only_when_there_are_ghosts", () => {
    expect(ghostCount(0)).toBe("");
    expect(ghostCount(undefined)).toBe("");
    expect(ghostCount(3)).toBe("👻 3");
  });
});

describe("toast stack", () => {
  const t = (streamer: string): Toast => ({
    channelId: "c1",
    streamer,
    name: streamer,
  });
  it("stacks_two_and_dedupes_the_same_streamer", () => {
    let s: Toast[] = [];
    s = pushToast(s, t("a"));
    s = pushToast(s, t("b"));
    s = pushToast(s, t("a"));
    expect(s.map((x) => x.streamer)).toEqual(["b", "a"]);
  });
  it("keeps_only_the_newest_few", () => {
    let s: Toast[] = [];
    for (const n of ["a", "b", "c", "d", "e"]) s = pushToast(s, t(n));
    expect(s).toHaveLength(MAX_TOASTS);
    expect(s[s.length - 1].streamer).toBe("e");
  });
  it("drops_by_stream", () => {
    const s = [t("a"), t("b")];
    expect(dropToast(s, "c1", "a").map((x) => x.streamer)).toEqual(["b"]);
    expect(dropToast(s, "c2", "a")).toHaveLength(2);
  });
});

describe("watch list", () => {
  it("preview_takes_the_layer_that_fits_full_follows_quality", () => {
    expect(layerFor("preview", "auto")).toBe("low");
    expect(layerFor("preview", "auto", "medium")).toBe("medium");
    expect(layerFor("preview", "auto", "high")).toBe("high");
    expect(layerFor("preview", "saver", "high")).toBe("low");
    expect(layerFor("full", "auto")).toBe("high");
    expect(layerFor("full", "auto", "low")).toBe("high");
    expect(layerFor("full", "saver")).toBe("low");
  });
  it("admit_drops_the_oldest_at_the_cap", () => {
    expect(admit(["a"], "b", 1)).toEqual({ list: ["b"], dropped: ["a"] });
    expect(admit(["a", "b"], "c", 2)).toEqual({
      list: ["b", "c"],
      dropped: ["a"],
    });
    expect(admit(["a"], "b", 3)).toEqual({ list: ["a", "b"], dropped: [] });
    expect(admit([], "a", 1)).toEqual({ list: ["a"], dropped: [] });
  });
});

describe("pendingWatchReady", () => {
  const k = { channelId: "c1", streamer: "u2" };
  it("a_join_and_watch_is_ready_once_connected_in_that_channel", () => {
    expect(
      pendingWatchReady(k, { channelId: "c1", connection: "connected" }),
    ).toBe(true);
    expect(
      pendingWatchReady(k, { channelId: "c1", connection: "connecting" }),
    ).toBe(false);
    expect(
      pendingWatchReady(k, { channelId: "c2", connection: "connected" }),
    ).toBe(false);
    expect(
      pendingWatchReady(k, { channelId: null, connection: "disconnected" }),
    ).toBe(false);
    expect(
      pendingWatchReady(null, { channelId: "c1", connection: "connected" }),
    ).toBe(false);
  });
});

describe("liveEndSound", () => {
  const end = (
    userId: string,
    reason: "stopped" | "left_voice" | "crashed" | "timed_out" = "stopped",
    channelId = "c1",
  ) => ({ channelId, userId, reason });
  const st = (voiceChannelId: string | null, watching: boolean) => ({
    voiceChannelId,
    meId: "me",
    watching,
  });

  it("someone_elses_stream_in_my_channel_plays", () => {
    expect(liveEndSound(end("sam"), st("c1", false))).toBe(true);
  });
  it("someone_elses_stream_elsewhere_plays_only_when_watched", () => {
    expect(liveEndSound(end("sam"), st("c2", false))).toBe(false);
    expect(liveEndSound(end("sam"), st(null, false))).toBe(false);
    expect(liveEndSound(end("sam"), st("c2", true))).toBe(true);
  });
  it("my_own_stream_plays_only_when_the_server_ended_it", () => {
    expect(liveEndSound(end("me", "timed_out"), st("c1", false))).toBe(true);
    expect(liveEndSound(end("me", "crashed"), st("c1", false))).toBe(true);
    expect(liveEndSound(end("me", "stopped"), st("c1", false))).toBe(false);
    expect(liveEndSound(end("me", "left_voice"), st("c1", false))).toBe(false);
  });
  it("my_own_stream_in_another_channel_is_silent", () => {
    expect(liveEndSound(end("me", "timed_out"), st("c2", false))).toBe(false);
    expect(liveEndSound(end("me", "crashed"), st(null, false))).toBe(false);
  });
});

describe("liveQuiet (#426)", () => {
  const now = "2026-11-05T10:00:05.000Z";
  const base = () =>
    ({
      ...emptyState(),
      channels: {
        v1: {
          id: "v1",
          server_id: "s1",
          kind: "voice",
          name: "Lounge",
          position: 0,
        },
        dm1: {
          id: "dm1",
          server_id: null,
          kind: "dm",
          name: null,
          position: 0,
        },
      },
    }) as unknown as ReturnType<typeof emptyState>;
  it("alerts by default", () => {
    expect(liveQuiet(base(), "v1", "sam", now)).toBe(false);
  });
  it("is quiet under your own Do Not Disturb", () => {
    expect(
      liveQuiet(
        { ...base(), myStatus: { status: "dnd", dnd_until: null } },
        "v1",
        "sam",
        now,
      ),
    ).toBe(true);
  });
  it("is quiet for a streamer on your per-person Do Not Disturb, until it runs out", () => {
    const s = (dms_only: boolean, until: string | null) => ({
      ...base(),
      personDnd: [{ user_id: "sam", dms_only, until }],
    });
    expect(liveQuiet(s(false, null), "v1", "sam", now)).toBe(true);
    expect(liveQuiet(s(false, null), "v1", "kim", now)).toBe(false);
    expect(
      liveQuiet(s(false, "2026-11-05T10:00:00.000Z"), "v1", "sam", now),
    ).toBe(false);
    // Only in DMs: a server voice channel still alerts, a DM call doesn't
    expect(liveQuiet(s(true, null), "v1", "sam", now)).toBe(false);
    expect(liveQuiet(s(true, null), "dm1", "sam", now)).toBe(true);
  });
});

describe("several watches (#62)", () => {
  const k = (s: string): WatchKey => ({ channelId: "c", streamer: s });
  it("caps a preview at the medium layer once several streams are watched", () => {
    expect(layerFor("preview", "auto", "high", true)).toBe("medium");
    expect(layerFor("preview", "auto", "low", true)).toBe("low");
    expect(layerFor("preview", "auto", "high", false)).toBe("high");
    expect(layerFor("full", "auto", "low", true)).toBe("high");
    expect(layerFor("full", "saver", "low", true)).toBe("low");
  });
  it("admit drops the oldest entry that is not kept", () => {
    expect(admit(["a", "b", "c", "d"], "e", 4, (t) => t === "a")).toEqual({
      list: ["a", "c", "d", "e"],
      dropped: ["b"],
    });
    expect(admit(["a"], "b", 4)).toEqual({ list: ["a", "b"], dropped: [] });
  });
  it("focus falls back to the most recently watched other stream", () => {
    expect(nextFocus([k("alex"), k("sam"), k("kim")], k("kim"))).toEqual(
      k("sam"),
    );
    expect(nextFocus([k("alex"), k("sam")], k("alex"))).toEqual(k("sam"));
    expect(nextFocus([k("alex")], k("alex"))).toBeNull();
  });
  it("the mini-preview shows the focused stream, else sticks to its pick, else the newest", () => {
    const w = [k("alex"), k("sam"), k("kim")];
    expect(miniPick(w, k("alex"), k("sam"))).toEqual(k("alex"));
    expect(miniPick(w, null, k("sam"))).toEqual(k("sam"));
    expect(miniPick(w, null, k("jo"))).toEqual(k("kim"));
    expect(miniPick([], null, null)).toBeNull();
  });
  it("the bar lists the other streams, watched first, in grid order", () => {
    const watched = (s: string) => s === "kim" || s === "alex";
    expect(barStreams(["alex", "sam", "kim", "jo"], watched, "alex")).toEqual([
      { streamer: "kim", watched: true },
      { streamer: "sam", watched: false },
      { streamer: "jo", watched: false },
    ]);
  });
  it("mute remembers the volume and unmute brings it back", () => {
    expect(muteToggle(140, undefined)).toEqual({ volume: 0, remembered: 140 });
    expect(muteToggle(0, 140)).toEqual({ volume: 140, remembered: undefined });
    expect(muteToggle(0, undefined)).toEqual({
      volume: 100,
      remembered: undefined,
    });
  });
});

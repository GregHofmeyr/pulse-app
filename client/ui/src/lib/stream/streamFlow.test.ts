// @vitest-environment jsdom
// The stream store's lifecycle against a fake `#v` connection and a fake Tauri core.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { defaultMixer } from "../mixer";
import { nextTask } from "../testSettle";

type Handler = (args: Record<string, unknown> | undefined) => Promise<unknown>;
const core = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  calls: [] as [string, Record<string, unknown> | undefined][],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    core.calls.push([cmd, args]);
    return core.handlers[cmd]?.(args) ?? Promise.resolve(undefined);
  },
}));

const fake = vi.hoisted(() => ({
  connect: null as null | (() => Promise<unknown>),
  args: [] as unknown[][],
}));
vi.mock("./room", () => ({
  StreamRoom: {
    connect: (...a: unknown[]) => {
      fake.args.push(a);
      return fake.connect!();
    },
  },
  STREAM_UNAVAILABLE: "unavailable",
}));
const dg = vi.hoisted(() => ({
  diag: {
    firstFrameMs: null as number | null,
    connectMs: null as number | null,
  },
}));
vi.mock("./diag.svelte", () => ({
  startDiagnostics: () => () => {},
  diag: dg.diag,
}));

function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const p = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { p, resolve, reject };
}

function fakeRoom() {
  const room = {
    /** LiveKit gave up on the connection (what `onLost` registered is called). */
    lose: () => {},
    onLost: vi.fn((cb: () => void) => {
      room.lose = cb;
    }),
    connected: true,
    publish: vi.fn(async () => {}),
    unpublish: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    watch: vi.fn(
      async (_streamer: string, _el: HTMLVideoElement): Promise<number> => 0,
    ),
    unwatch: vi.fn(),
    setLayer: vi.fn(),
    localStats: async () => undefined,
    remoteStats: async () => undefined,
  };
  return room;
}

/** A picked capture: `end()` closes it the way a closed window does. */
function fakeTrack(surface: "monitor" | "window" = "monitor") {
  const media = Object.assign(new EventTarget(), {
    readyState: "live",
    // Chromium's capture source id: a window's carries its native handle
    getSettings: () => ({
      displaySurface: surface,
      deviceId: surface === "window" ? "window:1312:0" : "screen:0:0",
    }),
  });
  return {
    mediaStreamTrack: media,
    stop: vi.fn(),
    end() {
      media.readyState = "ended";
      media.dispatchEvent(new Event("ended"));
    },
  };
}

const calls = (cmd: string) =>
  core.calls.filter(([c]) => c === cmd).map(([, a]) => a);
/** Settles until `done()` holds; a bounded wait that names what never happened instead of a test timeout. */
async function until(done: () => boolean, what: string, max = 500) {
  for (let i = 0; i < max; i++) {
    if (done()) return;
    await nextTask();
  }
  throw new Error(`still waiting for ${what} after ${max} settles`);
}
const settings = (
  audio: boolean,
  allowGhosts = true,
  sound: "app" | "everything" = "app",
) => ({ res: 720 as const, fps: 60 as const, audio, allowGhosts, sound });

async function load() {
  vi.resetModules();
  const mod = await import("./stream.svelte");
  const { app } = await import("../store.svelte");
  app.state = {
    ...app.state,
    me: { id: "me", username: "me" } as never,
    conn: "connected",
  };
  // in c1's call: watches there are as ourselves (out of it they'd be a ghost's)
  const { voice } = await import("../voice.svelte");
  voice.channelId = "c1";
  voice.connection = "connected";
  return { ...mod, voice, app };
}

/** Live in c1 with a fresh fake connection. */
async function goneLive(
  audio = false,
  surface: "monitor" | "window" = "monitor",
) {
  const mod = await load();
  const room = fakeRoom();
  fake.connect = async () => room;
  const track = fakeTrack(surface);
  await mod.streamApi.goLive("c1", track as never, "Game", settings(audio));
  expect(mod.stream.live).not.toBeNull();
  return { ...mod, room, track };
}

// load() re-imports after resetModules: transform the module graph once up front, so the first test
// doesn't pay the cold import inside its 5 s timeout on a loaded machine
beforeAll(async () => {
  await import("./stream.svelte");
}, 60_000);

beforeEach(() => {
  core.handlers = {};
  core.calls = [];
  fake.args = [];
  localStorage.clear();
  // jsdom has no media playback or canvas: the preview loop must not log "not implemented"
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  globalThis.MediaStream ??= class {} as never;
});

describe("go live", () => {
  it("a_go_live_cancelled_before_publish_stops_the_capture", async () => {
    const { streamApi, stream } = await load();
    const room = fakeRoom();
    const connecting = deferred<typeof room>();
    fake.connect = () => connecting.p;
    const track = fakeTrack();
    const going = streamApi.goLive(
      "c1",
      track as never,
      "Game",
      settings(false),
    );
    await streamApi.stop(); // Stop (or a voice change) while the connection is still coming up
    connecting.resolve(room);
    await going;
    expect(room.publish).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(stream.live).toBeNull();
  });

  it("a_share_ending_while_go_live_finishes_lets_the_connection_go", async () => {
    const { streamApi, stream } = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    const audioStarted = deferred();
    core.handlers.stream_audio_start = () => audioStarted.p;
    const track = fakeTrack();
    const going = streamApi.goLive(
      "c1",
      track as never,
      "Game",
      settings(true),
    );
    await until(
      () => calls("stream_audio_start").length > 0,
      "stream_audio_start",
    );
    track.end(); // the shared window closed while stream audio was starting
    await nextTask();
    audioStarted.resolve(undefined);
    await going;
    await nextTask();
    expect(stream.live).toBeNull();
    expect(room.disconnect).toHaveBeenCalled();
    expect(stream.room).toBeNull();
  });
});

describe("stop", () => {
  // viewers mustn't keep seeing the share while stream sound's capture winds down (#341)
  it("video_and_the_server_go_first_stream_sound_stops_alongside", async () => {
    const { streamApi, stream, room } = await goneLive(true);
    const soundStopped = deferred();
    core.handlers.stream_audio_stop = () => soundStopped.p;
    let done = false;
    const stopping = streamApi.stop().then(() => (done = true));
    await until(
      () => room.unpublish.mock.calls.length > 0,
      "the video to be unpublished",
    );
    expect(calls("stream_stop")).toEqual([{ channelId: "c1" }]);
    expect(calls("stream_audio_stop")).toHaveLength(1);
    expect(stream.live).toBeNull();
    await nextTask();
    expect(done).toBe(false); // the stop is over once stream sound is too
    soundStopped.resolve(undefined);
    await stopping;
    expect(room.disconnect).toHaveBeenCalled();
  });
});

describe("stream audio mute", () => {
  it("a_muted_stream_audio_stays_muted_next_go_live", async () => {
    const { streamApi, stream } = await goneLive(true);
    await streamApi.setAudioMuted(true);
    await streamApi.stop();
    core.calls = [];
    await streamApi.goLive("c1", fakeTrack() as never, "Game", settings(true));
    expect(stream.live?.audioMuted).toBe(true);
    // published muted from the start: not a moment of audio before a separate mute
    expect(calls("stream_audio_start")).toEqual([
      { channelId: "c1", window: null, sound: "app", muted: true },
    ]);
    expect(calls("stream_audio_mute")).toEqual([]);
  });

  it("a_mute_clicked_while_stream_audio_starts_is_applied", async () => {
    const { streamApi, stream } = await load();
    fake.connect = async () => fakeRoom();
    const started = deferred();
    core.handlers.stream_audio_start = () => started.p;
    const going = streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Game",
      settings(true),
    );
    await until(
      () => calls("stream_audio_start").length > 0,
      "stream_audio_start",
    );
    await streamApi.setAudioMuted(true); // reaches Rust before there is a track to mute
    core.calls = [];
    started.resolve(undefined);
    await going;
    expect(stream.live?.audioMuted).toBe(true);
    expect(calls("stream_audio_mute")).toEqual([{ muted: true }]);
  });

  it("unmuting_is_remembered_too", async () => {
    const { streamApi } = await goneLive(true);
    await streamApi.setAudioMuted(true);
    await streamApi.setAudioMuted(false);
    await streamApi.stop();
    core.calls = [];
    const mod = await goneLive(true); // a fresh start of the app, too
    expect(mod.stream.live?.audioMuted).toBe(false);
    expect(calls("stream_audio_mute")).toEqual([]);
  });
});

describe("re-announce after a server restart", () => {
  const ready = { me: { id: "me" }, streams: [] } as never;

  it("reannounce_success_keeps_the_share", async () => {
    const { streamApi, stream } = await goneLive();
    await streamApi.onReady(ready);
    expect(calls("stream_reannounce")).toEqual([
      {
        channelId: "c1",
        settings: { height: 720, fps: 60, audio: false, allow_ghosts: true },
      },
    ]);
    expect(stream.live).not.toBeNull();
  });

  it("reannounce_failure_ends_the_local_share_and_says_so", async () => {
    const { streamApi, stream, room } = await goneLive();
    core.handlers.stream_reannounce = () =>
      Promise.reject("the server is having trouble (503)");
    await streamApi.onReady(ready);
    expect(stream.live).toBeNull();
    expect(room.unpublish).toHaveBeenCalled();
    expect(stream.notice).toMatch(/stream stopped/);
    expect(calls("stream_stop")).toEqual([]); // the server has no stream to stop
  });
});

describe("streams back after a server restart", () => {
  const info = (user: string) => ({
    channel_id: "c1",
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  const ready = { me: { id: "me" }, streams: [] } as never;
  const before = { c1: { other: info("other") } } as never;
  const started = (user: string) =>
    ({ t: "StreamStarted", d: { stream: info(user) } }) as never;

  async function inVoice() {
    const mod = await load();
    const { voice } = await import("../voice.svelte");
    const { toasts } = await import("./viewer.svelte");
    voice.channelId = "c1";
    return { ...mod, toasts };
  }

  it("a_known_stream_re_announced_is_not_toasted_again", async () => {
    const { streamApi, toasts } = await inVoice();
    await streamApi.onReady(ready, before);
    streamApi.onEvent(started("other"));
    expect(toasts.list).toEqual([]);
  });

  it("a_stream_new_to_us_still_toasts", async () => {
    const { streamApi, toasts } = await inVoice();
    await streamApi.onReady(ready, before);
    streamApi.onEvent(started("kim"));
    expect(toasts.list.map((t) => t.streamer)).toEqual(["kim"]);
  });

  it("a_stream_starting_long_after_the_restart_is_news", async () => {
    const { streamApi, toasts } = await inVoice();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await streamApi.onReady(ready, before);
    now.mockReturnValue(1_000_000 + 60_000);
    streamApi.onEvent(started("other"));
    expect(toasts.list.map((t) => t.streamer)).toEqual(["other"]);
    now.mockRestore();
  });

  it("a_ready_that_has_our_stream_without_us_lists_us_again", async () => {
    // the streamer got back to the restarted server first: no StreamStarted reaches us
    const { streamApi } = await inVoice();
    fake.connect = async () => fakeRoom();
    await streamApi.watch("c1", "other");
    core.calls = [];
    await streamApi.onReady(
      { me: { id: "me" }, streams: [info("other")] } as never,
      before,
    );
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "other" },
    ]);
    core.calls = [];
    await streamApi.onReady(
      {
        me: { id: "me" },
        streams: [{ ...info("other"), viewers: ["me"] }],
      } as never,
      before,
    );
    expect(calls("stream_watch")).toEqual([]); // listed already
  });

  it("the_stream_we_watch_lists_us_again", async () => {
    const { streamApi } = await inVoice();
    fake.connect = async () => fakeRoom();
    await streamApi.watch("c1", "other");
    await streamApi.onReady(ready, before);
    core.calls = [];
    streamApi.onEvent(started("other"));
    await nextTask();
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "other" },
    ]);
  });
});

describe("stream sound source (#215)", () => {
  it("a_no_sound_share_starts_no_stream_audio", async () => {
    const { streamApi } = await goneLive(false, "window");
    expect(calls("stream_audio_start")).toEqual([]);
    await streamApi.stop();
  });

  it("the_source_is_polled_while_live_and_cleared_after", async () => {
    const status = { tier: "app", app: "Game", heard: false, ms: 0 };
    core.handlers.stream_audio_status = async () => status;
    const { streamApi, stream } = await goneLive(true, "window");
    await until(() => stream.sound !== null, "the first status");
    expect(stream.sound).toEqual(status);
    await streamApi.stop();
    expect(stream.sound).toBeNull();
  });

  it("switching_the_source_tells_rust_and_survives_an_audio_restart", async () => {
    const { streamApi, stream } = await goneLive(true, "window");
    await streamApi.switchSound("everything");
    expect(calls("stream_audio_sound")).toEqual([{ sound: "everything" }]);
    expect(stream.live!.sound).toBe("everything");
    await streamApi.switchSound("everything"); // already: nothing to do
    expect(calls("stream_audio_sound")).toHaveLength(1);
    core.calls = [];
    await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_start")).toEqual([
      {
        channelId: "c1",
        window: { hwnd: 1312, title: "Game" },
        sound: "everything",
        muted: false,
      },
    ]);
  });
});

describe("stream sound switch failing", () => {
  it("a_failed_switch_keeps_the_old_source_for_a_restart", async () => {
    core.handlers.stream_audio_sound = () => Promise.reject("no");
    const { streamApi, stream } = await goneLive(true, "window");
    await streamApi.switchSound("everything");
    expect(stream.live!.sound).toBe("app");
  });
});

describe("stream audio closed by LiveKit", () => {
  it("restarts_stream_audio_with_the_same_window_and_mute", async () => {
    const { streamApi } = await goneLive(true, "window");
    await streamApi.setAudioMuted(true);
    core.calls = [];
    await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_start")).toEqual([
      {
        channelId: "c1",
        window: { hwnd: 1312, title: "Game" },
        sound: "app",
        muted: true,
      },
    ]);
    expect(calls("stream_audio_mute")).toEqual([]);
  });

  it("says_so_when_the_restart_fails", async () => {
    const { streamApi, stream } = await goneLive(true);
    core.handlers.stream_audio_start = () =>
      Promise.reject("stream audio timed out connecting");
    await streamApi.onAudioClosed("c1");
    expect(stream.notice).toBe("Stream audio stopped");
    expect(stream.live).not.toBeNull(); // video carries on
  });

  it("a_restart_landing_after_going_live_again_without_audio_is_stopped", async () => {
    const { streamApi, stream } = await goneLive(true, "window");
    const restarted = deferred();
    core.handlers.stream_audio_start = () => restarted.p;
    const closed = streamApi.onAudioClosed("c1");
    // meanwhile: Stop, then Go Live again with stream audio off
    await streamApi.stop();
    delete core.handlers.stream_audio_start;
    await streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Other",
      settings(false),
    );
    expect(stream.live?.audio).toBe(false);
    core.calls = [];
    restarted.resolve(undefined); // the old window's restart lands now
    await closed;
    expect(calls("stream_audio_stop")).toEqual([undefined]);
  });

  it("a_restart_landing_after_going_live_again_with_audio_redoes_the_new_one", async () => {
    const { streamApi, stream } = await goneLive(true, "window");
    const restarted = deferred();
    core.handlers.stream_audio_start = () => restarted.p;
    const closed = streamApi.onAudioClosed("c1");
    // meanwhile: Stop, then Go Live again (a screen this time, muted) with stream audio on
    await streamApi.stop();
    delete core.handlers.stream_audio_start;
    await streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Screen",
      settings(true),
    );
    await streamApi.setAudioMuted(true);
    core.calls = [];
    restarted.resolve(undefined); // the old window's restart lands now and replaced the new track
    await closed;
    expect(calls("stream_audio_stop")).toEqual([]);
    expect(calls("stream_audio_start")).toEqual([
      { channelId: "c1", window: null, sound: "app", muted: true },
    ]);
    expect(stream.live?.label).toBe("Screen");
  });

  it("a_new_go_live_starts_a_fresh_reconnect_count", async () => {
    const { streamApi, stream } = await goneLive(true);
    for (let i = 0; i < 4; i++) await streamApi.onAudioClosed("c1"); // gave up
    await streamApi.stop();
    await streamApi.goLive("c1", fakeTrack() as never, "Game", settings(true));
    core.calls = [];
    await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_start")).toHaveLength(1);
    expect(stream.live).not.toBeNull();
  });

  it("gives_up_after_three_closes_in_a_minute", async () => {
    // e.g. the same account signed in twice: each `#a` join kicks the other
    const { streamApi, stream } = await goneLive(true);
    core.calls = [];
    for (let i = 0; i < 4; i++) await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_start")).toHaveLength(3);
    expect(stream.notice).toBe("Stream audio stopped");
  });

  it("reconnects_again_once_the_minute_is_up", async () => {
    const { streamApi } = await goneLive(true);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    for (let i = 0; i < 4; i++) await streamApi.onAudioClosed("c1");
    core.calls = [];
    now.mockReturnValue(1_000_000 + 60_000);
    await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_start")).toHaveLength(1);
    now.mockRestore();
  });

  it("watches_the_stream_audio_again", async () => {
    const { streamApi } = await load();
    fake.connect = async () => fakeRoom();
    await streamApi.watch("c1", "other");
    core.calls = [];
    await streamApi.onAudioClosed("c1");
    expect(calls("stream_audio_watch")).toEqual([
      { channelId: "c1", streamer: "other", on: true },
    ]);
    expect(calls("stream_audio_start")).toEqual([]); // not live
  });

  it("ignores_another_channel", async () => {
    const { streamApi } = await goneLive(true);
    core.calls = [];
    await streamApi.onAudioClosed("c2");
    expect(core.calls.filter(([c]) => c !== "stream_log")).toEqual([]);
  });
});

describe("voice changes", () => {
  it("leaving_voice_lets_stream_audio_go", async () => {
    const { streamApi } = await load();
    await streamApi.onVoiceChanged(null);
    expect(calls("stream_audio_leave")).toEqual([{ keep: null }]);
    await streamApi.onVoiceChanged("c2");
    expect(calls("stream_audio_leave")).toEqual([
      { keep: null },
      { keep: "c2" },
    ]);
  });
});

describe("the watch list", () => {
  async function watching() {
    const mod = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    await mod.streamApi.watch("c1", "other");
    return { ...mod, room };
  }

  it("watching_a_fifth_stream_at_the_cap_stops_the_first", async () => {
    const { streamApi, stream, room, MAX_WATCHED, videoOf } = await watching();
    expect(MAX_WATCHED).toBe(4);
    for (const s of ["alex", "sam", "jo"]) await streamApi.watch("c1", s);
    const first = videoOf("c1", "other")!;
    document.body.append(first); // hosted somewhere
    core.calls = [];
    await streamApi.watch("c1", "kim");
    expect(first.isConnected).toBe(false);
    expect(first.srcObject).toBeNull();
    expect(videoOf("c1", "other")).toBeNull();
    expect(room.unwatch).toHaveBeenCalledWith("other");
    expect(calls("stream_audio_watch")).toContainEqual({
      channelId: "c1",
      streamer: "other",
      on: false,
    });
    expect(calls("stream_unwatch")).toEqual([
      { channelId: "c1", streamer: "other" },
    ]);
    expect(stream.watching.map((w) => w.streamer)).toEqual([
      "alex",
      "sam",
      "jo",
      "kim",
    ]);
  });

  it("a_second_watch_of_the_same_stream_is_a_no_op", async () => {
    const { streamApi, room } = await watching();
    core.calls = [];
    await streamApi.watch("c1", "other");
    expect(room.watch).toHaveBeenCalledTimes(1);
    expect(calls("stream_watch")).toEqual([]);
  });

  it("a_new_watch_starts_on_the_low_layer", async () => {
    const { room, findWatch } = await watching();
    expect(room.setLayer).toHaveBeenCalledWith("other", "low");
    expect(findWatch("c1", "other")).toMatchObject({
      quality: "auto",
      view: "preview",
    });
  });

  it("full_view_asks_for_high_under_auto_and_low_under_saver", async () => {
    const { streamApi, room, findWatch } = await watching();
    room.setLayer.mockClear();
    streamApi.setView("c1", "other", "full");
    expect(room.setLayer).toHaveBeenLastCalledWith("other", "high");
    streamApi.setQuality("c1", "other", "saver");
    expect(room.setLayer).toHaveBeenLastCalledWith("other", "low");
    streamApi.setView("c1", "other", "preview");
    streamApi.setQuality("c1", "other", "auto");
    expect(room.setLayer).toHaveBeenLastCalledWith("other", "low"); // a preview with no size on screen stays low
    expect(findWatch("c1", "other")).toMatchObject({
      quality: "auto",
      view: "preview",
    });
  });

  // a preview asks for the layer its size on screen needs (#582): up at once, down after a moment, never past Data saver
  it("a_preview_follows_its_size_on_screen_in_device_pixels", async () => {
    const resized: ((e: unknown[]) => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (e: unknown[]) => void) {
          resized.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { streamApi, room } = await watching();
      const size = (w: number, h: number) =>
        resized.at(-1)!([
          {
            contentRect: { width: w, height: h },
            devicePixelContentBoxSize: [{ inlineSize: w, blockSize: h }],
          },
        ]);
      room.setLayer.mockClear();
      size(960, 540);
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "medium");
      size(1920, 1080);
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "high");
      streamApi.setQuality("c1", "other", "saver");
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "low");
      streamApi.setQuality("c1", "other", "auto");
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "high");
      size(480, 270);
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "high"); // not yet
      vi.advanceTimersByTime(2_000);
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "low");
      // full view takes the top layer whatever the box
      streamApi.setView("c1", "other", "full");
      expect(room.setLayer).toHaveBeenLastCalledWith("other", "high");
      room.setLayer.mockClear();
      size(960, 540); // its size changing in full view asks for nothing
      expect(room.setLayer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("the_watch_owns_one_video_element_until_it_ends", async () => {
    const { streamApi, room, videoOf } = await watching();
    const el = videoOf("c1", "other");
    expect(el).toBeInstanceOf(HTMLVideoElement);
    expect(el!.muted && el!.autoplay && el!.playsInline).toBe(true);
    expect(room.watch).toHaveBeenCalledWith("other", el);
    streamApi.setView("c1", "other", "full");
    expect(videoOf("c1", "other")).toBe(el);
    document.body.append(el!);
    await streamApi.unwatch("c1", "other");
    expect(videoOf("c1", "other")).toBeNull();
    expect(el!.srcObject).toBeNull();
    expect(el!.isConnected).toBe(false); // no orphan <video> left in the DOM
  });

  it("a_watch_ends_with_the_voice_channel", async () => {
    const { streamApi, stream, room, videoOf } = await watching();
    core.calls = [];
    await streamApi.onVoiceChanged("c2");
    expect(stream.watching).toEqual([]);
    expect(videoOf("c1", "other")).toBeNull();
    expect(calls("stream_audio_watch")).toEqual([
      { channelId: "c1", streamer: "other", on: false },
    ]);
    expect(room.disconnect).toHaveBeenCalled();
  });

  it("a_watch_cancelled_while_connecting_never_starts", async () => {
    const { streamApi, stream } = await load();
    const room = fakeRoom();
    const connecting = deferred<typeof room>();
    fake.connect = () => connecting.p;
    const going = streamApi.watch("c1", "other");
    await streamApi.onVoiceChanged(null); // left voice while the connection came up
    connecting.resolve(room);
    await going;
    expect(stream.watching).toEqual([]);
    expect(room.watch).not.toHaveBeenCalled();
  });

  it("an_unrelated_stream_end_leaves_the_watch_alone", async () => {
    const { streamApi, stream } = await watching();
    await streamApi.onStreamEnded("c1", "kim", "stopped" as never);
    expect(stream.watching.map((w) => w.streamer)).toEqual(["other"]);
    await streamApi.onStreamEnded("c1", "other", "stopped" as never);
    expect(stream.watching).toEqual([]);
    expect(stream.notice).toMatch(/stopped streaming/);
    expect(calls("stream_unwatch")).toEqual([]); // already gone on the server
  });

  it("the_remembered_stream_volume_applies_once_the_watch_is_up_and_saves", async () => {
    const { saveStreamVolumes, loadStreamVolumes } = await import("./prefs");
    saveStreamVolumes({ other: 60 });
    const { streamApi, stream } = await watching();
    expect(stream.volumes).toEqual({ other: 60 });
    expect(calls("set_stream_volume")).toEqual([{ userId: "other", pct: 60 }]);
    core.calls = [];
    streamApi.setStreamVolume("other", 135);
    expect(calls("set_stream_volume")).toEqual([{ userId: "other", pct: 135 }]);
    expect(stream.volumes).toEqual({ other: 135 });
    expect(loadStreamVolumes()).toEqual({ other: 135 });
  });

  it("unwatch_all_ends_every_watch_and_lets_the_connection_go", async () => {
    const { streamApi, stream, room } = await watching();
    await streamApi.unwatchAll();
    expect(stream.watching).toEqual([]);
    expect(room.disconnect).toHaveBeenCalled();
  });

  it("a_watch_dropped_at_the_cap_while_connecting_never_starts", async () => {
    const { streamApi, stream } = await load();
    const room = fakeRoom();
    const connecting = deferred<typeof room>();
    fake.connect = () => connecting.p;
    const first = streamApi.watch("c1", "other");
    const more = ["alex", "sam", "jo"].map((s) => streamApi.watch("c1", s));
    const fifth = streamApi.watch("c1", "kim"); // at the cap while the first is still connecting
    connecting.resolve(room);
    await Promise.all([first, ...more, fifth]);
    expect(room.watch.mock.calls.map(([s]) => s)).not.toContain("other");
    expect(calls("stream_watch")).not.toContainEqual({
      channelId: "c1",
      streamer: "other",
    });
    expect(
      calls("stream_audio_watch").filter((a) => a?.streamer === "other"),
    ).toEqual([{ channelId: "c1", streamer: "other", on: false }]);
    expect(stream.watching.map((w) => w.streamer)).toEqual([
      "alex",
      "sam",
      "jo",
      "kim",
    ]);
  });

  it("a_watch_dropped_at_the_cap_while_its_video_comes_up_never_starts", async () => {
    const { streamApi, stream } = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    const video = deferred<number>();
    room.watch.mockImplementationOnce(() => video.p);
    const first = streamApi.watch("c1", "other");
    await until(() => room.watch.mock.calls.length > 0, "room.watch");
    for (const s of ["alex", "sam", "jo", "kim"])
      await streamApi.watch("c1", s);
    room.setLayer.mockClear();
    core.calls = [];
    video.resolve(0); // the first's video comes up late
    await first;
    expect(room.setLayer).not.toHaveBeenCalled();
    expect(calls("set_stream_volume")).toEqual([]);
    expect(stream.watching.map((w) => w.streamer)).toEqual([
      "alex",
      "sam",
      "jo",
      "kim",
    ]);
  });

  it("a_stale_watch_of_the_same_stream_does_not_clobber_the_new_one", async () => {
    const { streamApi, stream, videoOf } = await load();
    const room = fakeRoom();
    const connecting = deferred<typeof room>();
    fake.connect = () => connecting.p;
    const old = streamApi.watch("c1", "other");
    const oldEl = videoOf("c1", "other");
    await streamApi.unwatch("c1", "other");
    const fresh = streamApi.watch("c1", "other"); // watched again while the old call is in flight
    const el = videoOf("c1", "other");
    expect(el).not.toBe(oldEl);
    streamApi.setView("c1", "other", "full");
    connecting.resolve(room);
    await Promise.all([old, fresh]);
    expect(room.watch.mock.calls).toEqual([["other", el]]);
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "other" },
    ]);
    expect(stream.watching).toEqual([
      { channelId: "c1", streamer: "other", quality: "auto", view: "full" },
    ]);
    expect(videoOf("c1", "other")).toBe(el);
    expect(room.setLayer.mock.calls).toEqual([["other", "high"]]);
  });

  it("first_frame_time_is_the_full_views_not_a_previews", async () => {
    const { streamApi } = await load();
    const room = fakeRoom();
    room.watch.mockResolvedValue(120);
    fake.connect = async () => room;
    dg.diag.firstFrameMs = null;
    await streamApi.watch("c1", "other"); // a preview coming up publishes nothing
    expect(dg.diag.firstFrameMs).toBeNull();
    streamApi.setView("c1", "other", "full");
    expect(dg.diag.firstFrameMs).toBe(120);
    streamApi.setView("c1", "other", "preview");
    expect(dg.diag.firstFrameMs).toBeNull();
  });
});

describe("several watches (the list past a cap of one)", () => {
  // entries put in place directly: the per-entry paths don't assume a single watch
  const entry = (streamer: string, channelId = "c1") => ({
    channelId,
    streamer,
    quality: "auto" as const,
    view: "preview" as const,
  });

  it("a_stream_end_ends_only_its_own_entry", async () => {
    const { streamApi, stream } = await load();
    stream.watching = [entry("other"), entry("kim")];
    await streamApi.onStreamEnded("c1", "kim", "stopped" as never);
    expect(stream.watching.map((w) => w.streamer)).toEqual(["other"]);
    expect(calls("stream_audio_watch")).toEqual([
      { channelId: "c1", streamer: "kim", on: false },
    ]);
  });

  it("a_voice_change_ends_only_the_other_channels_watches", async () => {
    const { streamApi, stream } = await load();
    stream.watching = [entry("other", "c1"), entry("kim", "c2")];
    await streamApi.onVoiceChanged("c2");
    expect(stream.watching.map((w) => w.streamer)).toEqual(["kim"]);
  });

  it("a_ready_does_not_relist_a_watch_that_ended_meanwhile", async () => {
    const { streamApi, stream } = await load();
    stream.watching = [entry("other"), entry("kim")];
    const listed = deferred();
    core.handlers.stream_watch = () => listed.p;
    const info = (user: string) => ({
      channel_id: "c1",
      user_id: user,
      settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
      status: "live",
      viewers: [],
      ghosts: 0,
      started_at: "t",
    });
    const ready = streamApi.onReady({
      me: { id: "me" },
      streams: [info("other"), info("kim")],
    } as never);
    await until(() => calls("stream_watch").length > 0, "stream_watch");
    await streamApi.unwatch("c1", "kim"); // stopped while the first re-list is in flight
    listed.resolve(undefined);
    await ready;
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "other" },
    ]);
  });
});

describe("preview encoding", () => {
  /** A canvas whose `toBlob` only produces the types in `supported`, like a real webview (PNG otherwise). */
  function fakeCanvas(supported: string[]) {
    const toBlob = vi.fn((cb: (b: Blob | null) => void, type?: string) => {
      const t = type && supported.includes(type) ? type : "image/png";
      cb(new Blob(["x"], { type: t }));
    });
    return { toBlob } as unknown as HTMLCanvasElement & {
      toBlob: typeof toBlob;
    };
  }

  it("a_webview_with_webp_sends_webp", async () => {
    const { previewBlob } = await load();
    const canvas = fakeCanvas(["image/webp", "image/jpeg"]);
    const blob = await previewBlob(canvas);
    expect(blob?.type).toBe("image/webp");
    expect(canvas.toBlob).toHaveBeenCalledTimes(1);
  });

  it("a_webview_without_webp_sends_jpeg_not_png", async () => {
    // WebKitGTK hands back PNG for 'image/webp', and a busy 480x270 PNG can pass the 100 KB cap.
    const { previewBlob } = await load();
    const canvas = fakeCanvas(["image/jpeg"]);
    const blob = await previewBlob(canvas);
    expect(blob?.type).toBe("image/jpeg");
    expect(canvas.toBlob).toHaveBeenLastCalledWith(
      expect.any(Function),
      "image/jpeg",
      0.7,
    );
  });

  it("no_blob_at_all_sends_nothing", async () => {
    const { previewBlob } = await load();
    const canvas = {
      toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(null)),
    } as unknown as HTMLCanvasElement;
    expect(await previewBlob(canvas)).toBeNull();
  });
});

describe("live sounds", () => {
  const info = (user: string, channel = "c1") => ({
    channel_id: channel,
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  const started = (user: string, channel = "c1") =>
    ({ t: "StreamStarted", d: { stream: info(user, channel) } }) as never;
  const ended = (user: string, reason: string, channel = "c1") =>
    ({
      t: "StreamEnded",
      d: { channel_id: channel, user_id: user, reason },
    }) as never;
  const played = (name: string) =>
    calls("play_sound").filter((a) => a?.name === name);

  async function inVoice() {
    const mod = await load();
    const { voice } = await import("../voice.svelte");
    voice.channelId = "c1";
    return mod;
  }

  it("someone_going_live_in_my_channel_plays_live_once", async () => {
    const { streamApi } = await inVoice();
    streamApi.onEvent(started("sam"));
    expect(played("live")).toHaveLength(1);
  });

  it("do_not_disturb_skips_the_live_toast_and_its_sound (#45)", async () => {
    const { streamApi } = await inVoice();
    const { app } = await import("../store.svelte");
    const { toasts } = await import("./viewer.svelte");
    toasts.list = [];
    app.state = { ...app.state, myStatus: { status: "dnd", dnd_until: null } };
    streamApi.onEvent(started("sam"));
    expect(played("live")).toEqual([]);
    expect(toasts.list).toEqual([]);
    // a run-out timer is Online again
    app.state = {
      ...app.state,
      myStatus: { status: "dnd", dnd_until: "2000-01-01T00:00:00Z" },
    };
    streamApi.onEvent(started("kim"));
    expect(played("live")).toHaveLength(1);
    expect(toasts.list).toHaveLength(1);
  });

  it("do_not_disturb_keeps_the_sounds_of_your_call (#45)", async () => {
    // live_end belongs to the call you're in: not silenced
    const { streamApi, stream } = await inVoice();
    const { app } = await import("../store.svelte");
    app.state = { ...app.state, myStatus: { status: "dnd", dnd_until: null } };
    stream.watching = [
      { channelId: "c2", streamer: "sam", quality: "auto", view: "preview" },
    ];
    streamApi.onEvent(ended("sam", "stopped", "c2"));
    await nextTask();
    expect(played("live_end")).toHaveLength(1);
  });

  it("a_restart_re_announce_is_silent", async () => {
    const { streamApi } = await inVoice();
    await streamApi.onReady(
      { me: { id: "me" }, streams: [] } as never,
      { c1: { sam: info("sam") } } as never,
    );
    streamApi.onEvent(started("sam"));
    expect(played("live")).toEqual([]);
  });

  it("my_own_start_is_silent", async () => {
    const { streamApi } = await inVoice();
    streamApi.onEvent(started("me"));
    expect(played("live")).toEqual([]);
  });

  it("a_start_in_another_channel_is_silent", async () => {
    const { streamApi } = await inVoice();
    streamApi.onEvent(started("sam", "c2"));
    expect(played("live")).toEqual([]);
  });

  it("a_watched_stream_ending_in_my_channel_plays_live_end_once", async () => {
    const { streamApi } = await inVoice();
    fake.connect = async () => fakeRoom();
    await streamApi.watch("c1", "sam");
    streamApi.onEvent(ended("sam", "stopped"));
    await nextTask();
    expect(played("live_end")).toHaveLength(1);
  });

  it("a_watched_stream_ending_in_another_channel_plays_live_end_once", async () => {
    // only `watching` makes it audible: it must be read before onStreamEnded drops the watch
    const { streamApi, stream } = await inVoice();
    stream.watching = [
      { channelId: "c2", streamer: "sam", quality: "auto", view: "preview" },
    ];
    streamApi.onEvent(ended("sam", "stopped", "c2"));
    await nextTask();
    expect(stream.watching).toEqual([]);
    expect(played("live_end")).toHaveLength(1);
  });

  it("an_unwatched_stream_ending_in_another_channel_is_silent", async () => {
    const { streamApi } = await inVoice();
    streamApi.onEvent(ended("sam", "stopped", "c2"));
    await nextTask();
    expect(played("live_end")).toEqual([]);
  });

  it("my_own_stop_is_silent_but_a_server_end_plays", async () => {
    const { streamApi } = await inVoice();
    streamApi.onEvent(ended("me", "stopped"));
    expect(played("live_end")).toEqual([]);
    streamApi.onEvent(ended("me", "timed_out"));
    expect(played("live_end")).toHaveLength(1);
  });

  it("live_end_at_0_in_the_mixer_is_silent", async () => {
    const mix = defaultMixer();
    mix.streamSounds.live_end = 0;
    localStorage.setItem("pulse.mixer", JSON.stringify(mix));
    const { streamApi } = await inVoice();
    streamApi.onEvent(ended("sam", "stopped"));
    expect(played("live_end")).toEqual([]);
  });
});

describe("notify me when they go live (#60)", () => {
  const info = (user: string, channel: string) => ({
    channel_id: channel,
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  const started = (user: string, channel = "c2") =>
    ({ t: "StreamStarted", d: { stream: info(user, channel) } }) as never;
  const sam = {
    id: "sam",
    username: "sam",
    display_name: "sam",
    avatar_hash: "ab".repeat(32),
    avatar_still: null,
    style: { font: null, colors: [] },
  };

  /** In c1's call, following `follows`; sam is a person you can see, c2 is #gaming in Main. */
  async function following(follows: string[]) {
    const mod = await load();
    const { windowFocus } = await import("../windowFocus.svelte");
    const { setNotificationsEnabled } = await import("../notifyPrefs.svelte");
    const { toasts } = await import("./viewer.svelte");
    const { reloadToastPrefs } = await import("../toastPrefs.svelte");
    reloadToastPrefs();
    toasts.list = [];
    windowFocus.focused = false;
    setNotificationsEnabled(true);
    mod.app.state = {
      ...mod.app.state,
      servers: [{ id: "S1", name: "Main", icon_hash: null }],
      channels: {
        c1: {
          id: "c1",
          server_id: "S1",
          kind: "voice",
          name: "lounge",
          position: 0,
        },
        c2: {
          id: "c2",
          server_id: "S1",
          kind: "voice",
          name: "gaming",
          position: 1,
        },
      } as never,
      people: {
        sam: { user: sam, online: true, last_seen_at: null, status: "online" },
      } as never,
      liveNotify: follows,
      myStatus: { status: "online", dnd_until: null },
    };
    return { ...mod, toasts, windowFocus };
  }
  const notices = () =>
    calls("notify_message").map((a) => a?.notice as Record<string, unknown>);
  const played = (name: string) =>
    calls("play_sound").filter((a) => a?.name === name);

  it("someone you follow going live elsewhere: a desktop notification and the live toast, no live sound", async () => {
    const { streamApi, toasts } = await following(["sam"]);
    streamApi.onEvent(started("sam"));
    expect(notices()).toEqual([
      {
        title: "sam went live in gaming",
        body: "Main",
        channelId: "c2",
        avatar: "ab".repeat(32),
      },
    ]);
    expect(toasts.list).toEqual([
      { channelId: "c2", streamer: "sam", name: "sam", where: "gaming" },
    ]);
    expect(played("live")).toEqual([]);
  });

  it("someone you follow going live in your own call: the usual toast and sound, plus the notification", async () => {
    const { streamApi, toasts } = await following(["sam"]);
    streamApi.onEvent(started("sam", "c1"));
    expect(notices()).toHaveLength(1);
    expect(notices()[0].title).toBe("sam went live in lounge");
    expect(toasts.list).toEqual([
      { channelId: "c1", streamer: "sam", name: "sam" },
    ]);
    expect(played("live")).toHaveLength(1);
  });

  it("someone you don't follow going live elsewhere: nothing", async () => {
    const { streamApi, toasts } = await following(["kim"]);
    streamApi.onEvent(started("sam"));
    expect(notices()).toEqual([]);
    expect(toasts.list).toEqual([]);
  });

  it("Do Not Disturb: neither the notification nor the toast", async () => {
    const { streamApi, toasts, app } = await following(["sam"]);
    app.state = { ...app.state, myStatus: { status: "dnd", dnd_until: null } };
    streamApi.onEvent(started("sam"));
    expect(notices()).toEqual([]);
    expect(toasts.list).toEqual([]);
  });

  it("never for your own stream", async () => {
    const { streamApi, toasts } = await following(["me"]);
    streamApi.onEvent(started("me"));
    expect(notices()).toEqual([]);
    expect(toasts.list).toEqual([]);
  });

  it("the live toast switched off: the desktop notification still goes; desktop notifications off: the toast still shows", async () => {
    const { streamApi, toasts } = await following(["sam"]);
    const { setToastPref } = await import("../toastPrefs.svelte");
    setToastPref("live", false);
    streamApi.onEvent(started("sam"));
    expect(toasts.list).toEqual([]);
    expect(notices()).toHaveLength(1);
    setToastPref("live", true);
    const { setNotificationsEnabled } = await import("../notifyPrefs.svelte");
    setNotificationsEnabled(false);
    streamApi.onEvent(started("sam", "c3"));
    expect(notices()).toHaveLength(1);
    expect(toasts.list).toHaveLength(1);
  });

  it("with Pulse in focus only the toast shows (like messages)", async () => {
    const { streamApi, toasts, windowFocus } = await following(["sam"]);
    windowFocus.focused = true;
    streamApi.onEvent(started("sam"));
    expect(notices()).toEqual([]);
    expect(toasts.list).toHaveLength(1);
  });

  it("a stream re-announced after a server restart is not news", async () => {
    const { streamApi, toasts } = await following(["sam"]);
    await streamApi.onReady(
      { me: { id: "me" }, streams: [] } as never,
      { c2: { sam: info("sam", "c2") } } as never,
    );
    streamApi.onEvent(started("sam"));
    expect(notices()).toEqual([]);
    expect(toasts.list).toEqual([]);
  });
});

describe("the emoji/animation freeze while live", () => {
  // a failed assertion mustn't leave a follower (on its own module instance) holding the freeze
  const unfollows: (() => void)[] = [];
  afterEach(() => {
    unfollows.splice(0).forEach((u) => u());
    document.body.classList.remove("streaming");
  });
  // every way a share can end must lift it (a report had emoji frozen "after stopping")
  async function frozenLive() {
    const live = await goneLive();
    const { motion } = await import("../animate.svelte");
    const { flushSync } = await import("svelte");
    const unfollow = live.followLiveFreeze();
    unfollows.push(unfollow);
    flushSync();
    expect(motion.streaming).toBe(true);
    expect(document.body.classList.contains("streaming")).toBe(true);
    const lifted = () => {
      flushSync();
      return (
        !motion.streaming && !document.body.classList.contains("streaming")
      );
    };
    return { ...live, motion, flushSync, unfollow, lifted };
  }

  const ends: [
    string,
    (l: Awaited<ReturnType<typeof frozenLive>>) => Promise<unknown> | void,
  ][] = [
    ["Stop", (l) => l.streamApi.stop()],
    [
      "the capture ending (Stop sharing, the window closed)",
      (l) => l.track.end(),
    ],
    [
      "the server ending it",
      (l) => l.streamApi.onStreamEnded("c1", "me", "timed_out"),
    ],
    [
      "LiveKit giving up on the connection and no reconnect in time",
      (l) => {
        Object.assign(l.RESUME, { firstMs: 1, maxMs: 1, windowMs: 5 });
        fake.connect = async () => {
          throw new Error("offline");
        };
        l.room.lose();
      },
    ],
    ["leaving voice", (l) => l.streamApi.onVoiceChanged(null)],
    [
      "moving to another voice channel",
      (l) => l.streamApi.onVoiceChanged("c2"),
    ],
    [
      "the server not taking it back after a restart",
      (l) => {
        core.handlers.stream_reannounce = () =>
          Promise.reject("the server is having trouble (503)");
        return l.streamApi.onReady({ me: { id: "me" }, streams: [] } as never);
      },
    ],
  ];
  for (const [how, end] of ends) {
    it(`lifts on ${how}, and comes back on the next go live`, async () => {
      const l = await frozenLive();
      await end(l);
      await until(l.lifted, `the freeze lifted after ${how}`);
      fake.connect = async () => fakeRoom(); // a lost connection is gone: the next go live makes a new one
      await l.streamApi.goLive(
        "c1",
        fakeTrack() as never,
        "Game",
        settings(false),
      );
      l.flushSync();
      expect(l.motion.streaming).toBe(true);
      expect(document.body.classList.contains("streaming")).toBe(true);
    });
  }

  it("lifts when the shell goes away while live", async () => {
    const l = await frozenLive();
    l.unfollow();
    expect(l.lifted()).toBe(true);
  });
});

describe("ghost viewers (#46)", () => {
  const info = (user: string, allow = true) => ({
    channel_id: "c1",
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: allow },
    status: "live" as const,
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });

  /** Out of c1's call (in none), watching alex there as a ghost. */
  async function ghosting() {
    const mod = await load();
    mod.voice.channelId = null;
    mod.voice.connection = "disconnected";
    mod.app.state = {
      ...mod.app.state,
      streams: { c1: { alex: info("alex") } },
    };
    localStorage.setItem(
      "pulse.audio",
      JSON.stringify({ output: "Headphones" }),
    );
    const room = fakeRoom();
    fake.connect = async () => room;
    await mod.streamApi.watch("c1", "alex");
    return { ...mod, room };
  }

  it("out_of_the_call_a_watch_goes_as_a_ghost_on_every_connection", async () => {
    const { stream, findWatch } = await ghosting();
    expect(fake.args).toEqual([["c1", true]]); // the #v ticket asks for a ghost one
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "alex", ghost: true },
    ]);
    // stream audio has no call to play through: the chosen speakers
    expect(calls("stream_audio_watch")).toEqual([
      {
        channelId: "c1",
        streamer: "alex",
        on: true,
        ghost: true,
        output: "Headphones",
      },
    ]);
    expect(findWatch("c1", "alex")?.ghost).toBe(true);
    expect(stream.watchError).toBe("");
  });

  it("in_the_call_a_watch_is_as_yourself", async () => {
    const mod = await load();
    fake.connect = async () => fakeRoom();
    await mod.streamApi.watch("c1", "alex");
    expect(fake.args).toEqual([["c1", false]]);
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "alex" },
    ]);
    expect(mod.findWatch("c1", "alex")?.ghost).toBeUndefined();
  });

  it("ghosts_switched_off_ends_the_ghost_watch_and_says_voice_only", async () => {
    const { streamApi, stream, room, app } = await ghosting();
    app.state = {
      ...app.state,
      streams: { c1: { alex: info("alex", false) } },
    };
    streamApi.onEvent({
      t: "StreamUpdated",
      d: { stream: info("alex", false) },
    } as never);
    await until(() => stream.watching.length === 0, "the ghost watch to end");
    expect(stream.notice).toMatch(/switched to voice-only$/);
    await until(
      () => room.disconnect.mock.calls.length > 0,
      "the ghost connection to go",
    );
  });

  it("the_voice_only_notice_shows_even_when_livekit_removes_us_first", async () => {
    const { streamApi, stream, room, app } = await ghosting();
    room.lose(); // the server's RemoveParticipant landed before its StreamUpdated
    await until(() => stream.watching.length === 0, "the ghost watch to end");
    expect(stream.notice).toBe("Stopped watching: the connection was lost");
    app.state = {
      ...app.state,
      streams: { c1: { alex: info("alex", false) } },
    };
    streamApi.onEvent({
      t: "StreamUpdated",
      d: { stream: info("alex", false) },
    } as never);
    await until(
      () => /voice-only/.test(stream.notice),
      "the voice-only notice",
    );
  });

  /** The server restarts: the gateway drops, and its startup join check removes our ghost connection (#150). */
  async function restarted() {
    const mod = await ghosting();
    mod.streamApi.setView("c1", "alex", "full");
    mod.app.state = { ...mod.app.state, conn: "reconnecting" };
    mod.room.lose();
    await until(
      () => mod.stream.watching.length === 0,
      "the ghost watch to end",
    );
    const again = fakeRoom();
    fake.connect = async () => again;
    core.calls = [];
    mod.app.state = { ...mod.app.state, conn: "connected" };
    return { ...mod, again };
  }

  it("a_ghost_watch_a_server_restart_drops_is_watched_again_once_it_is_back", async () => {
    const { streamApi, stream, findWatch } = await restarted();
    expect(stream.notice).toBe("");
    await streamApi.onReady({
      me: { id: "me" },
      streams: [info("alex")],
    } as never);
    await until(() => stream.watching.length === 1, "the watch to start again");
    expect(fake.args.at(-1)).toEqual(["c1", true]); // a fresh ghost connection
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "alex", ghost: true },
    ]);
    expect(findWatch("c1", "alex")).toMatchObject({
      ghost: true,
      view: "full",
    });
    expect(stream.notice).toBe("");
  });

  it("a_ghost_watch_dropped_by_a_restart_waits_for_the_stream_to_come_back", async () => {
    const { streamApi, stream } = await restarted();
    // the streamer isn't back yet when we are
    await streamApi.onReady({ me: { id: "me" }, streams: [] } as never);
    await nextTask();
    expect(stream.watching).toHaveLength(0);
    streamApi.onEvent({
      t: "StreamStarted",
      d: { stream: info("alex") },
    } as never);
    await until(() => stream.watching.length === 1, "the watch to start again");
    expect(stream.watching[0]).toMatchObject({ streamer: "alex", ghost: true });
  });

  it("a_ghost_watch_dropped_by_a_restart_is_not_watched_again_once_ghosts_are_off", async () => {
    const { streamApi, stream } = await restarted();
    await streamApi.onReady({
      me: { id: "me" },
      streams: [info("alex", false)],
    } as never);
    await nextTask();
    expect(stream.watching).toHaveLength(0);
    expect(stream.notice).toMatch(/switched to voice-only$/);
  });

  it("a_ghost_watch_dropped_by_a_restart_whose_stream_never_comes_back_says_so", async () => {
    const { streamApi, stream } = await restarted();
    vi.useFakeTimers();
    try {
      await streamApi.onReady({ me: { id: "me" }, streams: [] } as never);
      await vi.advanceTimersByTimeAsync(61_000);
    } finally {
      vi.useRealTimers();
    }
    expect(stream.notice).toBe("Stopped watching: the connection was lost");
    streamApi.onEvent({
      t: "StreamStarted",
      d: { stream: info("alex") },
    } as never);
    await nextTask();
    expect(stream.watching).toHaveLength(0);
  });

  it("a_voice_only_stream_elsewhere_or_while_watching_as_yourself_says_nothing", async () => {
    const mod = await load();
    fake.connect = async () => fakeRoom();
    await mod.streamApi.watch("c1", "alex"); // in the call
    mod.streamApi.onEvent({
      t: "StreamUpdated",
      d: { stream: info("alex", false) },
    } as never);
    await nextTask();
    expect(mod.stream.notice).toBe("");
    expect(mod.stream.watching).toHaveLength(1);
  });

  it("a_ghost_who_joins_that_call_watches_again_as_themselves", async () => {
    const { streamApi, stream, room, voice, findWatch } = await ghosting();
    streamApi.setView("c1", "alex", "full");
    const named = fakeRoom();
    fake.connect = async () => named;
    core.calls = [];
    voice.channelId = "c1";
    voice.connection = "connected";
    await streamApi.onVoiceChanged("c1");
    expect(room.disconnect).toHaveBeenCalled(); // the ghost connection goes
    expect(calls("stream_unwatch")).toEqual([
      { channelId: "c1", streamer: "alex" },
    ]);
    expect(fake.args.at(-1)).toEqual(["c1", false]);
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "alex" },
    ]);
    expect(calls("stream_audio_watch").at(-1)).toEqual({
      channelId: "c1",
      streamer: "alex",
      on: true,
    });
    expect(findWatch("c1", "alex")).toMatchObject({ view: "full" });
    expect(findWatch("c1", "alex")?.ghost).toBeUndefined();
    expect(stream.notice).toBe("");
  });

  it("the_upgrade_waits_for_the_call_to_connect", async () => {
    const { streamApi, voice } = await ghosting();
    fake.connect = async () => fakeRoom();
    core.calls = [];
    voice.channelId = "c1";
    voice.connection = "connecting" as never;
    const going = streamApi.onVoiceChanged("c1");
    await nextTask();
    await nextTask();
    expect(calls("stream_watch")).toEqual([]);
    voice.connection = "connected";
    await going;
    expect(calls("stream_watch")).toEqual([
      { channelId: "c1", streamer: "alex" },
    ]);
  });

  it("livekit_removing_the_ghost_after_the_join_is_the_upgrade_not_a_loss", async () => {
    const { stream, room, voice } = await ghosting();
    fake.connect = async () => fakeRoom();
    voice.channelId = "c1";
    voice.connection = "connected";
    room.lose(); // the server removed the ghost on our voice join, before our own voice event
    await until(
      () => calls("stream_watch").some((a) => !a?.ghost),
      "the watch as ourselves",
    );
    expect(stream.notice).toBe("");
    expect(stream.watching.map((w) => [w.streamer, !!w.ghost])).toEqual([
      ["alex", false],
    ]);
  });

  it("joining_another_call_keeps_the_ghost_watch", async () => {
    const { streamApi, stream, room } = await ghosting();
    core.calls = [];
    await streamApi.onVoiceChanged("c2");
    expect(stream.watching).toHaveLength(1);
    expect(room.disconnect).not.toHaveBeenCalled();
    expect(calls("stream_audio_leave")).toEqual([{ keep: "c1" }]); // its #a stays
  });

  it("switching_ghosts_off_mid_stream_updates_the_stream_and_is_remembered", async () => {
    const { streamApi, stream } = await goneLive();
    expect(stream.live?.allowGhosts).toBe(true);
    core.calls = [];
    await streamApi.setAllowGhosts(false);
    expect(calls("stream_go_live")).toEqual([
      {
        channelId: "c1",
        settings: { height: 720, fps: 60, audio: false, allow_ghosts: false },
      },
    ]);
    expect(stream.live?.allowGhosts).toBe(false);
    const { loadGoLive } = await import("./prefs");
    expect(loadGoLive().allowGhosts).toBe(false);
  });

  it("a_failed_switch_puts_the_toggle_back", async () => {
    const { streamApi, stream } = await goneLive();
    core.handlers.stream_go_live = () => Promise.reject("nope");
    await streamApi.setAllowGhosts(false);
    expect(stream.live?.allowGhosts).toBe(true);
    expect(stream.notice).toBe("Couldn't switch to voice-only");
  });

  it("go_live_sends_the_dialogs_choice", async () => {
    const mod = await load();
    fake.connect = async () => fakeRoom();
    await mod.streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Game",
      settings(false, false),
    );
    expect(calls("stream_go_live")).toEqual([
      {
        channelId: "c1",
        settings: { height: 720, fps: 60, audio: false, allow_ghosts: false },
      },
    ]);
    expect(mod.stream.live?.allowGhosts).toBe(false);
  });
});

describe("one stream connection: sharing here or a ghost watch elsewhere, never both (#339)", () => {
  it("watching_elsewhere_while_live_asks_first_and_cancel_keeps_the_share", async () => {
    const { streamApi, stream, room } = await goneLive();
    fake.args = [];
    core.calls = [];
    await streamApi.watch("c2", "alex"); // the participant menu, a tile, the LIVE popover
    expect(stream.clash).toMatchObject({
      kind: "watch",
      liveIn: "c1",
      channelId: "c2",
      streamer: "alex",
    });
    expect(fake.args).toEqual([]); // nothing connected yet: the share's connection is untouched
    expect(room.disconnect).not.toHaveBeenCalled();
    expect(stream.watching).toEqual([]);
    await streamApi.resolveClash(false);
    expect(stream.clash).toBeNull();
    expect(stream.live?.channelId).toBe("c1");
    expect(calls("stream_watch")).toEqual([]);
    expect(calls("stream_stop")).toEqual([]);
  });

  it("stop_and_watch_ends_the_share_then_watches_as_a_ghost", async () => {
    const { streamApi, stream, findWatch } = await goneLive(true);
    await streamApi.watch("c2", "alex");
    core.calls = [];
    fake.connect = async () => fakeRoom();
    await streamApi.resolveClash(true);
    expect(stream.clash).toBeNull();
    expect(stream.live).toBeNull();
    expect(calls("stream_stop")).toEqual([{ channelId: "c1" }]);
    expect(calls("stream_audio_stop")).toHaveLength(1);
    expect(fake.args.at(-1)).toEqual(["c2", true]);
    expect(findWatch("c2", "alex")?.ghost).toBe(true);
    expect(calls("stream_watch")).toEqual([
      { channelId: "c2", streamer: "alex", ghost: true },
    ]);
  });

  it("a_go_live_in_flight_counts_as_live", async () => {
    const { streamApi, stream } = await load();
    fake.connect = async () => fakeRoom();
    const announcing = deferred();
    core.handlers.stream_go_live = () => announcing.p;
    const going = streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Game",
      settings(false),
    );
    await until(() => calls("stream_go_live").length === 1, "the announce");
    await streamApi.watch("c2", "alex");
    expect(stream.clash?.kind).toBe("watch");
    announcing.resolve(undefined);
    await going;
    await streamApi.resolveClash(false);
  });

  it("watching_in_your_own_call_while_live_just_watches", async () => {
    const { streamApi, stream, findWatch } = await goneLive();
    await streamApi.watch("c1", "sam");
    expect(stream.clash).toBeNull();
    expect(findWatch("c1", "sam")).toBeDefined();
    expect(stream.live).not.toBeNull();
  });

  /** In c1's call, watching alex in c2 as a ghost. */
  async function ghostingElsewhere() {
    const mod = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    await mod.streamApi.watch("c2", "alex");
    expect(mod.findWatch("c2", "alex")?.ghost).toBe(true);
    return { ...mod, room };
  }

  it("going_live_while_ghost_watching_elsewhere_asks_first_and_cancel_keeps_the_watch", async () => {
    const { streamApi, stream, room } = await ghostingElsewhere();
    const run = vi.fn();
    expect(streamApi.goLiveClashes("c1", run)).toBe(true);
    expect(stream.clash).toMatchObject({
      kind: "live",
      liveIn: "c1",
      channelId: "c2",
      streamer: "alex",
    });
    await streamApi.resolveClash(false);
    expect(run).not.toHaveBeenCalled();
    expect(stream.watching).toHaveLength(1);
    expect(room.disconnect).not.toHaveBeenCalled();
  });

  it("stop_and_go_live_ends_the_ghost_watch_and_goes_on_to_the_picker", async () => {
    const { streamApi, stream, room } = await ghostingElsewhere();
    const run = vi.fn();
    streamApi.goLiveClashes("c1", run);
    core.calls = [];
    await streamApi.resolveClash(true);
    expect(run).toHaveBeenCalledOnce();
    expect(stream.watching).toEqual([]);
    expect(calls("stream_unwatch")).toEqual([
      { channelId: "c2", streamer: "alex" },
    ]);
    expect(room.disconnect).toHaveBeenCalled();
  });

  it("going_live_with_no_ghost_watch_elsewhere_just_goes", async () => {
    const { streamApi, stream } = await load();
    fake.connect = async () => fakeRoom();
    await streamApi.watch("c1", "sam"); // as yourself, in the call you go live in
    expect(streamApi.goLiveClashes("c1", vi.fn())).toBe(false);
    expect(stream.clash).toBeNull();
  });
});

describe("the stream connection lost for good", () => {
  it("republishes our share on a new connection, keeping the capture (#343)", async () => {
    const { stream, room, track } = await goneLive();
    const next = fakeRoom();
    fake.connect = async () => next;
    room.lose();
    expect(stream.live?.reconnecting).toBe(true);
    await until(
      () => next.publish.mock.calls.length > 0,
      "the share to go out again",
    );
    await until(
      () => stream.live?.reconnecting === false,
      "the reconnect to finish",
    );
    expect(next.publish).toHaveBeenCalledWith(track, 720, 60);
    expect(track.stop).not.toHaveBeenCalled();
    expect(stream.live).not.toBeNull();
    expect(stream.notice).toBe("");
    expect(calls("stream_stop")).toEqual([]);
    expect(
      calls("stream_log").some((a) => String(a?.line).includes("room_lost")),
    ).toBe(true);
    expect(
      calls("stream_log").some((a) => String(a?.line).includes("live_resumed")),
    ).toBe(true);
  });

  it("out of time to reconnect, ends our share, says so, and tells the server", async () => {
    const { stream, room, RESUME } = await goneLive();
    Object.assign(RESUME, { firstMs: 1, maxMs: 2, windowMs: 30 });
    fake.connect = async () => {
      throw new Error("offline");
    };
    room.lose();
    await until(() => stream.live === null, "the share to end", 5_000);
    expect(stream.notice).toMatch(/connection was lost/);
    expect(calls("stream_stop")).toEqual([{ channelId: "c1" }]);
    expect(fake.args.length).toBeGreaterThan(2); // tried again, with backoff
  });

  it("stop while reconnecting calls it off and stops the capture", async () => {
    const { stream, streamApi, room, track } = await goneLive();
    const connecting = deferred<ReturnType<typeof fakeRoom>>();
    const next = fakeRoom();
    fake.connect = () => connecting.p;
    room.lose();
    await nextTask();
    await streamApi.stop();
    connecting.resolve(next);
    await until(() => track.stop.mock.calls.length > 0, "the capture to stop");
    expect(next.publish).not.toHaveBeenCalled();
    expect(stream.live).toBeNull();
  });

  it("ends the watches on it", async () => {
    const mod = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    await mod.streamApi.watch("c1", "sam");
    expect(mod.stream.watching).toHaveLength(1);
    room.lose();
    await until(() => mod.stream.watching.length === 0, "the watch to end");
    // watching only: it's the watching that stopped, not a share of yours
    expect(mod.stream.notice).toBe("Stopped watching: the connection was lost");
  });

  it("our own disconnect is not a loss", async () => {
    const { streamApi, stream, room } = await goneLive();
    await streamApi.stop(); // lets the connection go (nothing else on it)
    expect(room.disconnect).toHaveBeenCalled();
    room.lose(); // LiveKit reports that disconnect too
    await nextTask();
    expect(stream.notice).toBeFalsy();
  });
});

describe("a stream the server lists for us that we are not sending", () => {
  const info = (user: string, channel = "c1") => ({
    channel_id: channel,
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: true },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  const ev = (
    t: "StreamStarted" | "StreamUpdated",
    user: string,
    channel = "c1",
  ) => ({ t, d: { stream: info(user, channel) } }) as never;
  const ended = (user: string, reason: string) =>
    ({
      t: "StreamEnded",
      d: { channel_id: "c1", user_id: user, reason },
    }) as never;

  async function setVoice(
    mod: Awaited<ReturnType<typeof load>>,
    channel: string | null,
  ) {
    const { voice } = await import("../voice.svelte");
    voice.channelId = channel;
    return mod;
  }

  it("is stopped when we are in that call and not live there", async () => {
    const { streamApi } = await setVoice(await load(), "c1");
    streamApi.onEvent(ev("StreamUpdated", "me"));
    streamApi.onEvent(ev("StreamStarted", "me"));
    await nextTask();
    expect(calls("stream_stop")).toEqual([
      { channelId: "c1" },
      { channelId: "c1" },
    ]);
  });

  it("an end that a go-live overtook leaves no ghost: the stream it re-sends is stopped", async () => {
    // the server ended ours, then (a re-announce overtaking it) sends the stream again
    const mod = await goneLive();
    await setVoice(mod, "c1");
    mod.streamApi.onEvent(ended("me", "timed_out"));
    await until(() => mod.stream.live === null, "the local share to end");
    core.calls = [];
    mod.streamApi.onEvent(ev("StreamUpdated", "me"));
    await nextTask();
    expect(calls("stream_stop")).toEqual([{ channelId: "c1" }]);
  });

  it("is left alone while we are live there, going live, in another call or not in one", async () => {
    const mod = await goneLive();
    await setVoice(mod, "c1");
    core.calls = [];
    mod.streamApi.onEvent(ev("StreamUpdated", "me")); // ours
    mod.streamApi.onEvent(ev("StreamUpdated", "sam")); // someone else's
    await setVoice(mod, "c2");
    mod.streamApi.onEvent(ev("StreamStarted", "me", "c3")); // a call we're not in
    await setVoice(mod, null);
    mod.streamApi.onEvent(ev("StreamStarted", "me", "c3")); // in no call: another of our devices
    await nextTask();
    expect(calls("stream_stop")).toEqual([]);

    // a go-live in flight: its own StreamStarted can come before it's done
    const fresh = await setVoice(await load(), "c1");
    const room = fakeRoom();
    fake.connect = async () => room;
    const announcing = deferred();
    core.handlers.stream_go_live = () => announcing.p;
    const going = fresh.streamApi.goLive(
      "c1",
      fakeTrack() as never,
      "Game",
      settings(false),
    );
    await until(() => calls("stream_go_live").length === 1, "the announce");
    fresh.streamApi.onEvent(ev("StreamStarted", "me"));
    announcing.resolve(info("me"));
    await going;
    await nextTask();
    expect(calls("stream_stop")).toEqual([]);
  });
});

describe("watching several streams (#62)", () => {
  const info = (user: string, channel: string, allowGhosts = true) => ({
    channel_id: channel,
    user_id: user,
    settings: { height: 720, fps: 60, audio: true, allow_ghosts: allowGhosts },
    status: "live",
    viewers: [],
    ghosts: 0,
    started_at: "t",
  });
  async function room4() {
    const mod = await load();
    const room = fakeRoom();
    fake.connect = async () => room;
    fake.args = [];
    return { ...mod, room };
  }
  const names = (w: { streamer: string }[]) => w.map((x) => x.streamer);

  it("watches_up_to_four_streams_in_one_room", async () => {
    const { streamApi, stream, room, MAX_WATCHED } = await room4();
    expect(MAX_WATCHED).toBe(4);
    for (const s of ["alex", "sam", "kim", "jo"])
      await streamApi.watch("c1", s);
    expect(names(stream.watching)).toEqual(["alex", "sam", "kim", "jo"]);
    expect(fake.args.length).toBe(1);
    expect(room.watch).toHaveBeenCalledTimes(4);
    expect(room.unwatch).not.toHaveBeenCalled();
  });

  it("a_fifth_watch_drops_the_oldest_that_is_not_kept", async () => {
    const { streamApi, stream, room, setWatchKeep } = await room4();
    setWatchKeep((w) => w.streamer === "alex");
    for (const s of ["alex", "sam", "kim", "jo", "u5"])
      await streamApi.watch("c1", s);
    expect(names(stream.watching)).toEqual(["alex", "kim", "jo", "u5"]);
    expect(room.unwatch).toHaveBeenCalledWith("sam");
    expect(room.unwatch).toHaveBeenCalledTimes(1);
  });

  it("five_quick_watches_never_pass_four_and_keep_the_kept_one", async () => {
    const { streamApi, stream, setWatchKeep } = await room4();
    setWatchKeep((w) => w.streamer === "alex");
    await Promise.all(
      ["alex", "sam", "kim", "jo", "u5"].map((s) => streamApi.watch("c1", s)),
    );
    expect(stream.watching.length).toBe(4);
    expect(names(stream.watching)).toContain("alex");
  });

  it("a_watch_in_another_channel_ends_every_watch_here", async () => {
    const { streamApi, stream, room, app } = await room4();
    app.state = {
      ...app.state,
      streams: { c2: { u9: info("u9", "c2") } } as never,
    };
    for (const s of ["alex", "sam", "kim"]) await streamApi.watch("c1", s);
    const room2 = fakeRoom();
    fake.connect = async () => room2;
    core.calls = [];
    await streamApi.watch("c2", "u9");
    expect(names(stream.watching)).toEqual(["u9"]);
    for (const s of ["alex", "sam", "kim"]) {
      expect(room.unwatch).toHaveBeenCalledWith(s);
      expect(calls("stream_audio_watch")).toContainEqual({
        channelId: "c1",
        streamer: s,
        on: false,
      });
    }
  });

  it("with_two_watched_previews_ask_for_at_most_the_medium_layer", async () => {
    const resized: ((e: unknown[]) => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (e: unknown[]) => void) {
          resized.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const { streamApi, room } = await room4();
      await streamApi.watch("c1", "alex");
      const alexFit = resized.at(-1)!;
      await streamApi.watch("c1", "sam");
      room.setLayer.mockClear();
      alexFit([
        {
          contentRect: { width: 1920, height: 1080 },
          devicePixelContentBoxSize: [{ inlineSize: 1920, blockSize: 1080 }],
        },
      ]);
      expect(room.setLayer).toHaveBeenLastCalledWith("alex", "medium");
      await streamApi.unwatch("c1", "sam");
      expect(room.setLayer).toHaveBeenLastCalledWith("alex", "high");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("toggle_mute_mutes_and_restores_a_stream_volume", async () => {
    const { streamApi, stream } = await room4();
    streamApi.setStreamVolume("alex", 140);
    core.calls = [];
    streamApi.toggleMute("alex");
    expect(stream.volumes.alex).toBe(0);
    expect(calls("set_stream_volume").at(-1)).toEqual({
      userId: "alex",
      pct: 0,
    });
    streamApi.toggleMute("alex");
    expect(stream.volumes.alex).toBe(140);
  });

  it("leaving_the_call_ends_every_watch", async () => {
    const { streamApi, stream, voice } = await room4();
    for (const s of ["alex", "sam", "kim"]) await streamApi.watch("c1", s);
    voice.channelId = null;
    await streamApi.onVoiceChanged(null);
    expect(stream.watching).toEqual([]);
  });
});

describe("focus and the mini-preview with several streams (#62)", () => {
  async function viewing(...who: string[]) {
    const mod = await load();
    const view = await import("./viewer.svelte");
    const room = fakeRoom();
    fake.connect = async () => room;
    for (const s of who) await mod.streamApi.watch("c1", s);
    return { ...mod, ...view, room };
  }
  const k = (s: string) => ({ channelId: "c1", streamer: s });

  it("stopping_the_focused_stream_moves_focus_to_the_most_recently_watched_other", async () => {
    const { streamApi, openFull, callView, findWatch } = await viewing(
      "alex",
      "sam",
      "kim",
    );
    openFull(k("sam"));
    await streamApi.unwatch("c1", "sam");
    expect(callView.full).toEqual(k("kim"));
    expect(findWatch("c1", "kim")?.view).toBe("full");
  });

  it("the_focused_streamer_ending_their_stream_moves_focus_the_same_way", async () => {
    const { streamApi, openFull, callView } = await viewing(
      "alex",
      "sam",
      "kim",
    );
    openFull(k("sam"));
    await streamApi.onStreamEnded("c1", "sam", "stopped" as never);
    expect(callView.full).toEqual(k("kim"));
  });

  it("the_last_focused_stream_ending_goes_back_to_no_focus", async () => {
    const { streamApi, openFull, callView } = await viewing("alex");
    openFull(k("alex"));
    await streamApi.unwatch("c1", "alex");
    expect(callView.full).toBeNull();
  });

  it("the_mini_preview_sticks_to_its_pick_when_another_stream_starts", async () => {
    const { streamApi, miniWatch } = await viewing("alex", "sam");
    expect(miniWatch()).toEqual(k("sam"));
    await streamApi.watch("c1", "kim");
    expect(miniWatch()).toEqual(k("sam"));
  });

  it("the_bar_state_is_remembered", async () => {
    localStorage.removeItem("pulse.fullbar");
    const { toggleBar, callView } = await viewing();
    expect(callView.barHidden).toBe(false);
    toggleBar();
    expect(callView.barHidden).toBe(true);
    expect(localStorage.getItem("pulse.fullbar")).toBe("hidden");
    toggleBar();
    expect(localStorage.getItem("pulse.fullbar")).toBeNull();
  });

  it("the_bar_state_loads_at_start", async () => {
    localStorage.setItem("pulse.fullbar", "hidden");
    const { callView } = await viewing();
    expect(callView.barHidden).toBe(true);
    localStorage.removeItem("pulse.fullbar");
  });

  it("the_focused_stream_is_never_dropped_at_the_cap", async () => {
    const { streamApi, openFull, stream } = await viewing(
      "alex",
      "sam",
      "kim",
      "jo",
    );
    openFull(k("alex"));
    await streamApi.watch("c1", "u5");
    await streamApi.watch("c1", "u6");
    expect(stream.watching.map((w) => w.streamer)).toEqual([
      "alex",
      "jo",
      "u5",
      "u6",
    ]);
  });
});

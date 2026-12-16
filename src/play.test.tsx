// The public play page: the share stream's frame decoder, the channel list,
// the connection's state machine on each close code, the panels the page is
// assembled from, and what it says in each state.
// Wire format and close codes follow the share-link contract; tokens are made up.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { NO_CHANNELS, parseChannels, splitMessage } from "./play/channels";
import {
  CLOSE,
  closeOutcome,
  FramebufferOutput,
  INITIAL_STATE,
  PlayClient,
  retryDelay,
  streamUrl,
  type PlayDeps,
  type PlayState,
  type SocketLike,
} from "./play/client";
import { decodeFrame, Framebuffer, FrameError, keyCode, RGB332_TO_RGBA, toRgba } from "./play/frames";
import { planPanels } from "./play/panels";
import { phaseText, playHint, PlayView, unknownNote } from "./pages/Play";

const G = { width: 4, height: 3, page_bytes: 5 };

function full(seq: number, px: number[]): Uint8Array {
  const out = new Uint8Array(5 + px.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1);
  v.setUint32(1, seq, true);
  out.set(px, 5);
  return out;
}

function pages(seq: number, list: [number, number[]][], pageBytes = G.page_bytes): Uint8Array {
  const out = new Uint8Array(7 + list.length * (2 + pageBytes));
  const v = new DataView(out.buffer);
  v.setUint8(0, 2);
  v.setUint32(1, seq, true);
  v.setUint16(5, list.length, true);
  let at = 7;
  for (const [i, bytes] of list) {
    v.setUint16(at, i, true);
    out.set(bytes, at + 2);
    at += 2 + pageBytes;
  }
  return out;
}

const range = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i);

describe("frame decoder", () => {
  it("reads a full frame: kind, little-endian seq, pixels", () => {
    const msg = full(0x01020304, range(12));
    // seq is little-endian on the wire
    expect([...msg.subarray(1, 5)]).toEqual([0x04, 0x03, 0x02, 0x01]);
    const f = decodeFrame(msg.buffer as ArrayBuffer, G);
    expect(f.kind).toBe("full");
    expect(f.seq).toBe(0x01020304);
    if (f.kind === "full") expect([...f.pixels]).toEqual(range(12));
  });

  it("reads changed pages with little-endian count and page indexes", () => {
    const msg = pages(7, [
      [0, [1, 1, 1, 1, 1]],
      [0x0102, [2, 2, 2, 2, 2]],
    ]);
    expect([...msg.subarray(5, 7)]).toEqual([2, 0]);
    expect([...msg.subarray(14, 16)]).toEqual([0x02, 0x01]);
    const f = decodeFrame(msg, G);
    expect(f.kind).toBe("pages");
    expect(f.seq).toBe(7);
    if (f.kind === "pages") {
      expect(f.pages.map((p) => p.index)).toEqual([0, 0x0102]);
      expect([...f.pages[1].bytes]).toEqual([2, 2, 2, 2, 2]);
    }
  });

  it("reads seq values above 2^31 as unsigned", () => {
    expect(decodeFrame(full(0xfffffffe, range(12)), G).seq).toBe(0xfffffffe);
  });

  it("does not assume a size: the geometry comes from the server", () => {
    const g = { width: 2, height: 2, page_bytes: 3 };
    expect(decodeFrame(full(1, [9, 9, 9, 9]), g).kind).toBe("full");
    expect(() => decodeFrame(full(1, range(12)), g)).toThrow(FrameError);
  });

  it("rejects malformed messages", () => {
    expect(() => decodeFrame(new Uint8Array([1, 0, 0]), G)).toThrow(FrameError);
    expect(() => decodeFrame(full(1, range(11)), G)).toThrow(FrameError);
    expect(() => decodeFrame(pages(1, [[0, [1, 1, 1, 1, 1]]]).subarray(0, 10), G)).toThrow(FrameError);
    const bad = full(1, range(12));
    bad[0] = 3;
    expect(() => decodeFrame(bad, G)).toThrow(/unknown frame kind 3/);
  });

  it("builds the picture from a full frame then pages, clipping the last page", () => {
    const fb = new Framebuffer(G);
    // pages before the first full frame are ignored
    expect(fb.apply(decodeFrame(pages(1, [[0, [5, 5, 5, 5, 5]]]), G))).toBe(false);
    fb.apply(decodeFrame(full(2, range(12)), G));
    expect(fb.seq).toBe(2);
    // page 2 starts at byte 10: only 2 of its 5 bytes are in the 12-pixel picture
    fb.apply(decodeFrame(pages(3, [[1, [7, 7, 7, 7, 7]], [2, [8, 8, 8, 8, 8]]]), G));
    expect([...fb.pixels]).toEqual([0, 1, 2, 3, 4, 7, 7, 7, 7, 7, 8, 8]);
    // an older update is not applied over a newer picture
    expect(fb.apply(decodeFrame(pages(3, [[0, [1, 1, 1, 1, 1]]]), G))).toBe(false);
    // a page index past the picture is skipped
    expect(fb.apply(decodeFrame(pages(4, [[9, [1, 1, 1, 1, 1]]]), G))).toBe(true);
    expect(fb.pixels[0]).toBe(0);
  });

  it("maps RGB332 to RGBA like the SDK viewer", () => {
    const out = new Uint32Array(3);
    toRgba(new Uint8Array([0x00, 0xff, 0xe0]), out);
    expect(out[0]).toBe(0xff000000);
    expect(out[1]).toBe(0xffffffff);
    expect(out[2]).toBe(0xff0000ff); // pure red: R in the low byte
    expect(RGB332_TO_RGBA[0x03]).toBe(0xffff0000); // pure blue
  });

  it("uses the SDK's key codes", () => {
    expect(keyCode("ArrowUp")).toBe(0x11);
    expect(keyCode("ArrowDown")).toBe(0x12);
    expect(keyCode("ArrowLeft")).toBe(0x13);
    expect(keyCode("ArrowRight")).toBe(0x14);
    expect(keyCode("Enter")).toBe(0x0d);
    expect(keyCode("Escape")).toBe(0x1b);
    expect(keyCode(" ")).toBe(0x20);
    expect(keyCode("A")).toBe(0x61);
    expect(keyCode("f")).toBe(0x66);
    expect(keyCode("Control")).toBeNull();
    expect(keyCode("Shift")).toBeNull();
    expect(keyCode("é")).toBeNull();
  });
});

// ── the channel list ────────────────────────────────────────────────────────

const FB_CH = { id: 0, type: "framebuffer", sharing: "broadcast", width: 4, height: 3, format: "rgb332", page_bytes: 5, pages: 3 };
const KEYS_CH = { id: 1, type: "keys", sharing: "broadcast" };
const TEXT_CH = { id: 2, type: "text", sharing: "turns" };

describe("channel list", () => {
  it("keeps the framebuffer and keys channels, in order", () => {
    const list = parseChannels([FB_CH, KEYS_CH]);
    expect(list.known.map((c) => c.type)).toEqual(["framebuffer", "keys"]);
    expect(list.known[0]).toMatchObject({ id: 0, width: 4, height: 3, page_bytes: 5, pages: 3 });
    expect(list.unknown).toEqual([]);
  });

  it("sets aside types it doesn't know, and pictures it can't paint", () => {
    const list = parseChannels([FB_CH, TEXT_CH, { ...FB_CH, id: 3, format: "rgb565" }, { id: 4, type: "registers", names: ["x"] }]);
    expect(list.known.map((c) => c.id)).toEqual([0]);
    expect(list.unknown).toEqual([
      { id: 2, type: "text" },
      { id: 3, type: "framebuffer" },
      { id: 4, type: "registers" },
    ]);
  });

  it("drops entries without a usable id, and repeated ids", () => {
    const list = parseChannels([{ type: "keys" }, { id: 255, type: "keys" }, { id: 1.5, type: "keys" }, null, KEYS_CH, { ...KEYS_CH }]);
    expect(list.known).toEqual([{ id: 1, type: "keys", sharing: "broadcast" }]);
    expect(parseChannels(undefined)).toEqual(NO_CHANNELS);
  });

  it("splits a binary message into channel id and payload", () => {
    expect(splitMessage(new Uint8Array([7, 1, 2]))).toEqual({ channel: 7, payload: new Uint8Array([1, 2]) });
    expect(splitMessage(new Uint8Array([]))).toBeNull();
  });
});

// ── the connection ──────────────────────────────────────────────────────────

/** A binary message: channel id, then the payload. */
const on = (channel: number, payload: Uint8Array) => {
  const out = new Uint8Array(1 + payload.length);
  out[0] = channel;
  out.set(payload, 1);
  return out;
};

class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 0;
  sent: unknown[] = [];
  closedWith: number | null = null;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  constructor(readonly url: string) {}
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  text(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  binary(b: Uint8Array) {
    this.onmessage?.({ data: b.slice().buffer });
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }
}

const INFO = {
  status: "live",
  mode: "watch",
  channels: [FB_CH, KEYS_CH],
  ends_at: "2026-12-16T20:00:00Z",
  viewers: 3,
  max_viewers: 50,
};

const HELLO = { type: "hello", mode: "watch", channels: [FB_CH, KEYS_CH], ends_at: INFO.ends_at, viewers: 4 };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function harness(answers: (Response | Error)[] = [json(200, INFO)]) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const fetched: { url: string; init?: RequestInit }[] = [];
  let clock = 1_000_000;
  const queue = [...answers];
  const deps: PlayDeps = {
    apiUrl: "https://api.example.test",
    fetch: async (url, init) => {
      fetched.push({ url, init });
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      if (next instanceof Error) throw next;
      return next.clone();
    },
    openSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cancelled: boolean }).cancelled = true;
    },
    now: () => clock,
  };
  const client = new PlayClient("tok_abc-123", deps, () => {});
  return {
    client,
    sockets,
    fetched,
    timers,
    get socket() {
      return sockets[sockets.length - 1];
    },
    pending: () => timers.filter((t) => !t.cancelled),
    advance(ms: number) {
      clock += ms;
    },
    /** Run the newest pending timer, as if its time had come. */
    async fire() {
      const t = timers.filter((x) => !x.cancelled).pop()!;
      t.cancelled = true;
      t.fn();
      await settle();
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function connected(answers?: (Response | Error)[], hello: object = HELLO) {
  const h = harness(answers);
  h.client.start();
  await settle();
  h.socket.open();
  h.socket.text(hello);
  return h;
}

const picture = (c: PlayClient, id = 0) => (c.output(id) as FramebufferOutput).framebuffer;

describe("play connection", () => {
  it("asks about the link without credentials, then opens the stream", async () => {
    const h = harness();
    h.client.start();
    expect(h.client.state.phase).toBe("connecting");
    await settle();
    expect(h.fetched[0].url).toBe("https://api.example.test/play/tok_abc-123");
    expect(h.fetched[0].init?.credentials).toBe("omit");
    expect(h.socket.url).toBe("wss://api.example.test/play/tok_abc-123/stream");
    expect(h.socket.binaryType).toBe("arraybuffer");
    expect(h.client.state).toMatchObject({ phase: "connecting", viewers: 3, maxViewers: 50, mode: "watch" });
    expect(h.client.state.channels.known.map((c) => c.type)).toEqual(["framebuffer", "keys"]);
  });

  it("goes live on hello and builds the picture from its channel's messages", async () => {
    const h = await connected();
    expect(h.client.state).toMatchObject({ phase: "live", viewers: 4, endsAt: INFO.ends_at });
    let changes = 0;
    h.client.subscribe(0, () => changes++);
    h.socket.binary(on(0, full(1, range(12))));
    h.socket.binary(on(0, pages(2, [[0, [9, 9, 9, 9, 9]]])));
    expect(changes).toBe(2);
    expect([...picture(h.client).pixels.subarray(0, 6)]).toEqual([9, 9, 9, 9, 9, 5]);
  });

  it("ignores messages for unknown and input-only channels", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [FB_CH, KEYS_CH, TEXT_CH] });
    expect(h.client.state.channels.unknown).toEqual([{ id: 2, type: "text" }]);
    const seen: number[] = [];
    for (const id of [0, 1, 2, 9]) h.client.subscribe(id, () => seen.push(id));
    h.socket.binary(on(2, new Uint8Array([104, 105])));
    h.socket.binary(on(1, full(1, range(12))));
    h.socket.binary(on(9, full(1, range(12))));
    h.socket.text({ type: "text", channel: 2, data: "hi" }); // a newer message type
    expect(seen).toEqual([]);
    expect(h.client.output(1)).toBeUndefined();
    expect(h.client.state.phase).toBe("live");
  });

  it("drops a malformed frame and carries on", async () => {
    const h = await connected();
    let changes = 0;
    h.client.subscribe(0, () => changes++);
    h.socket.binary(on(0, new Uint8Array([1, 2])));
    h.socket.binary(new Uint8Array([]));
    expect(changes).toBe(0);
    expect(h.client.state.phase).toBe("live");
  });

  it("keeps the picture across a reconnect when the channel is unchanged", async () => {
    const h = await connected();
    h.socket.binary(on(0, full(1, range(12))));
    const before = picture(h.client);
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    await h.fire();
    h.socket.open();
    h.socket.text(HELLO);
    expect(picture(h.client)).toBe(before);
    h.socket.text({ ...HELLO, channels: [{ ...FB_CH, width: 8, height: 6 }] });
    expect(picture(h.client)).not.toBe(before);
    expect(picture(h.client).pixels.length).toBe(48);
  });

  it("follows viewer counts and mode changes", async () => {
    const h = await connected();
    h.socket.text({ type: "viewers", n: 9 });
    expect(h.client.state.viewers).toBe(9);
    h.socket.text({ type: "mode", mode: "play" });
    expect(h.client.state.mode).toBe("play");
  });

  it.each([
    [CLOSE.NOT_FOUND, "not_found"],
    [CLOSE.ENDED, "ended"],
    [CLOSE.REVOKED, "revoked"],
    [CLOSE.FULL, "full"],
    [CLOSE.FORBIDDEN, "forbidden"],
  ] as const)("close %i is final: %s, with no retry", async (code, phase) => {
    const h = await connected();
    h.socket.serverClose(code);
    expect(h.client.state.phase).toBe(phase);
    expect(h.pending()).toHaveLength(0);
    expect(h.sockets).toHaveLength(1);
  });

  it("close 4503 retries after 5 s, then goes live again", async () => {
    const h = await connected();
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    expect(h.client.state.phase).toBe("retrying");
    expect(h.client.state.retry).toEqual({ reason: "unavailable", at: 1_000_000 + 5000 });
    expect(h.pending().map((t) => t.ms)).toEqual([5000]);
    await h.fire();
    expect(h.fetched).toHaveLength(2);
    expect(h.sockets).toHaveLength(2);
    h.socket.open();
    h.socket.text(HELLO);
    expect(h.client.state).toMatchObject({ phase: "live", retry: null });
  });

  it("close 4430 (too many joins from this network) waits a minute", async () => {
    const h = await connected();
    h.socket.serverClose(CLOSE.RATE_LIMITED);
    expect(h.client.state.retry).toEqual({ reason: "rate_limited", at: 1_000_000 + 60_000 });
    expect(h.pending().map((t) => t.ms)).toEqual([60_000]);
  });

  it("backs off when the board stays unavailable, and resets once live", async () => {
    const h = await connected();
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    await h.fire();
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    await h.fire();
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    expect(h.timers.map((t) => t.ms)).toEqual([5000, 10000, 20000]);
    await h.fire();
    h.socket.open();
    h.socket.text(HELLO);
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    expect(h.pending().map((t) => t.ms)).toEqual([5000]);
  });

  it("a dropped connection (no close code from the server) reconnects", async () => {
    const h = await connected();
    h.socket.serverClose(1006);
    expect(h.client.state.retry?.reason).toBe("lost");
    expect(closeOutcome(1001)).toEqual({ phase: "retrying", retry: "lost" });
    expect(retryDelay(10)).toBe(30_000);
  });

  it("a revoke while retrying is noticed on the next attempt", async () => {
    const h = await connected([json(200, INFO), json(410, { detail: { error: "share_ended", reason: "revoked", message: "x" } })]);
    h.socket.serverClose(CLOSE.UNAVAILABLE);
    await h.fire();
    expect(h.client.state.phase).toBe("revoked");
    expect(h.sockets).toHaveLength(1);
  });

  it.each([
    [json(404, { detail: { error: "share_not_found" } }), "not_found"],
    [json(410, { detail: { error: "share_ended", reason: "ended" } }), "ended"],
    [json(410, { detail: { error: "share_ended", reason: "revoked" } }), "revoked"],
    [json(410, {}), "ended"],
  ])("GET /play answer %#: %s, and no stream is opened", async (resp, phase) => {
    const h = harness([resp]);
    h.client.start();
    await settle();
    expect(h.client.state.phase).toBe(phase);
    expect(h.sockets).toHaveLength(0);
    expect(h.pending()).toHaveLength(0);
  });

  it("retries when the API is down, unreachable or rate-limiting", async () => {
    const h = harness([json(503, { detail: { error: "board_unavailable" } }), new TypeError("offline"), json(429, { detail: { error: "rate_limited" } })]);
    h.client.start();
    await settle();
    expect(h.client.state.retry?.reason).toBe("unavailable");
    await h.fire();
    expect(h.client.state.retry?.reason).toBe("lost");
    await h.fire();
    expect(h.client.state.retry?.reason).toBe("rate_limited");
  });

  it("try again now restarts from a full link", async () => {
    const h = await connected();
    h.socket.serverClose(CLOSE.FULL);
    h.client.retryNow();
    await settle();
    expect(h.sockets).toHaveLength(2);
  });

  it("sends keys as input on the keys channel, only in play mode, without auto-repeat", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [FB_CH, { id: 7, type: "keys" }] });
    expect(h.client.key(0x11, true)).toBe(false);
    h.client.key(0x11, false);
    expect(h.socket.sent).toEqual([]);
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(0x11, true);
    h.client.key(0x11, true); // auto-repeat
    h.client.key(0x11, false);
    h.client.key(0x11, false);
    expect(h.socket.sent).toEqual([
      { type: "input", channel: 7, key: 0x11, down: true },
      { type: "input", channel: 7, key: 0x11, down: false },
    ]);
  });

  it("sends no keys on a link without a keys channel", async () => {
    const h = await connected(undefined, { ...HELLO, mode: "play", channels: [FB_CH] });
    expect(h.client.key(0x11, true)).toBe(false);
    h.client.releaseAll();
    expect(h.socket.sent).toEqual([]);
  });

  it("releases every held key in one release_all when focus is lost", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(0x13, true);
    h.client.key(0x66, true);
    h.client.releaseAll();
    expect(h.socket.sent.slice(2)).toEqual([{ type: "release_all", channel: 1 }]);
    expect(h.client.heldKeys.size).toBe(0);
    h.client.releaseAll(); // nothing held: nothing sent
    expect(h.socket.sent).toHaveLength(3);
  });

  it("forgets held keys when play is switched off (the server releases them)", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(0x20, true);
    h.socket.text({ type: "mode", mode: "watch" });
    expect(h.client.heldKeys.size).toBe(0);
    h.client.releaseAll();
    expect(h.socket.sent).toHaveLength(1);
  });

  it("a watch_only error switches the page to watch and says why", async () => {
    const h = await connected();
    h.socket.text({ type: "error", error: "watch_only" });
    expect(h.client.state).toMatchObject({ mode: "watch", watchOnlyNotice: true });
  });

  it("leaving the page releases keys and closes the stream without retrying", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(0x61, true);
    const s = h.socket;
    h.client.stop();
    expect(s.sent[s.sent.length - 1]).toEqual({ type: "release_all", channel: 1 });
    expect(s.closedWith).toBe(1000);
    expect(h.pending()).toHaveLength(0);
  });

  it("builds the stream URL from an http API too", () => {
    expect(streamUrl("http://localhost:8010", "a/b")).toBe("ws://localhost:8010/play/a%2Fb/stream");
  });
});

// ── the panels and the page ─────────────────────────────────────────────────

const st = (over: Partial<PlayState>): PlayState => ({ ...INITIAL_STATE, ...over });
const kinds = (plan: ReturnType<typeof planPanels>) => plan.panels.map((p) => `${p.channel.type}:${p.keys ? "keys" : "-"}`);

describe("panels from the channel list", () => {
  it("a picture with keys: one canvas, which takes the keyboard in play mode", () => {
    const list = parseChannels([FB_CH, KEYS_CH]);
    expect(kinds(planPanels(list, "play"))).toEqual(["framebuffer:keys"]);
    expect(planPanels(list, "play").playable).toBe(true);
    expect(kinds(planPanels(list, "watch"))).toEqual(["framebuffer:-"]);
    expect(planPanels(list, "watch").playable).toBe(false);
  });

  it("a picture without keys can't be played", () => {
    const plan = planPanels(parseChannels([FB_CH]), "play");
    expect(kinds(plan)).toEqual(["framebuffer:-"]);
    expect(plan.playable).toBe(false);
  });

  it("keys without a picture get their own pad", () => {
    expect(kinds(planPanels(parseChannels([KEYS_CH]), "play"))).toEqual(["keys:keys"]);
  });

  it("only the first picture takes the keyboard", () => {
    const plan = planPanels(parseChannels([FB_CH, { ...FB_CH, id: 5 }, KEYS_CH]), "play");
    expect(kinds(plan)).toEqual(["framebuffer:keys", "framebuffer:-"]);
  });

  it("lists channels it can't show, and says so", () => {
    const plan = planPanels(parseChannels([FB_CH, TEXT_CH]), "watch");
    expect(plan.unknown).toEqual([{ id: 2, type: "text" }]);
    expect(unknownNote(plan)).toBe("This link has a channel this page can't show yet.");
    expect(unknownNote(planPanels(parseChannels([TEXT_CH, { id: 3, type: "registers" }]), "watch"))).toMatch(/2 channels/);
    expect(unknownNote(planPanels(parseChannels([FB_CH]), "watch"))).toBeNull();
  });
});

describe("play page", () => {
  const playable = planPanels(parseChannels([FB_CH, KEYS_CH]), "play");
  const watching = planPanels(parseChannels([FB_CH, KEYS_CH]), "watch");

  it("says something for every state but live", () => {
    for (const phase of ["connecting", "ended", "revoked", "full", "not_found", "forbidden", "error", "retrying"] as const) {
      expect(phaseText(st({ phase }), 0)?.title).toBeTruthy();
    }
    expect(phaseText(st({ phase: "live" }), 0)).toBeNull();
  });

  it("counts down to the next attempt", () => {
    const s = st({ phase: "retrying", retry: { reason: "unavailable", at: 5000 } });
    expect(phaseText(s, 1000)).toEqual({ title: "The board is not answering right now.", detail: "Trying again in 4s." });
    expect(phaseText(st({ phase: "retrying", retry: { reason: "rate_limited", at: 60_000 } }), 0)?.title).toMatch(/your network/);
  });

  it("tells players to click the picture", () => {
    const live = st({ phase: "live", mode: "play", channels: parseChannels([FB_CH, KEYS_CH]) });
    expect(playHint(live, playable, false)).toBe("Click the picture to play.");
    expect(playHint(live, playable, true)).toMatch(/your keys go to the game/);
    expect(playHint({ ...live, mode: "watch" }, watching, false)).toBe("Watch only.");
    // nothing to say about playing on a link with no keyboard
    expect(playHint(st({ phase: "live", channels: parseChannels([FB_CH]) }), planPanels(parseChannels([FB_CH]), "watch"), false)).toBeNull();
  });

  const render = (s: PlayState, plan = planPanels(s.channels, s.mode)) =>
    renderToString(
      <MemoryRouter>
        <PlayView
          state={s}
          plan={plan}
          now={0}
          focused={false}
          panels={plan.panels.map(({ channel, Component, keys }) => (
            <Component key={channel.id} channel={channel} client={null} state={s} keys={keys} onFocusChange={() => {}} />
          ))}
          onRetry={() => {}}
        />
      </MemoryRouter>,
    );

  it("renders a canvas per picture, the viewer count and the mode", () => {
    const html = render(st({ phase: "live", mode: "play", viewers: 3, channels: parseChannels([{ ...FB_CH, width: 160, height: 120 }, KEYS_CH]) }));
    expect(html.match(/<canvas/g)).toHaveLength(1);
    expect(html).toContain('width="160"');
    expect(html).toContain("aspect-ratio:160 / 120");
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("3 viewers");
    expect(html).toContain("Anyone can play");
    expect(html).not.toContain("Try again now");
  });

  it("does not capture keys while watching", () => {
    const html = render(st({ phase: "live", mode: "watch", channels: parseChannels([FB_CH, KEYS_CH]) }));
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("Watching");
  });

  it("shows the note for a channel it can't show, next to what it can", () => {
    const html = render(st({ phase: "live", channels: parseChannels([FB_CH, TEXT_CH]) }));
    expect(html).toContain("<canvas");
    expect(html).toContain("can&#x27;t show yet");
  });

  it("offers a retry button only where it helps", () => {
    expect(render(st({ phase: "full" }))).toContain("Try again now");
    expect(render(st({ phase: "ended" }))).not.toContain("Try again now");
  });
});

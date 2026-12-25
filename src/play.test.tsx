// The public play page against share-link contract v3: the binary decoder
// (region full and pages, fifo chunks), descriptors, the connection's state
// machine on each close code, input messages, the panels chosen by kind and
// view (with each kind's generic fallback), and what the page says.
// The descriptors and the input and release_all messages are the contract's
// own examples (src/play/fixtures/share_v3, copied from the server's tests);
// everything else is made up.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
  inputExample as inputMessage,
  keysExample as keysFixture,
  releaseAllExample,
  screenExample as screenFixture,
} from "./play/fixtures/share_v3";
import { channelKey, isKeysInput, isPaintableImage, NO_CHANNELS, parseChannels, type InputChannel, type RegionChannel } from "./play/channels";
import {
  CHANGED_AT_ONCE,
  clampValues,
  CLOSE,
  closeOutcome,
  FifoOutput,
  INITIAL_STATE,
  PlayClient,
  RegionOutput,
  retryDelay,
  streamUrl,
  type PlayDeps,
  type PlayState,
  type SocketLike,
} from "./play/client";
import {
  decodeFifo,
  decodeRegion,
  FifoTally,
  FrameError,
  keyCode,
  PAYLOAD,
  RegionBuffer,
  RGB332_TO_RGBA,
  splitMessage,
  toRgba,
} from "./play/frames";
import { planPanels } from "./play/panels";
import { defaultValues, FifoView, hexDump, HexDumpView, InputFormView } from "./play/panels/generic";
import { phaseText, playHint, PlayView, unknownNote } from "./pages/Play";

// ── helpers: build v3 binary messages ───────────────────────────────────────

const range = (n: number, from = 0) => Array.from({ length: n }, (_, i) => (from + i) & 0xff);

/** A small region: 12 bytes in pages of 5 (so the last page has 3 bytes of padding). */
const R = { bytes: 12, page_bytes: 5 };

function regionFull(channel: number, seq: number, data: number[]): Uint8Array {
  const out = new Uint8Array(6 + data.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, PAYLOAD.REGION_FULL);
  v.setUint32(2, seq, true);
  out.set(data, 6);
  return out;
}

function regionPages(channel: number, seq: number, list: [number, number[]][], pageBytes = R.page_bytes): Uint8Array {
  const out = new Uint8Array(8 + list.length * (2 + pageBytes));
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, PAYLOAD.REGION_PAGES);
  v.setUint32(2, seq, true);
  v.setUint16(6, list.length, true);
  let at = 8;
  for (const [i, bytes] of list) {
    v.setUint16(at, i, true);
    out.set(bytes, at + 2);
    at += 2 + pageBytes;
  }
  return out;
}

function fifoChunk(channel: number, offset: number, flags: number, data: number[]): Uint8Array {
  const out = new Uint8Array(7 + data.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, PAYLOAD.FIFO_CHUNK);
  v.setUint32(2, offset >>> 0, true);
  v.setUint8(6, flags);
  out.set(data, 7);
  return out;
}

/** Decode a whole region message the way the client does: header, then body. */
function decodeRegionMessage(msg: Uint8Array, g = R) {
  const m = splitMessage(msg)!;
  return { channel: m.channel, ...decodeRegion(m.kind, m.body, g) };
}

// ── the contract's fixtures ─────────────────────────────────────────────────

describe("contract fixtures", () => {
  it("phase 1's screen is a paintable region/image, sized by the descriptor", () => {
    const [screen] = parseChannels([screenFixture]).known as RegionChannel[];
    expect(screen).toMatchObject({ id: 0, name: "screen", kind: "region", view: "image", bytes: 19200, page_bytes: 1024, pages: 19, width: 160, height: 120, format: "rgb332" });
    expect(isPaintableImage(screen)).toBe(true);
  });

  it("phase 1's keys is an input/keys with key and down fields", () => {
    const [keys] = parseChannels([keysFixture]).known as InputChannel[];
    expect(keys).toMatchObject({ id: 1, name: "keys", kind: "input", view: "keys", sharing: "broadcast" });
    expect(keys.fields).toEqual([
      { name: "key", min: 0, max: 127, default: 0, control: "key" },
      { name: "down", min: 0, max: 1, default: 0, control: "down" },
    ]);
    expect(isKeysInput(keys)).toBe(true);
  });

  it("a key press sends exactly the contract's input message", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(inputMessage.channel, inputMessage.values.key, true);
    expect(h.socket.sent).toEqual([inputMessage]);
  });

  it("leaving with a key held sends exactly the contract's release_all", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(1, 65, true);
    const s = h.socket;
    h.client.stop();
    expect(s.sent).toEqual([inputMessage, releaseAllExample]);
  });

  it("losing focus sends exactly the contract's release_all too", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(1, 65, true);
    h.client.releaseAll();
    expect(h.socket.sent[1]).toEqual(releaseAllExample);
  });
});

// ── the decoder ─────────────────────────────────────────────────────────────

describe("binary decoder", () => {
  it("splits off the channel id and payload kind", () => {
    expect(splitMessage(new Uint8Array([7, 3, 1, 2]))).toEqual({ channel: 7, kind: 3, body: new Uint8Array([1, 2]) });
    expect(splitMessage(new Uint8Array([7]))).toBeNull();
  });

  it("reads a full region: little-endian seq, then exactly `bytes` bytes", () => {
    const msg = regionFull(4, 0x01020304, range(12));
    expect([...msg.subarray(2, 6)]).toEqual([0x04, 0x03, 0x02, 0x01]);
    const f = decodeRegionMessage(msg);
    expect(f).toMatchObject({ channel: 4, kind: "full", seq: 0x01020304 });
    if (f.kind === "full") expect([...f.data]).toEqual(range(12));
  });

  it("reads changed pages with little-endian count and page indexes", () => {
    const msg = regionPages(0, 7, [
      [0, [1, 1, 1, 1, 1]],
      [0x0102, [2, 2, 2, 2, 2]],
    ]);
    expect([...msg.subarray(6, 8)]).toEqual([2, 0]);
    expect([...msg.subarray(15, 17)]).toEqual([0x02, 0x01]);
    const f = decodeRegionMessage(msg);
    expect(f).toMatchObject({ kind: "pages", seq: 7 });
    if (f.kind === "pages") {
      expect(f.pages.map((p) => p.index)).toEqual([0, 0x0102]);
      expect([...f.pages[1].bytes]).toEqual([2, 2, 2, 2, 2]);
    }
  });

  it("reads seq values above 2^31 as unsigned", () => {
    expect(decodeRegionMessage(regionFull(0, 0xfffffffe, range(12))).seq).toBe(0xfffffffe);
  });

  it("takes sizes from the descriptor, never a fixed size", () => {
    const g = { bytes: 4, page_bytes: 3 };
    expect(decodeRegionMessage(regionFull(0, 1, [9, 9, 9, 9]), g).kind).toBe("full");
    expect(() => decodeRegionMessage(regionFull(0, 1, range(12)), g)).toThrow(FrameError);
    expect(() => decodeRegionMessage(regionPages(0, 1, [[0, [1, 2, 3, 4, 5]]]), g)).toThrow(FrameError);
  });

  it("rejects malformed and mismatched region messages", () => {
    expect(() => decodeRegion(1, new Uint8Array([0, 0]), R)).toThrow(FrameError);
    expect(() => decodeRegionMessage(regionFull(0, 1, range(11)))).toThrow(FrameError);
    const m = splitMessage(regionPages(0, 1, [[0, [1, 1, 1, 1, 1]]]))!;
    expect(() => decodeRegion(m.kind, m.body.subarray(0, 8), R)).toThrow(FrameError);
    expect(() => decodeRegion(PAYLOAD.FIFO_CHUNK, new Uint8Array(20), R)).toThrow(/not a region update/);
  });

  it("reads a fifo chunk: little-endian offset, flags, then the words' bytes", () => {
    const msg = fifoChunk(2, 0x01020304, 1, range(8));
    expect([...msg.subarray(2, 6)]).toEqual([0x04, 0x03, 0x02, 0x01]);
    const m = splitMessage(msg)!;
    expect(m).toMatchObject({ channel: 2, kind: PAYLOAD.FIFO_CHUNK });
    const c = decodeFifo(m.kind, m.body);
    expect(c.offset).toBe(0x01020304);
    expect(c.flags).toBe(1);
    expect([...c.data]).toEqual(range(8));
    expect(() => decodeFifo(PAYLOAD.FIFO_CHUNK, new Uint8Array(3))).toThrow(FrameError);
    expect(() => decodeFifo(PAYLOAD.REGION_FULL, new Uint8Array(9))).toThrow(/not a fifo chunk/);
  });

  it("builds a region from a full message then pages, ignoring padding on the last page", () => {
    const buf = new RegionBuffer(R);
    const apply = (msg: Uint8Array) => {
      const m = splitMessage(msg)!;
      return buf.apply(decodeRegion(m.kind, m.body, R));
    };
    expect(apply(regionPages(0, 1, [[0, [5, 5, 5, 5, 5]]]))).toBe(false); // before any full one
    apply(regionFull(0, 2, range(12)));
    expect(buf.seq).toBe(2);
    // page 2 starts at byte 10: only 2 of its 5 bytes are inside the 12-byte region
    apply(regionPages(0, 3, [[1, [7, 7, 7, 7, 7]], [2, [8, 8, 9, 9, 9]]]));
    expect([...buf.data]).toEqual([0, 1, 2, 3, 4, 7, 7, 7, 7, 7, 8, 8]);
    expect(apply(regionPages(0, 3, [[0, [1, 1, 1, 1, 1]]]))).toBe(false); // not newer
    expect(apply(regionPages(0, 4, [[9, [1, 1, 1, 1, 1]]]))).toBe(true); // past the end: skipped
    expect(buf.data[0]).toBe(0);
  });

  it("counts fifo chunks, gaps, overflows and an offset that wraps", () => {
    const t = new FifoTally(4);
    t.apply({ offset: 0xfffffffe, flags: 0, data: new Uint8Array(8) }); // 2 words
    t.apply({ offset: 0, flags: 0, data: new Uint8Array(4) }); // follows on, across the wrap
    expect(t.gaps).toBe(0);
    t.apply({ offset: 10, flags: 1, data: new Uint8Array([1, 2, 3, 4]) }); // a gap, and the design's queue was full
    expect({ chunks: t.chunks, bytes: t.bytes, gaps: t.gaps, overflows: t.overflows }).toEqual({ chunks: 3, bytes: 16, gaps: 1, overflows: 1 });
    expect([...t.latest]).toEqual([1, 2, 3, 4]);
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
    expect([keyCode("ArrowUp"), keyCode("ArrowDown"), keyCode("ArrowLeft"), keyCode("ArrowRight")]).toEqual([0x11, 0x12, 0x13, 0x14]);
    expect([keyCode("Enter"), keyCode("Escape"), keyCode(" "), keyCode("A"), keyCode("f")]).toEqual([0x0d, 0x1b, 0x20, 0x61, 0x66]);
    expect([keyCode("Control"), keyCode("Shift"), keyCode("é")]).toEqual([null, null, null]);
  });
});

// ── descriptors ─────────────────────────────────────────────────────────────

const HEAT = { id: 2, name: "heat", kind: "region", view: "heatmap", bytes: 12, page_bytes: 5, pages: 3 };
const GRAY = { id: 3, name: "surface", kind: "region", view: "image", width: 4, height: 3, format: "i16le", bytes: 24, page_bytes: 8, pages: 3 };
const SOUND = { id: 4, name: "sound", kind: "fifo", view: "audio", direction: "out", word_bytes: 4, rate: 48000, channels: 1, sample: "s16le" };
const PROMPT = { id: 5, name: "prompt", kind: "fifo", view: "text", direction: "in", word_bytes: 4, sharing: "turns" };
const DIAL = {
  id: 6,
  name: "knobs",
  kind: "input",
  view: "controls",
  fields: [
    { name: "volume", min: 0, max: 100, default: 50, control: "slider" },
    { name: "mallet", min: 0, max: 2, default: 0, control: "select", options: [{ value: 0, label: "soft" }, 1, { value: 2, label: "hard" }] },
    { name: "mute", min: 0, max: 1, default: 0, control: "toggle" },
    { name: "x", min: 0, max: 159, default: 0, control: "x" },
    { name: "strike", min: 0, max: 1, default: 0, control: "button" },
  ],
};
const BLOB = { id: 7, name: "blob", kind: "hologram", view: null };

describe("descriptors", () => {
  it("keeps every known kind, whatever its view", () => {
    const list = parseChannels([screenFixture, keysFixture, HEAT, GRAY, SOUND, PROMPT, DIAL]);
    expect(list.known.map((c) => `${c.kind}/${c.view}`)).toEqual([
      "region/image",
      "input/keys",
      "region/heatmap",
      "region/image",
      "fifo/audio",
      "fifo/text",
      "input/controls",
    ]);
    expect(list.unknown).toEqual([]);
  });

  it("sets aside a kind it doesn't know, and a descriptor it can't read", () => {
    const list = parseChannels([BLOB, { id: 8, name: "bad", kind: "region", view: "image", bytes: 0, page_bytes: 4 }, { id: 9, kind: "input", fields: [{ name: "a", min: 3, max: 1 }] }]);
    expect(list.known).toEqual([]);
    expect(list.unknown).toEqual([
      { id: 7, name: "blob", kind: "hologram" },
      { id: 8, name: "bad", kind: "region" },
      { id: 9, name: "channel-9", kind: "input" },
    ]);
  });

  it("drops entries without a usable id, and repeated ids", () => {
    const list = parseChannels([{ kind: "region" }, { ...HEAT, id: 255 }, { ...HEAT, id: 1.5 }, null, HEAT, { ...HEAT, name: "again" }]);
    expect(list.known.map((c) => c.name)).toEqual(["heat"]);
    expect(parseChannels(undefined)).toEqual(NO_CHANNELS);
  });

  it("works out pages, a default word size and sane field defaults", () => {
    const [r, f, i] = parseChannels([
      { id: 0, name: "r", kind: "region", view: null, bytes: 10, page_bytes: 4 },
      { id: 1, name: "f", kind: "fifo", view: null, direction: "out" },
      { id: 2, name: "i", kind: "input", view: null, fields: [{ name: "a", min: 0, max: 9, default: 99 }] },
    ]).known;
    expect((r as RegionChannel).pages).toBe(3);
    expect(f).toMatchObject({ direction: "out", word_bytes: 4, sharing: "broadcast" });
    expect((i as InputChannel).fields[0]).toEqual({ name: "a", min: 0, max: 9, default: 9, control: null });
  });

  it("only paints an image it can: rgb332 that fits the region", () => {
    const [gray] = parseChannels([GRAY]).known;
    expect(isPaintableImage(gray)).toBe(false);
    const [tooBig] = parseChannels([{ ...screenFixture, bytes: 100 }]).known;
    expect(isPaintableImage(tooBig)).toBe(false);
  });

  it("a channel's key changes with any of its parameters", () => {
    const [a] = parseChannels([screenFixture]).known;
    const [b] = parseChannels([{ ...screenFixture }]).known;
    const [c] = parseChannels([{ ...screenFixture, view: "readout" }]).known;
    expect(channelKey(a)).toBe(channelKey(b));
    expect(channelKey(a)).not.toBe(channelKey(c));
  });
});

// ── the connection ──────────────────────────────────────────────────────────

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

/** A small screen so tests can write whole frames: 4x3 rgb332 in pages of 5. */
const SCREEN = { ...screenFixture, width: 4, height: 3, bytes: 12, page_bytes: 5, pages: 3 };

const INFO = { status: "live", mode: "watch", channels: [SCREEN, keysFixture], ends_at: "2026-12-16T20:00:00Z", viewers: 3, max_viewers: 50 };
const HELLO = { type: "hello", mode: "watch", channels: [SCREEN, keysFixture], ends_at: INFO.ends_at, viewers: 4 };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function harness(answers: (Response | Error)[] = [json(200, INFO)]) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const fetched: { url: string; init?: RequestInit }[] = [];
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
    now: () => 1_000_000,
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

const region = (c: PlayClient, id = 0) => (c.output(id) as RegionOutput).buffer;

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
    expect(h.client.state.channels.known.map((c) => c.name)).toEqual(["screen", "keys"]);
  });

  it("goes live on hello and builds a region from its channel's messages", async () => {
    const h = await connected();
    expect(h.client.state).toMatchObject({ phase: "live", viewers: 4, endsAt: INFO.ends_at });
    let changes = 0;
    h.client.subscribe(0, () => changes++);
    h.socket.binary(regionFull(0, 1, range(12)));
    h.socket.binary(regionPages(0, 2, [[0, [9, 9, 9, 9, 9]]]));
    expect(changes).toBe(2);
    expect([...region(h.client).data.subarray(0, 6)]).toEqual([9, 9, 9, 9, 9, 5]);
  });

  it("decodes fifo chunks for a fifo out", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [SOUND] });
    h.socket.binary(fifoChunk(4, 0, 0, range(8)));
    h.socket.binary(fifoChunk(4, 9, 1, range(4)));
    const t = (h.client.output(4) as FifoOutput).tally;
    expect({ chunks: t.chunks, bytes: t.bytes, gaps: t.gaps, overflows: t.overflows }).toEqual({ chunks: 2, bytes: 12, gaps: 1, overflows: 1 });
  });

  it("ignores messages for unknown kinds, viewer -> board channels and the wrong payload kind", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [SCREEN, keysFixture, BLOB, PROMPT] });
    expect(h.client.state.channels.unknown).toEqual([{ id: 7, name: "blob", kind: "hologram" }]);
    const seen: number[] = [];
    for (const id of [0, 1, 5, 7, 9]) h.client.subscribe(id, () => seen.push(id));
    h.socket.binary(new Uint8Array([7, 9, 1, 2, 3])); // unknown kind
    h.socket.binary(regionFull(1, 1, range(12))); // an input
    h.socket.binary(fifoChunk(5, 0, 0, range(4))); // a fifo in
    h.socket.binary(regionFull(9, 1, range(12))); // no such channel
    h.socket.binary(fifoChunk(0, 0, 0, range(4))); // a fifo chunk on a region
    h.socket.text({ type: "state", channel: 6, values: { volume: 3 } }); // phase 3 message: ignored for now
    expect(seen).toEqual([]);
    expect(h.client.output(1)).toBeUndefined();
    expect(h.client.state.phase).toBe("live");
  });

  it("drops a malformed message and carries on", async () => {
    const h = await connected();
    let changes = 0;
    h.client.subscribe(0, () => changes++);
    h.socket.binary(new Uint8Array([0, 1, 2]));
    h.socket.binary(new Uint8Array([0]));
    expect(changes).toBe(0);
    expect(h.client.state.phase).toBe("live");
  });

  it("the changed-channels code is 4205", () => {
    expect(CLOSE.CHANGED).toBe(4205);
    expect(closeOutcome(4205)).toEqual({ phase: "retrying", retry: "changed" });
    expect(closeOutcome(4409)).toEqual({ phase: "retrying", retry: "lost" });
  });

  it("4205: reconnects at once and keeps what an unchanged channel holds", async () => {
    const h = await connected();
    h.socket.binary(regionFull(0, 1, range(12)));
    const before = region(h.client);
    h.socket.serverClose(CLOSE.CHANGED);
    expect(h.pending()).toHaveLength(0); // no wait
    await settle();
    expect(h.fetched).toHaveLength(2);
    expect(h.sockets).toHaveLength(2);
    h.socket.open();
    h.socket.text(HELLO);
    expect(region(h.client)).toBe(before);
    expect([...region(h.client).data]).toEqual(range(12));
  });

  it("4205: a channel that changed starts afresh", async () => {
    const h = await connected();
    h.socket.binary(regionFull(0, 1, range(12)));
    const before = region(h.client);
    h.socket.serverClose(CLOSE.CHANGED);
    await settle();
    h.socket.open();
    h.socket.text({ ...HELLO, channels: [{ ...SCREEN, width: 8, height: 6, bytes: 48 }, keysFixture] });
    expect(region(h.client)).not.toBe(before);
    expect(region(h.client).data.length).toBe(48);
    expect(region(h.client).seq).toBe(-1);
  });

  it("4205 over and over falls back to the normal backoff", async () => {
    const h = await connected();
    for (let i = 0; i < CHANGED_AT_ONCE; i++) {
      h.socket.open();
      h.socket.serverClose(CLOSE.CHANGED);
      await settle();
    }
    expect(h.pending()).toHaveLength(0);
    h.socket.serverClose(CLOSE.CHANGED);
    expect(h.client.state.retry?.reason).toBe("changed");
    expect(h.pending().map((t) => t.ms)).toEqual([5000]);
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

  it.each([
    [CLOSE.UNAVAILABLE, "unavailable", 5000],
    [CLOSE.RESTARTING, "lost", 5000],
    [1006, "lost", 5000],
    [CLOSE.RATE_LIMITED, "rate_limited", 60_000],
    [4409, "lost", 5000], // not a /play code: unknown, like any other
  ] as const)("close %i retries (%s) after %i ms", async (code, reason, ms) => {
    const h = await connected();
    h.socket.serverClose(code);
    expect(h.client.state.phase).toBe("retrying");
    expect(h.client.state.retry).toEqual({ reason, at: 1_000_000 + ms });
    expect(h.pending().map((t) => t.ms)).toEqual([ms]);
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
    expect(retryDelay(10)).toBe(30_000);
    expect(closeOutcome(1001)).toEqual({ phase: "retrying", retry: "lost" });
  });

  it.each([
    [json(404, { detail: { error: "share_not_found" } }), "not_found"],
    [json(410, { detail: { error: "share_ended", reason: "ended", message: "x" } }), "ended"],
    [json(410, { detail: { error: "share_ended", reason: "revoked", message: "x" } }), "revoked"],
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
});

describe("input", () => {
  it("sends keys as values on the keys channel, only in play mode, without auto-repeat", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [SCREEN, { ...keysFixture, id: 7 }] });
    expect(h.client.key(7, 0x11, true)).toBe(false); // watch mode
    expect(h.socket.sent).toEqual([]);
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(7, 0x11, true);
    h.client.key(7, 0x11, true); // auto-repeat
    h.client.key(7, 0x11, false);
    h.client.key(7, 0x11, false);
    expect(h.socket.sent).toEqual([
      { type: "input", channel: 7, values: { key: 0x11, down: 1 } },
      { type: "input", channel: 7, values: { key: 0x11, down: 0 } },
    ]);
  });

  it("only sends keys to a keys input, within its key field's range", async () => {
    const narrow = { ...keysFixture, fields: [{ ...keysFixture.fields[0], max: 0x14 }, keysFixture.fields[1]] };
    const h = await connected(undefined, { ...HELLO, mode: "play", channels: [SCREEN, narrow, DIAL] });
    expect(h.client.key(0, 0x11, true)).toBe(false); // a region
    expect(h.client.key(6, 0x11, true)).toBe(false); // an input, but not a keys view
    expect(h.client.key(1, 0x61, true)).toBe(false); // above the field's max
    expect(h.client.key(1, 0x13, true)).toBe(true);
  });

  it("releases every held key with one release_all per keys channel", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(1, 0x13, true);
    h.client.key(1, 0x66, true);
    h.client.releaseAll();
    expect(h.socket.sent.slice(2)).toEqual([{ type: "release_all", channel: 1 }]);
    expect(h.client.heldKeys().size).toBe(0);
    h.client.releaseAll(); // nothing held: nothing sent
    expect(h.socket.sent).toHaveLength(3);
  });

  it("forgets held keys when play is switched off (the server releases them)", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(1, 0x20, true);
    h.socket.text({ type: "mode", mode: "watch" });
    expect(h.client.heldKeys(1).size).toBe(0);
    h.client.releaseAll();
    expect(h.socket.sent).toHaveLength(1);
  });

  it("sends a form's values by field name, clamped, leaving out unknown fields", async () => {
    const h = await connected(undefined, { ...HELLO, mode: "play", channels: [DIAL] });
    expect(h.client.input(6, { volume: 140, mallet: 1.6, mute: 1, nope: 3 })).toBe(true);
    expect(h.socket.sent).toEqual([{ type: "input", channel: 6, values: { volume: 100, mallet: 2, mute: 1 } }]);
    expect(h.client.input(9, { volume: 1 })).toBe(false); // no such channel
  });

  it("sends no input in watch mode", async () => {
    const h = await connected(undefined, { ...HELLO, channels: [DIAL] });
    expect(h.client.input(6, { volume: 1 })).toBe(false);
    expect(h.socket.sent).toEqual([]);
  });

  it("clamps to each field's range, and refuses a value that isn't a number", () => {
    const [dial] = parseChannels([DIAL]).known as InputChannel[];
    expect(clampValues(dial, { volume: -5, x: 200, nope: "x" })).toEqual({ volume: 0, x: 159 });
    expect(clampValues(dial, { volume: 3, strike: Number.NaN })).toBeNull();
    expect(clampValues(dial, { volume: "3" })).toBeNull();
  });

  it("sends nothing when a field's value isn't a number (the server would drop it)", async () => {
    const h = await connected(undefined, { ...HELLO, mode: "play", channels: [DIAL] });
    expect(h.client.input(6, { volume: 3, x: Number.NaN })).toBe(false);
    expect(h.socket.sent).toEqual([]);
  });

  it("a watch_only error switches the page to watch and says why", async () => {
    const h = await connected();
    h.socket.text({ type: "error", error: "watch_only" });
    expect(h.client.state).toMatchObject({ mode: "watch", watchOnlyNotice: true });
  });

  it("leaving the page releases keys and closes the stream without retrying", async () => {
    const h = await connected();
    h.socket.text({ type: "mode", mode: "play" });
    h.client.key(1, 0x61, true);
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

// ── panels by kind and view ─────────────────────────────────────────────────

const plan = (raw: object[], mode: "watch" | "play" = "play") => planPanels(parseChannels(raw), mode);
const kinds = (p: ReturnType<typeof planPanels>) =>
  p.panels.map((x) => `${x.channel.name}:${x.generic ? "generic" : x.channel.view}${x.keys !== null ? "+keys" : ""}`);

describe("panels from the channel list", () => {
  it("phase 1: one picture, which takes the keyboard in play mode", () => {
    expect(kinds(plan([screenFixture, keysFixture]))).toEqual(["screen:image+keys"]);
    expect(plan([screenFixture, keysFixture]).keyboard).toBe("picture");
    expect(kinds(plan([screenFixture, keysFixture], "watch"))).toEqual(["screen:image"]);
    expect(plan([screenFixture, keysFixture], "watch").playable).toBe(false);
  });

  it("a picture alone can't be played", () => {
    const p = plan([screenFixture]);
    expect(kinds(p)).toEqual(["screen:image"]);
    expect(p.playable).toBe(false);
  });

  it("keys without a picture get their own pad", () => {
    const p = plan([keysFixture]);
    expect(kinds(p)).toEqual(["keys:keys"]);
    expect(p.keyboard).toBe("pad");
  });

  it("each kind falls back to its generic panel for a view this page doesn't know", () => {
    expect(kinds(plan([HEAT, GRAY, SOUND, PROMPT, DIAL]))).toEqual([
      "heat:generic",
      "surface:generic", // an image format this page can't paint yet
      "sound:generic",
      "prompt:generic",
      "knobs:generic",
    ]);
  });

  it("a keys view without the fields it needs gets the form instead", () => {
    const odd = { ...keysFixture, fields: [keysFixture.fields[0]] };
    expect(kinds(plan([screenFixture, odd]))).toEqual(["screen:image", "keys:generic"]);
  });

  it("is playable with any viewer -> board channel", () => {
    expect(plan([HEAT, DIAL]).playable).toBe(true);
    expect(plan([HEAT, PROMPT]).playable).toBe(true);
    expect(plan([HEAT, SOUND]).playable).toBe(false);
    expect(plan([HEAT, DIAL]).keyboard).toBeNull();
  });

  it("keeps a panel's React key while its channel is unchanged", () => {
    const a = plan([screenFixture, HEAT]).panels.map((p) => p.key);
    const b = plan([{ ...screenFixture }, { ...HEAT, page_bytes: 4 }]).panels.map((p) => p.key);
    expect(b[0]).toBe(a[0]);
    expect(b[1]).not.toBe(a[1]);
  });

  it("notes only a kind this page doesn't know", () => {
    expect(unknownNote(plan([screenFixture, HEAT, BLOB]))).toBe("This link has a channel of a kind this page can't show yet.");
    expect(unknownNote(plan([BLOB, { ...BLOB, id: 8 }]))).toMatch(/2 channels/);
    expect(unknownNote(plan([screenFixture, HEAT, SOUND, DIAL]))).toBeNull();
  });
});

describe("generic panels", () => {
  const [heat] = parseChannels([HEAT]).known as RegionChannel[];
  const [sound, prompt] = parseChannels([SOUND, PROMPT]).known as import("./play/channels").FifoChannel[];
  const [dial] = parseChannels([DIAL]).known as InputChannel[];

  it("region: a hex dump with offsets and printable text", () => {
    const lines = hexDump(new TextEncoder().encode("Hello, region!!!AB"));
    expect(lines[0]).toBe("0000  48 65 6c 6c 6f 2c 20 72 65 67 69 6f 6e 21 21 21  |Hello, region!!!|");
    expect(lines[1]).toBe(`0010  41 42${" ".repeat(42)}  |AB|`);
    expect(hexDump(new Uint8Array(1000))).toHaveLength(16); // the first 256 bytes
  });

  it("region: shows the latest bytes once the first full message is in", () => {
    expect(renderToString(<HexDumpView channel={heat} data={null} seq={-1} />)).toContain("Waiting for its first <!-- -->12<!-- --> bytes");
    const html = renderToString(<HexDumpView channel={heat} data={new Uint8Array(range(12))} seq={3} />);
    expect(html).toContain("0000  00 01 02");
    expect(html).toContain("12 bytes<!-- -->, update <!-- -->3");
    expect(html).toContain("heatmap");
  });

  it("fifo out: a byte and chunk counter, with gaps and overflows", () => {
    const html = renderToString(<FifoView channel={sound} tally={{ chunks: 3, bytes: 2048, gaps: 1, overflows: 2, latest: new Uint8Array([0xab]) }} />);
    expect(html).toContain("2.0 KB");
    expect(html).toContain("3 chunks");
    expect(html).toContain("1 gap");
    expect(html).toContain("full <!-- -->2 times");
    expect(html).toContain("0000  ab");
    expect(renderToString(<FifoView channel={sound} tally={null} />)).toContain("Nothing yet since you joined.");
  });

  it("fifo in: says it can't send yet", () => {
    expect(renderToString(<FifoView channel={prompt} tally={null} />)).toContain("can&#x27;t send to it yet");
  });

  it("input: one control per field, from its control hint and range", () => {
    const html = renderToString(<InputFormView channel={dial} values={defaultValues(dial)} playable onChange={() => {}} onSend={() => {}} />);
    expect(html).toMatch(/type="range"[^>]*min="0"[^>]*max="100"[^>]*value="50"/);
    expect(html).toMatch(/<select[^>]*>.*soft.*>1<.*hard/);
    expect(html).toContain('type="checkbox"');
    expect(html).toMatch(/type="number"[^>]*min="0"[^>]*max="159"/);
    expect(html).toContain(">strike</button>");
    expect(html).toContain(">Send</button>");
    expect(html).toContain('id="ch6-volume"');
    expect(html).not.toContain("disabled");
  });

  it("input: disabled while watching", () => {
    const html = renderToString(<InputFormView channel={dial} values={defaultValues(dial)} playable={false} onChange={() => {}} onSend={() => {}} />);
    expect(html).toContain('disabled=""');
    expect(html).toContain("Playing is off");
  });

  it("input: starts from each field's default", () => {
    expect(defaultValues(dial)).toEqual({ volume: 50, mallet: 0, mute: 0, x: 0, strike: 0 });
  });
});

// ── what the page says ──────────────────────────────────────────────────────

const st = (over: Partial<PlayState>): PlayState => ({ ...INITIAL_STATE, ...over });

describe("play page", () => {
  it("says something for every state but live", () => {
    for (const phase of ["connecting", "ended", "revoked", "full", "not_found", "forbidden", "error", "retrying"] as const) {
      expect(phaseText(st({ phase }), 0)?.title).toBeTruthy();
    }
    expect(phaseText(st({ phase: "live" }), 0)).toBeNull();
  });

  it("counts down to the next attempt", () => {
    expect(phaseText(st({ phase: "retrying", retry: { reason: "unavailable", at: 5000 } }), 1000)).toEqual({ title: "The board is not answering right now.", detail: "Trying again in 4s." });
    expect(phaseText(st({ phase: "retrying", retry: { reason: "rate_limited", at: 60_000 } }), 0)?.title).toMatch(/your network/);
    expect(phaseText(st({ phase: "retrying", retry: { reason: "changed", at: 5000 } }), 0)?.title).toBe("The link changed.");
  });

  it("tells players how to play", () => {
    const live = (raw: object[], mode: "watch" | "play" = "play") => st({ phase: "live", mode, channels: parseChannels(raw) });
    expect(playHint(live([screenFixture, keysFixture]), plan([screenFixture, keysFixture]), false)).toBe("Click the picture to play.");
    expect(playHint(live([screenFixture, keysFixture]), plan([screenFixture, keysFixture]), true)).toMatch(/your keys go to the game/);
    expect(playHint(live([keysFixture]), plan([keysFixture]), false)).toBe("Click the keyboard pad to play.");
    expect(playHint(live([HEAT, DIAL]), plan([HEAT, DIAL]), false)).toBe("Use the controls to play.");
    expect(playHint(live([screenFixture, keysFixture], "watch"), plan([screenFixture, keysFixture], "watch"), false)).toBe("Watch only.");
    expect(playHint(live([screenFixture], "watch"), plan([screenFixture], "watch"), false)).toBeNull();
  });

  const render = (s: PlayState) => {
    const p = planPanels(s.channels, s.mode);
    return renderToString(
      <MemoryRouter>
        <PlayView
          state={s}
          plan={p}
          now={0}
          focused={false}
          panels={p.panels.map(({ channel, key, Component, keys }) => (
            <Component key={key} channel={channel} client={null} state={s} keys={keys} playable={p.playable} onFocusChange={() => {}} />
          ))}
          onRetry={() => {}}
        />
      </MemoryRouter>,
    );
  };

  it("phase 1 looks as before: a canvas, the viewer count and the mode", () => {
    const html = render(st({ phase: "live", mode: "play", viewers: 3, channels: parseChannels([screenFixture, keysFixture]) }));
    expect(html.match(/<canvas/g)).toHaveLength(1);
    expect(html).toContain('width="160"');
    expect(html).toContain("aspect-ratio:160 / 120");
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("3 viewers");
    expect(html).toContain("Anyone can play");
    expect(html).not.toContain("Try again now");
    expect(html).not.toContain("can&#x27;t show");
  });

  it("does not capture keys while watching", () => {
    const html = render(st({ phase: "live", mode: "watch", channels: parseChannels([screenFixture, keysFixture]) }));
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("Watching");
  });

  it("shows a generic panel for each unknown view, and the note only for an unknown kind", () => {
    const html = render(st({ phase: "live", mode: "play", channels: parseChannels([HEAT, SOUND, DIAL, BLOB]) }));
    expect(html).toContain('aria-label="Region heat"');
    expect(html).toContain('aria-label="Queue sound"');
    expect(html).toContain('aria-label="Input knobs"');
    expect(html).toContain("of a kind this page can&#x27;t show yet");
  });

  it("offers a retry button only where it helps", () => {
    expect(render(st({ phase: "full" }))).toContain("Try again now");
    expect(render(st({ phase: "ended" }))).not.toContain("Try again now");
  });
});

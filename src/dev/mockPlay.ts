// Development only. Loaded by Play.tsx behind `import.meta.env.DEV` for tokens
// starting "dev-mock", so `npm run dev` shows the play page with no server. It
// speaks the share stream's wire format (contract v3): a hello with channel
// descriptors, then binary messages that start with the channel id and a
// payload kind.
//
//   /#/play/dev-mock           region/image "screen" + input/keys "keys", anyone can play;
//                              a square moves by itself, the arrow keys steer another
//   /#/play/dev-mock-watch     the same, watch only
//   /#/play/dev-mock-fallback  a view this page doesn't know on every kind, so each
//                              kind's generic panel shows, plus a kind it doesn't know

import type { PlayDeps, SocketLike } from "../play/client";

const W = 160;
const H = 120;
const PAGE = 1024;

const SCREEN = { id: 0, name: "screen", kind: "region", view: "image", width: W, height: H, format: "rgb332", bytes: W * H, page_bytes: PAGE, pages: Math.ceil((W * H) / PAGE) };
const KEYS = {
  id: 1,
  name: "keys",
  kind: "input",
  view: "keys",
  sharing: "broadcast",
  fields: [
    { name: "key", min: 0, max: 127, default: 0, control: "key" },
    { name: "down", min: 0, max: 1, default: 0, control: "down" },
  ],
};

// The fallback mock: views a page might learn later, or never.
const HEAT = { id: 0, name: "heat", kind: "region", view: "heatmap", bytes: 300, page_bytes: 64, pages: 5 };
const SPECTRUM = { id: 1, name: "spectrum", kind: "fifo", view: "spectrum", direction: "out", word_bytes: 4 };
const PROMPT = { id: 2, name: "prompt", kind: "fifo", view: "text", direction: "in", word_bytes: 4, sharing: "turns" };
const DIAL = {
  id: 3,
  name: "dial",
  kind: "input",
  view: "dial",
  sharing: "broadcast",
  fields: [
    { name: "angle", min: 0, max: 359, default: 90, control: "slider" },
    { name: "power", min: 0, max: 2, default: 1, control: "select", options: [{ value: 0, label: "low" }, { value: 1, label: "medium" }, { value: 2, label: "high" }] },
    { name: "lit", min: 0, max: 1, default: 0, control: "toggle" },
    { name: "x", min: 0, max: 159, default: 0, control: "x" },
    { name: "fire", min: 0, max: 1, default: 0, control: "button" },
  ],
};
const BLOB = { id: 4, name: "blob", kind: "hologram", view: null };

function channelsFor(token: string): object[] {
  return token === "dev-mock-fallback" ? [HEAT, SPECTRUM, PROMPT, DIAL, BLOB] : [SCREEN, KEYS];
}

function modeFor(token: string) {
  return token === "dev-mock-watch" ? "watch" : "play";
}

/** u8 channel, u8 kind 1, u32 seq, then the bytes. */
function regionFull(channel: number, seq: number, data: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(6 + data.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, 1);
  v.setUint32(2, seq, true);
  out.set(data, 6);
  return out.buffer;
}

/** u8 channel, u8 kind 2, u32 seq, u16 count, then (u16 index, page_bytes bytes) each. */
function regionPages(channel: number, seq: number, data: Uint8Array, pageBytes: number, pages: number[]): ArrayBuffer {
  const out = new Uint8Array(8 + pages.length * (2 + pageBytes));
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, 2);
  v.setUint32(2, seq, true);
  v.setUint16(6, pages.length, true);
  let at = 8;
  for (const p of pages) {
    v.setUint16(at, p, true);
    const start = p * pageBytes;
    out.set(data.subarray(start, Math.min(start + pageBytes, data.length)), at + 2);
    at += 2 + pageBytes;
  }
  return out.buffer;
}

/** u8 channel, u8 kind 3, u32 offset, u8 flags, then the words' bytes. */
function fifoChunk(channel: number, offset: number, flags: number, data: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(7 + data.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, channel);
  v.setUint8(1, 3);
  v.setUint32(2, offset >>> 0, true);
  v.setUint8(6, flags);
  out.set(data, 7);
  return out.buffer;
}

class MockSocket implements SocketLike {
  binaryType = "arraybuffer";
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  private timer: number;
  private seq = 0;
  private t = 0;
  // the game
  private px = new Uint8Array(W * H);
  private me = { x: 70, y: 50 };
  private held = new Set<number>();
  // the fallback mock
  private heat = new Uint8Array(HEAT.bytes);
  private drained = 0;

  constructor(private readonly token: string) {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) this.px[y * W + x] = ((x >> 3) ^ (y >> 3)) & 1 ? 0x25 : 0x00;
    new TextEncoder().encodeInto("hello from a region this page shows as a hex dump", this.heat);
    this.timer = window.setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
      this.emit(JSON.stringify({ type: "hello", mode: modeFor(token), channels: channelsFor(token), ends_at: new Date(Date.now() + 3_600_000).toISOString(), viewers: 1 }));
      if (this.fallback) {
        this.emit(regionFull(HEAT.id, ++this.seq, this.heat));
        this.emit(new Uint8Array([BLOB.id, 9, 1, 2, 3]).buffer); // a kind this page doesn't know: ignored
      } else {
        this.emit(regionFull(SCREEN.id, ++this.seq, this.px));
      }
      this.timer = window.setInterval(() => (this.fallback ? this.tickFallback() : this.tick()), 1000 / 20);
    }, 300);
  }

  private get fallback() {
    return this.token === "dev-mock-fallback";
  }

  private emit(data: unknown) {
    this.onmessage?.({ data });
  }

  private rect(x0: number, y0: number, s: number, c: number, dirty: Set<number>) {
    for (let y = y0; y < y0 + s; y++)
      for (let x = x0; x < x0 + s; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        this.px[y * W + x] = c;
        dirty.add(Math.floor((y * W + x) / PAGE));
      }
  }

  private tick() {
    const dirty = new Set<number>();
    const bx = Math.round(70 + 60 * Math.cos(this.t / 20));
    const by = Math.round(55 + 40 * Math.sin(this.t / 13));
    this.rect(bx - 1, by - 1, 10, 0x00, dirty);
    this.t++;
    const nx = Math.round(70 + 60 * Math.cos(this.t / 20));
    const ny = Math.round(55 + 40 * Math.sin(this.t / 13));
    this.rect(nx, ny, 8, 0xe0, dirty);
    const dx = (this.held.has(0x14) ? 2 : 0) - (this.held.has(0x13) ? 2 : 0);
    const dy = (this.held.has(0x12) ? 2 : 0) - (this.held.has(0x11) ? 2 : 0);
    if (dx || dy) {
      this.rect(this.me.x, this.me.y, 12, 0x00, dirty);
      this.me = { x: Math.max(0, Math.min(W - 12, this.me.x + dx)), y: Math.max(0, Math.min(H - 12, this.me.y + dy)) };
    }
    this.rect(this.me.x, this.me.y, 12, 0x1c, dirty);
    this.emit(regionPages(SCREEN.id, ++this.seq, this.px, PAGE, [...dirty].sort((a, b) => a - b)));
  }

  private tickFallback() {
    this.t++;
    // A counter in the region's last bytes, so its last page changes.
    const at = HEAT.bytes - 4;
    new DataView(this.heat.buffer).setUint32(at, this.t, true);
    this.emit(regionPages(HEAT.id, ++this.seq, this.heat, HEAT.page_bytes, [Math.floor(at / HEAT.page_bytes)]));
    // A chunk of words every tick; now and then a gap or an overflow flag.
    const words = 8;
    const data = new Uint8Array(words * 4).map((_, i) => (this.t * 7 + i) & 0xff);
    if (this.t % 50 === 0) this.drained += 16; // the server dropped some for this viewer
    this.emit(fifoChunk(SPECTRUM.id, this.drained, this.t % 80 === 0 ? 1 : 0, data));
    this.drained += words;
  }

  send(data: string) {
    const m = JSON.parse(data);
    if (modeFor(this.token) !== "play") return;
    if (m.type === "input" && m.channel === KEYS.id && !this.fallback) {
      if (m.values?.down) this.held.add(m.values.key);
      else this.held.delete(m.values?.key);
    } else if (m.type === "release_all" && m.channel === KEYS.id) {
      this.held.clear();
    } else if (m.type === "input" && m.channel === DIAL.id && this.fallback) {
      // Echo the form's values into the region's first bytes, so sending can be seen.
      const text = JSON.stringify(m.values).slice(0, 63).padEnd(64, " ");
      new TextEncoder().encodeInto(text, this.heat);
      this.emit(regionPages(HEAT.id, ++this.seq, this.heat, HEAT.page_bytes, [0]));
    }
  }

  close(code = 1000) {
    window.clearInterval(this.timer);
    window.clearTimeout(this.timer);
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

export function mockPlayDeps(token: string): PlayDeps {
  return {
    apiUrl: "http://localhost",
    fetch: async () =>
      new Response(JSON.stringify({ status: "live", mode: modeFor(token), channels: channelsFor(token), ends_at: null, viewers: 1, max_viewers: 50 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    openSocket: () => new MockSocket(token),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
    now: () => Date.now(),
  };
}

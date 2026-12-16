// Development only. Loaded by Play.tsx behind `import.meta.env.DEV` for tokens
// starting "dev-mock", so `npm run dev` shows the play page with no server. It
// speaks the share stream's wire format: a hello with the channel list, one
// full frame, then changed pages, each binary message prefixed with its
// channel id. A square moves by itself; the arrow keys steer a second one.
//
//   /#/play/dev-mock          framebuffer + keys, anyone can play
//   /#/play/dev-mock-watch    framebuffer + keys, watch only
//   /#/play/dev-mock-text     also a `text` channel this page can't show yet

import type { PlayDeps, SocketLike } from "../play/client";

const W = 160;
const H = 120;
const PAGE = 1024;
const PAGES = Math.ceil((W * H) / PAGE);
const FB = 0;
const KEYS = 1;

function channelsFor(token: string) {
  const list: object[] = [
    { id: FB, type: "framebuffer", sharing: "broadcast", width: W, height: H, format: "rgb332", page_bytes: PAGE, pages: PAGES },
    { id: KEYS, type: "keys", sharing: "broadcast" },
  ];
  if (token === "dev-mock-text") list.push({ id: 2, type: "text", sharing: "turns" });
  return list;
}

function fullFrame(seq: number, px: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(6 + px.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, FB);
  v.setUint8(1, 1);
  v.setUint32(2, seq, true);
  out.set(px, 6);
  return out.buffer;
}

function pagesFrame(seq: number, px: Uint8Array, pages: number[]): ArrayBuffer {
  const out = new Uint8Array(8 + pages.length * (2 + PAGE));
  const v = new DataView(out.buffer);
  v.setUint8(0, FB);
  v.setUint8(1, 2);
  v.setUint32(2, seq, true);
  v.setUint16(6, pages.length, true);
  let at = 8;
  for (const p of pages) {
    v.setUint16(at, p, true);
    const start = p * PAGE;
    out.set(px.subarray(start, Math.min(start + PAGE, px.length)), at + 2);
    at += 2 + PAGE;
  }
  return out.buffer;
}

class MockSocket implements SocketLike {
  binaryType = "arraybuffer";
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  private px = new Uint8Array(W * H);
  private seq = 0;
  private t = 0;
  private me = { x: 70, y: 50 };
  private held = new Set<number>();
  private timer: number;

  constructor(private readonly token: string) {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) this.px[y * W + x] = ((x >> 3) ^ (y >> 3)) & 1 ? 0x25 : 0x00;
    this.timer = window.setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
      this.emit(JSON.stringify({ type: "hello", mode: this.mode, channels: channelsFor(token), ends_at: new Date(Date.now() + 3_600_000).toISOString(), viewers: 1 }));
      this.emit(fullFrame(++this.seq, this.px));
      // A message on a channel the page doesn't know: it must be ignored.
      if (token === "dev-mock-text") this.emit(new Uint8Array([2, 104, 105]).buffer);
      this.timer = window.setInterval(() => this.tick(), 1000 / 20);
    }, 300);
  }

  get mode() {
    return this.token === "dev-mock-watch" ? "watch" : "play";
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
    this.emit(pagesFrame(++this.seq, this.px, [...dirty].sort((a, b) => a - b)));
  }

  send(data: string) {
    const m = JSON.parse(data);
    if (this.mode !== "play" || m.channel !== KEYS) return;
    if (m.type === "input") {
      if (m.down) this.held.add(m.key);
      else this.held.delete(m.key);
    } else if (m.type === "release_all") {
      this.held.clear();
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
      new Response(
        JSON.stringify({ status: "live", mode: token === "dev-mock-watch" ? "watch" : "play", channels: channelsFor(token), ends_at: null, viewers: 1, max_viewers: 50 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    openSocket: () => new MockSocket(token),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
    now: () => Date.now(),
  };
}

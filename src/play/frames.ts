// The share stream's binary messages (contract v3), what they build, and the
// key codes sent back. All integers are little-endian:
//
//   u8 channel, u8 kind, then
//   kind 1 (region full):  u32 seq, then `bytes` bytes
//   kind 2 (region pages): u32 seq, u16 count, then count x (u16 page_index, page_bytes bytes)
//   kind 3 (fifo chunk):   u32 offset, u8 flags, then the words' bytes
//
// Sizes come from the channel's descriptor; nothing here assumes one.

export const PAYLOAD = { REGION_FULL: 1, REGION_PAGES: 2, FIFO_CHUNK: 3 } as const;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

/** The two-byte header every binary message starts with. */
export function splitMessage(data: ArrayBuffer | Uint8Array): { channel: number; kind: number; body: Uint8Array } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 2) return null;
  return { channel: bytes[0], kind: bytes[1], body: bytes.subarray(2) };
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ── regions ─────────────────────────────────────────────────────────────────

export interface RegionGeometry {
  bytes: number;
  page_bytes: number;
}

export interface RegionFull {
  kind: "full";
  seq: number;
  data: Uint8Array;
}

export interface RegionPages {
  kind: "pages";
  seq: number;
  pages: { index: number; bytes: Uint8Array }[];
}

export type RegionUpdate = RegionFull | RegionPages;

/** Decode a region payload (the body after channel and kind). Throws FrameError. */
export function decodeRegion(kind: number, body: Uint8Array, g: RegionGeometry): RegionUpdate {
  if (body.byteLength < 4) throw new FrameError("region message too short");
  const v = view(body);
  const seq = v.getUint32(0, true);
  if (kind === PAYLOAD.REGION_FULL) {
    if (body.byteLength !== 4 + g.bytes) {
      throw new FrameError(`full region is ${body.byteLength - 4} bytes, expected ${g.bytes}`);
    }
    return { kind: "full", seq, data: body.subarray(4) };
  }
  if (kind === PAYLOAD.REGION_PAGES) {
    if (body.byteLength < 6) throw new FrameError("page update too short");
    const count = v.getUint16(4, true);
    const each = 2 + g.page_bytes;
    if (body.byteLength !== 6 + count * each) throw new FrameError(`page update length does not match ${count} pages`);
    const pages: RegionPages["pages"] = [];
    for (let i = 0, at = 6; i < count; i++, at += each) {
      pages.push({ index: v.getUint16(at, true), bytes: body.subarray(at + 2, at + each) });
    }
    return { kind: "pages", seq, pages };
  }
  throw new FrameError(`payload kind ${kind} is not a region update`);
}

/**
 * A region's latest bytes. A page update before the first full message, or
 * one older than what is held, is ignored; bytes past `bytes` on the last
 * page are padding.
 */
export class RegionBuffer {
  readonly data: Uint8Array;
  /** The seq last applied; -1 before the first full message. */
  seq = -1;

  constructor(readonly geometry: RegionGeometry) {
    this.data = new Uint8Array(geometry.bytes);
  }

  /** True if the bytes changed. */
  apply(u: RegionUpdate): boolean {
    if (u.kind === "full") {
      this.data.set(u.data);
      this.seq = u.seq;
      return true;
    }
    if (this.seq < 0 || u.seq <= this.seq) return false;
    for (const page of u.pages) {
      const start = page.index * this.geometry.page_bytes;
      if (start >= this.data.length) continue;
      const room = this.data.length - start;
      this.data.set(room < page.bytes.length ? page.bytes.subarray(0, room) : page.bytes, start);
    }
    this.seq = u.seq;
    return true;
  }
}

// ── fifo chunks ─────────────────────────────────────────────────────────────

export interface FifoChunk {
  /** Words the server had drained before this chunk, mod 2^32. */
  offset: number;
  /** Bit 0: the design's FIFO was full when last read. */
  flags: number;
  data: Uint8Array;
}

export function decodeFifo(kind: number, body: Uint8Array): FifoChunk {
  if (kind !== PAYLOAD.FIFO_CHUNK) throw new FrameError(`payload kind ${kind} is not a fifo chunk`);
  if (body.byteLength < 5) throw new FrameError("fifo chunk too short");
  const v = view(body);
  return { offset: v.getUint32(0, true), flags: v.getUint8(4), data: body.subarray(5) };
}

/** What a fifo out has delivered since this page joined: counts, gaps and the latest bytes. */
export class FifoTally {
  chunks = 0;
  bytes = 0;
  /** Chunks that didn't follow on from the one before (the viewer fell behind). */
  gaps = 0;
  /** Chunks flagged as following a full FIFO on the board. */
  overflows = 0;
  /** The most recent bytes, for a peek. */
  latest: Uint8Array = new Uint8Array(0);
  private next: number | null = null;

  constructor(readonly wordBytes: number, readonly keep = 64) {}

  apply(c: FifoChunk): boolean {
    if (this.next !== null && c.offset !== this.next) this.gaps++;
    const words = Math.floor(c.data.byteLength / this.wordBytes);
    this.next = (c.offset + words) >>> 0;
    this.chunks++;
    this.bytes += c.data.byteLength;
    if (c.flags & 1) this.overflows++;
    this.latest = c.data.slice(Math.max(0, c.data.byteLength - this.keep));
    return true;
  }
}

// ── pixels and keys ─────────────────────────────────────────────────────────

/** RGB332 to RGBA as one little-endian u32 per colour, for an ImageData's buffer. */
export const RGB332_TO_RGBA: Uint32Array = (() => {
  const lut = new Uint32Array(256);
  for (let c = 0; c < 256; c++) {
    const r = Math.round((((c >> 5) & 7) * 255) / 7);
    const g = Math.round((((c >> 2) & 7) * 255) / 7);
    const b = Math.round(((c & 3) * 255) / 3);
    lut[c] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return lut;
})();

/** Fill `out` (an ImageData's pixels as u32) from RGB332 bytes. */
export function toRgba(pixels: Uint8Array, out: Uint32Array): void {
  const n = Math.min(pixels.length, out.length);
  for (let i = 0; i < n; i++) out[i] = RGB332_TO_RGBA[pixels[i]];
}

/**
 * The design's virtual-keyboard codes, the same table as the SDK's
 * `KEY_CODES`: printable ASCII as typed (letters in lower case), plus these.
 * Codes are 7 bits; there is none for Ctrl, Shift or Alt.
 */
export const KEY_CODES: Readonly<Record<string, number>> = {
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  Escape: 0x1b,
  ArrowUp: 0x11,
  ArrowDown: 0x12,
  ArrowLeft: 0x13,
  ArrowRight: 0x14,
};

/** The key code for a KeyboardEvent's `key`, or null for keys the design has no code for. */
export function keyCode(key: string): number | null {
  if (Object.prototype.hasOwnProperty.call(KEY_CODES, key)) return KEY_CODES[key];
  if (key.length === 1) {
    const c = key.toLowerCase().charCodeAt(0);
    if (c >= 0x20 && c < 0x7f) return c;
  }
  return null;
}

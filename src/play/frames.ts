// The share stream's binary frames, the framebuffer they build, and the key
// codes sent back. Wire format (all integers little-endian):
//
//   u8  kind   1 = full frame, 2 = changed pages
//   u32 seq    frame number, increasing
//   kind 1: width*height bytes of RGB332 pixels, row-major
//   kind 2: u16 count, then count x (u16 page_index, page_bytes bytes)
//
// The geometry (width, height, page_bytes) comes from the server; nothing
// here assumes a size.

export interface Geometry {
  width: number;
  height: number;
  page_bytes: number;
}

export interface FullFrame {
  kind: "full";
  seq: number;
  pixels: Uint8Array;
}

export interface PageUpdate {
  index: number;
  bytes: Uint8Array;
}

export interface PagesFrame {
  kind: "pages";
  seq: number;
  pages: PageUpdate[];
}

export type Frame = FullFrame | PagesFrame;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

const HEADER = 5;

/** Decode one binary message. Throws FrameError on anything malformed. */
export function decodeFrame(data: ArrayBuffer | Uint8Array, g: Geometry): Frame {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < HEADER) throw new FrameError("frame too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = view.getUint8(0);
  const seq = view.getUint32(1, true);
  if (kind === 1) {
    const size = g.width * g.height;
    if (bytes.byteLength !== HEADER + size) {
      throw new FrameError(`full frame is ${bytes.byteLength - HEADER} bytes, expected ${size}`);
    }
    return { kind: "full", seq, pixels: bytes.subarray(HEADER) };
  }
  if (kind === 2) {
    if (bytes.byteLength < HEADER + 2) throw new FrameError("page update too short");
    const count = view.getUint16(HEADER, true);
    const each = 2 + g.page_bytes;
    if (bytes.byteLength !== HEADER + 2 + count * each) {
      throw new FrameError(`page update length does not match ${count} pages`);
    }
    const pages: PageUpdate[] = [];
    let at = HEADER + 2;
    for (let i = 0; i < count; i++) {
      const index = view.getUint16(at, true);
      pages.push({ index, bytes: bytes.subarray(at + 2, at + each) });
      at += each;
    }
    return { kind: "pages", seq, pages };
  }
  throw new FrameError(`unknown frame kind ${kind}`);
}

/**
 * The picture as it stands: RGB332 bytes, one per pixel. A page update before
 * the first full frame, or one older than the picture, is ignored.
 */
export class Framebuffer {
  readonly pixels: Uint8Array;
  /** The seq of the last frame applied; -1 before the first full frame. */
  seq = -1;

  constructor(readonly geometry: Geometry) {
    this.pixels = new Uint8Array(geometry.width * geometry.height);
  }

  /** Apply a frame. True if the picture changed. */
  apply(frame: Frame): boolean {
    if (frame.kind === "full") {
      this.pixels.set(frame.pixels);
      this.seq = frame.seq;
      return true;
    }
    if (this.seq < 0 || frame.seq <= this.seq) return false;
    const { page_bytes } = this.geometry;
    for (const page of frame.pages) {
      const start = page.index * page_bytes;
      if (start >= this.pixels.length) continue;
      // The last page can run past the picture (pages * page_bytes >= width * height).
      const room = this.pixels.length - start;
      this.pixels.set(room < page.bytes.length ? page.bytes.subarray(0, room) : page.bytes, start);
    }
    this.seq = frame.seq;
    return true;
  }
}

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

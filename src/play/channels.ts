// A share link's channels: each is one way of talking to the design, of a
// known type, with a small integer id that every binary message starts with.
//
// This page knows `framebuffer` (pictures out) and `keys` (keyboard in).
// Other types (later: `text`, `registers`) are kept as "unknown" so the page
// can say it can't show them, and their messages are ignored. Adding a type
// means: a shape and a check here, an output decoder in client.ts if it sends
// anything, and a panel in panels/index.ts.

import type { Geometry } from "./frames";

export interface ChannelBase {
  id: number;
  type: string;
  /** `broadcast`: everyone shares it. `turns` (later): one viewer at a time. */
  sharing?: string;
}

export interface FramebufferChannel extends ChannelBase, Geometry {
  type: "framebuffer";
  format: "rgb332";
  pages: number;
}

export interface KeysChannel extends ChannelBase {
  type: "keys";
}

export type KnownChannel = FramebufferChannel | KeysChannel;

export interface ChannelList {
  /** Channels this page can use, in the server's order. */
  known: KnownChannel[];
  /** Channels it can't (a newer type, or a framebuffer in a format it can't paint). */
  unknown: ChannelBase[];
}

export const NO_CHANNELS: ChannelList = { known: [], unknown: [] };

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 254;
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

function asKnown(c: Record<string, unknown> & ChannelBase): KnownChannel | null {
  switch (c.type) {
    case "framebuffer":
      if (c.format !== "rgb332" || !isPositive(c.width) || !isPositive(c.height) || !isPositive(c.page_bytes)) {
        return null;
      }
      return {
        id: c.id,
        type: "framebuffer",
        sharing: typeof c.sharing === "string" ? c.sharing : undefined,
        format: "rgb332",
        width: c.width,
        height: c.height,
        page_bytes: c.page_bytes,
        pages: isPositive(c.pages) ? c.pages : Math.ceil((c.width * c.height) / c.page_bytes),
      };
    case "keys":
      return { id: c.id, type: "keys", sharing: typeof c.sharing === "string" ? c.sharing : undefined };
    default:
      return null;
  }
}

/** Read a `channels` list from the server. Entries without a usable id are dropped. */
export function parseChannels(raw: unknown): ChannelList {
  if (!Array.isArray(raw)) return NO_CHANNELS;
  const known: KnownChannel[] = [];
  const unknown: ChannelBase[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (!isId(c.id) || typeof c.type !== "string" || seen.has(c.id)) continue;
    seen.add(c.id);
    const base = c as Record<string, unknown> & ChannelBase;
    const k = asKnown(base);
    if (k) known.push(k);
    else unknown.push({ id: base.id, type: base.type });
  }
  return { known, unknown };
}

export function firstOfType<T extends KnownChannel["type"]>(
  list: ChannelList,
  type: T,
): Extract<KnownChannel, { type: T }> | undefined {
  return list.known.find((c): c is Extract<KnownChannel, { type: T }> => c.type === type);
}

export function sameChannel(a: KnownChannel, b: KnownChannel): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Split a binary message into its channel id and the channel's payload. */
export function splitMessage(data: ArrayBuffer | Uint8Array): { channel: number; payload: Uint8Array } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 1) return null;
  return { channel: bytes[0], payload: bytes.subarray(1) };
}

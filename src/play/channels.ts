// A share link's channels (contract v3). The server knows three kinds, by how
// it talks to the board:
//
//   region  board -> viewers   a block of memory, sent whole or by changed pages
//   fifo    either direction   a queue of words; out arrives as chunks
//   input   viewers -> board   named fields the page sends as `values`
//
// Each channel also has a `view`, a hint that only the page uses (`image`,
// `keys`, later `audio`, `text`, `readout`, `click`, `controls`). The page
// picks a panel by kind + view (panels/index.tsx); a view it doesn't know gets
// the kind's generic panel. Only a kind it doesn't know is set aside, with a
// note. Nothing here names a project.

export type Kind = "region" | "fifo" | "input";

interface Common {
  id: number;
  name: string;
  /** A hint for the page; null or unknown means the kind's generic panel. */
  view: string | null;
  /** Viewer -> board channels: `broadcast` (default) or `turns`. */
  sharing: string;
}

export interface RegionChannel extends Common {
  kind: "region";
  bytes: number;
  page_bytes: number;
  pages: number;
  /** View `image` only. */
  width?: number;
  height?: number;
  format?: string;
}

export interface FifoChannel extends Common {
  kind: "fifo";
  direction: "out" | "in";
  word_bytes: number;
}

export interface InputField {
  name: string;
  min: number;
  max: number;
  default: number;
  /** A hint: key, down, x, y, slider, toggle, select, button; anything else is a number box. */
  control: string | null;
  options?: { value: number; label: string }[];
}

export interface InputChannel extends Common {
  kind: "input";
  fields: InputField[];
}

export type Channel = RegionChannel | FifoChannel | InputChannel;

/** A channel the page can't use: a kind it doesn't know, or a descriptor it can't read. */
export interface SetAside {
  id: number;
  name: string;
  kind: string;
}

export interface ChannelList {
  /** In the server's order. */
  known: Channel[];
  unknown: SetAside[];
}

export const NO_CHANNELS: ChannelList = { known: [], unknown: [] };

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 254;
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function common(c: Record<string, unknown>): Common {
  return {
    id: c.id as number,
    name: str(c.name) ?? `channel-${c.id}`,
    view: str(c.view),
    sharing: str(c.sharing) ?? "broadcast",
  };
}

function asRegion(c: Record<string, unknown>): RegionChannel | null {
  if (!isPositive(c.bytes) || !isPositive(c.page_bytes)) return null;
  const r: RegionChannel = {
    ...common(c),
    kind: "region",
    bytes: c.bytes,
    page_bytes: c.page_bytes,
    pages: isPositive(c.pages) ? c.pages : Math.ceil(c.bytes / c.page_bytes),
  };
  if (isPositive(c.width)) r.width = c.width;
  if (isPositive(c.height)) r.height = c.height;
  if (str(c.format)) r.format = c.format as string;
  return r;
}

function asFifo(c: Record<string, unknown>): FifoChannel | null {
  if (c.direction !== "out" && c.direction !== "in") return null;
  return { ...common(c), kind: "fifo", direction: c.direction, word_bytes: isPositive(c.word_bytes) ? c.word_bytes : 4 };
}

function asField(f: unknown): InputField | null {
  if (!f || typeof f !== "object") return null;
  const o = f as Record<string, unknown>;
  const name = str(o.name);
  if (!name || !isNumber(o.min) || !isNumber(o.max) || o.min > o.max) return null;
  const def = isNumber(o.default) ? Math.min(o.max, Math.max(o.min, o.default)) : o.min;
  const field: InputField = { name, min: o.min, max: o.max, default: def, control: str(o.control) };
  if (Array.isArray(o.options)) {
    field.options = o.options
      .map((x): { value: number; label: string } | null => {
        if (isNumber(x)) return { value: x, label: String(x) };
        if (x && typeof x === "object" && isNumber((x as Record<string, unknown>).value)) {
          const v = (x as Record<string, unknown>).value as number;
          return { value: v, label: str((x as Record<string, unknown>).label) ?? String(v) };
        }
        return null;
      })
      .filter((x): x is { value: number; label: string } => x !== null);
  }
  return field;
}

function asInput(c: Record<string, unknown>): InputChannel | null {
  if (!Array.isArray(c.fields)) return null;
  const fields = c.fields.map(asField);
  if (fields.some((f) => f === null)) return null;
  return { ...common(c), kind: "input", fields: fields as InputField[] };
}

/** Read a `channels` list from the server. Entries without a usable id are dropped. */
export function parseChannels(raw: unknown): ChannelList {
  if (!Array.isArray(raw)) return NO_CHANNELS;
  const known: Channel[] = [];
  const unknown: SetAside[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (!isId(c.id) || seen.has(c.id)) continue;
    seen.add(c.id);
    const parsed = c.kind === "region" ? asRegion(c) : c.kind === "fifo" ? asFifo(c) : c.kind === "input" ? asInput(c) : null;
    if (parsed) known.push(parsed);
    else unknown.push({ id: c.id, name: str(c.name) ?? `channel-${c.id}`, kind: str(c.kind) ?? "unknown" });
  }
  return { known, unknown };
}

/** The same channel: same id, kind, view and parameters. A panel for it can stay. */
export function channelKey(c: Channel): string {
  return JSON.stringify(c);
}

/** An `image` region this page can paint: phase 1 has `rgb332`. */
export function isPaintableImage(c: Channel): c is RegionChannel & { width: number; height: number } {
  return (
    c.kind === "region" &&
    c.view === "image" &&
    c.format === "rgb332" &&
    c.width !== undefined &&
    c.height !== undefined &&
    c.width * c.height <= c.bytes
  );
}

/** A `keys` input with the fields the key capture needs. */
export function isKeysInput(c: Channel): c is InputChannel {
  return c.kind === "input" && c.view === "keys" && ["key", "down"].every((n) => c.fields.some((f) => f.name === n));
}

/** Viewer -> board channels, which only take part in play mode. */
export const isInbound = (c: Channel): boolean => c.kind === "input" || (c.kind === "fifo" && c.direction === "in");

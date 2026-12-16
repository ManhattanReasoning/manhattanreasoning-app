// The public play page's connection: `GET /play/{token}`, then the
// `WS /play/{token}/stream` socket, as a small state machine. No React and no
// globals here (fetch, WebSocket and timers are passed in) so tests can drive
// every close code with a fake socket.
//
// Binary messages start with a channel id; each output channel the page knows
// gets a decoder (OUTPUT_DECODERS) and panels subscribe to it by id. Input
// goes out as `{"type":"input","channel":<id>,...}`.

import type { ShareMode } from "../api";
import {
  firstOfType,
  NO_CHANNELS,
  parseChannels,
  sameChannel,
  splitMessage,
  type ChannelList,
  type FramebufferChannel,
  type KnownChannel,
} from "./channels";
import { decodeFrame, Framebuffer, FrameError } from "./frames";

export type { ShareMode };

export type Phase =
  /** Asking about the link or opening the stream. */
  | "connecting"
  /** The stream is open. */
  | "live"
  /** The board, the connection or a rate limit got in the way; reconnecting by itself. */
  | "retrying"
  /** The session behind the link is over. */
  | "ended"
  /** The owner turned the link off. */
  | "revoked"
  /** Too many viewers. */
  | "full"
  /** No such link. */
  | "not_found"
  /** The stream refused this page's origin. */
  | "forbidden"
  /** Something unexpected; `message` says what. */
  | "error";

export type RetryReason = "unavailable" | "lost" | "rate_limited";

export interface PlayState {
  phase: Phase;
  mode: ShareMode;
  channels: ChannelList;
  viewers: number | null;
  maxViewers: number | null;
  endsAt: string | null;
  /** The server said input is ignored because the link is watch-only. */
  watchOnlyNotice: boolean;
  /** While retrying: why, and when the next attempt starts (ms since epoch). */
  retry: { reason: RetryReason; at: number } | null;
  message: string | null;
}

export const INITIAL_STATE: PlayState = {
  phase: "connecting",
  mode: "watch",
  channels: NO_CHANNELS,
  viewers: null,
  maxViewers: null,
  endsAt: null,
  watchOnlyNotice: false,
  retry: null,
  message: null,
};

/** Close codes from the share-link contract. */
export const CLOSE = {
  NOT_FOUND: 4404,
  ENDED: 4410,
  REVOKED: 4411,
  FULL: 4429,
  RATE_LIMITED: 4430,
  FORBIDDEN: 4403,
  UNAVAILABLE: 4503,
} as const;

/** What a close code means for the page: a final phase, or a retry. */
export function closeOutcome(code: number): { phase: Phase; retry?: RetryReason } {
  switch (code) {
    case CLOSE.NOT_FOUND:
      return { phase: "not_found" };
    case CLOSE.ENDED:
      return { phase: "ended" };
    case CLOSE.REVOKED:
      return { phase: "revoked" };
    case CLOSE.FULL:
      return { phase: "full" };
    case CLOSE.FORBIDDEN:
      return { phase: "forbidden" };
    case CLOSE.RATE_LIMITED:
      return { phase: "retrying", retry: "rate_limited" };
    case CLOSE.UNAVAILABLE:
      return { phase: "retrying", retry: "unavailable" };
    default:
      // A network drop (1006), a server restart (1001, 1012) or anything else.
      return { phase: "retrying", retry: "lost" };
  }
}

/** The contract says to wait 5 s after 4503; drops back off from there. */
export const RETRY_FIRST_MS = 5_000;
export const RETRY_MAX_MS = 30_000;
/** After too many joins from this network: "retry after a minute". */
export const RATE_LIMIT_MS = 60_000;

export function retryDelay(attempt: number, reason: RetryReason = "unavailable"): number {
  if (reason === "rate_limited") return RATE_LIMIT_MS;
  return Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempt), RETRY_MAX_MS);
}

/** The parts of WebSocket the client uses. */
export interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface PlayDeps {
  apiUrl: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openSocket: (url: string) => SocketLike;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
}

const OPEN = 1;

export function streamUrl(apiUrl: string, token: string): string {
  return `${apiUrl.replace(/^http/, "ws")}/play/${encodeURIComponent(token)}/stream`;
}

export function infoUrl(apiUrl: string, token: string): string {
  return `${apiUrl}/play/${encodeURIComponent(token)}`;
}

// ── output channels ─────────────────────────────────────────────────────────

/** What an output channel's messages build up; panels read it after a change. */
export interface ChannelOutput {
  /** Take one payload (the bytes after the channel id). True if something changed. */
  apply(payload: Uint8Array): boolean;
}

export class FramebufferOutput implements ChannelOutput {
  readonly framebuffer: Framebuffer;
  constructor(readonly channel: FramebufferChannel) {
    this.framebuffer = new Framebuffer(channel);
  }
  apply(payload: Uint8Array): boolean {
    try {
      return this.framebuffer.apply(decodeFrame(payload, this.channel));
    } catch (err) {
      if (err instanceof FrameError) return false; // the next full frame repairs the picture
      throw err;
    }
  }
}

/** One decoder per output channel type. `keys` is input only, so it has none. */
const OUTPUT_DECODERS: { [T in KnownChannel["type"]]?: (c: Extract<KnownChannel, { type: T }>) => ChannelOutput } = {
  framebuffer: (c) => new FramebufferOutput(c),
};

function decoderFor(c: KnownChannel): ChannelOutput | null {
  const make = OUTPUT_DECODERS[c.type] as ((c: KnownChannel) => ChannelOutput) | undefined;
  return make ? make(c) : null;
}

// ── the client ──────────────────────────────────────────────────────────────

interface PlayInfo {
  status?: string;
  mode?: ShareMode;
  channels?: unknown;
  ends_at?: string | null;
  viewers?: number;
  max_viewers?: number;
}

/** The `reason` of a 410 `share_ended`: `{"detail": {"error", "reason", "message"}}`. */
async function endedReason(resp: Response): Promise<"revoked" | "ended"> {
  try {
    const body = await resp.json();
    return body?.detail?.reason === "revoked" ? "revoked" : "ended";
  } catch {
    return "ended";
  }
}

function isMode(m: unknown): m is ShareMode {
  return m === "watch" || m === "play";
}

type Listener = (output: ChannelOutput) => void;

export class PlayClient {
  state: PlayState = INITIAL_STATE;

  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private attempt = 0;
  private stopped = false;
  private readonly held = new Set<number>();
  private readonly outputs = new Map<number, { channel: KnownChannel; output: ChannelOutput }>();
  private readonly listeners = new Map<number, Set<Listener>>();

  constructor(
    private readonly token: string,
    private readonly deps: PlayDeps,
    private readonly onState: (s: PlayState) => void,
  ) {}

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  /** Leave the page: release keys, close the socket, cancel any retry. */
  stop(): void {
    this.releaseAll();
    this.stopped = true;
    this.cancelTimer();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = null;
      s.close(1000, "viewer left");
    }
  }

  /** Try again now, from a final "full" or "error" state or while waiting to retry. */
  retryNow(): void {
    this.cancelTimer();
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  /** The decoded output of a channel, if it is an output channel this page knows. */
  output(channelId: number): ChannelOutput | undefined {
    return this.outputs.get(channelId)?.output;
  }

  /** Be told whenever a channel's output changes. Returns the unsubscribe. */
  subscribe(channelId: number, fn: Listener): () => void {
    let set = this.listeners.get(channelId);
    if (!set) this.listeners.set(channelId, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  /** The `keys` channel, if the link has one. */
  get keysChannel(): number | null {
    return firstOfType(this.state.channels, "keys")?.id ?? null;
  }

  /** Press or release a key on the keys channel. Repeats of a held key are not sent. True if sent. */
  key(code: number, down: boolean): boolean {
    const channel = this.keysChannel;
    if (channel === null) return false;
    if (down ? this.held.has(code) : !this.held.has(code)) return false;
    if (down) this.held.add(code);
    else this.held.delete(code);
    return this.send({ type: "input", channel, key: code, down });
  }

  /** Release every held key in one message (blur, hidden tab, leaving). */
  releaseAll(): void {
    const channel = this.keysChannel;
    if (this.held.size === 0 || channel === null) return;
    this.held.clear();
    this.send({ type: "release_all", channel });
  }

  get heldKeys(): ReadonlySet<number> {
    return this.held;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private set(patch: Partial<PlayState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }

  private send(msg: object): boolean {
    const s = this.socket;
    if (!s || s.readyState !== OPEN || this.state.mode !== "play") return false;
    s.send(JSON.stringify(msg));
    return true;
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleRetry(reason: RetryReason): void {
    if (this.stopped) return;
    const ms = retryDelay(this.attempt++, reason);
    this.held.clear();
    this.set({ phase: "retrying", retry: { reason, at: this.deps.now() + ms } });
    this.cancelTimer();
    this.timer = this.deps.setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, ms);
  }

  private finish(phase: Phase, message: string | null = null): void {
    this.stopped = true;
    this.cancelTimer();
    this.held.clear();
    this.set({ phase, retry: null, message });
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.set({ phase: "connecting", retry: null, message: null });

    let resp: Response;
    try {
      resp = await this.deps.fetch(infoUrl(this.deps.apiUrl, this.token), {
        credentials: "omit",
        cache: "no-store",
      });
    } catch {
      this.scheduleRetry("lost");
      return;
    }
    if (this.stopped) return;
    if (resp.status === 404) return this.finish("not_found");
    if (resp.status === 410) return this.finish(await endedReason(resp));
    if (resp.status === 429) return this.scheduleRetry("rate_limited");
    if (resp.status >= 500) return this.scheduleRetry("unavailable");
    if (!resp.ok) return this.finish("error", `The server answered ${resp.status}.`);

    let info: PlayInfo;
    try {
      info = (await resp.json()) as PlayInfo;
    } catch {
      return this.finish("error", "The server sent something this page does not understand.");
    }
    if (this.stopped) return;
    this.applyInfo(info);
    this.open();
  }

  private applyInfo(m: PlayInfo): void {
    const patch: Partial<PlayState> = {};
    if (m.channels !== undefined) {
      patch.channels = parseChannels(m.channels);
      this.syncOutputs(patch.channels);
    }
    if (isMode(m.mode)) patch.mode = m.mode;
    if (typeof m.viewers === "number") patch.viewers = m.viewers;
    if (typeof m.max_viewers === "number") patch.maxViewers = m.max_viewers;
    if (m.ends_at !== undefined) patch.endsAt = m.ends_at ?? null;
    this.set(patch);
  }

  /** Keep a decoder per output channel; an unchanged channel keeps its picture. */
  private syncOutputs(list: ChannelList): void {
    const ids = new Set<number>();
    for (const c of list.known) {
      ids.add(c.id);
      const have = this.outputs.get(c.id);
      if (have && sameChannel(have.channel, c)) continue;
      const output = decoderFor(c);
      if (output) this.outputs.set(c.id, { channel: c, output });
      else this.outputs.delete(c.id);
    }
    for (const id of [...this.outputs.keys()]) if (!ids.has(id)) this.outputs.delete(id);
  }

  private open(): void {
    let s: SocketLike;
    try {
      s = this.deps.openSocket(streamUrl(this.deps.apiUrl, this.token));
    } catch {
      this.scheduleRetry("lost");
      return;
    }
    s.binaryType = "arraybuffer";
    this.socket = s;
    s.onmessage = (ev) => this.onMessage(ev.data);
    s.onerror = () => {
      // A close event always follows; the close code decides what happens.
    };
    s.onclose = (ev) => {
      if (this.socket !== s) return;
      this.socket = null;
      const out = closeOutcome(ev.code);
      if (out.retry) this.scheduleRetry(out.retry);
      else this.finish(out.phase);
    };
  }

  private onMessage(data: unknown): void {
    if (typeof data === "string") {
      this.onText(data);
      return;
    }
    if (!(data instanceof ArrayBuffer || data instanceof Uint8Array)) return;
    const msg = splitMessage(data);
    if (!msg) return;
    // A channel this page doesn't know (or an input-only one) has no decoder: ignored.
    const out = this.outputs.get(msg.channel)?.output;
    if (!out || !out.apply(msg.payload)) return;
    for (const fn of this.listeners.get(msg.channel) ?? []) fn(out);
  }

  private onText(text: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    switch (m.type) {
      case "hello":
        this.attempt = 0;
        this.applyInfo(m as PlayInfo);
        this.set({ phase: "live", retry: null, message: null });
        break;
      case "viewers":
        if (typeof m.n === "number") this.set({ viewers: m.n });
        break;
      case "mode":
        if (isMode(m.mode)) {
          // The server releases held keys when play is switched off; forget ours too.
          if (m.mode === "watch") this.held.clear();
          this.set({ mode: m.mode, watchOnlyNotice: m.mode === "watch" && this.state.watchOnlyNotice });
        }
        break;
      case "error":
        if (m.error === "watch_only") {
          this.held.clear();
          this.set({ mode: "watch", watchOnlyNotice: true });
        }
        break;
      // Anything else (a newer message type) is ignored.
    }
  }
}

/** The browser's own fetch, WebSocket and timers. */
export function browserDeps(apiUrl: string): PlayDeps {
  return {
    apiUrl,
    fetch: (url, init) => fetch(url, init),
    openSocket: (url) => new WebSocket(url) as unknown as SocketLike,
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
    now: () => Date.now(),
  };
}

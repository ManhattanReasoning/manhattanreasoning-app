// The public play page's connection: `GET /play/{token}`, then the
// `WS /play/{token}/stream` socket, as a small state machine. No React and no
// globals here (fetch, WebSocket and timers are passed in) so tests can drive
// every close code with a fake socket.
//
// Binary messages start with a channel id and a payload kind. Each board ->
// viewer channel gets a decoder by its kind (region or fifo out), and panels
// subscribe to it by id. Input goes out as
// `{"type":"input","channel":N,"values":{...}}`, by field name.

import type { ShareMode } from "../api";
import {
  channelKey,
  isKeysInput,
  NO_CHANNELS,
  parseChannels,
  type Channel,
  type ChannelList,
  type FifoChannel,
  type InputChannel,
  type RegionChannel,
} from "./channels";
import { decodeFifo, decodeRegion, FifoTally, FrameError, RegionBuffer, splitMessage } from "./frames";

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

export type RetryReason = "unavailable" | "lost" | "rate_limited" | "changed";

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
  /** The channels changed: reconnect now. (4409 means something else on the owner's stream; here it is just unknown.) */
  CHANGED: 4205,
  ENDED: 4410,
  REVOKED: 4411,
  FULL: 4429,
  RATE_LIMITED: 4430,
  FORBIDDEN: 4403,
  UNAVAILABLE: 4503,
  RESTARTING: 1012,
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
    case CLOSE.CHANGED:
      return { phase: "retrying", retry: "changed" };
    case CLOSE.RATE_LIMITED:
      return { phase: "retrying", retry: "rate_limited" };
    case CLOSE.UNAVAILABLE:
      return { phase: "retrying", retry: "unavailable" };
    default:
      // A server restart (1012), a network drop (1006) or anything else.
      return { phase: "retrying", retry: "lost" };
  }
}

/** The contract says to wait 5 s after 4503 or 1012; retries back off from there. */
export const RETRY_FIRST_MS = 5_000;
export const RETRY_MAX_MS = 30_000;
/** After too many joins from this network: "retry after a minute". */
export const RATE_LIMIT_MS = 60_000;
/** 4205 means "reconnect now", but a link that keeps changing gets the normal backoff. */
export const CHANGED_AT_ONCE = 3;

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

// ── board -> viewer channels ────────────────────────────────────────────────

/** What a channel's messages build up; panels read it after a change. */
export interface ChannelOutput {
  /** Take one payload (kind and body after the channel id). True if something changed. */
  apply(kind: number, body: Uint8Array): boolean;
}

export class RegionOutput implements ChannelOutput {
  readonly buffer: RegionBuffer;
  constructor(readonly channel: RegionChannel) {
    this.buffer = new RegionBuffer(channel);
  }
  apply(kind: number, body: Uint8Array): boolean {
    try {
      return this.buffer.apply(decodeRegion(kind, body, this.channel));
    } catch (err) {
      if (err instanceof FrameError) return false; // the next full message repairs it
      throw err;
    }
  }
}

export class FifoOutput implements ChannelOutput {
  readonly tally: FifoTally;
  constructor(readonly channel: FifoChannel) {
    this.tally = new FifoTally(channel.word_bytes);
  }
  apply(kind: number, body: Uint8Array): boolean {
    try {
      return this.tally.apply(decodeFifo(kind, body));
    } catch (err) {
      if (err instanceof FrameError) return false;
      throw err;
    }
  }
}

/** One decoder per board -> viewer kind. Inputs and fifos in send nothing to viewers. */
function decoderFor(c: Channel): ChannelOutput | null {
  if (c.kind === "region") return new RegionOutput(c);
  if (c.kind === "fifo" && c.direction === "out") return new FifoOutput(c);
  return null;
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
  /** 4205s in a row without getting live in between. */
  private changedStreak = 0;
  private stopped = false;
  /** Keys held down, per `keys` input channel. */
  private readonly held = new Map<number, Set<number>>();
  private readonly outputs = new Map<number, { key: string; output: ChannelOutput }>();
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

  /** The decoded output of a board -> viewer channel this page knows. */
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

  /** Can input be sent now: live, in play mode. */
  get canSend(): boolean {
    return this.state.mode === "play" && this.socket?.readyState === OPEN;
  }

  private channel(id: number): Channel | undefined {
    return this.state.channels.known.find((c) => c.id === id);
  }

  /**
   * Send an input channel's values by field name. Unknown fields are left
   * out, and each value is clamped to its field's range (the server clamps
   * too); a value that isn't a number stops the whole message. True if sent.
   */
  input(channelId: number, values: Record<string, number>): boolean {
    const c = this.channel(channelId);
    if (!c || c.kind !== "input") return false;
    const clamped = clampValues(c, values);
    if (!clamped) return false;
    return this.send({ type: "input", channel: channelId, values: clamped });
  }

  /** Press or release a key on a `keys` input. Repeats of a held key are not sent. True if sent. */
  key(channelId: number, code: number, down: boolean): boolean {
    const c = this.channel(channelId);
    if (!c || !isKeysInput(c) || !this.canSend) return false;
    const range = c.fields.find((f) => f.name === "key")!;
    if (code < range.min || code > range.max) return false;
    let held = this.held.get(channelId);
    if (!held) this.held.set(channelId, (held = new Set()));
    if (down ? held.has(code) : !held.has(code)) return false;
    if (down) held.add(code);
    else held.delete(code);
    return this.send({ type: "input", channel: channelId, values: { key: code, down: down ? 1 : 0 } });
  }

  /** Release every held key, one message per keys channel (blur, hidden tab, leaving). */
  releaseAll(): void {
    for (const [channel, held] of this.held) {
      if (held.size === 0) continue;
      held.clear();
      this.send({ type: "release_all", channel });
    }
  }

  /** Keys held on a channel (all channels when none is given). */
  heldKeys(channelId?: number): ReadonlySet<number> {
    if (channelId !== undefined) return this.held.get(channelId) ?? new Set();
    return new Set([...this.held.values()].flatMap((s) => [...s]));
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

  private forgetKeys(): void {
    this.held.clear();
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleRetry(reason: RetryReason): void {
    if (this.stopped) return;
    this.forgetKeys();
    if (reason === "changed" && ++this.changedStreak <= CHANGED_AT_ONCE) {
      // "Reconnect now": no wait, and the panels stay up meanwhile.
      this.cancelTimer();
      void this.connect();
      return;
    }
    const ms = retryDelay(this.attempt++, reason);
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
    this.forgetKeys();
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

  /** Keep a decoder per board -> viewer channel; an unchanged channel keeps what it holds. */
  private syncOutputs(list: ChannelList): void {
    const ids = new Set<number>();
    for (const c of list.known) {
      ids.add(c.id);
      const key = channelKey(c);
      if (this.outputs.get(c.id)?.key === key) continue;
      const output = decoderFor(c);
      if (output) this.outputs.set(c.id, { key, output });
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
    // A channel this page doesn't know, or a viewer -> board one, has no decoder: ignored.
    const out = this.outputs.get(msg.channel)?.output;
    if (!out || !out.apply(msg.kind, msg.body)) return;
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
        this.changedStreak = 0;
        this.applyInfo(m as PlayInfo);
        this.set({ phase: "live", retry: null, message: null });
        break;
      case "viewers":
        if (typeof m.n === "number") this.set({ viewers: m.n });
        break;
      case "mode":
        if (isMode(m.mode)) {
          // The server releases held keys when play is switched off; forget ours too.
          if (m.mode === "watch") this.forgetKeys();
          this.set({ mode: m.mode, watchOnlyNotice: m.mode === "watch" && this.state.watchOnlyNotice });
        }
        break;
      case "error":
        if (m.error === "watch_only") {
          this.forgetKeys();
          this.set({ mode: "watch", watchOnlyNotice: true });
        }
        break;
      // Anything else (`state`, `turn`, or something newer) is ignored for now.
    }
  }
}

/** Keep only an input's own fields, each clamped to its range and rounded to an integer. */
/**
 * Keep only an input's own fields, each clamped to its range and rounded to
 * an integer. Null when one of its fields has a value that isn't a number:
 * the server drops such a message whole, so it isn't sent at all.
 */
export function clampValues(c: InputChannel, values: Record<string, unknown>): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const f of c.fields) {
    if (!(f.name in values)) continue;
    const v = values[f.name];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    out[f.name] = Math.min(f.max, Math.max(f.min, Math.round(v)));
  }
  return out;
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

// The public play page's connection: `GET /play/{token}`, then the
// `WS /play/{token}/stream` socket, as a small state machine. No React and no
// globals here (fetch, WebSocket and timers are passed in) so tests can drive
// every close code with a fake socket.

import type { ShareMode } from "../api";
import { decodeFrame, Framebuffer, FrameError, type Geometry } from "./frames";

export type { ShareMode };

export type Phase =
  /** Asking about the link or opening the stream. */
  | "connecting"
  /** The stream is open. */
  | "live"
  /** The board or the connection dropped; reconnecting by itself. */
  | "retrying"
  /** The session behind the link is over. */
  | "ended"
  /** The owner turned the link off. */
  | "revoked"
  /** Too many viewers, or too many joins from this network. */
  | "full"
  /** No such link. */
  | "not_found"
  /** The stream refused this page's origin. */
  | "forbidden"
  /** Something unexpected; `message` says what. */
  | "error";

export interface PlayState {
  phase: Phase;
  mode: ShareMode;
  geometry: Geometry | null;
  viewers: number | null;
  maxViewers: number | null;
  endsAt: string | null;
  /** The server said keys are ignored because the link is watch-only. */
  watchOnlyNotice: boolean;
  /** While retrying: why, and when the next attempt starts (ms since epoch). */
  retry: { reason: "unavailable" | "lost"; at: number } | null;
  message: string | null;
}

export const INITIAL_STATE: PlayState = {
  phase: "connecting",
  mode: "watch",
  geometry: null,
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
  FORBIDDEN: 4403,
  UNAVAILABLE: 4503,
} as const;

/** What a close code means for the page: a final phase, or a retry. */
export function closeOutcome(code: number): { phase: Phase; retry?: "unavailable" | "lost" } {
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

export function retryDelay(attempt: number): number {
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

interface PlayInfo {
  status?: string;
  mode?: ShareMode;
  width: number;
  height: number;
  page_bytes: number;
  pages?: number;
  ends_at?: string | null;
  viewers?: number;
  max_viewers?: number;
}

/** The `reason` of a 410 `share_ended`, wherever the server put it. */
async function endedReason(resp: Response): Promise<"revoked" | "ended"> {
  try {
    const body = await resp.json();
    const reason = body?.detail?.reason ?? body?.reason;
    return reason === "revoked" ? "revoked" : "ended";
  } catch {
    return "ended";
  }
}

function isMode(m: unknown): m is ShareMode {
  return m === "watch" || m === "play";
}

function geometryOf(m: { width?: unknown; height?: unknown; page_bytes?: unknown }): Geometry | null {
  const { width, height, page_bytes } = m;
  if (typeof width !== "number" || typeof height !== "number" || typeof page_bytes !== "number") return null;
  if (!(width > 0 && height > 0 && page_bytes > 0)) return null;
  return { width, height, page_bytes };
}

const sameGeometry = (a: Geometry | null, b: Geometry | null) =>
  !!a && !!b && a.width === b.width && a.height === b.height && a.page_bytes === b.page_bytes;

export class PlayClient {
  state: PlayState = INITIAL_STATE;
  framebuffer: Framebuffer | null = null;

  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private attempt = 0;
  private stopped = false;
  private readonly held = new Set<number>();

  constructor(
    private readonly token: string,
    private readonly deps: PlayDeps,
    private readonly onState: (s: PlayState) => void,
    private readonly onFrame: (fb: Framebuffer) => void,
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

  /** Press or release a key. Repeats of a held key are not sent. True if sent. */
  key(code: number, down: boolean): boolean {
    if (down ? this.held.has(code) : !this.held.has(code)) return false;
    if (down) this.held.add(code);
    else this.held.delete(code);
    return this.send({ type: "key", key: code, down });
  }

  /** Release every held key (the picture lost focus). */
  releaseAll(): void {
    for (const code of [...this.held]) this.key(code, false);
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

  private scheduleRetry(reason: "unavailable" | "lost"): void {
    if (this.stopped) return;
    const ms = retryDelay(this.attempt++);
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
    if (resp.status === 429) return this.finish("full");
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

  private applyInfo(m: Partial<PlayInfo> & { n?: number }): void {
    const g = geometryOf(m);
    const patch: Partial<PlayState> = {};
    if (g && !sameGeometry(g, this.state.geometry)) {
      patch.geometry = g;
      this.framebuffer = new Framebuffer(g);
    }
    if (isMode(m.mode)) patch.mode = m.mode;
    if (typeof m.viewers === "number") patch.viewers = m.viewers;
    if (typeof m.max_viewers === "number") patch.maxViewers = m.max_viewers;
    if (m.ends_at !== undefined) patch.endsAt = m.ends_at ?? null;
    this.set(patch);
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
    const fb = this.framebuffer;
    const g = this.state.geometry;
    if (!fb || !g) return;
    try {
      if (fb.apply(decodeFrame(data, g))) this.onFrame(fb);
    } catch (err) {
      if (!(err instanceof FrameError)) throw err;
      // A malformed frame is dropped; the next full frame repairs the picture.
    }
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
        this.applyInfo(m as Partial<PlayInfo>);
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

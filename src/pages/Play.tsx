// The public page behind a share link (`/#/play/<token>`). No sign-in: anyone
// with the link watches the design's framebuffer, and plays it when the owner
// allows. Painting and key capture follow the SDK's local live viewer.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { API_URL } from "../api";
import { Logo } from "../components/Bits";
import {
  browserDeps,
  INITIAL_STATE,
  PlayClient,
  type PlayDeps,
  type PlayState,
} from "../play/client";
import { keyCode, toRgba, type Framebuffer } from "../play/frames";

/** How much bigger than the design's own pixels the picture may be drawn. */
const MAX_SCALE = 5;

/** The words under (or over) the picture for a state. Exported for tests. */
export function phaseText(s: PlayState, now: number): { title: string; detail?: string } | null {
  switch (s.phase) {
    case "connecting":
      return { title: "Connecting…" };
    case "live":
      return null;
    case "retrying": {
      const secs = s.retry ? Math.max(0, Math.ceil((s.retry.at - now) / 1000)) : 0;
      const when = secs > 0 ? `Trying again in ${secs}s.` : "Trying again…";
      return s.retry?.reason === "unavailable"
        ? { title: "The board is not answering right now.", detail: when }
        : { title: "The connection dropped.", detail: when };
    }
    case "ended":
      return { title: "This game has ended.", detail: "The session behind this link is over." };
    case "revoked":
      return { title: "The owner stopped sharing this game." };
    case "full":
      return {
        title: "This link is full right now.",
        detail: "Too many people are watching, or too many joined from your network in the last minute.",
      };
    case "not_found":
      return { title: "There is no game at this link.", detail: "Check that you copied the whole address." };
    case "forbidden":
      return { title: "This stream can't be opened from this page's address." };
    case "error":
      return { title: "Something went wrong.", detail: s.message ?? undefined };
  }
}

export function viewersText(s: PlayState): string | null {
  if (s.viewers == null) return null;
  return s.viewers === 1 ? "1 viewer" : `${s.viewers} viewers`;
}

export function endsText(s: PlayState): string | null {
  if (!s.endsAt) return null;
  const t = new Date(s.endsAt);
  if (Number.isNaN(t.getTime())) return null;
  return `Ends at ${t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/** The hint under the picture in play mode. */
export function playHint(s: PlayState, focused: boolean): string | null {
  if (s.phase !== "live") return null;
  if (s.mode !== "play") {
    return s.watchOnlyNotice ? "Watch only: the owner has not turned on playing." : "Watch only.";
  }
  return focused
    ? "Playing: your keys go to the game. Click outside the picture to stop."
    : "Click the picture to play.";
}

const canRetryByHand = (s: PlayState) => s.phase === "full" || s.phase === "error" || s.phase === "retrying";

/** Everything but the canvas's pixels, given a state. Rendered by tests. */
export function PlayView({
  state,
  now,
  focused,
  canvas,
  onRetry,
}: {
  state: PlayState;
  now: number;
  focused: boolean;
  canvas: ReactNode;
  onRetry: () => void;
}) {
  const text = phaseText(state, now);
  const hint = playHint(state, focused);
  const viewers = viewersText(state);
  const ends = endsText(state);
  const g = state.geometry;
  return (
    <div className="play-page">
      <header className="play-top">
        <Link to="/" aria-label="Manhattan Reasoning">
          <Logo />
        </Link>
        <span className="play-title">Shared game</span>
        <span className="spacer" />
        {state.phase === "live" ? (
          <span className={`play-mode play-mode-${state.mode}`}>{state.mode === "play" ? "Anyone can play" : "Watching"}</span>
        ) : null}
      </header>
      <main className="play-main" id="main">
        <div
          className={"play-frame" + (state.phase === "live" ? "" : " play-frame-dim")}
          style={g ? { maxWidth: `${g.width * MAX_SCALE}px`, aspectRatio: `${g.width} / ${g.height}` } : undefined}
        >
          {canvas}
          {text ? (
            <div className="play-overlay" role="status" aria-live="polite">
              <p className="play-overlay-title">{text.title}</p>
              {text.detail ? <p className="play-overlay-detail">{text.detail}</p> : null}
              {canRetryByHand(state) ? (
                <button type="button" className="btn btn-on-dark" onClick={onRetry}>
                  Try again now
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <p className="play-meta">
          {viewers ? <span>{viewers}</span> : null}
          {ends ? <span>{ends}</span> : null}
        </p>
        {hint ? <p className="play-hint">{hint}</p> : null}
      </main>
    </div>
  );
}

function paint(canvas: HTMLCanvasElement, fb: Framebuffer, cache: { img: ImageData | null }) {
  const { width, height } = fb.geometry;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!cache.img || cache.img.width !== width || cache.img.height !== height) {
    cache.img = ctx.createImageData(width, height);
  }
  toRgba(fb.pixels, new Uint32Array(cache.img.data.buffer));
  ctx.putImageData(cache.img, 0, 0);
}

/** Dev only: `/#/play/dev-mock` plays a made-up stream with no server (see src/dev/mockPlay.ts). */
async function depsFor(token: string): Promise<PlayDeps> {
  if (import.meta.env.DEV && token === "dev-mock") {
    const { mockPlayDeps } = await import("../dev/mockPlay");
    return mockPlayDeps();
  }
  return browserDeps(API_URL);
}

export function PlayPage() {
  const { token = "" } = useParams();
  const [state, setState] = useState<PlayState>(INITIAL_STATE);
  const [focused, setFocused] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const clientRef = useRef<PlayClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    const cache = { img: null as ImageData | null };
    let client: PlayClient | null = null;
    void depsFor(token).then((deps) => {
      if (cancelled) return;
      client = new PlayClient(token, deps, setState, (fb) => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          if (canvasRef.current) paint(canvasRef.current, fb, cache);
        });
      });
      clientRef.current = client;
      client.start();
    });
    const hidden = () => {
      if (document.visibilityState === "hidden") clientRef.current?.releaseAll();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", hidden);
      client?.stop();
      clientRef.current = null;
    };
  }, [token]);

  // A ticking clock only while a retry countdown is on screen.
  useEffect(() => {
    if (state.phase !== "retrying") return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => window.clearInterval(t);
  }, [state.phase]);

  useEffect(() => {
    document.title = "Shared game · Manhattan Reasoning";
  }, []);

  const playing = state.phase === "live" && state.mode === "play";

  const onKey = (down: boolean) => (e: KeyboardEvent<HTMLCanvasElement>) => {
    const client = clientRef.current;
    if (!client || !playing) return;
    // Browser shortcuts stay the browser's; Shift-Tab still moves focus away.
    if (down && (e.ctrlKey || e.metaKey || e.altKey)) return;
    if (e.key === "Tab" && e.shiftKey) return;
    const code = keyCode(e.key);
    if (code === null) return;
    e.preventDefault();
    client.key(code, down);
  };

  const g = state.geometry;
  const canvas = (
    <canvas
      ref={canvasRef}
      className="play-canvas"
      width={g?.width ?? 160}
      height={g?.height ?? 120}
      tabIndex={playing ? 0 : -1}
      aria-label={playing ? "The game. Click, then use your keyboard to play." : "The game's picture."}
      onKeyDown={onKey(true)}
      onKeyUp={onKey(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        clientRef.current?.releaseAll();
      }}
      onPointerDown={(e) => {
        if (playing) e.currentTarget.focus();
      }}
    />
  );

  return (
    <PlayView
      state={state}
      now={now}
      focused={focused && playing}
      canvas={canvas}
      onRetry={() => clientRef.current?.retryNow()}
    />
  );
}

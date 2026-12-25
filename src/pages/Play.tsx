// The public page behind a share link (`/#/play/<token>`). No sign-in: anyone
// with the link gets the design's channels (for a game, its picture, and its
// keyboard when the owner allows playing). The page is assembled from the
// link's channel list by kind and view (src/play/panels); painting and key
// capture follow the SDK's local live viewer.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { API_URL } from "../api";
import { Logo } from "../components/Bits";
import { isInbound } from "../play/channels";
import { browserDeps, INITIAL_STATE, PlayClient, type PlayDeps, type PlayState } from "../play/client";
import { planPanels, type PanelPlan } from "../play/panels";

/** The words over the stage for a state. Exported for tests. */
export function phaseText(s: PlayState, now: number): { title: string; detail?: string } | null {
  switch (s.phase) {
    case "connecting":
      return { title: "Connecting…" };
    case "live":
      return null;
    case "retrying": {
      const secs = s.retry ? Math.max(0, Math.ceil((s.retry.at - now) / 1000)) : 0;
      const when = secs > 0 ? `Trying again in ${secs}s.` : "Trying again…";
      switch (s.retry?.reason) {
        case "unavailable":
          return { title: "The board is not answering right now.", detail: when };
        case "rate_limited":
          return { title: "Too many people joined from your network just now.", detail: when };
        case "changed":
          return { title: "The link changed.", detail: when };
        default:
          return { title: "The connection dropped.", detail: when };
      }
    }
    case "ended":
      return { title: "This game has ended.", detail: "The session behind this link is over." };
    case "revoked":
      return { title: "The owner stopped sharing this game." };
    case "full":
      return { title: "This link is full right now.", detail: "Too many people are watching. Try again in a while." };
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

/** The hint under the stage. */
export function playHint(s: PlayState, plan: PanelPlan, focused: boolean): string | null {
  if (s.phase !== "live") return null;
  const hasInput = s.channels.known.some(isInbound);
  if (!plan.playable) {
    if (s.watchOnlyNotice) return "Watch only: the owner has not turned on playing.";
    return hasInput ? "Watch only." : null;
  }
  if (focused) return "Playing: your keys go to the game. Click outside to stop.";
  if (plan.keyboard === "picture") return "Click the picture to play.";
  if (plan.keyboard === "pad") return "Click the keyboard pad to play.";
  return "Use the controls to play.";
}

export function unknownNote(plan: PanelPlan): string | null {
  const n = plan.unknown.length;
  if (n === 0) return null;
  return n === 1
    ? "This link has a channel of a kind this page can't show yet."
    : `This link has ${n} channels of a kind this page can't show yet.`;
}

const canRetryByHand = (s: PlayState) => s.phase === "full" || s.phase === "error" || s.phase === "retrying";

/** The page around the panels, given a state. Rendered by tests. */
export function PlayView({
  state,
  plan,
  now,
  focused,
  panels,
  onRetry,
}: {
  state: PlayState;
  plan: PanelPlan;
  now: number;
  focused: boolean;
  panels: ReactNode;
  onRetry: () => void;
}) {
  const text = phaseText(state, now);
  const hint = playHint(state, plan, focused);
  const viewers = viewersText(state);
  const ends = endsText(state);
  const note = unknownNote(plan);
  const empty = plan.panels.length === 0;
  return (
    <div className="play-page">
      <header className="play-top">
        <Link to="/" aria-label="Manhattan Reasoning">
          <Logo />
        </Link>
        <span className="play-title">Shared game</span>
        <span className="spacer" />
        {state.phase === "live" ? (
          <span className={`play-mode play-mode-${plan.playable ? "play" : "watch"}`}>
            {plan.playable ? "Anyone can play" : "Watching"}
          </span>
        ) : null}
      </header>
      <main className="play-main" id="main">
        <div className={"play-stage" + (state.phase === "live" ? "" : " play-stage-dim") + (empty ? " play-stage-empty" : "")}>
          {panels}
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
        {note ? <p className="play-note">{note}</p> : null}
        {state.phase === "live" && empty && !note ? <p className="play-note">This link has nothing to show.</p> : null}
      </main>
    </div>
  );
}

/** Dev only: `/#/play/dev-mock` plays a made-up stream with no server (see src/dev/mockPlay.ts). */
async function depsFor(token: string): Promise<PlayDeps> {
  if (import.meta.env.DEV && token.startsWith("dev-mock")) {
    const { mockPlayDeps } = await import("../dev/mockPlay");
    return mockPlayDeps(token);
  }
  return browserDeps(API_URL);
}

export function PlayPage() {
  const { token = "" } = useParams();
  const [state, setState] = useState<PlayState>(INITIAL_STATE);
  const [client, setClient] = useState<PlayClient | null>(null);
  const [focused, setFocused] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const clientRef = useRef<PlayClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    let c: PlayClient | null = null;
    void depsFor(token).then((deps) => {
      if (cancelled) return;
      c = new PlayClient(token, deps, setState);
      clientRef.current = c;
      setClient(c);
      c.start();
    });
    const hidden = () => {
      if (document.visibilityState === "hidden") clientRef.current?.releaseAll();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", hidden);
      c?.stop();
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

  const plan = planPanels(state.channels, state.mode);
  const live = state.phase === "live";
  const panels = plan.panels.map(({ channel, key, Component, keys }) => (
    <Component
      key={key}
      channel={channel}
      client={client}
      state={state}
      keys={live ? keys : null}
      playable={plan.playable && live}
      onFocusChange={setFocused}
    />
  ));

  return (
    <PlayView
      state={state}
      plan={plan}
      now={now}
      focused={focused && plan.playable && live}
      panels={panels}
      onRetry={() => clientRef.current?.retryNow()}
    />
  );
}

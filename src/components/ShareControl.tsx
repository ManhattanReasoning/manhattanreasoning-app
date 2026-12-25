// The Share control on a reserved board's row: make a public link to the
// design's live picture, copy it, let viewers play or only watch, turn it off.
// Hidden when the API has no share routes.
import { useRef, useState, type ReactNode, type Ref } from "react";
import { createShare, revokeShare, setShareMode, type ShareLink, type ShareMode } from "../api";
import { canPlay, copyText, loadShare, shareErrorMessage, shareRefreshMs, viewersLine, type ShareState } from "../share";
import { useResource } from "../useResource";

export interface ShareActions {
  onShare: () => void;
  onCopy: () => void;
  onMode: (mode: ShareMode) => void;
  onAskRevoke: () => void;
  onRevoke: () => void;
  onKeep: () => void;
}

/** The control, given its state: rendered by tests. */
export function ShareControlView({
  share,
  busy,
  confirming,
  copied,
  error,
  actions,
  inputRef,
}: {
  share: ShareState | undefined;
  busy: boolean;
  confirming: boolean;
  copied: "yes" | "no" | null;
  error: string | null;
  actions: ShareActions;
  inputRef?: Ref<HTMLInputElement>;
}) {
  if (share === undefined || share === "unsupported") return null;
  const errorLine = error ? (
    <span className="cancel-error" role="alert">
      {error}
    </span>
  ) : null;
  if (share === null) {
    return (
      <div className="share">
        <button type="button" className="btn btn-quiet" onClick={actions.onShare} disabled={busy}>
          {busy ? "Sharing…" : "Share"}
        </button>
        <span className="dim">A public link anyone can watch, no account needed.</span>
        {errorLine}
      </div>
    );
  }
  return <SharedView link={share} busy={busy} confirming={confirming} copied={copied} errorLine={errorLine} actions={actions} inputRef={inputRef} />;
}

function SharedView({
  link,
  busy,
  confirming,
  copied,
  errorLine,
  actions,
  inputRef,
}: {
  link: ShareLink;
  busy: boolean;
  confirming: boolean;
  copied: "yes" | "no" | null;
  errorLine: ReactNode;
  actions: ShareActions;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="share share-on">
      {link.url ? (
        <div className="share-row">
          <input
            ref={inputRef}
            className="share-url"
            type="text"
            readOnly
            value={link.url}
            aria-label="Share link"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button type="button" className="btn btn-quiet" onClick={actions.onCopy}>
            {copied === "yes" ? "Copied" : "Copy link"}
          </button>
          <a className="btn btn-quiet" href={link.url} target="_blank" rel="noopener noreferrer">
            Open
          </a>
        </div>
      ) : (
        <p className="dim">
          The server can no longer show this link's address. Stop sharing, then share again for a new link.
        </p>
      )}
      <div className="share-row">
        <span className="seg-btns" role="radiogroup" aria-label="What viewers can do">
          {(["watch", "play"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={link.mode === m}
              className={"seg-btn" + (link.mode === m ? " seg-btn-on" : "")}
              disabled={busy || link.mode === m || (m === "play" && !canPlay(link))}
              title={m === "play" && !canPlay(link) ? "This design has nothing viewers can play with." : undefined}
              onClick={() => actions.onMode(m)}
            >
              {m === "watch" ? "Watch only" : "Anyone can play"}
            </button>
          ))}
        </span>
        <span className="dim">{viewersLine(link)}</span>
        <span className="spacer" />
        {confirming ? (
          <span className="cancel-confirm" role="group" aria-label="Confirm turning off the link">
            <span>Turn the link off? Everyone watching is disconnected.</span>
            <button type="button" className="btn btn-danger" onClick={actions.onRevoke} disabled={busy}>
              {busy ? "Turning off…" : "Yes, turn off"}
            </button>
            <button type="button" className="btn btn-quiet" onClick={actions.onKeep} disabled={busy}>
              Keep it
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-quiet" onClick={actions.onAskRevoke} disabled={busy}>
            Stop sharing
          </button>
        )}
      </div>
      {copied === "no" ? <span className="dim">Select the link and copy it.</span> : null}
      {errorLine}
    </div>
  );
}

export function ShareControl({ sessionId }: { sessionId: string }) {
  const share = useResource(() => loadShare(sessionId), sessionId, { refreshMs: shareRefreshMs });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(shareErrorMessage(err));
    }
    await share.reload();
    setBusy(false);
  };

  const link = typeof share.data === "object" ? share.data : null;
  const actions: ShareActions = {
    onShare: () => void act(() => createShare(sessionId, "watch")),
    onCopy: () => {
      if (!link?.url) return;
      void copyText(link.url).then((ok) => {
        setCopied(ok ? "yes" : "no");
        if (!ok) inputRef.current?.select();
        window.setTimeout(() => setCopied(null), 2500);
      });
    },
    onMode: (mode) => void act(() => setShareMode(sessionId, mode)),
    onAskRevoke: () => setConfirming(true),
    onRevoke: () =>
      void act(async () => {
        await revokeShare(sessionId);
        setConfirming(false);
      }),
    onKeep: () => setConfirming(false),
  };

  return (
    <ShareControlView
      share={share.data}
      busy={busy}
      confirming={confirming}
      copied={copied}
      error={error}
      actions={actions}
      inputRef={inputRef}
    />
  );
}

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { canConfirm, explainActionError, MAX_REASON, refreshAfterError, runAction, successMessage, successTone, type ActionSpec } from "../adminActions";

// ---- toast: one short message at the bottom of the page after an action ----

type Toast = { text: string; tone: "good" | "warn" };
const ToastContext = createContext<(t: Toast) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.tone === "warn" ? 12000 : 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return (
    <ToastContext.Provider value={setToast}>
      {children}
      <div className="toast-host" role="status" aria-live="polite">
        {toast ? (
          <div className={`toast toast-${toast.tone}`}>
            <span>{toast.text}</span>
            <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => setToast(null)}>
              ×
            </button>
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}

// ---- the confirm dialog ----

/** The dialog as drawn for a given state; `ActionButton` owns the state. Exported for the tests. */
export function ActionDialogView({
  spec,
  reason,
  busy,
  error,
  onReason,
  onConfirm,
  onClose,
}: {
  spec: ActionSpec;
  reason: string;
  busy: boolean;
  error: string | null;
  onReason: (r: string) => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const ok = canConfirm(spec, reason, busy);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => boxRef.current?.focus(), []);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-d`}
        onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}
      >
        <h2 id={`${id}-t`}>{spec.title}</h2>
        <p id={`${id}-d`}>{spec.consequence}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) onConfirm();
          }}
        >
          <label className="modal-label" htmlFor={`${id}-r`}>
            {spec.reasonLabel ?? "Reason"} {spec.reasonRequired ? <span className="req">(required)</span> : <span className="dim">(optional)</span>}
          </label>
          <textarea
            id={`${id}-r`}
            ref={boxRef}
            rows={3}
            maxLength={MAX_REASON}
            value={reason}
            required={spec.reasonRequired}
            aria-required={spec.reasonRequired}
            disabled={busy}
            placeholder="Saved in the audit log and shown on the Activity page."
            onChange={(e) => onReason(e.target.value)}
          />
          <p className="dim small modal-count">
            {reason.trim().length}/{MAX_REASON}
          </p>
          {error ? (
            <p className="modal-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="modal-buttons">
            <button type="button" className="btn btn-quiet" onClick={onClose} disabled={busy}>
              Keep as is
            </button>
            <button type="submit" className={`btn ${spec.restorative ? "btn-primary" : "btn-danger-solid"}`} disabled={!ok} aria-disabled={!ok}>
              {busy ? spec.working : spec.confirm}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * A button for one admin action, or nothing when the action doesn't apply (`spec` null). Opens the
 * confirm dialog; on success shows a toast and calls `onDone` so the page reloads what changed.
 */
export function ActionButton({ spec, onDone, small = true }: { spec: ActionSpec | null; onDone: () => void; small?: boolean }) {
  const toast = useContext(ToastContext);
  // The action as it was when the dialog opened: a refresh behind the dialog (every 15 s on Boards)
  // must not swap in another session or user while the admin is reading it.
  const [open, setOpen] = useState<ActionSpec | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const close = useCallback(() => {
    setOpen(null);
    setReason("");
    setError(null);
  }, []);

  const confirm = async (frozen: ActionSpec) => {
    if (inFlight.current) return; // a second click or Enter while the first is in flight
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await runAction(frozen, reason);
      close();
      toast({ text: successMessage(result), tone: successTone(result) });
      onDone();
    } catch (err) {
      setError(explainActionError(err));
      if (refreshAfterError(err)) onDone();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      {spec ? (
        <button type="button" className={`btn ${spec.restorative ? "btn-quiet" : "btn-danger"} ${small ? "btn-sm" : ""}`} onClick={() => setOpen(spec)}>
          {spec.label}
        </button>
      ) : null}
      {open ? (
        <ActionDialogView
          spec={open}
          reason={reason}
          busy={busy}
          error={error}
          onReason={setReason}
          onConfirm={() => void confirm(open)}
          onClose={close}
        />
      ) : null}
    </>
  );
}

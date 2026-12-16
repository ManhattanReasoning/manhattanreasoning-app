// The boards you hold right now, on Overview: what `mrg status` shows, with a
// Release button and a Share control. Shown only while you hold something. Never says which
// physical board: the API keeps that for admins.
import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, listMySessions, releaseSession, type MySession } from "../api";
import { formatSeconds } from "../format";
import { ShareControl } from "./ShareControl";
import { useResource } from "../useResource";

const REFRESH_MS = 15_000;

/** The 8-character form `mrg` prints and accepts for `--session`. */
export function shortSession(id: string): string {
  return id.slice(0, 8);
}

function secondsBetween(fromIso: string | null, to: number): number | null {
  if (!fromIso) return null;
  const t = Date.parse(fromIso);
  return Number.isFinite(t) ? Math.max(0, Math.round((to - t) / 1000)) : null;
}

function secondsUntil(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : null;
}

/** "ends in 48m 10s if idle (at most 1h 50m)", or just "ends in ..." when both agree. */
export function endsLine(s: MySession, now: number): string {
  const ends = formatSeconds(secondsUntil(s.expires_at, now));
  const max = secondsUntil(s.max_expires_at, now);
  const idle = secondsUntil(s.idle_expires_at, now);
  if (idle != null && max != null && idle < max) {
    return `ends in ${ends} if idle (at most ${formatSeconds(max)})`;
  }
  return `ends in ${ends}`;
}

export function releaseMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return "It had already ended.";
  if (err instanceof Error) return err.message;
  return "That did not work. Try again.";
}

function ReleaseButton({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm" | "working">("idle");
  const [error, setError] = useState<string | null>(null);

  const release = async () => {
    setStep("working");
    setError(null);
    try {
      await releaseSession(sessionId);
    } catch (err) {
      setError(releaseMessage(err));
    }
    setStep("idle");
    onDone();
  };

  return (
    <span className="cancel">
      {step === "idle" ? (
        <button type="button" className="btn btn-quiet" onClick={() => setStep("confirm")}>
          Release
        </button>
      ) : (
        <span className="cancel-confirm" role="group" aria-label="Confirm releasing this board">
          <span>Release it? Your design on it is wiped.</span>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void release()}
            disabled={step === "working"}
          >
            {step === "working" ? "Releasing…" : "Yes, release"}
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => setStep("idle")}
            disabled={step === "working"}
          >
            Keep it
          </button>
        </span>
      )}
      {error ? (
        <span className="cancel-error" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** The panel, given its data: rendered by tests. Nothing when you hold nothing. */
export function ReservedBoardsView({
  sessions,
  limit,
  now,
  onChanged,
}: {
  sessions: MySession[];
  limit: number | null;
  now: number;
  onChanged: () => void;
}) {
  if (sessions.length === 0) return null;
  return (
    <section className="panel reserved" aria-labelledby="reserved-h">
      <h2 id="reserved-h">
        Reserved boards{" "}
        <span className="dim">
          {limit != null ? `${sessions.length} of ${limit}` : sessions.length}
        </span>
      </h2>
      <ul className="reserved-list">
        {sessions.map((s) => (
          <li key={s.session_id} className="reserved-row">
            <div>
              <p>
                <code title={s.session_id}>{shortSession(s.session_id)}</code>{" "}
                <span className="dim">
                  {`held ${formatSeconds(secondsBetween(s.created_at, now))}, ${endsLine(s, now)}`}
                </span>
              </p>
              {s.current_job_id || s.peripherals.length > 0 || s.job_id ? (
                <p className="sub-line">
                  {s.current_job_id ? "Running a job now. " : ""}
                  {s.peripherals.length > 0 ? `Peripherals: ${s.peripherals.join(", ")}. ` : ""}
                  {s.job_id ? (
                    <Link to={`/builds/${encodeURIComponent(s.job_id)}`}>The build on it</Link>
                  ) : null}
                </p>
              ) : null}
              <ShareControl sessionId={s.session_id} />
            </div>
            <ReleaseButton sessionId={s.session_id} onDone={onChanged} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReservedBoards({ limit }: { limit: number | null }) {
  const sessions = useResource(listMySessions, "", { refreshMs: () => REFRESH_MS });
  // Quiet on failure: this panel is extra, and the rest of Overview still works.
  if (!sessions.data) return null;
  return (
    <ReservedBoardsView
      sessions={sessions.data}
      limit={limit}
      now={Date.now()}
      onChanged={() => void sessions.reload()}
    />
  );
}

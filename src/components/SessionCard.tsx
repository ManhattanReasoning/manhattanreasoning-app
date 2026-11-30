import { useEffect, useState } from "react";
import type { MySession } from "../api";
import { formatClock, formatUntil } from "../format";

/** Re-render now and then so "in 12 min" stays true between data refreshes. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

/** True once the end time is the hard limit, which using the board no longer pushes back. */
export const atHardLimit = (s: Pick<MySession, "expires_at" | "max_expires_at">): boolean =>
  s.max_expires_at != null && new Date(s.expires_at).getTime() >= new Date(s.max_expires_at).getTime();

/**
 * You hold a board. Says when it frees itself, what pushes that back, and the hard limit that
 * nothing pushes back, so a long working session is not a surprise. The board is not named.
 * Information only: users cancel builds from the dashboard, they do not release boards.
 */
export function SessionCard({ session }: { session: MySession }) {
  const now = useNow(30000);
  const capped = atHardLimit(session);

  return (
    <section className="card session-card" aria-label="Your board session">
      <div className="card-head">
        <div>
          <div className="card-name">You are holding a board</div>
          <p className="session-line">
            It frees itself <strong>{formatClock(session.expires_at)}</strong> ({formatUntil(session.expires_at, now)})
            {capped ? ", which is the hard limit. Using the board will not extend it." : " unless you keep using it."}
          </p>
          {!capped && session.max_expires_at ? (
            <p className="dim small">
              Using the board pushes that back, but never past the hard limit at{" "}
              <strong>{formatClock(session.max_expires_at)}</strong> ({formatUntil(session.max_expires_at, now)}).
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

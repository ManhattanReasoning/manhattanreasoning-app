import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { getUsage, startCheckout, startPortal, startMinuteCheckout } from "../api";
import { Loading, LoadError, Notice } from "../components/Bits";
import { PlanUsage } from "../components/UsageMeter";
import { membershipSummary } from "../membership";
import { explainBillingError, type Explained } from "../messages";
import { useSession } from "../session";
import { useResource } from "../useResource";

// After checkout, the membership turns on when Stripe's confirmation reaches
// the API, a moment after the browser comes back. Look again a few times.
const RECHECK_MS = 2500;
const RECHECK_TIMES = 8;

type Flow = "checkout" | "portal" | "minutes";

export function Membership() {
  const usage = useResource(getUsage, "", {
    refreshMs: (data) => data?.free_tier ? 15000 : 0,
  });
  const { signOut } = useSession();
  const [params] = useSearchParams();
  const pack = params.get("pack");
  const returned = params.get("checkout"); // "success" | "cancelled" | null
  const [busy, setBusy] = useState<Flow | null>(null);
  const [problem, setProblem] = useState<Explained | null>(null);
  const [rechecksLeft, setRechecksLeft] = useState(returned === "success" || pack === "returned" ? RECHECK_TIMES : 0);

  const free = usage.data?.free_tier;
  const status = free ? "none" : usage.data?.billing_status;
  const canCheckout = usage.data?.checkout_available !== false;
  const lifetime = usage.data?.lifetime_member;
  const current = usage.data?.extra_shared_boards ?? 0;
  const existing = usage.data?.board_subscription;
  const requested = params.get("extra_shared_boards");
  const [selection, setSelection] = useState<number | null>(
    requested && /^[0-6]$/.test(requested) ? Number(requested) : null
  );
  const count = selection ?? current;
  const configure = usage.data?.board_checkout_available && status !== "blocked" &&
    (status !== "comp" || lifetime) && !(lifetime && existing && !current);
  const { reload } = usage;
  const confirmed = (status === "active" || status === "comp") &&
    (!params.has("expected") || current === Number(params.get("expected")));
  const waiting = returned === "success" && !confirmed && rechecksLeft > 0;

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!waiting && !(pack === "returned" && rechecksLeft > 0)) return;
    const timer = window.setTimeout(() => {
      setRechecksLeft((n) => n - 1);
      void reloadRef.current();
    }, RECHECK_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, rechecksLeft, pack]);

  async function go(flow: Flow, quantity?: number) {
    setBusy(flow);
    setProblem(null);
    try {
      const url = flow === "minutes" && quantity !== undefined
        ? await startMinuteCheckout(quantity)
        : await (flow === "checkout" ? startCheckout(quantity) : startPortal(quantity));
      window.location.assign(url);
    } catch (err) {
      setProblem(explainBillingError(err));
      setBusy(null);
    }
  }

  const subscribe = (primary: boolean, label = "Subscribe") => (
    <button
      type="button"
      className={`btn ${primary ? "btn-primary" : "btn-quiet"}`}
      disabled={busy !== null}
      onClick={() => void go("checkout")}
    >
      {busy === "checkout" ? "Opening checkout…" : label}
    </button>
  );
  const manage = (primary: boolean) => (
    <button
      type="button"
      className={`btn ${primary ? "btn-primary" : "btn-quiet"}`}
      disabled={busy !== null}
      onClick={() => void go("portal")}
    >
      {busy === "portal" ? "Opening billing…" : "Manage billing"}
    </button>
  );

  const summary = usage.data ? membershipSummary(usage.data) : null;

  return (
    <>
      <h1 className="page-title">Membership</h1>

      {returned === "success" ? (
        confirmed ? (
          <Notice tone="good">
            <p>
              <strong>Your membership is active.</strong> You can build now.
            </p>
          </Notice>
        ) : (
          <Notice tone="plain">
            <p>
              <strong>Waiting for confirmation.</strong> Your membership updates when Stripe
              confirms the payment, usually within a few seconds.{" "}
              {waiting
                ? "Checking…"
                : "It has not arrived yet. Check again in a minute; if it is still missing, write to hello@manhattanreasoning.com."}
            </p>
            {!waiting ? (
              <button type="button" className="btn btn-quiet" onClick={() => void reload()}>
                Check again
              </button>
            ) : null}
          </Notice>
        )
      ) : returned === "cancelled" ? (
        <Notice tone="plain">
          <p>
            <strong>Checkout cancelled.</strong> Nothing was charged and your membership is
            unchanged.
          </p>
        </Notice>
      ) : null}

      {problem ? (
        <Notice tone="bad">
          <p>{problem.message}</p>
          {problem.next === "portal" ? manage(false) : null}
          {problem.next === "checkout" ? subscribe(false) : null}
          {problem.next === "signin" ? (
            <button type="button" className="btn btn-quiet" onClick={() => void signOut()}>
              Sign out
            </button>
          ) : null}
        </Notice>
      ) : null}

      {usage.data ? (
        <div className="split">
          <section className="panel" aria-labelledby="status-h">
            <h2 id="status-h">Status</h2>
            {summary ? (
              <>
                <p className={`status-line tone-${summary.tone}`} role="status">
                  {summary.label}
                </p>
                <p className="dim">{summary.detail}</p>
                {free && !canCheckout ? (
                  <p className="dim small">
                    Standard upgrades are temporarily unavailable. You can keep using Free.
                  </p>
                ) : null}
                {configure ? (
                  <div className="board-plan">
                    <h3>Shared boards</h3>
                    <p className="dim small">
                      {lifetime ? "Standard is free for life." : "Standard is $25/month."} Includes one
                      shared board and {usage.data.paid_build_minutes_limit?.toLocaleString()} cloud build minutes.
                      Each extra board adds $25/month.
                    </p>
                    <label>Extra shared boards{" "}
                      <select value={count} disabled={busy !== null}
                        onChange={(event) => setSelection(Number(event.target.value))}>
                        {[0, 1, 2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}
                      </select>
                    </label>
                    <p><strong>${25 * (count + (lifetime ? 0 : 1))}/month</strong> · {count + 1} shared
                      {count ? " boards at once" : " board"}</p>
                    <p className="dim small">{count ? "Unlimited shared hours" : "10 shared hours per month"}.
                      Up to two hours per session.</p>
                    {(!existing && !lifetime) || count !== current ? (
                      <button type="button" className="btn btn-primary" disabled={busy !== null}
                        onClick={() => void go(existing ? "portal" : "checkout", count)}>
                        {busy ? "Opening Stripe…" : lifetime && !count ? "Review cancellation" : "Review on Stripe"}
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div className="actions">
                  {status === "active" || (lifetime && existing) ? manage(true) : null}
                  {!configure && status === "none" && canCheckout
                    ? subscribe(true, free ? "Upgrade membership" : "Subscribe")
                    : null}
                  {status === "blocked" ? (
                    <>
                      {manage(true)}
                      {subscribe(false, "Subscribe again")}
                    </>
                  ) : null}
                </div>
                {status === "active" || status === "blocked" ? (
                  <p className="dim small">
                    Billing opens on Stripe, where you can change your card, download invoices or
                    cancel.
                  </p>
                ) : null}
                {!configure && status === "none" && canCheckout ? (
                  <p className="dim small">
                    {free ? `Membership includes ${usage.data.paid_build_minutes_limit?.toLocaleString()} cloud build minutes per month and 10 hours of shared board time. ` : null}
                    Stripe shows the price and renewal terms before you pay.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="dim">This server does not report membership.</p>
            )}
          </section>

          <section className="panel" aria-labelledby="incl-h">
            <h2 id="incl-h">Usage this month</h2>
            <PlanUsage usage={usage.data} />
            <p className="dim small">One build in flight at a time.</p>
            {pack === "returned" && <p role="status">Your balance updates when Stripe confirms payment.</p>}
            {pack === "cancelled" && <p role="status">Checkout cancelled.</p>}
            {Object.keys(usage.data.build_packs ?? {}).length > 0 && (
              <>
                <h3>Extra cloud build minutes</h3>
                <p>One-time purchase. Each pack expires 180 days after payment. We use monthly minutes first, then the pack expiring soonest.
                  Board time is separate. Local compilation is free.</p>
                <div className="actions">
                  {Object.entries(usage.data.build_packs ?? {}).map(([minutes, cents]) => (
                    <button key={minutes} type="button" className="btn btn-quiet"
                      disabled={busy !== null} onClick={() => void go("minutes", Number(minutes))}>
                      {Number(minutes).toLocaleString()} min · US${cents / 100}
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      ) : usage.loading ? (
        <Loading what="membership" />
      ) : (
        <LoadError error={usage.error} onRetry={() => void reload()} />
      )}
    </>
  );
}

// Approve a `mrg login`. The CLI printed a link to /#/cli-login?id=...; the
// person who ran it opens it here, already signed in with GitHub, and clicks
// Authorize. The CLI, polling the API, then collects a key of its own.
// See api/routers/cli_login.py in the cloud repo.
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError, decideCliLogin, getCliLogin, type CliLogin } from "../api";
import { Loading, LoadError, Notice } from "../components/Bits";
import { useSession } from "../session";
import { useResource } from "../useResource";

/** What happened on this page, or what the API says happened before. */
export type Outcome = "approved" | "denied" | "gone";

function minutesAgo(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  const min = Math.round(ms / 60_000);
  return `${min} minute${min === 1 ? "" : "s"} ago`;
}

/** The page's content, given everything it depends on: rendered by tests. */
export function CliLoginView({
  who,
  login,
  outcome,
  busy,
  problem,
  now,
  onDecide,
}: {
  who: string;
  login: CliLogin | undefined;
  outcome: Outcome | null;
  busy: boolean;
  problem: string | null;
  now: number;
  onDecide: (decision: "approve" | "deny") => void;
}) {
  const shown: Outcome | null =
    outcome ?? (login?.status === "approved" ? "approved" : login?.status === "denied" ? "denied" : null);

  if (shown === "approved") {
    return (
      <Notice tone="good">
        <p>
          <strong>Done.</strong> <code>mrg</code> is signed in as <strong>{who}</strong>. You can
          close this tab.
        </p>
      </Notice>
    );
  }
  if (shown === "denied") {
    return (
      <Notice tone="plain">
        <p>
          <strong>Cancelled.</strong> <code>mrg login</code> stops without signing in.
        </p>
      </Notice>
    );
  }
  if (shown === "gone" || !login) {
    return (
      <Notice tone="warn">
        <p>
          This login link has expired or was already used. Run <code>mrg login</code> again for a
          new one.
        </p>
      </Notice>
    );
  }

  const here = login.requested_ip === login.viewer_ip;
  return (
    <section className="panel" aria-labelledby="cli-h">
      <h2 id="cli-h">
        Sign in <code>mrg</code> as {who}?
      </h2>
      <p>
        This gives the command line that ran <code>mrg login</code> full access to your account.
      </p>
      <p className="dim">
        Started {minutesAgo(login.created_at, now)} from {login.requested_ip}
        {here ? " (this network)" : " (a different network than this browser)"}. Only continue if
        you or your agent just ran <code>mrg login</code>.
      </p>
      {problem ? (
        <Notice tone="bad">
          <p>{problem}</p>
        </Notice>
      ) : null}
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => onDecide("approve")}
        >
          {busy ? "Authorizing…" : "Authorize"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => onDecide("deny")}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

export function CliLoginPage() {
  const [params] = useSearchParams();
  const id = params.get("id") ?? "";
  // A fresh page per id: another link opened in this tab must not inherit
  // the last one's outcome.
  return <CliLoginFor key={id} id={id} />;
}

function CliLoginFor({ id }: { id: string }) {
  const { state } = useSession();
  const who =
    state.phase === "signedIn"
      ? (state.profile.github_username ?? state.profile.username)
      : "you";
  const login = useResource(() => getCliLogin(id), id);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function decide(decision: "approve" | "deny") {
    setBusy(true);
    setProblem(null);
    try {
      await decideCliLogin(id, decision);
      setOutcome(decision === "approve" ? "approved" : "denied");
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setOutcome("gone");
      else if (err instanceof ApiError && err.status === 409) await login.reload();
      else setProblem(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const missing = login.error instanceof ApiError && login.error.status === 404;
  return (
    <>
      <h1 className="page-title">Command line sign-in</h1>
      {!id ? (
        <Notice tone="warn">
          <p>
            This link is incomplete. Copy the whole link that <code>mrg login</code> printed.
          </p>
        </Notice>
      ) : login.loading && !login.data ? (
        <Loading what="the sign-in request" />
      ) : login.error && !missing ? (
        <LoadError error={login.error} onRetry={() => void login.reload()} />
      ) : (
        <div className="narrow">
          <CliLoginView
            who={who}
            login={missing ? undefined : login.data}
            outcome={outcome}
            busy={busy}
            problem={problem}
            now={Date.now()}
            onDecide={(d) => void decide(d)}
          />
        </div>
      )}
    </>
  );
}

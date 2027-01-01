import { buildPath } from "../../admin";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getAdminActivity, type AdminActivity as Entry } from "../../api";
import { Empty, Loading, LoadError, MoreButton } from "../../components/Bits";
import { boardName, formatWhen, shortId } from "../../format";
import { usePaged } from "../../usePaged";

const TABS: [string, string][] = [
  ["", "All"],
  ["admin", "Admin actions"],
  ["system", "System"],
  ["user", "Users"],
];

const ACTION_LABEL: Record<string, string> = {
  board_state: "Board state changed",
  "user:approved": "Application approved",
  "user:rejected": "Application rejected",
  "user:quota_updated": "Quota updated",
  "board:session_ended": "Session ended",
  "board:reset": "Board reset",
  "build:cancelled": "Build cancelled",
  "user:suspended": "User suspended",
  "user:reactivated": "User reactivated",
  "board:offline": "Board taken offline",
  "board:online": "Board brought online",
};

/** The target as a link where there is a page for it. */
export function Target({ e }: { e: Entry }) {
  if (e.target == null) return <>—</>;
  if (e.target_type === "board") return <>{boardName(e.target)}</>;
  if (e.target_type === "build") return <Link to={buildPath(e.target, true)}>#{shortId(e.target)}</Link>;
  if (e.target_type === "user") return <Link to={`/admin/users/${encodeURIComponent(e.target)}`}>{e.target}</Link>;
  return <>{e.target}</>;
}

export function describeActivity(e: Entry): string {
  const base = ACTION_LABEL[e.action] ?? e.action.replace(/[:_]/g, " ");
  return e.action === "board_state" && (e.from_state || e.to_state) ? `${base}: ${e.from_state ?? "—"} → ${e.to_state ?? "—"}` : base;
}

/** One row: when, who (and from where), what, to what, and the reason or note given. */
export function ActivityRow({ e }: { e: Entry }) {
  return (
    <tr>
      <td>{formatWhen(e.at)}</td>
      <td>
        {e.actor ?? "—"} <span className="dim small">{e.actor_type}</span>
        {e.via ? <span className="dim small"> · via {e.via}</span> : null}
      </td>
      <td>{describeActivity(e)}</td>
      <td><Target e={e} /></td>
      <td>{e.reason ?? "—"}</td>
    </tr>
  );
}

export function AdminActivity() {
  const [type, setType] = useState("");
  const list = usePaged((cursor) => getAdminActivity({ actor_type: type, cursor }), type);
  return (
    <>
      <h1 className="page-title">Activity</h1>
      <p className="sub">Every admin action, plus the board changes the system makes on its own. Newest first.</p>
      <div className="view-tabs" role="tablist" aria-label="Filter by who acted">
        {TABS.map(([v, l]) => (
          <button key={v} type="button" role="tab" aria-selected={type === v} className={`view-tab ${type === v ? "view-tab-on" : ""}`} onClick={() => setType(v)}>
            {l}
          </button>
        ))}
      </div>
      {list.loading ? (
        <Loading what="activity" />
      ) : list.error && list.items.length === 0 ? (
        <LoadError error={list.error} onRetry={() => void list.reload()} />
      ) : list.items.length === 0 ? (
        <Empty><p>No activity yet.</p></Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">Action</th>
                  <th scope="col">Target</th>
                  <th scope="col">Reason / note</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((e, i) => (
                  <ActivityRow key={`${e.at}-${i}`} e={e} />
                ))}
              </tbody>
            </table>
          </div>
          <MoreButton hasMore={list.hasMore} busy={list.loadingMore} onMore={() => void list.more()} />
        </>
      )}
    </>
  );
}

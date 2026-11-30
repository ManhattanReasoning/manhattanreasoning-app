import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getAdminUsers, type AdminUser } from "../../api";
import { firstDir, overQuota, sortUsers, type SortDir, type UserSortKey } from "../../adminUsers";
import { Empty, Loading, LoadError, MoreButton, StateBadge } from "../../components/Bits";
import { reactivateAction, suspendAction } from "../../adminActions";
import { money, splitText } from "../../adminOverview";
import { ActionButton } from "../../components/AdminAction";
import { boardName, formatWhen } from "../../format";
import { usePaged } from "../../usePaged";

const TABS: [string, string][] = [
  ["", "All"],
  ["pending", "Applications"],
  ["active", "Active"],
  ["suspended", "Suspended"],
  ["rejected", "Rejected"],
];

const COLUMNS: { key: UserSortKey; label: string; num?: boolean }[] = [
  { key: "username", label: "User" },
  { key: "status", label: "Status" },
  { key: "quota", label: "Build minutes this month", num: true },
  { key: "cost", label: "Est. cost", num: true },
  { key: "builds_month", label: "Builds this month", num: true },
  { key: "builds", label: "Builds (all time)", num: true },
  { key: "last_build", label: "Last build" },
  { key: "holding", label: "Holding" },
  { key: "max_boards", label: "Max boards", num: true },
];

/** "1,953 / 1,000" with an "Over quota" badge once a user reaches the limit. */
export function QuotaCell({ u }: { u: Pick<AdminUser, "quota_used_minutes" | "quota_limit_minutes"> }) {
  const over = overQuota(u);
  return (
    <>
      <span className={over ? "quota-over" : undefined}>
        {`${u.quota_used_minutes.toLocaleString()} / ${u.quota_limit_minutes.toLocaleString()}`}
      </span>
      {over ? <span className="badge badge-bad badge-tight">Over quota</span> : null}
    </>
  );
}

/** This month's builds, with the cloud/local split under it; "—" from an API without them. */
export function MonthBuilds({ u }: { u: AdminUser }) {
  if (u.builds_this_month == null) return <>—</>;
  const split = splitText(u.cloud_builds_this_month, u.local_builds_this_month);
  return (
    <>
      {u.builds_this_month.toLocaleString()}
      {u.builds_this_month > 0 && split ? <div className="sub-line">{split}</div> : null}
    </>
  );
}

/** Suspend an active user, reactivate a suspended one; nothing for pending or rejected. */
export function UserActions({ u, onDone }: { u: Pick<AdminUser, "username" | "status">; onDone: () => void }) {
  const suspend = suspendAction(u);
  const reactivate = reactivateAction(u);
  if (!suspend && !reactivate) return <span className="dim">—</span>;
  return (
    <span className="admin-actions">
      <ActionButton spec={suspend} onDone={onDone} />
      <ActionButton spec={reactivate} onDone={onDone} />
    </span>
  );
}

/** The users table, in the order given. Exported for the tests. */
export function UsersTable({
  users,
  sort,
  dir,
  onSort,
  onChanged,
}: {
  users: AdminUser[];
  sort: UserSortKey | null;
  dir: SortDir;
  onSort: (key: UserSortKey) => void;
  /** Given: an Actions column (Suspend / Reactivate), and this reloads the list after one. */
  onChanged?: () => void;
}) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            {COLUMNS.map((c) => {
              const on = sort === c.key;
              return (
                <th
                  key={c.key}
                  scope="col"
                  className={c.num ? "num" : undefined}
                  aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}
                >
                  <button type="button" className="sort-btn" onClick={() => onSort(c.key)}>
                    {c.label}
                    <span className="sort-mark" aria-hidden="true">{on ? (dir === "asc" ? "▲" : "▼") : ""}</span>
                  </button>
                </th>
              );
            })}
            {onChanged ? <th scope="col" className="num">Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.username}>
              <th scope="row">
                <Link to={`/admin/users/${encodeURIComponent(u.username)}`}>{u.username}</Link>
              </th>
              <td><StateBadge state={u.status} /></td>
              <td className="num"><QuotaCell u={u} /></td>
              <td className="num">{money(u.cost_this_month_usd)}</td>
              <td className="num"><MonthBuilds u={u} /></td>
              <td className="num">{u.builds.toLocaleString()}</td>
              <td>{formatWhen(u.last_build_at)}</td>
              <td>{u.boards_held.length > 0 ? u.boards_held.map(boardName).join(", ") : "—"}</td>
              <td className="num">{u.max_concurrent_boards}</td>
              {onChanged ? (
                <td className="num"><UserActions u={u} onDone={onChanged} /></td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminUsers() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<UserSortKey | null>(null);
  const [dir, setDir] = useState<SortDir>("asc");
  const list = usePaged((cursor) => getAdminUsers({ status, cursor }), status);
  const counts = list.first?.counts ?? {};
  const matched = list.items.filter((u) => !q || u.username.toLowerCase().includes(q.toLowerCase()));
  const shown = sort ? sortUsers(matched, sort, dir) : matched;

  const onSort = (key: UserSortKey) => {
    if (key === sort) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(key);
      setDir(firstDir(key));
    }
  };

  return (
    <>
      <h1 className="page-title">Users and applications</h1>
      <p className="sub">
        Build minutes are this calendar month's quota counter (UTC): cloud builds only, since local builds use none of
        our build time. Est. cost is those minutes × the build task's Fargate price. Builds (all time) and last build
        cover all time. Sorting applies to the users loaded so far{list.hasMore ? "; load older users to sort everyone" : ""}.
      </p>
      <div className="view-tabs" role="tablist" aria-label="Filter by status">
        {TABS.map(([v, l]) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={status === v}
            className={`view-tab ${status === v ? "view-tab-on" : ""}`}
            onClick={() => setParams(v ? { status: v } : {}, { replace: true })}
          >
            {l}
            {v && counts[v] != null ? <span className="view-tab-count">{counts[v]}</span> : null}
          </button>
        ))}
      </div>
      <div className="filters">
        <label>
          Search
          <input type="search" value={q} placeholder="GitHub handle" onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      {list.loading ? (
        <Loading what="users" />
      ) : list.error && list.items.length === 0 ? (
        <LoadError error={list.error} onRetry={() => void list.reload()} />
      ) : shown.length === 0 ? (
        <Empty><p>{q ? `No user matches “${q}”.` : "Nobody here yet."}</p></Empty>
      ) : (
        <>
          <UsersTable users={shown} sort={sort} dir={dir} onSort={onSort} onChanged={() => void list.reload()} />
          <MoreButton hasMore={list.hasMore} busy={list.loadingMore} onMore={() => void list.more()} />
        </>
      )}
    </>
  );
}

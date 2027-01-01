import { buildPath } from "../../admin";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getAdminOverview, type AdminBuildsOnDay, type AdminOverview as Data, type AdminStageFailures } from "../../api";
import { arcPath, money, splitText, stageName, tileHelp, userSlices } from "../../adminOverview";
import { Loading, LoadError, StateBadge } from "../../components/Bits";
import { boardName, formatSeconds, formatWhen, shortId } from "../../format";
import { useResource } from "../../useResource";

const REFRESH_MS = 15000;

/** A stat tile whose explanation shows on hover or keyboard focus. */
export function Tile({ label, value, sub, help }: { label: string; value: ReactNode; sub?: ReactNode; help: string }) {
  const id = useId();
  return (
    <div className="tile has-tip" tabIndex={0} aria-describedby={id}>
      <div className="label">
        {label} <span className="tip-mark" aria-hidden="true">?</span>
      </div>
      <div className="val">{value}</div>
      {sub ? <div className="sub-line">{sub}</div> : null}
      <div className="tip" role="tooltip" id={id}>{help}</div>
    </div>
  );
}

/** One day's builds per user as a pie, with a legend naming every slice. */
export function DayBreakdown({ d }: { d: AdminBuildsOnDay }) {
  const total = d.complete + d.failed + d.cancelled + d.in_progress;
  const slices = d.by_user ? userSlices(d.by_user) : [];
  const sum = slices.reduce((n, s) => n + s.value, 0);
  let at = 0;
  return (
    <>
      <p className="pop-h">
        <strong>{d.day}</strong> · {total} build{total === 1 ? "" : "s"}
      </p>
      <p className="pop-line">
        {d.complete} complete · {d.failed} failed · {d.cancelled} cancelled · {d.in_progress} running
      </p>
      {d.cloud != null && d.local != null && total > 0 ? <p className="pop-line">{splitText(d.cloud, d.local)}</p> : null}
      {total === 0 ? null : !d.by_user ? (
        <p className="pop-line dim">The per-user breakdown needs the newer admin API.</p>
      ) : (
        <div className="pie-row">
          <svg className="pie" viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
            {slices.map((s) => {
              const start = at / sum;
              at += s.value;
              return <path key={s.label} d={arcPath(32, start, at / sum)} fill={s.color} stroke="#fff" strokeWidth="1.5" />;
            })}
          </svg>
          <ul className="pie-legend">
            {slices.map((s) => (
              <li key={s.label}>
                <span className="dot" style={{ background: s.color }} aria-hidden="true" />
                <span className="pie-name">{s.label}</span> <strong>{s.value}</strong>
                {s.detail ? <span className="dim"> ({s.detail})</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Chart({ days }: { days: Data["builds_per_day"] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.complete + d.failed + d.cancelled + d.in_progress));
  return (
    <div className="chart" role="group" aria-label="Builds per day, last 14 days. Focus a day for its breakdown.">
      {days.map((d, i) => {
        const total = d.complete + d.failed + d.cancelled + d.in_progress;
        const seg = (n: number, cls: string) => (n > 0 ? <span className={`seg ${cls}`} style={{ height: `${(n / max) * 100}%` }} /> : null);
        return (
          <div
            key={d.day}
            className="chart-col"
            tabIndex={0}
            aria-label={`${d.day}: ${total} builds`}
            onMouseEnter={() => setActive(i)}
            onMouseLeave={() => setActive((a) => (a === i ? null : a))}
            onFocus={() => setActive(i)}
            onBlur={() => setActive((a) => (a === i ? null : a))}
          >
            <div className="chart-bar">
              {seg(d.in_progress, "seg-live")}
              {seg(d.cancelled, "seg-plain")}
              {seg(d.failed, "seg-bad")}
              {seg(d.complete, "seg-good")}
            </div>
            <span className="chart-day">{d.day.slice(8)}</span>
            {active === i ? (
              <div className={`chart-pop ${i >= days.length / 2 ? "chart-pop-left" : ""}`} role="tooltip">
                <DayBreakdown d={d} />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** "Why builds didn't finish": each stage in plain words, what it does, and its commonest causes. */
export function Failures({ stages }: { stages: AdminStageFailures[] }) {
  if (stages.length === 0) return <p className="dim">No failures in this period.</p>;
  return (
    <ul className="fail-list">
      {stages.map((f) => (
        <li key={f.stage}>
          <div className="fail-head">
            <span>
              <strong>{stageName(f)}</strong> <span className="dim small mono">{f.stage}</span>
            </span>
            <strong>{f.count}</strong>
          </div>
          {f.description ? <p className="dim small fail-desc">{f.description}</p> : null}
          {f.causes && f.causes.length > 0 ? (
            <ul className="cause-list">
              {f.causes.map((c) => (
                <li key={c.cause}>
                  <span className="mono cause">{c.cause}</span>
                  <span className="dim small">
                    {" "}× {c.count} · <Link to={buildPath(c.example_job_id, true)}>e.g. #{shortId(c.example_job_id)}</Link>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function TopUsers({ users }: { users: Data["top_users_this_month"] }) {
  if (users.length === 0) return <p className="dim">No builds yet this month.</p>;
  return (
    <table className="table">
      <thead>
        <tr>
          <th scope="col">User</th>
          <th scope="col" className="num">Builds</th>
          <th scope="col" className="num">Cloud minutes</th>
          <th scope="col" className="num">Est. cost</th>
        </tr>
      </thead>
      <tbody>
        {users.map((u) => (
          <tr key={u.username}>
            <th scope="row"><Link to={`/admin/users/${encodeURIComponent(u.username)}`}>{u.username}</Link></th>
            <td className="num">
              {u.builds}
              {u.cloud_builds != null && u.local_builds != null ? (
                <div className="sub-line">{splitText(u.cloud_builds, u.local_builds)}</div>
              ) : null}
            </td>
            <td className="num">{u.build_minutes.toLocaleString()}</td>
            <td className="num">{money(u.cost_estimate_usd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AdminOverview() {
  const res = useResource(getAdminOverview, "", { refreshMs: () => REFRESH_MS });
  const d = res.data;
  const help = d ? tileHelp(d) : null;
  const k = d?.last_7_days;
  return (
    <>
      <h1 className="page-title">Admin overview</h1>
      <p className="sub">{d ? `Updated ${formatWhen(d.generated_at)}. Each section names the period it covers.` : "Everyone's activity"}</p>
      {!d || !help || !k ? (
        res.loading ? <Loading what="the overview" /> : <LoadError error={res.error} onRetry={() => void res.reload()} />
      ) : (
        <>
          <section className="panel" aria-labelledby="ab-h">
            <h2 id="ab-h">Boards</h2>
            <p className="dim">
              {d.boards.total} boards:{" "}
              {Object.entries(d.boards.by_state).filter(([, n]) => n > 0).map(([s, n]) => `${n} ${s}`).join(" · ") || "none reporting"}.{" "}
              <Link to="/admin/boards">All boards</Link>
            </p>
          </section>

          <section className="panel" aria-labelledby="att-h">
            <h2 id="att-h">Needs attention</h2>
            {d.attention.boards_in_error.length === 0 && d.attention.pending_applications === 0 ? (
              <p className="dim">Nothing needs attention. A board in error or a waiting application shows up here.</p>
            ) : (
              <ul className="attn">
                {d.attention.boards_in_error.map((b) => (
                  <li key={b.fpga_id}>
                    <StateBadge state="error" /> <strong>{boardName(b.fpga_id)}</strong> {b.reason ?? "in error"}{" "}
                    <span className="dim">since {formatWhen(b.since)}</span> <Link to="/admin/boards">View</Link>
                  </li>
                ))}
                {d.attention.pending_applications > 0 ? (
                  <li>
                    <StateBadge state="pending" /> <strong>{d.attention.pending_applications}</strong> application
                    {d.attention.pending_applications === 1 ? "" : "s"} waiting <Link to="/admin/users?status=pending">Review</Link>
                  </li>
                ) : null}
              </ul>
            )}
          </section>

          <h2 className="section-h">Last 7 days</h2>
          <p className="dim small">Hover or focus a number for exactly what it counts.</p>
          <div className="tiles tiles-6">
            <Tile label="Active users" value={k.active_users} help={help.active_users} />
            <Tile label="Builds" value={k.builds} sub={splitText(k.cloud_builds, k.local_builds) || undefined} help={help.builds} />
            <Tile
              label="Failure rate"
              value={k.failure_rate == null ? "No data" : `${Math.round(k.failure_rate * 100)}%`}
              sub={`${k.failed} failed`}
              help={help.failure_rate}
            />
            <Tile label="Build minutes" value={k.build_minutes.toLocaleString()} sub="cloud only" help={help.build_minutes} />
            <Tile label="Estimated cost" value={`≈ ${money(k.cost_estimate_usd)}`} sub="cloud builds" help={help.cost} />
            <Tile
              label="Board time"
              value={formatSeconds(k.board_seconds)}
              sub={k.board_sessions != null ? `${k.board_sessions} session${k.board_sessions === 1 ? "" : "s"}` : undefined}
              help={help.board_time}
            />
          </div>

          <section className="panel" aria-labelledby="bpd-h">
            <h2 id="bpd-h">Builds per day</h2>
            <p className="dim small">Last 14 days, UTC. Hover or focus a day for its breakdown by user, and cloud vs local.</p>
            <Chart days={d.builds_per_day} />
            <p className="legend small dim">
              <span className="dot seg-good" /> Complete <span className="dot seg-bad" /> Failed <span className="dot seg-plain" /> Cancelled{" "}
              <span className="dot seg-live" /> Running
            </p>
          </section>

          <div className="two-col">
            <section className="panel" aria-labelledby="fail-h">
              <h2 id="fail-h">Why builds didn't finish</h2>
              <p className="dim small">Last 14 days. Causes are read from the end of each build's log; open an example for the full log.</p>
              <Failures stages={d.failures_by_stage} />
              <p><Link to="/admin/builds?status=failed">See failed builds</Link></p>
            </section>
            <section className="panel" aria-labelledby="top-h">
              <h2 id="top-h">Top users this month</h2>
              <TopUsers users={d.top_users_this_month} />
              <p className="dim small">
                Cloud minutes are the monthly quota counter; local builds don't use it. Cost is an estimate: cloud minutes × the
                build task's Fargate price.
              </p>
            </section>
          </div>
        </>
      )}
    </>
  );
}

import { Link, useParams } from "react-router-dom";
import { getAdminBuilds, type AdminUser as AdminUserRow } from "../../api";
import { findAdminUser } from "../../adminUsers";
import { Empty, Loading, LoadError, MoreButton, Notice, StateBadge } from "../../components/Bits";
import { boardName, formatWhen } from "../../format";
import { usePaged } from "../../usePaged";
import { useResource } from "../../useResource";
import { AdminBuildRow, AdminBuildsHead } from "./AdminBuilds";
import { MonthBuilds, QuotaCell, UserActions } from "./AdminUsers";
import { money } from "../../adminOverview";

/** One user's numbers and profile. Exported for the tests. */
export function UserFacts({ u }: { u: AdminUserRow }) {
  return (
    <>
      <div className="tiles">
        <div className="tile">
          <div className="label">Cloud build minutes this month</div>
          <div className="val"><QuotaCell u={u} /></div>
        </div>
        <div className="tile">
          <div className="label">Est. cost this month</div>
          <div className="val">{money(u.cost_this_month_usd)}</div>
        </div>
        <div className="tile">
          <div className="label">Builds this month</div>
          <div className="val"><MonthBuilds u={u} /></div>
        </div>
        <div className="tile">
          <div className="label">Builds (all time)</div>
          <div className="val">{u.builds.toLocaleString()}</div>
        </div>
        <div className="tile">
          <div className="label">Last build</div>
          <div className="val">{formatWhen(u.last_build_at)}</div>
        </div>
        <div className="tile">
          <div className="label">Holding now</div>
          <div className="val">
            {u.boards_held.length > 0 ? u.boards_held.map(boardName).join(", ") : "nothing"}
          </div>
        </div>
      </div>
      <dl className="facts">
        {u.full_name ? <><dt>Name</dt><dd>{u.full_name}</dd></> : null}
        {u.email ? <><dt>Email</dt><dd>{u.email}</dd></> : null}
        {u.affiliation ? <><dt>Affiliation</dt><dd>{u.affiliation}</dd></> : null}
        {u.intended_use ? <><dt>What they will build</dt><dd>{u.intended_use}</dd></> : null}
        <dt>GitHub</dt>
        <dd><a href={`https://github.com/${encodeURIComponent(u.username)}`} rel="noreferrer">github.com/{u.username}</a></dd>
        <dt>Applied</dt><dd>{formatWhen(u.applied_at)}</dd>
        {u.approved_by ? <><dt>Approved</dt><dd>{formatWhen(u.approved_at)} by {u.approved_by}</dd></> : null}
        <dt>Boards at once</dt><dd>{u.max_concurrent_boards}</dd>
        <dt>Session length</dt><dd>{u.max_session_minutes} min, renewed on use</dd>
      </dl>
    </>
  );
}

/** `/admin/users/:username`: one user's numbers, then their builds, newest first. */
export function AdminUser() {
  const { username = "" } = useParams();
  const user = useResource(() => findAdminUser(username), username);
  const builds = usePaged((cursor) => getAdminBuilds({ user: username, cursor }), username);

  return (
    <>
      <p className="crumb dim"><Link to="/admin/users">← All users</Link></p>
      <h1 className="page-title">
        {username} {user.data ? <StateBadge state={user.data.status} /> : null}
      </h1>
      {user.data ? (
        <p className="admin-actions admin-actions-left">
          <UserActions
            u={user.data}
            onDone={() => {
              void user.reload();
              void builds.reload();
            }}
          />
        </p>
      ) : null}
      {user.loading ? (
        <Loading what="this user" />
      ) : user.error ? (
        <LoadError error={user.error} onRetry={() => void user.reload()} />
      ) : user.data ? (
        <UserFacts u={user.data} />
      ) : (
        <Notice tone="plain">
          No user has the GitHub login “{username}” now. It may be the name an account signed up under before a
          GitHub rename; the builds below still match it.
        </Notice>
      )}

      <h2 className="section-h">Recent builds</h2>
      {builds.loading ? (
        <Loading what="builds" />
      ) : builds.error && builds.items.length === 0 ? (
        <LoadError error={builds.error} onRetry={() => void builds.reload()} />
      ) : builds.items.length === 0 ? (
        <Empty><p>No builds yet.</p></Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <AdminBuildsHead />
              <tbody>{builds.items.map((b) => <AdminBuildRow key={b.job_id} b={b} onChanged={() => void builds.reload()} />)}</tbody>
            </table>
          </div>
          <MoreButton hasMore={builds.hasMore} busy={builds.loadingMore} onMore={() => void builds.more()} />
        </>
      )}
    </>
  );
}

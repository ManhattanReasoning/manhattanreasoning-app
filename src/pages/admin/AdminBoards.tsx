import { buildPath } from "../../admin";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getAdminBoardEvents, getAdminBoardHistory, getAdminBoards, getAdminBoardSummary, type AdminBoard, type BoardHistoryItem, type BoardSummary } from "../../api";
import { availabilityAction, endSessionAction, resetBoardAction } from "../../adminActions";
import { ActionButton } from "../../components/AdminAction";
import { BoardUsageChart } from "../../components/BoardUsageChart";
import { presetByKey, PRESETS, usageQuery } from "../../boardUsage";
import { describeHistory, HISTORY_KINDS, historyTone, percent, rotationLine } from "../../boardHistory";
import { Loading, LoadError, MoreButton, StateBadge } from "../../components/Bits";
import { boardName, formatSeconds, formatWhen, shortId } from "../../format";
import { usePaged } from "../../usePaged";
import { useResource } from "../../useResource";

const REFRESH_MS = 15000;

function timeLeft(expires: string | null): string {
  if (!expires) return "—";
  const ms = new Date(expires).getTime() - Date.now();
  if (Number.isNaN(ms)) return "—";
  if (ms <= 0) return "ending";
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** End session / Reset board / Take offline or Bring online, whichever apply to the board now. */
export function BoardActions({ board, onDone }: { board: AdminBoard; onDone: () => void }) {
  const end = endSessionAction(board);
  const reset = resetBoardAction(board);
  const availability = availabilityAction(board);
  if (!end && !reset && !availability) return <span className="dim">—</span>;
  return (
    <span className="admin-actions">
      <ActionButton spec={end} onDone={onDone} />
      <ActionButton spec={reset} onDone={onDone} />
      <ActionButton spec={availability} onDone={onDone} />
    </span>
  );
}

/** "Offline" next to the state for a board out of the build rotation. */
export function OfflineBadge({ board }: { board: Pick<AdminBoard, "online"> }) {
  if (board.online !== false) return null;
  return (
    <span className="badge badge-bad badge-tight" title="Taken out of the build rotation: no new builds are placed on it.">
      <span className="badge-dot" aria-hidden="true" />
      Offline
    </span>
  );
}

/** The board's numbers over the page's range. Exported for the tests. */
export function BoardNumbers({ summary, rangeWords, error }: { summary: BoardSummary | undefined; rangeWords: string; error: unknown }) {
  if (!summary) return <p className="dim small">{error ? "Couldn't load this board's numbers." : "Loading numbers…"}</p>;
  return (
    <div className="tiles board-tiles" aria-label={`This board over the last ${rangeWords}`}>
      <div className="tile">
        <div className="label">Reserved, last {rangeWords}</div>
        <div className="val">{percent(summary.reserved_fraction)}</div>
        <div className="sub-line">{formatSeconds(summary.board_seconds)} held</div>
      </div>
      <div className="tile">
        <div className="label">Sessions</div>
        <div className="val">{summary.sessions}</div>
      </div>
      <div className="tile">
        <div className="label">Builds</div>
        <div className="val">{summary.builds}</div>
      </div>
      <div className="tile">
        <div className="label">Failed builds</div>
        <div className="val">{summary.failed_builds}</div>
      </div>
    </div>
  );
}

/** One line of the history. Exported for the tests. */
export function HistoryRow({ item }: { item: BoardHistoryItem }) {
  const { title, detail } = describeHistory(item);
  const label = item.kind === "availability" ? (item.action === "board:offline" ? "Offline" : "Online") : item.kind === "session" ? "Session" : "Build";
  return (
    <li className="history-row">
      <span className="history-when dim small">{formatWhen(item.at)}</span>
      <span className={`badge badge-${historyTone(item)} badge-tight history-kind`}>{label}</span>
      <span className="history-text">
        {item.kind === "build" && item.job_id ? <Link to={buildPath(item.job_id, true)}>{title}</Link> : title}
        {detail ? <span className="dim"> · {detail}</span> : null}
      </span>
    </li>
  );
}

/** The board's history, newest first, with a kind filter and "Load older". */
function BoardHistory({ fpgaId, refreshKey }: { fpgaId: number; refreshKey: number }) {
  const [kind, setKind] = useState("all");
  const list = usePaged((cursor) => getAdminBoardHistory(fpgaId, { kind, cursor }), `${fpgaId}:${kind}:${refreshKey}`);
  return (
    <>
      <h3>History</h3>
      <div className="view-tabs" role="tablist" aria-label="Filter history">
        {HISTORY_KINDS.map(([v, l]) => (
          <button key={v} type="button" role="tab" aria-selected={kind === v} className={`view-tab ${kind === v ? "view-tab-on" : ""}`} onClick={() => setKind(v)}>
            {l}
          </button>
        ))}
      </div>
      {list.loading ? (
        <Loading what="history" />
      ) : list.error && list.items.length === 0 ? (
        <LoadError error={list.error} onRetry={() => void list.reload()} />
      ) : list.items.length === 0 ? (
        <p className="dim">Nothing recorded for this board yet.</p>
      ) : (
        <ul className="history-list">
          {list.items.map((i, n) => (
            <HistoryRow key={`${i.kind}-${i.at}-${n}`} item={i} />
          ))}
        </ul>
      )}
      <MoreButton hasMore={list.hasMore} busy={list.loadingMore} onMore={() => void list.more()} />
    </>
  );
}

function BoardPanel({ board, onDone, presetKey }: { board: AdminBoard; onDone: () => void; presetKey: string }) {
  const preset = presetByKey(presetKey);
  const [refreshKey, setRefreshKey] = useState(0);
  const summary = useResource(() => getAdminBoardSummary(board.fpga_id, { start: usageQuery(preset, new Date()).start }), `${board.fpga_id}:${presetKey}:${refreshKey}:${board.online}`);
  const events = usePaged(
    (cursor) => getAdminBoardEvents(board.fpga_id, cursor),
    String(board.fpga_id),
  );
  return (
    <section className="panel" aria-labelledby="bd-h">
      <h2 id="bd-h">
        {boardName(board.fpga_id)} <StateBadge state={board.state} /> <OfflineBadge board={board} />
      </h2>
      <BoardActions
        board={board}
        onDone={() => {
          onDone();
          void events.reload();
          setRefreshKey((k) => k + 1);
        }}
      />
      <BoardNumbers summary={summary.data} rangeWords={preset.rangeWords} error={summary.error} />
      <dl className="facts">
        <dt>Build rotation</dt>
        <dd>{rotationLine(board, summary.data)}</dd>
        <dt>In this state since</dt>
        <dd>{formatWhen(board.state_since)}</dd>
        <dt>Held by</dt>
        <dd>{board.owner ?? "nobody"}</dd>
        <dt>Session ends</dt>
        <dd>{board.session ? formatWhen(board.session.expires_at) : "—"}</dd>
        <dt>Build</dt>
        <dd>
          {board.current_job_id ? <Link to={buildPath(board.current_job_id, true)}>#{shortId(board.current_job_id)}</Link> : "—"}
        </dd>
        <dt>JTAG / network</dt>
        <dd>
          {board.jtag_present == null ? "unknown" : board.jtag_present ? "JTAG present" : "no JTAG"} ·{" "}
          {board.network_up == null ? "unknown" : board.network_up ? "network up" : "network down"}
        </dd>
        {board.last_error ? (
          <>
            <dt>Last error</dt>
            <dd>
              {board.last_error.reason ?? "unknown"} <span className="dim">({formatWhen(board.last_error.at)})</span>
            </dd>
          </>
        ) : null}
      </dl>
      <BoardHistory fpgaId={board.fpga_id} refreshKey={refreshKey} />
      <h3>State changes</h3>
      {events.items.length === 0 ? (
        <p className="dim">{events.loading ? "Loading…" : "No changes recorded yet."}</p>
      ) : (
        <ul className="plain-list">
          {events.items.map((e) => (
            <li key={e.id}>
              <span className="dim">{formatWhen(e.at)}</span> {e.from_state ?? "—"} → {e.to_state} by {e.actor}
              {e.reason ? <span className="dim"> ({e.reason})</span> : null}
            </li>
          ))}
        </ul>
      )}
      <MoreButton hasMore={events.hasMore} busy={events.loadingMore} onMore={() => void events.more()} />
    </section>
  );
}

export function AdminBoards() {
  const res = useResource(getAdminBoards, "", { refreshMs: () => REFRESH_MS });
  const [picked, setPicked] = useState<number | null>(null);
  const [preset, setPreset] = useState(PRESETS[0].key);
  const boards = res.data?.items ?? [];
  const selected = boards.find((b) => b.fpga_id === picked) ?? null;
  return (
    <>
      <h1 className="page-title">Boards</h1>
      <p className="sub">
        {boards.length > 0 ? `${boards.length} boards` : "The FPGA cluster"}
        {boards.some((b) => b.online === false) ? `, ${boards.filter((b) => b.online === false).length} offline` : ""}. Select a board for its details.
      </p>
      <BoardUsageChart preset={preset} onPreset={setPreset} />
      {!res.data ? (
        res.loading ? <Loading what="boards" /> : <LoadError error={res.error} onRetry={() => void res.reload()} />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Board</th>
                  <th scope="col">State</th>
                  <th scope="col">Held by</th>
                  <th scope="col">Time left</th>
                  <th scope="col">Build</th>
                  <th scope="col" className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {boards.map((b) => (
                  <tr key={b.fpga_id} className={b.fpga_id === picked ? "row-on" : ""}>
                    <th scope="row">
                      <button type="button" className="link-btn" onClick={() => setPicked(b.fpga_id === picked ? null : b.fpga_id)} aria-pressed={b.fpga_id === picked}>
                        {boardName(b.fpga_id)}
                      </button>
                    </th>
                    <td><StateBadge state={b.state} /><OfflineBadge board={b} /></td>
                    <td>{b.owner ?? "—"}</td>
                    <td>{b.session ? timeLeft(b.session.expires_at) : "—"}</td>
                    <td>{b.current_job_id ? <Link to={buildPath(b.current_job_id, true)}>#{shortId(b.current_job_id)}</Link> : "—"}</td>
                    <td className="num"><BoardActions board={b} onDone={() => void res.reload()} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected ? <BoardPanel board={selected} onDone={() => void res.reload()} presetKey={preset} /> : null}
        </>
      )}
    </>
  );
}

import { useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getAdminBoardUsage, type BoardUsage, type BoardUsageBucket } from "../api";
import {
  boards,
  bucketAt,
  bucketWhen,
  explainUsageError,
  FRAME,
  isEmptyUsage,
  ownerLines,
  presetByKey,
  PRESETS,
  tickLabel,
  timeTicks,
  usageGeometry,
  usageQuery,
  usageSummary,
} from "../boardUsage";
import { formatSeconds } from "../format";
import { useResource } from "../useResource";
import { Loading } from "./Bits";

const REFRESH_MS = 60000;

/** The chart itself, for loaded, non-empty data. Exported for the tests. */
export function UsagePlot({ data, rangeMs, stepWords }: { data: BoardUsage; rangeMs: number; stepWords: string }) {
  const g = useMemo(() => usageGeometry(data), [data]);
  const [active, setActive] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const { w, h, left, right, top, bottom } = FRAME;
  const last = data.items.length - 1;
  const b = active == null ? null : data.items[active];
  const mid = b ? (g.x(Date.parse(b.start)) + g.x(Date.parse(b.end))) / 2 : 0;

  const pick = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const sx = ((clientX - rect.left) / rect.width) * w;
    const t = g.t0 + ((sx - left) / (w - left - right)) * (g.t1 - g.t0);
    setActive(bucketAt(data, t));
  };

  return (
    <div className="usage-plot">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${w} ${h}`}
        className="usage-svg"
        role="img"
        tabIndex={0}
        aria-label={`Average boards reserved per ${stepWords}. Use the arrow keys to read each period.`}
        onMouseMove={(e) => pick(e.clientX)}
        onMouseLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          const moves: Record<string, (a: number) => number> = {
            ArrowLeft: (a) => Math.max(0, a - 1),
            ArrowRight: (a) => Math.min(last, a + 1),
            Home: () => 0,
            End: () => last,
          };
          if (!moves[e.key]) return;
          e.preventDefault();
          setActive((a) => moves[e.key](a ?? last));
        }}
      >
        {g.yTicks.map((v) => (
          <g key={v}>
            <line x1={left} x2={w - right} y1={g.y(v)} y2={g.y(v)} className="usage-grid" />
            <text x={left - 8} y={g.y(v) + 4} className="usage-axis" textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {timeTicks(g.t0, g.t1).map((t) => {
          const x = g.x(t);
          // Keep labels near either edge inside the frame.
          const anchor = x - left < 30 ? "start" : w - right - x < 30 ? "end" : "middle";
          return (
            <g key={t}>
              <line x1={x} x2={x} y1={h - bottom} y2={h - bottom + 4} className="usage-tick" />
              <text x={x} y={h - bottom + 18} className="usage-axis" textAnchor={anchor}>
                {tickLabel(t, rangeMs)}
              </text>
            </g>
          );
        })}
        <path d={g.area} className="usage-area" />
        <path d={g.line} className="usage-line" />
        <line x1={left} x2={w - right} y1={g.refY} y2={g.refY} className="usage-ref" />
        <text x={w - right} y={g.refY - 6} className="usage-ref-label" textAnchor="end">
          {data.total_boards} boards in service
        </text>
        {b ? (
          <>
            <line x1={mid} x2={mid} y1={top} y2={h - bottom} className="usage-cross" />
            <circle cx={mid} cy={g.y(b.reserved)} r={4.5} className="usage-dot" />
          </>
        ) : null}
      </svg>
      {b ? (
        <div
          className={`usage-tip ${mid > w / 2 ? "usage-tip-left" : ""}`}
          style={{ left: `${(mid / w) * 100}%` }}
          role="status"
        >
          <div className="dim small">{bucketWhen(b)}</div>
          <div>
            <strong>{boards(b.reserved)}</strong> of {data.total_boards} boards reserved on average
          </div>
          <div className="dim small">{formatSeconds(b.board_seconds)} of board time</div>
          <OwnerList bucket={b} />
        </div>
      ) : null}
    </div>
  );
}

/** Who held the boards in a bucket, in the tooltip: each owner and their average boards. */
export function OwnerList({ bucket }: { bucket: BoardUsageBucket }) {
  const lines = ownerLines(bucket);
  if (lines.length === 0) return null;
  return (
    <ul className="usage-owners" aria-label="Average boards by person">
      {lines.map((l) => (
        <li key={l.label} className={l.owner ? "" : "dim"}>
          <span className="usage-owner">{l.label}</span>
          <span className="usage-owner-val">{l.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** The compact "who" cell of the table: owners link to their admin page. */
export function WhoCell({ bucket }: { bucket: BoardUsageBucket }) {
  const lines = ownerLines(bucket);
  if (lines.length === 0) return <>—</>;
  return (
    <>
      {lines.map((l, i) => (
        <span key={l.label}>
          {i > 0 ? ", " : null}
          {l.owner ? <Link to={`/admin/users/${encodeURIComponent(l.owner)}`}>{l.owner}</Link> : l.label} {l.value}
        </span>
      ))}
    </>
  );
}

/** The table view of the same series, for screen readers and exact numbers. */
function UsageTable({ data }: { data: BoardUsage }) {
  return (
    <details className="usage-table">
      <summary>Show as a table</summary>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col" className="num">Boards reserved (average)</th>
              <th scope="col" className="num">Board time</th>
              <th scope="col">Who (average boards)</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((b) => (
              <tr key={b.start}>
                <td>{bucketWhen(b)}</td>
                <td className="num">{boards(b.reserved)}</td>
                <td className="num">{formatSeconds(b.board_seconds)}</td>
                <td className="usage-who">
                  <WhoCell bucket={b} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** What the section shows for a load state. Exported for the tests. */
export function UsageBody({
  data,
  error,
  loading,
  presetKey,
  onRetry,
}: {
  data: BoardUsage | undefined;
  error: unknown;
  loading: boolean;
  presetKey: string;
  onRetry: () => void;
}) {
  const p = presetByKey(presetKey);
  if (!data) {
    if (loading) return <Loading what="board usage" />;
    return (
      <div className="state state-error" role="alert">
        <p>{explainUsageError(error)}</p>
        <button type="button" className="btn btn-quiet" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (isEmptyUsage(data)) {
    return <p className="usage-empty dim">No boards were reserved in the last {p.rangeWords}.</p>;
  }
  const s = usageSummary(data);
  return (
    <>
      <p className="dim small usage-sum">
        Average over the period: <strong>{boards(s.average)}</strong> of {data.total_boards} boards · busiest {p.stepWords}:{" "}
        <strong>{boards(s.peak)}</strong>
      </p>
      <UsagePlot data={data} rangeMs={p.ms} stepWords={p.stepWords} />
      <UsageTable data={data} />
    </>
  );
}

/**
 * "Boards reserved" over 24h / 7d / 30d, at the top of the admin Boards page. The range is the
 * page's (`preset`, `onPreset`), so the board detail panel shows its numbers over the same range.
 */
export function BoardUsageChart({ preset, onPreset }: { preset: string; onPreset: (key: string) => void }) {
  const setPreset = onPreset;
  const p = presetByKey(preset);
  const res = useResource(() => getAdminBoardUsage(usageQuery(p, new Date())), preset, { refreshMs: () => REFRESH_MS });
  const id = useId();
  return (
    <section className="panel usage" aria-labelledby={`${id}-h`}>
      <div className="usage-head">
        <h2 id={`${id}-h`}>Boards reserved</h2>
        <div className="seg-btns" role="group" aria-label="Time range">
          {PRESETS.map((q) => (
            <button key={q.key} type="button" className={`seg-btn ${q.key === preset ? "seg-btn-on" : ""}`} aria-pressed={q.key === preset} onClick={() => setPreset(q.key)}>
              {q.label}
            </button>
          ))}
        </div>
      </div>
      <p className="dim small">
        Average number of boards held by sessions in each {p.stepWords}. A session shorter than that counts as part of a
        board, so a brief spike reads lower than its peak. The dashed line is the boards in service now.
      </p>
      <UsageBody data={res.data} error={res.error} loading={res.loading} presetKey={preset} onRetry={() => void res.reload()} />
    </section>
  );
}

import { useState } from "react";
import { getAdminTraffic, getLiveTraffic, type AdminTraffic as Data, type TrafficDay } from "../../api";
import { countsFor, dayLabel, formatCount, METRICS, scopeLabel, sourceNotes, weekAverage, type Metric, type Scope } from "../../adminTraffic";
import { Loading, LoadError } from "../../components/Bits";
import { formatWhen } from "../../format";
import { useResource } from "../../useResource";
import { Tile } from "./AdminOverview";

// The API caches for 5 minutes; refreshing more often would show nothing new.
const REFRESH_MS = 60_000;

const plural = (n: number | null | undefined, noun: string) => (n == null ? `— ${noun}s` : `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`);

const avgText = (avg: number | null) => (avg == null ? "no 7-day average yet" : `7-day avg ${avg.toFixed(avg < 10 ? 1 : 0)}/day`);

/** Today so far: the site and the docs, each site, and the dashboard on its own. */
export function TodayTiles({ data }: { data: Data }) {
  const today = data.days[data.days.length - 1];
  if (!today) return null;
  const sites = data.sites.filter((s) => s.in_totals);
  const board = data.sites.find((s) => !s.in_totals);
  const per = (metric: Metric) =>
    sites.map((s) => `${s.label} ${formatCount(today, metric, today.sites[s.host]?.[metric] ?? null)}`).join(" · ");
  const help = (what: string) =>
    `${what} Today in New York time, so far; the server refreshes it every 5 minutes. ${avgText(weekAverage(data.days, "", "visitors"))} for visitors.`;
  return (
    <div className="tiles">
      <Tile
        label="Unique visitors"
        value={formatCount(today, "visitors", today.total.visitors)}
        sub={<>{per("visitors")}<br />{avgText(weekAverage(data.days, "", "visitors"))}</>}
        help={help("Different people on the site and the docs (Umami); someone on both counts once, so the sites can add up to more.")}
      />
      <Tile
        label="Visits"
        value={formatCount(today, "visits", today.total.visits)}
        sub={<>{per("visits")}<br />{avgText(weekAverage(data.days, "", "visits"))}</>}
        help={help("Arrivals on the site and the docs, from Cloudflare Web Analytics. One person can make several visits.")}
      />
      <Tile
        label="Page views"
        value={formatCount(today, "views", today.total.views)}
        sub={<>{per("views")}<br />{avgText(weekAverage(data.days, "", "views"))}</>}
        help={help("Pages loaded on the site and the docs, from Cloudflare Web Analytics.")}
      />
      {board ? (
        <Tile
          label={board.label}
          value={formatCount(today, "visitors", today.sites[board.host]?.visitors ?? null)}
          sub={<>{`${plural(today.sites[board.host]?.visitors, "visitor")} · ${plural(today.sites[board.host]?.visits, "visit")}`}<br />not in the totals</>}
          help={`People on ${board.host} today. Not in the totals: they have already signed up.`}
        />
      ) : null}
    </div>
  );
}

function Bars({ data, scope, metric }: { data: Data; scope: Scope; metric: Metric }) {
  const [active, setActive] = useState<number | null>(null);
  const days = data.days;
  const max = Math.max(1, ...days.map((d) => countsFor(d, scope)[metric] ?? 0));
  const name = METRICS.find((m) => m.key === metric)?.label ?? metric;
  const where = scopeLabel(data, scope);
  return (
    <div className="chart traffic-chart" role="group" aria-label={`${name}, ${where}, per day for the last 30 days and today. Focus a day for its numbers.`}>
      {days.map((d, i) => {
        const v = countsFor(d, scope)[metric];
        const est = metric !== "visitors" && d.estimate;
        const cls = d.partial ? "seg-today" : est ? "seg-est" : "seg-traffic";
        return (
          <div
            key={d.day}
            className="chart-col"
            tabIndex={0}
            aria-label={`${dayLabel(d.day)}${d.partial ? " (today so far)" : ""}: ${formatCount(d, metric, v)} ${name.toLowerCase()}`}
            onMouseEnter={() => setActive(i)}
            onMouseLeave={() => setActive((a) => (a === i ? null : a))}
            onFocus={() => setActive(i)}
            onBlur={() => setActive((a) => (a === i ? null : a))}
          >
            <div className="chart-bar">{v ? <span className={`seg ${cls}`} style={{ height: `${(v / max) * 100}%` }} /> : null}</div>
            <span className="chart-day">{i % 5 === 0 || d.partial ? d.day.slice(8) : " "}</span>
            {active === i ? (
              <div className={`chart-pop ${i >= days.length / 2 ? "chart-pop-left" : ""}`} role="tooltip">
                <DayNumbers d={d} data={data} scope={scope} />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** One day's three numbers for a scope, for the chart's tooltip. */
export function DayNumbers({ d, data, scope }: { d: TrafficDay; data: Data; scope: Scope }) {
  const c = countsFor(d, scope);
  return (
    <>
      <p className="pop-h">
        <strong>{dayLabel(d.day)}</strong>
        {d.partial ? " · today so far" : ""} · {scopeLabel(data, scope)}
      </p>
      {METRICS.map((m) => (
        <p key={m.key} className="pop-line">
          {m.label}: <strong>{formatCount(d, m.key, c[m.key])}</strong>
        </p>
      ))}
      {d.estimate ? <p className="pop-line dim">Cloudflare sent a sample for this day: visits and views are estimates.</p> : null}
    </>
  );
}

/** Every day, newest first, for the chosen scope: the chart as a table. */
export function DayTable({ data, scope }: { data: Data; scope: Scope }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Day (New York)</th>
            {METRICS.map((m) => (
              <th key={m.key} scope="col" className="num">{m.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...data.days].reverse().map((d) => {
            const c = countsFor(d, scope);
            return (
              <tr key={d.day}>
                <th scope="row">{d.partial ? `Today (${dayLabel(d.day)}), so far` : dayLabel(d.day)}</th>
                {METRICS.map((m) => (
                  <td key={m.key} className="num">{formatCount(d, m.key, c[m.key])}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LiveTraffic() {
  const live = useResource(getLiveTraffic, "", { refreshMs: () => 30_000 });
  const count = live.error ? null : live.data?.visitors;
  return (
    <section className="panel" aria-labelledby="live-traffic">
      <h2 id="live-traffic">Live · manhattanreasoning.com</h2>
      <p role="status">
        <strong>{live.loading ? "Loading…" : count == null ? "Live count unavailable" : plural(count, "visitor")}</strong>
        {" · Last 5 minutes"}
      </p>
      <p className="sub">Unique visitors recorded by Umami. Refreshes every 30 seconds.</p>
    </section>
  );
}

export function AdminTraffic() {
  const res = useResource(getAdminTraffic, "", { refreshMs: () => REFRESH_MS });
  const [scope, setScope] = useState<Scope>("");
  const [metric, setMetric] = useState<Metric>("visits");
  const d = res.data;
  return (
    <>
      <h1 className="page-title">Traffic</h1>
      <p className="sub">
        Visitors to the site and the docs by New York day: the daily email's numbers.
        {d ? ` Updated ${formatWhen(d.generated_at)}.` : ""}
      </p>
      <LiveTraffic />
      {!d ? (
        res.loading ? <Loading what="traffic" /> : <LoadError error={res.error} onRetry={() => void res.reload()} />
      ) : (
        <>
          {sourceNotes(d).map((n) => (
            <p key={n.text} className={`notice small ${n.warn ? "notice-warn" : "notice-plain"}`}>{n.text}</p>
          ))}
          <h2 className="section-h">Today so far</h2>
          <TodayTiles data={d} />

          <section className="panel" aria-labelledby="tr-h">
            <h2 id="tr-h">Last 30 days</h2>
            <div className="filters">
              <div className="seg-btns" role="group" aria-label="Sites">
                {["", ...d.sites.map((s) => s.host)].map((s) => (
                  <button key={s} type="button" className={`seg-btn ${s === scope ? "seg-btn-on" : ""}`} aria-pressed={s === scope} onClick={() => setScope(s)}>
                    {scopeLabel(d, s)}
                  </button>
                ))}
              </div>
              <div className="seg-btns" role="group" aria-label="Number">
                {METRICS.map((m) => (
                  <button key={m.key} type="button" className={`seg-btn ${m.key === metric ? "seg-btn-on" : ""}`} aria-pressed={m.key === metric} onClick={() => setMetric(m.key)}>
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <Bars data={d} scope={scope} metric={metric} />
            <p className="legend small dim">
              <span className="dot seg-traffic" /> Whole day <span className="dot seg-today" /> Today so far
              {metric !== "visitors" ? (
                <>
                  {" "}<span className="dot seg-est" /> Estimate (Cloudflare keeps days over about a week old only as samples)
                </>
              ) : null}
            </p>
            <p className="dim small">
              Unique visitors are distinct people that day (Umami); someone on the site and the docs counts once in{" "}
              {scopeLabel(d, "")}. Visits and page views come from Cloudflare Web Analytics. The dashboard is never in the totals.
            </p>
          </section>

          <h2 className="section-h">By day · {scopeLabel(d, scope)}</h2>
          <DayTable data={d} scope={scope} />
        </>
      )}
    </>
  );
}

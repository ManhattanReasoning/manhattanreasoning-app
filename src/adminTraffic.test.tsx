// The admin Traffic page (GET /admin/traffic, Cloud docs/reference/admin-api.md). Hosts and
// numbers here are made up.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { countsFor, dayLabel, formatCount, scopeLabel, sourceNotes, weekAverage } from "./adminTraffic";
import type { AdminTraffic, TrafficDay } from "./api";
import { DayNumbers, DayTable, TodayTiles } from "./pages/admin/AdminTraffic";

const html = (node: React.ReactNode) => renderToString(<MemoryRouter>{node}</MemoryRouter>);

const SITE = "example.test";
const DOCS = "docs.example.test";
const APP = "app.example.test";

function day(n: number, over: Partial<TrafficDay> = {}): TrafficDay {
  const date = `2026-12-${String(n).padStart(2, "0")}`;
  return {
    day: date,
    partial: false,
    estimate: false,
    total: { visitors: n + 1, visits: n + 2, views: 2 * n },
    sites: {
      [SITE]: { visitors: n, visits: n, views: n },
      [DOCS]: { visitors: 2, visits: 2, views: n },
      [APP]: { visitors: 3, visits: 7, views: 40 },
    },
    ...over,
  };
}

const data: AdminTraffic = {
  generated_at: "2026-12-13T15:00:00Z",
  timezone: "America/New_York",
  sites: [
    { host: SITE, label: "Site", in_totals: true },
    { host: DOCS, label: "Docs", in_totals: true },
    { host: APP, label: "Dashboard", in_totals: false },
  ],
  days: [...Array.from({ length: 12 }, (_, i) => day(i + 1)), day(13, { partial: true })],
  cloudflare: { status: "ok" },
  umami: { status: "ok", since: "2026-12-05" },
};

describe("traffic numbers", () => {
  it("picks the totals or one host", () => {
    expect(countsFor(data.days[0], "").visits).toBe(3);
    expect(countsFor(data.days[0], APP).visits).toBe(7);
    expect(countsFor(data.days[0], "nowhere.test").visits).toBeNull();
    expect(scopeLabel(data, "")).toBe("Site + Docs");
    expect(scopeLabel(data, APP)).toBe("Dashboard");
  });

  it("averages the 7 whole days before today, and only those", () => {
    // Dec 6..12 visitors: 7..13, so 10
    expect(weekAverage(data.days, "", "visitors")).toBe(10);
    // a day without a count: no average rather than a wrong one
    const gap = data.days.map((d) => (d.day === "2026-12-08" ? { ...d, total: { ...d.total, visitors: null } } : d));
    expect(weekAverage(gap, "", "visitors")).toBeNull();
    // an estimate spoils visits, not visitors (Umami doesn't sample)
    const est = data.days.map((d) => (d.day === "2026-12-08" ? { ...d, estimate: true } : d));
    expect(weekAverage(est, "", "visits")).toBeNull();
    expect(weekAverage(est, "", "visitors")).toBe(10);
    expect(weekAverage(data.days.slice(-4), "", "visits")).toBeNull();
  });

  it("says when a number is an estimate or missing", () => {
    const est = day(2, { estimate: true });
    expect(formatCount(est, "visits", 40)).toBe("≈ 40");
    expect(formatCount(est, "visitors", 4)).toBe("4");
    expect(formatCount(est, "views", null)).toBe("—");
    expect(dayLabel("2026-12-12")).toBe("Sat, Dec 12");
  });

  it("explains a source that is down, and Umami's first day", () => {
    expect(sourceNotes(data).map((n) => n.text)).toEqual([
      "Umami counts from Sat, Dec 5; there are no unique visitors before that.",
    ]);
    const down = { ...data, cloudflare: { status: "unavailable" as const }, umami: { status: "not_configured" as const } };
    const notes = sourceNotes(down);
    expect(notes.every((n) => n.warn)).toBe(true);
    expect(notes[0].text).toContain("Cloudflare isn't answering");
    expect(notes[1].text).toContain("Umami isn't set up");
  });
});

describe("traffic page parts", () => {
  it("shows today so far, per site, and the dashboard on its own", () => {
    const out = html(<TodayTiles data={data} />);
    expect(out).toContain("Unique visitors");
    expect(out).toContain(">14<"); // today's visitors, Site + Docs
    expect(out).toContain("Site 13 · Docs 2");
    expect(out).toContain("7-day avg 10/day");
    expect(out).toContain("Dashboard");
    expect(out).toContain("Not in the totals");
    expect(out).toContain("3 visitors · 7 visits");
  });

  it("tables every day, newest first, for the chosen site", () => {
    const out = html(<DayTable data={data} scope={DOCS} />);
    expect(out.indexOf("Today (Sun, Dec 13), so far")).toBeLessThan(out.indexOf("Sat, Dec 12"));
    expect(out.indexOf("Sat, Dec 12")).toBeLessThan(out.indexOf("Tue, Dec 1"));
  });

  it("marks an estimated day in its tooltip", () => {
    const out = html(<DayNumbers d={day(2, { estimate: true })} data={data} scope="" />);
    expect(out).toContain("≈ 4");
    expect(out).toContain("estimates");
  });
});

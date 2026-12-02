// The "Boards reserved" chart: presets, geometry, words, and what each load state draws.
// Shapes follow GET /admin/boards/usage (Cloud #185); the numbers are made up.
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, getAdminBoardUsage, NetworkError, type BoardUsage } from "./api";
import {
  boards,
  bucketAt,
  explainUsageError,
  isEmptyUsage,
  presetByKey,
  PRESETS,
  usageGeometry,
  usageQuery,
  usageSummary,
} from "./boardUsage";
import { UsageBody } from "./components/BoardUsageChart";

const H = 3600_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

function usage(reserved: number[], total = 7): BoardUsage {
  return {
    generated_at: iso(T0 + reserved.length * H),
    start: iso(T0),
    end: iso(T0 + reserved.length * H),
    step_seconds: 3600,
    total_boards: total,
    items: reserved.map((r, i) => ({ start: iso(T0 + i * H), end: iso(T0 + (i + 1) * H), reserved: r, board_seconds: Math.round(r * 3600) })),
  };
}

describe("range presets", () => {
  it("asks for 24h / 7d / 30d with a step that keeps the series short", () => {
    expect(PRESETS.map((p) => p.key)).toEqual(["24h", "7d", "30d"]);
    const now = new Date("2026-12-02T12:00:00Z");
    expect(usageQuery(presetByKey("24h"), now)).toEqual({ start: "2026-12-01T12:00:00.000Z", step: 900 });
    expect(usageQuery(presetByKey("7d"), now)).toEqual({ start: "2026-11-25T12:00:00.000Z", step: 3600 });
    expect(usageQuery(presetByKey("30d"), now).step).toBe(21600);
    for (const p of PRESETS) expect(p.ms / 1000 / p.step).toBeLessThanOrEqual(200);
    expect(presetByKey("nope").key).toBe("24h");
  });

  it("requests the usage endpoint with the session cookie", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      urls.push(url);
      expect(init.credentials).toBe("include");
      return new Response(JSON.stringify(usage([1])));
    });
    await getAdminBoardUsage({ start: "2026-12-01T12:00:00.000Z", step: 900 });
    const u = new URL(urls[0]);
    expect(u.pathname).toBe("/admin/boards/usage");
    expect(u.searchParams.get("start")).toBe("2026-12-01T12:00:00.000Z");
    expect(u.searchParams.get("step")).toBe("900");
  });
  afterEach(() => vi.unstubAllGlobals());
});

describe("geometry", () => {
  it("draws a step line through every bucket and reaches the total for the reference line", () => {
    const g = usageGeometry(usage([0, 2, 1.5]));
    expect(g.yMax).toBe(7);
    expect(g.yTicks).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // One horizontal run per bucket, joined by vertical steps.
    expect(g.line.match(/H/g)).toHaveLength(3);
    expect(g.line.match(/V/g)).toHaveLength(2);
    expect(g.line.startsWith("M34,")).toBe(true);
    expect(g.area.endsWith("Z")).toBe(true);
    expect(g.refY).toBe(Math.round(g.y(7) * 10) / 10);
    expect(g.y(0)).toBeGreaterThan(g.y(1));
  });

  it("goes above the total when more boards were reserved than are in service now", () => {
    expect(usageGeometry(usage([9.2], 7)).yMax).toBe(10);
    expect(usageGeometry(usage([30], 20)).yTicks).toEqual([0, 8, 16, 24, 32].filter((v) => v <= 30));
  });

  it("gives a short last bucket its own width", () => {
    const d = usage([1, 1]);
    d.items[1].end = iso(T0 + 1.5 * H);
    const g = usageGeometry(d);
    const width = (i: number) => g.x(Date.parse(d.items[i].end)) - g.x(Date.parse(d.items[i].start));
    expect(width(1)).toBeCloseTo(width(0) / 2, 5);
  });

  it("finds the bucket under a time", () => {
    const d = usage([0, 1, 2]);
    expect(bucketAt(d, T0)).toBe(0);
    expect(bucketAt(d, T0 + 1.5 * H)).toBe(1);
    expect(bucketAt(d, T0 + 10 * H)).toBe(2);
  });
});

describe("words", () => {
  it("summarises the range as an average and the busiest bucket", () => {
    const s = usageSummary(usage([0, 2, 1]));
    expect(s.average).toBeCloseTo(1, 5);
    expect(s.peak).toBe(2);
    expect(boards(1 / 3)).toBe("0.33");
    expect(boards(2)).toBe("2");
  });

  it("explains an API without the endpoint, a refused range and other failures", () => {
    expect(explainUsageError(new ApiError(404, "unknown", "Not Found"))).toMatch(/needs a newer API/);
    expect(explainUsageError(new ApiError(422, "range_too_long", "The range can be at most 92 days."))).toMatch(/92 days/);
    expect(explainUsageError(new NetworkError())).toMatch(/Could not reach/);
  });
});

describe("load states", () => {
  const body = (p: Partial<Parameters<typeof UsageBody>[0]>) =>
    renderToString(<UsageBody data={undefined} error={undefined} loading={false} presetKey="24h" onRetry={() => {}} {...p} />);

  it("shows loading, then an error with a retry", () => {
    expect(body({ loading: true })).toMatch(/Loading/);
    const err = body({ error: new ApiError(404, "unknown", "Not Found") });
    expect(err).toContain('role="alert"');
    expect(err).toContain("Try again");
  });

  it("says so when nothing was reserved, instead of a flat line", () => {
    expect(isEmptyUsage(usage([0, 0]))).toBe(true);
    expect(isEmptyUsage({ ...usage([]), items: [] })).toBe(true);
    const out = body({ data: usage([0, 0]), presetKey: "7d" });
    expect(out.replace(/<!-- -->/g, "")).toContain("No boards were reserved in the last 7 days.");
    expect(out).not.toContain("<svg");
  });

  it("draws the chart, the reference line label and a table view", () => {
    const out = body({ data: usage([0, 2, 1.5]) });
    expect(out).toContain("<svg");
    expect(out).toContain("7<!-- --> boards in service");
    expect(out).toContain("usage-ref");
    expect(out).toContain("Show as a table");
    expect(out).toMatch(/Average over the period/);
  });
});

describe("time ticks", () => {
  it("fall on round local times inside the range, a handful at most", async () => {
    const { timeTicks } = await import("./boardUsage");
    const t0 = new Date(2026, 11, 1, 12, 47).getTime();
    const day = timeTicks(t0, t0 + 24 * H);
    expect(day.length).toBeLessThanOrEqual(6);
    for (const t of day) {
      const d = new Date(t);
      expect(d.getMinutes()).toBe(0);
      expect(d.getHours() % 6).toBe(0);
      expect(t).toBeGreaterThanOrEqual(t0);
    }
    const month = timeTicks(t0, t0 + 30 * 24 * H);
    expect(month.length).toBeLessThanOrEqual(6);
    for (const t of month) expect(new Date(t).getHours()).toBe(0);
  });
});

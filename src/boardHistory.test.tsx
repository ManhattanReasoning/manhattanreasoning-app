// A board's history and numbers on the admin Boards panel. Shapes follow
// GET /admin/boards/{id}/history and /summary (Cloud #185); names are made up.
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAdminBoardHistory, getAdminBoardSummary, type BoardHistoryItem, type BoardSummary } from "./api";
import { describeHistory, HISTORY_KINDS, historyTone, percent, rotationLine } from "./boardHistory";
import { BoardNumbers, HistoryRow } from "./pages/admin/AdminBoards";

const html = (node: ReactNode) => renderToString(<MemoryRouter>{node}</MemoryRouter>).replace(/<!-- -->/g, "");

const offline: BoardHistoryItem = {
  kind: "availability",
  at: "2026-12-02T11:50:00Z",
  who: "ana",
  action: "board:offline",
  reason: "JTAG flaky",
  via: "dashboard",
};
const held: BoardHistoryItem = { kind: "session", at: "2026-12-02T11:30:00Z", who: "carol", held_now: true, seconds: 1800, ended_at: null };
const ended: BoardHistoryItem = {
  kind: "session",
  at: "2026-12-02T09:00:00Z",
  who: "bob",
  held_now: false,
  seconds: 3600,
  ended_at: "2026-12-02T10:00:00Z",
  end_reason: "ended_by_admin",
};
const failed: BoardHistoryItem = {
  kind: "build",
  at: "2026-12-02T08:55:00Z",
  who: "bob",
  job_id: "7a2d0000-0000-4000-8000-000000000000",
  status: "failed",
  display_status: "failed",
  failed_stage: "flash",
};

function summary(over: Partial<BoardSummary> = {}): BoardSummary {
  return {
    fpga_id: 3,
    start: "2026-12-01T12:00:00Z",
    end: "2026-12-02T12:00:00Z",
    board_seconds: 5400,
    reserved_fraction: 0.375,
    sessions: 2,
    builds: 2,
    failed_builds: 1,
    last_availability: offline,
    ...over,
  };
}

describe("history lines", () => {
  it("say who did what, with the note, the session's length and end, and where a build failed", () => {
    expect(describeHistory(offline)).toEqual({ title: "ana took the board offline (via dashboard)", detail: "“JTAG flaky”" });
    expect(describeHistory({ ...offline, action: "board:online", reason: null }).title).toBe("ana brought the board online (via dashboard)");
    expect(describeHistory({ ...offline, reason: null }).detail).toBeNull();
    expect(describeHistory(held)).toEqual({ title: "carol held the board", detail: "held now, 30m 0s so far" });
    expect(describeHistory(ended).detail).toMatch(/^1h 0m, ended .* \(ended by admin\)$/);
    expect(describeHistory({ ...ended, ended_at: null }).detail).toBe("1h 0m, end not recorded");
    expect(describeHistory(failed)).toEqual({ title: "Build #7a2d0000 by bob", detail: "failed at flash" });
    expect(describeHistory({ ...failed, status: "complete", display_status: "complete", failed_stage: null }).detail).toBe("complete");
  });

  it("colour offline red, online green, a held session live and a failed build red", () => {
    expect(historyTone(offline)).toBe("bad");
    expect(historyTone({ ...offline, action: "board:online" })).toBe("good");
    expect(historyTone(held)).toBe("live");
    expect(historyTone(ended)).toBe("plain");
    expect(historyTone(failed)).toBe("bad");
  });

  it("draw a build as a link to the build", () => {
    const row = html(<HistoryRow item={failed} />);
    expect(row).toContain('href="/admin/builds/7a2d0000-0000-4000-8000-000000000000"');
    expect(row).toContain("Build");
    expect(html(<HistoryRow item={offline} />)).toContain("JTAG flaky");
  });

  it("filter by All / Availability / Sessions / Builds", () => {
    expect(HISTORY_KINDS.map(([k]) => k)).toEqual(["all", "availability", "sessions", "builds"]);
  });
});

describe("the offline line", () => {
  it("names who took the board offline, when, and their note", () => {
    const line = rotationLine({ online: false }, summary());
    expect(line).toMatch(/^Offline since .*, taken offline by ana: “JTAG flaky”$/);
    expect(rotationLine({ online: false }, summary({ last_availability: { ...offline, reason: null } }))).toMatch(/by ana \(no note\)$/);
  });

  it("falls back to plain words before the summary loads, or when the last action isn't an offline", () => {
    expect(rotationLine({ online: false }, undefined)).toBe("Offline: no new builds are placed on it");
    expect(rotationLine({ online: false }, summary({ last_availability: { ...offline, action: "board:online" } }))).toBe(
      "Offline: no new builds are placed on it",
    );
    expect(rotationLine({ online: true }, summary())).toBe("Online: takes new builds");
    expect(rotationLine({}, undefined)).toMatch(/unknown/);
  });
});

describe("the board's numbers", () => {
  it("show reserved %, sessions, builds and failed builds over the page's range", () => {
    const out = html(<BoardNumbers summary={summary()} rangeWords="7 days" error={undefined} />);
    expect(out).toContain("Reserved, last 7 days");
    expect(out).toContain("37.5%");
    expect(out).toContain("1h 30m held");
    expect(out).toContain("Failed builds");
    expect(percent(1)).toBe("100%");
    expect(html(<BoardNumbers summary={undefined} rangeWords="24 hours" error={new Error("x")} />)).toContain("Couldn&#x27;t load");
  });
});

describe("requests", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ask for 25 history lines of a kind, then the next page by cursor, and the summary from the range start", async () => {
    const urls: URL[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(init.credentials).toBe("include");
      urls.push(new URL(url));
      return new Response(JSON.stringify({ items: [], next_cursor: null }));
    });
    await getAdminBoardHistory(3, { kind: "sessions", cursor: null });
    await getAdminBoardHistory(3, { kind: "all", cursor: "abc" });
    await getAdminBoardSummary(3, { start: "2026-12-01T12:00:00.000Z" });
    expect(urls[0].pathname).toBe("/admin/boards/3/history");
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ limit: "25", kind: "sessions" });
    expect(urls[1].searchParams.get("cursor")).toBe("abc");
    expect(urls[2].pathname).toBe("/admin/boards/3/summary");
    expect(urls[2].searchParams.get("start")).toBe("2026-12-01T12:00:00.000Z");
  });
});

// The admin Overview's new detail (Cloud #170), and how it reads an API without it.
// Shapes follow docs/reference/admin-api.md in the cloud repo; every name here is made up.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { arcPath, OTHER_COLOR, PIE_COLORS, splitText, tileHelp, userSlices } from "./adminOverview";
import type { AdminBuildsOnDay, AdminOverview, AdminUser } from "./api";
import { DayBreakdown, Failures, Tile, TopUsers } from "./pages/admin/AdminOverview";
import { UsersTable } from "./pages/admin/AdminUsers";

const html = (node: React.ReactNode) => renderToString(<MemoryRouter>{node}</MemoryRouter>);

const overview: AdminOverview = {
  generated_at: "2026-11-17T12:00:00Z",
  boards: { total: 3, by_state: { idle: 3 } },
  attention: { boards_in_error: [], pending_applications: 0 },
  last_7_days: {
    active_users: 2,
    builds: 4,
    failed: 1,
    failure_rate: 0.5,
    build_minutes: 15,
    cost_estimate_usd: 0.07,
    board_seconds: 5400,
    since: "2026-11-10T12:00:00Z",
    cloud_builds: 3,
    local_builds: 1,
    board_sessions: 2,
    board_users: 1,
  },
  builds_per_day: [],
  failures_by_stage: [],
  top_users_this_month: [],
  cost_per_build_minute_usd: 0.004921,
};

const day: AdminBuildsOnDay = {
  day: "2026-11-17",
  complete: 2,
  failed: 1,
  cancelled: 0,
  in_progress: 0,
  cloud: 2,
  local: 1,
  by_user: [
    { username: "bob", builds: 1, cloud: 1, local: 0, build_minutes: 5 },
    { username: "alice", builds: 2, cloud: 1, local: 1, build_minutes: 10 },
  ],
};

describe("builds per day breakdown", () => {
  it("draws a slice per user, biggest first, in fixed colors, each named in the legend", () => {
    const slices = userSlices(day.by_user!);
    expect(slices.map((s) => [s.label, s.value, s.color])).toEqual([
      ["alice", 2, PIE_COLORS[0]],
      ["bob", 1, PIE_COLORS[1]],
    ]);
    expect(slices[0].detail).toBe("1 cloud · 1 local");
    const out = html(<DayBreakdown d={day} />);
    expect(out.match(/<path/g)).toHaveLength(2);
    expect(out).toContain("alice");
    expect(out).toContain("2 cloud · 1 local");
  });

  it("folds users past the palette into one Other slice", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ username: `u${i}`, builds: 10 - i, cloud: 10 - i, local: 0, build_minutes: 0 }));
    const slices = userSlices(many);
    expect(slices).toHaveLength(PIE_COLORS.length);
    const other = slices[slices.length - 1];
    expect(other.label).toBe("4 others");
    expect(other.color).toBe(OTHER_COLOR);
    expect(other.value).toBe(5 + 4 + 3 + 2);
  });

  it("says so when the API has no per-user data yet", () => {
    const { by_user: _drop, cloud: _c, local: _l, ...old } = day;
    const out = html(<DayBreakdown d={old} />);
    expect(out).toContain("needs the newer admin API");
    expect(out).not.toContain("<svg");
  });

  it("draws a whole circle for one user", () => {
    expect(arcPath(32, 0, 1)).toMatch(/^M 32 0 A/);
    expect(arcPath(32, 0, 0.25)).toBe("M 32 32 L 32.00 0.00 A 32 32 0 0 1 64.00 32.00 Z");
  });
});

describe("7-day tiles", () => {
  it("explain what each number counts and over which window", () => {
    const help = tileHelp(overview);
    expect(help.builds).toContain("3 cloud");
    expect(help.builds).toContain("1 local");
    expect(help.build_minutes).toMatch(/Local builds use none of our build time/);
    expect(help.cost).toContain("$0.00492");
    expect(help.board_time).toContain("2 sessions by 1 person");
    for (const text of Object.values(help)) expect(text).toMatch(/From .+ to /);
  });

  it("still explain themselves without the newer fields", () => {
    const { since: _s, cloud_builds: _c, local_builds: _l, board_sessions: _b, board_users: _u, ...k } = overview.last_7_days;
    const help = tileHelp({ ...overview, last_7_days: k, cost_per_build_minute_usd: undefined });
    expect(help.builds).toContain("Cloud and local builds together");
    expect(help.cost).toContain("$0.00492");
    expect(help.active_users).toMatch(/From .+ to /);
  });

  it("put the explanation in a tooltip the tile is described by", () => {
    const out = renderToString(<Tile label="Builds" value={4} help="Every build submitted." />);
    expect(out).toContain('role="tooltip"');
    expect(out).toContain("Every build submitted.");
    const id = out.match(/aria-describedby="([^"]+)"/)![1];
    expect(out).toContain(`id="${id}"`);
    expect(out).toContain('tabindex="0"');
  });
});

describe("why builds didn't finish", () => {
  it("names each stage, says what it is, and lists causes with an example build", () => {
    const out = html(
      <Failures
        stages={[
          {
            stage: "build_gateware/nextpnr-ecp5",
            count: 2,
            label: "Place & route",
            description: "nextpnr fitting the logic onto the ECP5-85.",
            causes: [{ cause: "Unable to place cell '…'", count: 2, example_job_id: "0b6f3c1e-0000-4000-8000-000000000000" }],
          },
        ]}
      />,
    );
    expect(out).toContain("Place &amp; route");
    expect(out).toContain("ECP5-85");
    expect(out).toContain("Unable to place cell");
    expect(out).toContain('href="/admin/builds/0b6f3c1e-0000-4000-8000-000000000000"');
  });

  it("falls back to its own stage names on an older API", () => {
    const out = html(<Failures stages={[{ stage: "build_gateware/yosys", count: 1 }]} />);
    expect(out).toContain("Synthesis");
  });
});

describe("cost and cloud/local in tables", () => {
  it("shows top users' split and estimated cost, or a dash without it", () => {
    const out = html(
      <TopUsers
        users={[
          { username: "alice", builds: 3, build_minutes: 1953, cloud_builds: 2, local_builds: 1, cost_estimate_usd: 9.61 },
          { username: "bob", builds: 1, build_minutes: 5 },
        ]}
      />,
    );
    expect(out).toContain("Est. cost");
    expect(out).toContain("$9.61");
    expect(out).toContain("2 cloud · 1 local");
    expect(out).toContain("1,953");
    expect(out).toContain("—");
  });

  it("adds cost and this month's builds to the users table", () => {
    const u: AdminUser = {
      username: "alice",
      full_name: null,
      email: "alice@example.com",
      affiliation: null,
      intended_use: null,
      status: "active",
      applied_at: null,
      approved_by: null,
      approved_at: null,
      max_concurrent_boards: 1,
      max_session_minutes: 120,
      quota_used_minutes: 400,
      quota_limit_minutes: 1000,
      builds: 50,
      last_build_at: null,
      boards_held: [],
      builds_this_month: 7,
      cloud_builds_this_month: 5,
      local_builds_this_month: 2,
      cost_this_month_usd: 1.97,
    };
    const out = html(<UsersTable users={[u]} sort={null} dir="asc" onSort={() => {}} />);
    for (const h of ["Est. cost", "Builds this month", "Builds (all time)"]) expect(out).toContain(h);
    expect(out).toContain("$1.97");
    expect(out).toContain("5 cloud · 2 local");
    expect(out).toContain(">50<");
  });

  it("words the split", () => {
    expect(splitText(3, 0)).toBe("3 cloud");
    expect(splitText(0, 2)).toBe("2 local");
    expect(splitText(undefined, 2)).toBe("");
  });
});

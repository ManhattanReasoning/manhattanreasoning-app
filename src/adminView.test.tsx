// The admin view lives in the URL (/admin/...). Opening a build from an admin page must keep it
// (issue #16): the build page has an admin copy at /admin/builds/:id, and admin links point there.
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AdminContext, buildPath, isAdminPath, useAdminView } from "./admin";
import { AdminTag, SideNav } from "./App";
import type { AdminBuild, RecentBuild } from "./api";
import { BuildsTable } from "./components/BuildsTable";
import { BuildDetail } from "./pages/BuildDetail";
import { AdminBuildRow } from "./pages/admin/AdminBuilds";

// The build page fetches on mount; keep those requests pending so the page renders its loading state.
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  getJob: () => new Promise(() => {}),
  getOverview: () => new Promise(() => {}),
}));
vi.mock("./session", () => ({ useSession: () => ({ state: { phase: "signedOut", expired: false } }) }));

const JOB = "0b6f3c1e-0000-4000-8000-000000000000";

function at(path: string, node: ReactNode, ...admin: [boolean | undefined] | []) {
  const isAdmin = admin.length ? admin[0] : true;
  return renderToString(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={isAdmin}>{node}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

function View() {
  return <span>{useAdminView() ? "admin-view" : "user-view"}</span>;
}

describe("admin view state", () => {
  it("is the /admin part of the URL, and only for admins", () => {
    expect(at("/admin", <View />)).toContain("admin-view");
    expect(at(`/admin/builds/${JOB}`, <View />)).toContain("admin-view");
    expect(at(`/builds/${JOB}`, <View />)).toContain("user-view");
    expect(at("/admin", <View />, false)).toContain("user-view");
    expect(at("/admin", <View />, undefined)).toContain("user-view");
  });

  it("does not mistake a path that only starts with the letters for the admin view", () => {
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/users/x")).toBe(true);
    expect(isAdminPath("/administrator")).toBe(false);
    expect(isAdminPath("/builds")).toBe(false);
  });

  it("puts a build's page in the view it is opened from", () => {
    expect(buildPath(JOB, true)).toBe(`/admin/builds/${JOB}`);
    expect(buildPath(JOB, false)).toBe(`/builds/${JOB}`);
    expect(buildPath("a/b", true)).toBe("/admin/builds/a%2Fb");
  });
});

describe("on a build's page opened from the admin view", () => {
  const page = (path: string) =>
    at(
      path,
      <>
        <AdminTag />
        <SideNav />
        <Routes>
          <Route path="/builds/:jobId" element={<BuildDetail />} />
          <Route path="/admin/builds/:jobId" element={<BuildDetail />} />
        </Routes>
      </>,
    );

  it("keeps the admin navbar, tag and crumbs", () => {
    const html = page(`/admin/builds/${JOB}`);
    expect(html).toContain('aria-label="Admin"');
    expect(html).toContain("admin-tag");
    expect(html).toContain('href="/admin"'); // the admin Overview
    expect(html).toContain('href="/admin/builds">All builds</a>');
  });

  it("is still the user page when opened from the user view", () => {
    const html = page(`/builds/${JOB}`);
    expect(html).toContain('aria-label="Dashboard"');
    expect(html).not.toContain("admin-tag");
    expect(html).toContain('href="/builds">Builds</a>');
  });
});

describe("build links", () => {
  const adminBuild: AdminBuild = {
    job_id: JOB,
    owner: "bob",
    project: "examples",
    filename: "app.py",
    status: "failed",
    display_status: "failed",
    failed_stage: null,
    fpga_id: null,
    created_at: "2026-12-01T10:00:00Z",
    total_seconds: 60,
    build_seconds: 30,
  } as AdminBuild;

  it("from the admin builds table (and the user page that reuses its rows) stay in the admin view", () => {
    const html = at("/admin/builds", <table><tbody><AdminBuildRow b={adminBuild} onChanged={() => {}} /></tbody></table>);
    expect(html).toContain(`href="/admin/builds/${JOB}"`);
  });

  it("from the shared builds table follow the view it is drawn in", () => {
    const recent = { job_id: JOB, name: "app.py", project: "examples", status: "complete", submitted_at: "2026-12-01T10:00:00Z" } as RecentBuild;
    expect(at("/builds", <BuildsTable builds={[recent]} />)).toContain(`href="/builds/${JOB}"`);
    expect(at("/admin/users/bob", <BuildsTable builds={[recent]} />)).toContain(`href="/admin/builds/${JOB}"`);
  });
});

// Admin gating and the Users table, rendered to markup like render.test.tsx.
// Fixtures follow docs/reference/admin-api.md in the cloud repo; every name in them is made up.
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminContext, AdminOnly } from "./admin";
import { switchViewItem } from "./App";
import { findAdminUser, overQuota, sortUsers } from "./adminUsers";
import type { AdminUser, Profile } from "./api";
import { Account } from "./components/Account";
import { UserFacts } from "./pages/admin/AdminUser";
import { UsersTable } from "./pages/admin/AdminUsers";

function user(over: Partial<AdminUser>): AdminUser {
  return {
    username: "dave",
    full_name: "Dave Doe",
    email: "dave@example.com",
    affiliation: "Example University",
    intended_use: "SAT solving",
    status: "active",
    applied_at: "2026-11-01T12:00:00Z",
    approved_by: "ana",
    approved_at: "2026-11-02T12:00:00Z",
    max_concurrent_boards: 1,
    max_session_minutes: 120,
    quota_used_minutes: 0,
    quota_limit_minutes: 1000,
    builds: 0,
    last_build_at: null,
    boards_held: [],
    ...over,
  };
}

const users = [
  user({ username: "alice", quota_used_minutes: 1953, builds: 42, last_build_at: "2026-11-29T10:00:00Z", boards_held: [3], max_concurrent_boards: 2 }),
  user({ username: "bob", quota_used_minutes: 808, builds: 76, last_build_at: "2026-11-28T10:00:00Z" }),
  user({ username: "carol", status: "pending" }),
];

function inAdminContext(isAdmin: boolean | undefined, node: ReactNode, path = "/admin") {
  return renderToString(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={isAdmin}>{node}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

describe("admin gating", () => {
  const secret = <p>admin numbers</p>;

  it("shows a non-admin that the page is admin-only, and none of it", () => {
    const html = inAdminContext(false, <AdminOnly>{secret}</AdminOnly>);
    expect(html).toContain("Not authorized");
    expect(html).not.toContain("admin numbers");
  });

  it("shows nothing of the page while the admin check is running", () => {
    const html = inAdminContext(undefined, <AdminOnly>{secret}</AdminOnly>);
    expect(html).toContain("Loading");
    expect(html).not.toContain("admin numbers");
  });

  it("shows an admin the page", () => {
    expect(inAdminContext(true, <AdminOnly>{secret}</AdminOnly>)).toContain("admin numbers");
  });
});

describe("account menu", () => {
  const profile: Profile = { username: "dave", github_username: "dave", status: "active", max_concurrent_boards: 1, max_session_minutes: 120 };

  it("gives admins, and only admins, the switch to the admin view", () => {
    expect(switchViewItem(true, false)).toEqual({ to: "/admin", label: "Switch to admin view" });
    expect(switchViewItem(true, true)).toEqual({ to: "/", label: "Switch to user view" });
    expect(switchViewItem(false, false)).toBeUndefined();
    // Still checking, or the check failed: no admin item.
    expect(switchViewItem(undefined, false)).toBeUndefined();
  });

  it("has no switch item unless one is passed", () => {
    // Without a DOM the menu can't be opened; the switch item comes only from `switchView`.
    const html = renderToString(
      <MemoryRouter>
        <Account profile={profile} onSignOut={() => {}} />
      </MemoryRouter>,
    );
    expect(html).not.toMatch(/admin/i);
  });
});

describe("users table", () => {
  const table = (rows: AdminUser[]) =>
    renderToString(
      <MemoryRouter>
        <UsersTable users={rows} sort="quota" dir="desc" onSort={() => {}} />
      </MemoryRouter>,
    );

  it("shows each user's minutes against the quota, builds, last build, boards and limit", () => {
    const html = table(users);
    for (const h of ["User", "Status", "Build minutes this month", "Builds", "Last build", "Holding", "Max boards"]) {
      expect(html).toContain(h);
    }
    expect(html).toContain("1,953 / 1,000");
    expect(html).toContain(">42<");
    expect(html).toContain("Board 3");
    expect(html).toContain('href="/admin/users/alice"');
    expect(html).toContain('aria-sort="descending"');
  });

  it("flags only users at or over the quota", () => {
    expect(table([users[0]])).toContain("Over quota");
    expect(table([users[1]])).not.toContain("Over quota");
    expect(overQuota({ quota_used_minutes: 1000, quota_limit_minutes: 1000 })).toBe(true);
    expect(overQuota({ quota_used_minutes: 5, quota_limit_minutes: 0 })).toBe(false);
  });

  it("keeps emails and names out of the table", () => {
    const html = table(users);
    expect(html).not.toContain("dave@example.com");
    expect(html).not.toContain("Dave Doe");
  });

  it("sorts by any column, unknowns last, without touching the input", () => {
    const names = (rows: AdminUser[]) => rows.map((u) => u.username);
    expect(names(sortUsers(users, "quota", "desc"))).toEqual(["alice", "bob", "carol"]);
    expect(names(sortUsers(users, "builds", "desc"))).toEqual(["bob", "alice", "carol"]);
    expect(names(sortUsers(users, "username", "desc"))).toEqual(["carol", "bob", "alice"]);
    expect(names(sortUsers(users, "last_build", "asc"))).toEqual(["bob", "alice", "carol"]);
    expect(names(sortUsers(users, "last_build", "desc"))).toEqual(["alice", "bob", "carol"]);
    expect(names(users)).toEqual(["alice", "bob", "carol"]);
  });
});

describe("user page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the user's numbers and profile", () => {
    const html = renderToString(
      <MemoryRouter>
        <UserFacts u={users[0]} />
      </MemoryRouter>,
    );
    expect(html).toContain("1,953 / 1,000");
    expect(html).toContain("Over quota");
    expect(html).toContain("Builds (all time)");
    expect(html).toContain("Board 3");
  });

  it("finds a user on a later page of /admin/users, ignoring case", async () => {
    const pages: Record<string, unknown> = {
      first: { items: [users[1]], counts: {}, next_cursor: "c2" },
      c2: { items: [users[0]], counts: {}, next_cursor: null },
    };
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      const cursor = new URL(url).searchParams.get("cursor") ?? "first";
      return new Response(JSON.stringify(pages[cursor]), { status: 200 });
    });
    expect((await findAdminUser("Alice"))?.username).toBe("alice");
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/admin/users?limit=200");
    expect(await findAdminUser("nobody")).toBeNull();
  });
});

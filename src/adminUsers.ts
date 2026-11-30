import { getAdminUsers, type AdminUser } from "./api";

/** The Users table's sortable columns. */
export type UserSortKey =
  | "username"
  | "status"
  | "quota"
  | "cost"
  | "builds_month"
  | "builds"
  | "last_build"
  | "holding"
  | "max_boards";
export type SortDir = "asc" | "desc";

/** At or past this month's build-minute quota. A limit of 0 or less means no quota to be over. */
export const overQuota = (u: Pick<AdminUser, "quota_used_minutes" | "quota_limit_minutes">) =>
  u.quota_limit_minutes > 0 && u.quota_used_minutes >= u.quota_limit_minutes;

function value(u: AdminUser, key: UserSortKey): string | number | null {
  switch (key) {
    case "username":
      return u.username.toLowerCase();
    case "status":
      return u.status;
    case "quota":
      return u.quota_used_minutes;
    case "cost":
      return u.cost_this_month_usd ?? null;
    case "builds_month":
      return u.builds_this_month ?? null;
    case "builds":
      return u.builds;
    case "last_build":
      return u.last_build_at ? Date.parse(u.last_build_at) : null;
    case "holding":
      return u.boards_held.length;
    case "max_boards":
      return u.max_concurrent_boards;
  }
}

/**
 * The loaded users in the chosen order, without changing the input. Unknowns (a user who never
 * built has no last build) go last whichever way the column is sorted; ties keep the API's order.
 */
export function sortUsers(users: AdminUser[], key: UserSortKey, dir: SortDir): AdminUser[] {
  const sign = dir === "asc" ? 1 : -1;
  return users
    .map((u, i) => ({ u, i, v: value(u, key) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
      const c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map(({ u }) => u);
}

/** The first click on a number or a date sorts biggest/newest first; on text, A to Z. */
export const firstDir = (key: UserSortKey): SortDir => (key === "username" || key === "status" ? "asc" : "desc");

/**
 * One user's row from `GET /admin/users`. The API has no single-user call, so this pages through
 * the list (200 at a time, a few calls at most) until the GitHub login matches, ignoring case.
 * `null` when nobody has that login now, for example a build owner's internal name after a rename.
 */
export async function findAdminUser(username: string): Promise<AdminUser | null> {
  const want = username.toLowerCase();
  let cursor: string | null = null;
  for (let pages = 0; pages < 50; pages++) {
    const page = await getAdminUsers({ cursor, limit: 200 });
    const hit = page.items.find((u) => u.username.toLowerCase() === want);
    if (hit) return hit;
    if (!page.next_cursor) return null;
    cursor = page.next_cursor;
  }
  return null;
}

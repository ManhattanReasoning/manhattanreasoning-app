// The only module that talks to the network. Every call goes to the API with
// the browser's HttpOnly session cookie; this app holds no credentials.

export const API_URL: string = (
  import.meta.env.VITE_API_URL ?? "https://api.manhattanreasoning.com"
).replace(/\/+$/, "");

/** A non-2xx answer from the API, in its `{detail: {error, message}}` shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The request never got an answer (offline, DNS, CORS, API down). */
export class NetworkError extends Error {
  constructor() {
    super("Could not reach the Manhattan Reasoning API.");
    this.name = "NetworkError";
  }
}

type UnauthorizedListener = () => void;
let onUnauthorized: UnauthorizedListener | null = null;

/** Called by the session provider: a 401 on any call means "signed out". */
export function setUnauthorizedListener(fn: UnauthorizedListener | null): void {
  onUnauthorized = fn;
}

async function toApiError(resp: Response): Promise<ApiError> {
  let code = "unknown";
  let message = `The API answered ${resp.status}.`;
  try {
    const body = await resp.json();
    const detail = body?.detail;
    if (detail && typeof detail === "object") {
      if (typeof detail.error === "string") code = detail.error;
      if (typeof detail.message === "string") message = detail.message;
    } else if (typeof detail === "string") {
      message = detail;
    }
  } catch {
    // not JSON; keep the generic message
  }
  return new ApiError(resp.status, code, message);
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  opts: { quiet401?: boolean } = {},
): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`${API_URL}${path}`, { ...init, credentials: "include" });
  } catch {
    throw new NetworkError();
  }
  if (resp.status === 401 && !opts.quiet401) onUnauthorized?.();
  if (!resp.ok) throw await toApiError(resp);
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}

// ── shapes (orchestrator api/models.py) ─────────────────────────────────────

export interface Profile {
  username: string;
  github_username: string | null;
  status: string;
  max_concurrent_boards: number;
  max_session_minutes: number;
}

export type BillingStatus = "none" | "active" | "blocked" | "comp";

export interface UsageBuild {
  job_id: string;
  build_minutes: number;
  started_at: string | null;
  ended_at: string | null;
  source: string;
}

export interface Usage {
  month: string;
  free_tier?: boolean;
  lifetime_member?: boolean;
  board_seconds_used?: number | null;
  board_seconds_limit?: number | null;
  board_seconds_remaining?: number | null;
  checkout_available?: boolean;
  board_checkout_available?: boolean;
  board_subscription?: boolean;
  extra_shared_boards?: number;
  paid_build_minutes_limit?: number;
  purchased_build_minutes?: number;
  build_minute_expirations?: { minutes: number; expires_at: number }[];
  /** Minutes mapped to the one-time price in US cents. */
  build_packs?: Record<string, number>;
  build_minutes_used: number;
  build_minutes_limit: number;
  build_minutes_remaining: number;
  builds: UsageBuild[];
  // Absent on servers that predate membership reporting.
  billing_status?: BillingStatus;
  subscription_required?: boolean;
  billing_enforced?: boolean;
}

export interface RecentBuild {
  job_id: string;
  name: string;
  project: string | null;
  status: string;
  status_display: string;
  submitted_at: string;
  relative_time: string | null;
  duration_seconds: number | null;
  duration_formatted: string | null;
  /** Admin-only. The user dashboard never shows which board a build ran on. */
  board_id?: string | null;
  command: string | null;
  /** True: built on the user's machine (`mrg run --local`); false: a cloud build. Absent from older APIs. */
  local_build?: boolean;
}

export interface Overview {
  active_builds_count: number;
  total_builds_count: number;
  board_time_total_seconds: number | null;
  board_time_total_formatted: string | null;
  build_minutes_used: number;
  build_minutes_limit: number;
  build_minutes_remaining: number;
  recent_builds: RecentBuild[];
}

export interface Project {
  name: string;
  build_count: number;
  latest_build_id: string;
  latest_build_status: string;
  latest_build_at: string;
  latest_build_relative: string;
}

export type StageStatus =
  | "pending"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface PipelineStage {
  id: string;
  name: string;
  status: StageStatus;
  duration_seconds: number | null;
  duration_formatted: string | null;
}

export interface JobDetail {
  job_id: string;
  name: string;
  status: string;
  status_display: string;
  /** Admin-only. The user dashboard never shows which board a build ran on. */
  fpga_id?: number | null;
  board_id?: string | null;
  /** The reservation this build ran in; `mrg run --session <id>` reconnects while it's held. */
  session_id?: string | null;
  type: string;
  owner: string;
  submitted_by: string;
  submitted_at: string;
  submitted_at_formatted: string | null;
  relative_time: string | null;
  elapsed_build_seconds: number | null;
  elapsed_build_time_formatted: string | null;
  board_time_seconds: number | null;
  board_time_formatted: string | null;
  command: string | null;
  output: string | null;
  pipeline: PipelineStage[];
  logs_streaming: boolean;
  /** True: built on the user's machine (`mrg run --local`); false: a cloud build. Absent from older APIs. */
  local_build?: boolean;
}

// ── calls ───────────────────────────────────────────────────────────────────

/** Who is signed in. A 401 here is the normal signed-out answer, not an event. */
export const getProfile = () =>
  request<Profile>("/auth/me", {}, { quiet401: true });

export const signOut = () =>
  request<void>("/auth/session", { method: "DELETE" }, { quiet401: true });

// The first-run example uses the same cloud build and session APIs as the SDK.
export async function startEcho(source: string) {
  const body = new FormData();
  body.append("file", new Blob([source], { type: "text/plain" }), "echo.v");
  body.append("top", "echo_slave");
  body.append("project", "Hello FPGA");
  body.append("short_session", "true");
  return request<{ job_id: string }>("/submit", {
    method: "POST", headers: { "X-MRG-Client-Features": "sessions" }, body,
  });
}

type EchoJob = {
  status: "queued" | "running" | "complete" | "failed" | "cancelled";
  session_id?: string | null;
};

export async function waitForEchoJob(id: string, interval: number, timeout: number) {
  const deadline = Date.now() + timeout;
  const path = `/jobs/${encodeURIComponent(id)}`;
  while (Date.now() < deadline) {
    const job = await request<EchoJob>(path);
    if (job.status === "complete") return job;
    if (job.status === "failed" || job.status === "cancelled") {
      throw new Error(`Job ${job.status}. See the build log for details.`);
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  throw new Error("Still waiting for the job. Check its status in Builds before retrying.");
}

export async function echoWord(session: string, value: number) {
  const path = `/sessions/${encodeURIComponent(session)}/run`;
  for (const op of [1, 2]) {
    const { job_id } = await request<{ job_id: string }>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, address: 0, data: op === 1 ? [value] : [], count: 1 }),
    });
    await waitForEchoJob(job_id, 250, 15000);
    if (op === 2) {
      const result = await request<{ ok: boolean; data: number[] }>(
        `/jobs/${encodeURIComponent(job_id)}/result`
      );
      if (result.ok && result.data.length === 1) return result.data[0];
      break;
    }
  }
  throw new Error("The FPGA did not return a word.");
}

export const getUsage = () => request<Usage>("/usage");

export const getOverview = (limit = 10) =>
  request<Overview>(`/dashboard/overview?limit=${limit}`);

export const getProjects = () => request<Project[]>("/dashboard/projects");

export const getJob = (jobId: string) =>
  request<JobDetail>(`/dashboard/jobs/${encodeURIComponent(jobId)}`);

/**
 * Cancel a build. 204 on success; 403 (not_job_owner) if it is someone else's build, which an
 * admin can open; 404 if it does not exist; 409 if it can no longer be cancelled (already
 * finished, flashing the board, or running on it).
 */
export const cancelJob = (jobId: string) =>
  request<void>(`/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });

/** A `mrg login` waiting for approval (`GET /auth/cli/requests/{id}`). */
export interface CliLogin {
  status: "pending" | "approved" | "denied";
  /** The address that ran `mrg login`, as the API saw it. */
  requested_ip: string;
  /** This browser's address, as the API saw it. */
  viewer_ip: string;
  created_at: string;
  expires_in: number;
}

export const getCliLogin = (id: string) =>
  request<CliLogin>(`/auth/cli/requests/${encodeURIComponent(id)}`);

/** Approve or cancel a `mrg login`. 404: expired or used; 409: already decided. */
export const decideCliLogin = (id: string, decision: "approve" | "deny") =>
  request<void>(`/auth/cli/requests/${encodeURIComponent(id)}/${decision}`, { method: "POST" });

/**
 * A board you hold now (`GET /sessions`). Never says which board: `fpga_id`
 * is for admins only and the dashboard does not show it.
 */
export interface MySession {
  session_id: string;
  /** The build whose flash started this reservation. */
  job_id: string | null;
  /** When it ends unless used: the earlier of the idle and the hard deadline. */
  expires_at: string;
  created_at: string | null;
  idle_expires_at: string | null;
  max_expires_at: string | null;
  state: string;
  /** A run, reclock or reset on the board right now. */
  current_job_id: string | null;
  peripherals: string[];
}

export const listMySessions = () => request<MySession[]>("/sessions");

/** End a reservation; the board is wiped and freed. 404: it already ended. */
export const releaseSession = (sessionId: string) =>
  request<unknown>(`/sessions/${encodeURIComponent(sessionId)}/release`, { method: "POST" });

export type ShareMode = "watch" | "play";

/** One of a link's channels (its public descriptor). The play page reads the rest by kind and view. */
export interface ShareChannel {
  id: number;
  name: string;
  /** `region`, `fifo` or `input`. */
  kind: string;
  /** A hint for the play page, or null. */
  view: string | null;
  sharing?: string;
  [field: string]: unknown;
}

/** A session's public share link (`/sessions/{id}/share`). The token is shown only to the owner. */
export interface ShareLink {
  /** The public play page, `<app>/#/play/<token>`. */
  url: string;
  token: string;
  mode: ShareMode;
  /** What the link exposes. */
  channels: ShareChannel[];
  /** Where the channels came from: `request`, `build` or `detected`. Absent from an older API. */
  channels_from?: string;
  created_at: string;
  /** The latest the link can last (the session's hard deadline); null when unknown. */
  ends_at: string | null;
  viewers: number;
  max_viewers: number;
}

const sharePath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/share`;
const jsonBody = (body: object): RequestInit => ({
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/**
 * Share a live session. 201 new, or 200 with the existing link (its mode unchanged).
 * 422 `no_channels` (nothing to share); 503 `share_unavailable` (sharing isn't available on this server);
 * 503 `board_unavailable`; 404 `session_not_found`.
 */
export const createShare = (sessionId: string, mode: ShareMode = "watch") =>
  request<ShareLink>(sharePath(sessionId), { method: "POST", ...jsonBody({ mode }) });

/** The session's link. 404 `share_not_found` when it has none. */
export const getShare = (sessionId: string) => request<ShareLink>(sharePath(sessionId));

/** Switch between watch-only and anyone-can-play. */
export const setShareMode = (sessionId: string, mode: ShareMode) =>
  request<ShareLink>(sharePath(sessionId), { method: "PATCH", ...jsonBody({ mode }) });

/** Turn the link off; everyone watching is disconnected. */
export const revokeShare = (sessionId: string) =>
  request<void>(sharePath(sessionId), { method: "DELETE" });

/** Where the browser goes to start GitHub sign-in; the API redirects back. */
export function signInUrl(returnTo: string): string {
  return `${API_URL}/auth/github/login?return_to=${encodeURIComponent(returnTo)}`;
}

/**
 * How this app tells the API a billing request came from the dashboard, so
 * Stripe returns the user here instead of to the CLI's landing pages.
 * THE ONE PLACE that knows the marker's form: a `source=web` query parameter
 * on a POST with no body.
 */
export function webBillingRequest(path: string): { path: string; init: RequestInit } {
  return { path: `${path}?source=web`, init: { method: "POST" } };
}

async function startBillingSession(route: string, extraBoards?: number): Promise<string> {
  const { path, init } = webBillingRequest(route);
  const { url } = await request<{ url: string }>(
    extraBoards === undefined ? path : path + "&extra_shared_boards=" + extraBoards, init
  );
  return url;
}

/** A Stripe Checkout URL for starting a membership. */
export const startCheckout = (extra?: number) => startBillingSession("/billing/checkout", extra);

/** A Stripe customer-portal URL for managing a membership. */
export const startPortal = (extra?: number) => startBillingSession("/billing/portal", extra);

/**
 * Open a live log stream for a build. The stream is authorised by a
 * single-use ticket (never a long-lived key in a URL), so a dropped
 * connection cannot simply reconnect: the caller asks for a new stream.
 */
export async function openLogStream(
  jobId: string,
  handlers: {
    onLine: (line: string) => void;
    onDone: (finalStatus: string) => void;
    onError: () => void;
  },
): Promise<() => void> {
  const id = encodeURIComponent(jobId);
  const { ticket } = await request<{ ticket: string; expires_in: number }>(
    `/dashboard/jobs/${id}/stream-ticket`,
    { method: "POST" },
  );
  const source = new EventSource(
    `${API_URL}/dashboard/jobs/${id}/logs/stream?ticket=${encodeURIComponent(ticket)}`,
  );
  let finished = false;
  const close = () => {
    finished = true;
    source.close();
  };
  source.onmessage = (event) => handlers.onLine(event.data);
  source.addEventListener("done", (event) => {
    close();
    handlers.onDone((event as MessageEvent).data);
  });
  source.onerror = () => {
    if (finished) return;
    // EventSource would retry with the same, already-spent ticket.
    close();
    handlers.onError();
  };
  return close;
}

// ---------------------------------------------------------------- admin (read-only)
// Shapes from docs/reference/admin-api.md in the cloud repo. Every call needs an admin
// sign-in: a signed-in non-admin gets 403 `not_admin`. Times are ISO 8601 UTC; null means unknown.

export interface AdminPage<T> {
  items: T[];
  next_cursor: string | null;
}

export interface AdminOverview {
  generated_at: string;
  boards: { total: number; by_state: Record<string, number> };
  attention: {
    boards_in_error: { fpga_id: number; since: string | null; reason: string | null }[];
    pending_applications: number;
  };
  last_7_days: {
    active_users: number;
    builds: number;
    failed: number;
    failure_rate: number | null;
    build_minutes: number;
    cost_estimate_usd: number;
    board_seconds: number | null;
    // The fields below are newer (Cloud #170); absent from an older API.
    since?: string | null;
    cloud_builds?: number;
    local_builds?: number;
    board_sessions?: number;
    board_users?: number;
  };
  builds_per_day: AdminBuildsOnDay[];
  failures_by_stage: AdminStageFailures[];
  top_users_this_month: AdminTopUser[];
  /** The rate behind every cost estimate. Absent from an older API. */
  cost_per_build_minute_usd?: number | null;
}

export interface AdminUserBuildsOnDay {
  username: string;
  builds: number;
  cloud: number;
  local: number;
  build_minutes: number;
}

export interface AdminBuildsOnDay {
  day: string;
  complete: number;
  failed: number;
  cancelled: number;
  in_progress: number;
  cloud?: number;
  local?: number;
  by_user?: AdminUserBuildsOnDay[];
}

export interface AdminFailureCause {
  cause: string;
  count: number;
  example_job_id: string;
}

export interface AdminStageFailures {
  stage: string;
  count: number;
  label?: string | null;
  description?: string | null;
  causes?: AdminFailureCause[];
}

export interface AdminTopUser {
  username: string;
  build_minutes: number;
  builds: number;
  cloud_builds?: number;
  local_builds?: number;
  cost_estimate_usd?: number;
}

export interface AdminSession {
  session_id: string;
  owner: string;
  created_at: string | null;
  expires_at: string | null;
  idle_expires_at: string | null;
  max_expires_at: string | null;
  ended_at: string | null;
  end_reason: string | null;
}

export interface AdminBoard {
  fpga_id: number;
  state: string;
  state_since: string | null;
  owner: string | null;
  session: AdminSession | null;
  current_job_id: string | null;
  current_job_created_at: string | null;
  jtag_present: boolean | null;
  network_up: boolean | null;
  last_error: { at: string | null; reason: string | null } | null;
  /**
   * False when an admin took the board out of the build rotation (`POST /admin/boards/{id}/offline`).
   * Absent from an API older than the online/offline actions; then the app offers neither.
   */
  online?: boolean;
}

export interface AdminBoardEvent {
  id: number;
  fpga_id: number;
  at: string;
  from_state: string | null;
  to_state: string;
  actor: string;
  reason: string | null;
}

export interface AdminBuild {
  job_id: string;
  owner: string;
  project: string | null;
  command: string | null;
  filename: string | null;
  status: string;
  display_status: string;
  fpga_id: number | null;
  failed_stage: string | null;
  error: string | null;
  created_at: string;
  build_started_at: string | null;
  build_finished_at: string | null;
  finished_at: string | null;
  build_seconds: number | null;
  total_seconds: number | null;
  board_seconds: number | null;
}

export interface AdminUser {
  username: string;
  full_name: string | null;
  email: string | null;
  affiliation: string | null;
  intended_use: string | null;
  status: string;
  applied_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  max_concurrent_boards: number;
  max_session_minutes: number;
  quota_used_minutes: number;
  quota_limit_minutes: number;
  /** All the user's builds ever (the API does not limit it to this month), like `last_build_at`. */
  builds: number;
  last_build_at: string | null;
  boards_held: number[];
  // Newer fields (Cloud #170); absent from an older API.
  builds_this_month?: number;
  cloud_builds_this_month?: number;
  local_builds_this_month?: number;
  cost_this_month_usd?: number;
}

export interface AdminUserPage extends AdminPage<AdminUser> {
  counts: Record<string, number>;
}

export interface AdminActivity {
  at: string;
  source: string;
  /** null when the API does not know who acted. */
  actor: string | null;
  actor_type: string;
  action: string;
  target_type: string;
  target: string | null;
  from_state: string | null;
  to_state: string | null;
  reason: string | null;
  /** Where an admin action came from: "dashboard" or "cli"; null for board changes and older rows. */
  via?: string | null;
}

/** What an admin action did (`POST /admin/...`). */
export interface ActionResult {
  action: string;
  target_type: string;
  target: string;
  reason: string | null;
  at: string;
  reset_job_id?: string | null;
  session_owner?: string | null;
  sessions_ended?: number[];
  builds_cancelled?: string[];
  builds_not_cancelled?: string[];
  /**
   * Online/offline only: false when the change was made but its audit line could not be written,
   * so it won't show on the Activity page. Every other action is refused instead.
   */
  audit_logged?: boolean;
}

/** One session owner's share of a usage bucket. `owner` is the account's internal name. */
export interface OwnerUsage {
  owner: string;
  reserved: number;
  board_seconds: number;
}

/** One bucket of `GET /admin/boards/usage`. */
export interface BoardUsageBucket {
  start: string;
  /** The last bucket ends at the request's end (now) and may be shorter. */
  end: string;
  /** Average boards reserved over the bucket: `board_seconds` / its length. */
  reserved: number;
  board_seconds: number;
  /**
   * Who held them: the top owners (at most 5), most first, plus everyone else in `others`; their
   * `reserved` add up to the bucket's. Absent from an API older than this breakdown.
   */
  by_owner?: OwnerUsage[];
  others?: { owners: number; reserved: number; board_seconds: number } | null;
}

/** One line of a board's history (`GET /admin/boards/{id}/history`, Cloud #185). */
export interface BoardHistoryItem {
  kind: "availability" | "session" | "build";
  /** The action, the session's start, or the build's submit. */
  at: string;
  /** The admin, the session owner or the build owner. */
  who: string | null;
  action?: string | null;
  reason?: string | null;
  via?: string | null;
  session_id?: string | null;
  ended_at?: string | null;
  end_reason?: string | null;
  held_now?: boolean | null;
  seconds?: number | null;
  job_id?: string | null;
  status?: string | null;
  display_status?: string | null;
  failed_stage?: string | null;
  finished_at?: string | null;
}

/** One board's numbers over a range (`GET /admin/boards/{id}/summary`, Cloud #185). */
export interface BoardSummary {
  fpga_id: number;
  start: string;
  end: string;
  board_seconds: number;
  /** Share of the range the board was held by sessions, 0 to 1. */
  reserved_fraction: number;
  sessions: number;
  builds: number;
  failed_builds: number;
  /** The latest offline/online action on the board, whenever it was. */
  last_availability: BoardHistoryItem | null;
}

/** Boards reserved over time (`GET /admin/boards/usage`, Cloud #185). */
export interface BoardUsage {
  generated_at: string;
  start: string;
  end: string;
  step_seconds: number;
  /** Boards in service now (not per bucket). */
  total_boards: number;
  items: BoardUsageBucket[];
}

/** One day's numbers for the site and the docs together, or for one host (`GET /admin/traffic`). */
export interface TrafficCounts {
  /** Distinct people that day (Umami); null before Umami counted, or while it is down. */
  visitors: number | null;
  /** Cloudflare Web Analytics; null while Cloudflare is down. */
  visits: number | null;
  views: number | null;
}

/** A New York day. */
export interface TrafficDay {
  day: string;
  /** Today: counted so far. */
  partial: boolean;
  /** Cloudflare answered with a sample: visits and page views are estimates. */
  estimate: boolean;
  /** The sites with `in_totals`; a person on both counts once. */
  total: TrafficCounts;
  /** By host. */
  sites: Record<string, TrafficCounts>;
}

export interface TrafficSource {
  status: "ok" | "unavailable" | "not_configured";
  /** Umami: the first day it counted. */
  since?: string | null;
}

/** Site traffic, the daily email's numbers (`GET /admin/traffic`). */
export interface AdminTraffic {
  generated_at: string;
  timezone: string;
  sites: { host: string; label: string; in_totals: boolean }[];
  /** The last 30 days and today, oldest first. */
  days: TrafficDay[];
  cloudflare: TrafficSource;
  umami: TrafficSource;
}

/**
 * Run an admin action. Sent like the admin reads, with the session cookie; the browser adds the
 * dashboard's Origin, which the API requires on a cookie-signed POST (403 `origin_not_allowed`
 * otherwise).
 */
export const postAdminAction = (path: string, body: Record<string, string>) =>
  request<ActionResult>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function query(params: Record<string, string | number | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const getAdminOverview = () => request<AdminOverview>("/admin/overview");
export const getLiveTraffic = () => request<{ visitors: number | null }>("/admin/traffic/live");
export const getAdminTraffic = () => request<AdminTraffic>("/admin/traffic");
export const getAdminBoards = () =>request<{ items: AdminBoard[] }>("/admin/boards");
export const getAdminBoardUsage = (f: { start: string; step: number }) =>
  request<BoardUsage>(`/admin/boards/usage${query(f)}`);
export const getAdminBoardHistory = (fpgaId: number, f: { kind?: string; cursor?: string | null }) =>
  request<AdminPage<BoardHistoryItem>>(`/admin/boards/${fpgaId}/history${query({ limit: 25, ...f })}`);
export const getAdminBoardSummary = (fpgaId: number, f: { start: string }) =>
  request<BoardSummary>(`/admin/boards/${fpgaId}/summary${query(f)}`);
export const getAdminBoardEvents = (fpgaId: number, cursor?: string | null) =>
  request<AdminPage<AdminBoardEvent>>(`/admin/boards/${fpgaId}/events${query({ limit: 20, cursor })}`);
export const getAdminBuilds = (f: { status?: string; user?: string; fpga_id?: string; cursor?: string | null }) =>
  request<AdminPage<AdminBuild>>(`/admin/builds${query({ limit: 50, ...f })}`);
export const getAdminUsers = (f: { status?: string; cursor?: string | null; limit?: number }) =>
  request<AdminUserPage>(`/admin/users${query({ limit: 50, ...f })}`);
export const getAdminActivity = (f: { actor_type?: string; cursor?: string | null }) =>
  request<AdminPage<AdminActivity>>(`/admin/activity${query({ limit: 50, ...f })}`);

/**
 * Is the signed-in user an admin? The API has no flag for it: a non-admin gets 403 `not_admin`
 * from any /admin call, which is what the admin API doc says the app should use to hide the pages.
 * Any other failure (offline, 5xx) counts as "not an admin" so the normal dashboard never breaks.
 */
export async function probeAdmin(): Promise<boolean> {
  try {
    await request<unknown>("/admin/users?limit=1");
    return true;
  } catch {
    return false;
  }
}

export const getMcpConsent = (id: string) =>
  request<{ client: string; account: string; operate: boolean }>(`/auth/mcp/${encodeURIComponent(id)}`);

export const decideMcpConsent = (id: string, approve: boolean, operate: boolean) =>
  request<{ redirect: string }>(`/auth/mcp/${encodeURIComponent(id)}?approve=${approve}&operate=${operate}`, {
    method: "POST",
  });

export async function startMinuteCheckout(minutes: number): Promise<string> {
  const { url } = await request<{ url: string }>(`/billing/build-minutes/${minutes}`, {
    method: "POST",
  });
  return url;
}

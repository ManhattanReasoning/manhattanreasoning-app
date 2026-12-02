// The admin actions (docs/reference/admin-api.md, "Admin actions"): when each applies, what its
// confirm dialog says, what it sends, and how its answer and errors read. No markup here, so the
// rules can be tested without a browser.
import { ApiError, postAdminAction, type ActionResult, type AdminBoard, type AdminBuild, type AdminUser } from "./api";
import { boardName, shortId } from "./format";
import { explainError } from "./messages";
import { canCancel } from "./phase";

/** The API's limit on a reason. */
export const MAX_REASON = 500;

export interface ActionSpec {
  /** The button's label. */
  label: string;
  /** The dialog's title: the action and its target. */
  title: string;
  /** What will happen, and to whom, in full. */
  consequence: string;
  /** The confirm button's label ("Suspend bob"). */
  confirm: string;
  /** While the request is in flight. */
  working: string;
  /** The API refuses a blank reason (422). */
  reasonRequired: boolean;
  path: string;
  /** Sent with the reason; end-session names the session the admin saw. */
  extra?: Record<string, string>;
  /** What the text box is called, when not "Reason" (online/offline take a note). */
  reasonLabel?: string;
  /** An action that restores something (Bring online): drawn plain, not in the danger colour. */
  restorative?: boolean;
}

const enc = encodeURIComponent;

/** A session still running on the board (a session the API reports as ended is not). */
const liveSession = (b: AdminBoard) => (b.session && !b.session.ended_at ? b.session : null);

export function endSessionAction(b: AdminBoard): ActionSpec | null {
  const s = liveSession(b);
  if (!s) return null;
  const who = s.owner || b.owner || "someone";
  return {
    label: "End session",
    title: `End ${who}'s session on ${boardName(b.fpga_id)}?`,
    consequence: `${who} loses ${boardName(b.fpga_id)} now and any stream they have open to it closes. The board is then wiped and freed for the next user.`,
    confirm: "End session",
    working: "Ending…",
    reasonRequired: true,
    path: `/admin/boards/${b.fpga_id}/end-session`,
    extra: { session_id: s.session_id },
  };
}

/** States the API will reset: a board left dirty or in error, that nobody holds. */
export const RESETTABLE = ["dirty", "error"];

export function resetBoardAction(b: AdminBoard): ActionSpec | null {
  if (!RESETTABLE.includes(b.state) || liveSession(b)) return null;
  return {
    label: "Reset board",
    title: `Reset ${boardName(b.fpga_id)}?`,
    consequence: `${boardName(b.fpga_id)} is ${b.state === "error" ? "in error" : "dirty"}. Resetting wipes it and returns it to idle so it can be used again.`,
    confirm: "Reset board",
    working: "Resetting…",
    reasonRequired: false,
    path: `/admin/boards/${b.fpga_id}/reset`,
  };
}

/**
 * Take offline / Bring online, whichever applies; nothing on an API too old to say whether the
 * board is online. Offline ends nothing by itself (Cloud `set_board_availability`): the board just
 * stops being handed new builds.
 */
export function availabilityAction(b: AdminBoard): ActionSpec | null {
  if (b.online === undefined) return null;
  const name = boardName(b.fpga_id);
  if (b.online) {
    return {
      label: "Take offline",
      title: `Take ${name} offline?`,
      consequence:
        `${name} stops being given new builds, and its build slot isn't handed out, so there is one board fewer for builds. ` +
        `Nothing running is ended: a session already on it runs until it's released, and the board's state and hardware are untouched. ` +
        `Builds waiting for peripherals that only offline boards have are failed, and new builds asking for them are refused.`,
      confirm: "Take offline",
      working: "Taking offline…",
      reasonRequired: false,
      reasonLabel: "Note",
      path: `/admin/boards/${b.fpga_id}/offline`,
    };
  }
  return {
    label: "Bring online",
    title: `Bring ${name} back online?`,
    consequence: `${name} goes back into the build rotation: new builds can be placed on it again.`,
    confirm: "Bring online",
    working: "Bringing online…",
    reasonRequired: false,
    restorative: true,
    reasonLabel: "Note",
    path: `/admin/boards/${b.fpga_id}/online`,
  };
}

/** A build can be cancelled while queued, building or waiting for a board; not once flashing. */
export function canCancelBuild(b: Pick<AdminBuild, "status" | "display_status">): boolean {
  if (b.status === "queued") return true;
  return b.status === "running" && b.display_status !== "flashing";
}

export function cancelBuildAction(b: AdminBuild): ActionSpec | null {
  if (!canCancelBuild(b)) return null;
  return cancelSpec(b);
}

/**
 * Which Cancel the build detail page shows, given the build's phase (`phase.ts`), whether it is the
 * viewer's own build and whether the viewer is an admin. Never two: on their own build an admin
 * gets the owner's Cancel (`DELETE /jobs/{id}`), as any user does; on someone else's, the admin
 * Cancel (`POST /admin/builds/{id}/cancel`, audited, with a reason). Only before the board is
 * involved: queued, building or waiting for a board.
 */
export function detailCancelKind(phase: string, mine: boolean, isAdmin: boolean | undefined): "owner" | "admin" | null {
  if (!canCancel(phase)) return null;
  if (mine) return "owner";
  return isAdmin === true ? "admin" : null;
}

/** The admin Cancel for any build, by id and owner. */
export function cancelSpec(b: { job_id: string; owner: string }): ActionSpec {
  return {
    label: "Cancel",
    title: `Cancel build #${shortId(b.job_id)} by ${b.owner}?`,
    consequence: `The build stops now and can't be resumed; ${b.owner} sees it as cancelled. Build minutes it has used so far still count toward their quota.`,
    confirm: "Cancel build",
    working: "Cancelling…",
    reasonRequired: false,
    path: `/admin/builds/${enc(b.job_id)}/cancel`,
  };
}

export function suspendAction(u: Pick<AdminUser, "username" | "status">): ActionSpec | null {
  if (u.status !== "active") return null;
  return {
    label: "Suspend",
    title: `Suspend ${u.username}?`,
    consequence: `This refuses every request ${u.username} makes, ends their sessions (and wipes those boards) and cancels their builds in flight. A build already flashing can't be cancelled; it will start a session when it lands, so suspend them again afterwards.`,
    confirm: `Suspend ${u.username}`,
    working: "Suspending…",
    reasonRequired: true,
    path: `/admin/users/${enc(u.username)}/suspend`,
  };
}

export function reactivateAction(u: Pick<AdminUser, "username" | "status">): ActionSpec | null {
  if (u.status !== "suspended") return null;
  return {
    label: "Reactivate",
    title: `Reactivate ${u.username}?`,
    consequence: `${u.username} becomes active again: they can sign in, build and take boards. Builds and sessions ended by the suspension stay ended.`,
    confirm: `Reactivate ${u.username}`,
    working: "Reactivating…",
    reasonRequired: false,
    path: `/admin/users/${enc(u.username)}/reactivate`,
  };
}

/** Whether the dialog may send: not already sending, and a reason when one is required. */
export function canConfirm(spec: ActionSpec, reason: string, busy: boolean): boolean {
  if (busy) return false;
  const r = reason.trim();
  if (r.length > MAX_REASON) return false;
  return !spec.reasonRequired || r.length > 0;
}

/** The JSON body: the trimmed reason (left out when blank and optional) plus any extra fields. */
export function actionBody(spec: ActionSpec, reason: string): Record<string, string> {
  const r = reason.trim();
  return { ...(r ? { reason: r } : {}), ...(spec.extra ?? {}) };
}

export const runAction = (spec: ActionSpec, reason: string) => postAdminAction(spec.path, actionBody(spec, reason));

const ACTION_ERRORS: Record<string, string> = {
  session_changed:
    "The session on this board changed since the page loaded (it may have timed out and someone else's build landed). Nothing was ended. The board list has been refreshed: check it and try again.",
  no_active_session: "Nobody holds this board any more, so there is no session to end.",
  board_in_use: "Someone holds this board. End their session instead; that wipes the board too.",
  fpga_not_resettable: "This board can't be reset in its current state. Only a board left dirty or in error can.",
  fpga_not_found: "This board isn't in service.",
  job_not_found: "That build no longer exists.",
  job_not_cancellable: "This build can't be cancelled any more: it is flashing onto a board or has finished.",
  user_not_found: "There is no user with that GitHub login.",
  user_not_active: "Only an active user can be suspended. This one is pending or rejected.",
  cannot_suspend_admin: "Admins can't be suspended.",
  user_not_suspended: "This user isn't suspended.",
  origin_not_allowed:
    "The API refused the request because it didn't come from the dashboard's own address. Open the dashboard at its usual address and try again.",
  not_admin: "This account isn't an admin.",
  db_unavailable: "The user database is unavailable right now. Nothing was changed; try again shortly.",
};

/** A failed action in plain words. Errors that mean "the page is out of date" say so. */
export function explainActionError(err: unknown): string {
  if (err instanceof ApiError) {
    if (ACTION_ERRORS[err.code]) return ACTION_ERRORS[err.code];
    if (err.status === 422) return `The reason is missing or too long (it must be 1 to ${MAX_REASON} characters).`;
    if (err.status === 409) return err.message;
  }
  return explainError(err);
}

/** Errors after which the page's data is stale and should be loaded again. */
export const refreshAfterError = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 409);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The toast after a success: what the API says it did. */
export function successMessage(r: ActionResult): string {
  switch (r.action) {
    case "board:session_ended":
      return `Ended ${r.session_owner ? `${r.session_owner}'s` : "the"} session on ${boardName(r.target)}. The board is being wiped.`;
    case "board:reset":
      return `${boardName(r.target)} is being reset.`;
    case "build:cancelled":
      return `Cancelled build #${shortId(r.target)}.`;
    case "user:suspended": {
      const parts = [`Suspended ${r.target}.`];
      const ended = r.sessions_ended ?? [];
      const cancelled = r.builds_cancelled ?? [];
      const left = r.builds_not_cancelled ?? [];
      if (ended.length) parts.push(`Ended their sessions on ${ended.map(boardName).join(", ")}.`);
      if (cancelled.length) parts.push(`Cancelled ${plural(cancelled.length, "build")}.`);
      if (left.length)
        parts.push(`${plural(left.length, "build was", "builds were")} already flashing and couldn't be cancelled: suspend them again once it lands.`);
      return parts.join(" ");
    }
    case "user:reactivated":
      return `${r.target} is active again.`;
    case "board:offline":
      return withAudit(r, `${boardName(r.target)} is offline: no new builds will be placed on it.`);
    case "board:online":
      return withAudit(r, `${boardName(r.target)} is back online.`);
    default:
      return "Done.";
  }
}

const withAudit = (r: ActionResult, text: string) =>
  r.audit_logged === false
    ? `${text} But the audit log couldn't be written, so this change and its note won't appear on the Activity page.`
    : text;

/** The toast's tone: amber when part of the action didn't go through or wasn't recorded. */
export const successTone = (r: ActionResult): "good" | "warn" =>
  (r.builds_not_cancelled?.length ?? 0) > 0 || r.audit_logged === false ? "warn" : "good";

// Admin actions: when each button shows, what the dialog asks, what is sent, how errors read.
// Shapes follow docs/reference/admin-api.md ("Admin actions") in the cloud repo; names are made up.
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actionBody,
  availabilityAction,
  canCancelBuild,
  canConfirm,
  cancelBuildAction,
  cancelSpec,
  detailCancelKind,
  endSessionAction,
  explainActionError,
  reactivateAction,
  refreshAfterError,
  resetBoardAction,
  runAction,
  successMessage,
  successTone,
  suspendAction,
} from "./adminActions";
import { ApiError, type AdminActivity, type AdminBoard, type AdminBuild } from "./api";
import { ActionDialogView } from "./components/AdminAction";
import { ActivityRow, describeActivity, Target } from "./pages/admin/AdminActivity";
import { BoardActions, OfflineBadge, rotationText } from "./pages/admin/AdminBoards";
import { UserActions } from "./pages/admin/AdminUsers";

const html = (node: ReactNode) => renderToString(<MemoryRouter>{node}</MemoryRouter>);

function board(over: Partial<AdminBoard>): AdminBoard {
  return {
    fpga_id: 3,
    state: "idle",
    state_since: null,
    owner: null,
    session: null,
    current_job_id: null,
    current_job_created_at: null,
    jtag_present: true,
    network_up: true,
    last_error: null,
    ...over,
  };
}

const session = {
  session_id: "9b1e0000-0000-4000-8000-000000000000",
  owner: "bob",
  created_at: "2026-11-30T10:00:00Z",
  expires_at: "2026-11-30T12:00:00Z",
  idle_expires_at: null,
  max_expires_at: null,
  ended_at: null,
  end_reason: null,
};

function build(over: Partial<AdminBuild>): AdminBuild {
  return {
    job_id: "5f0c0000-0000-4000-8000-000000000000",
    owner: "bob",
    project: "sat",
    command: null,
    filename: "sat.py",
    status: "running",
    display_status: "building",
    fpga_id: null,
    failed_stage: null,
    error: null,
    created_at: "2026-11-30T10:00:00Z",
    build_started_at: null,
    build_finished_at: null,
    finished_at: null,
    build_seconds: null,
    total_seconds: null,
    board_seconds: null,
    ...over,
  };
}

describe("which buttons show", () => {
  it("offers End session only on a board with a live session, and Reset only on a free dirty or error board", () => {
    expect(endSessionAction(board({}))).toBeNull();
    expect(endSessionAction(board({ state: "reserved", owner: "bob", session }))).not.toBeNull();
    expect(endSessionAction(board({ state: "reserved", session: { ...session, ended_at: "2026-11-30T11:00:00Z" } }))).toBeNull();
    for (const state of ["idle", "programming", "reserved"]) expect(resetBoardAction(board({ state }))).toBeNull();
    expect(resetBoardAction(board({ state: "error" }))).not.toBeNull();
    expect(resetBoardAction(board({ state: "dirty" }))).not.toBeNull();
    // Held: end the session instead (the API answers board_in_use).
    expect(resetBoardAction(board({ state: "dirty", owner: "bob", session }))).toBeNull();
  });

  it("draws no board buttons when nothing applies", () => {
    const out = html(<BoardActions board={board({})} onDone={() => {}} />);
    expect(out).not.toContain("<button");
    expect(html(<BoardActions board={board({ state: "error" })} onDone={() => {}} />)).toContain("Reset board");
  });

  it("offers Cancel while queued, building or waiting for a board; not flashing or finished", () => {
    expect(canCancelBuild({ status: "queued", display_status: "queued" })).toBe(true);
    expect(canCancelBuild({ status: "running", display_status: "building" })).toBe(true);
    expect(canCancelBuild({ status: "running", display_status: "waiting_for_board" })).toBe(true);
    expect(canCancelBuild({ status: "running", display_status: "flashing" })).toBe(false);
    for (const s of ["complete", "failed", "cancelled"]) expect(canCancelBuild({ status: s, display_status: s })).toBe(false);
  });

  it("offers Suspend to active users and Reactivate to suspended ones only", () => {
    expect(suspendAction({ username: "bob", status: "active" })).not.toBeNull();
    expect(reactivateAction({ username: "bob", status: "active" })).toBeNull();
    expect(reactivateAction({ username: "bob", status: "suspended" })).not.toBeNull();
    expect(suspendAction({ username: "bob", status: "suspended" })).toBeNull();
    for (const status of ["pending", "rejected"]) {
      expect(html(<UserActions u={{ username: "bob", status }} onDone={() => {}} />)).not.toContain("<button");
    }
    expect(html(<UserActions u={{ username: "bob", status: "active" }} onDone={() => {}} />)).toContain(">Suspend<");
  });
});

describe("the confirm dialog", () => {
  const view = (spec: NonNullable<ReturnType<typeof suspendAction>>, reason: string, busy = false, error: string | null = null) =>
    renderToString(
      <ActionDialogView spec={spec} reason={reason} busy={busy} error={error} onReason={() => {}} onConfirm={() => {}} onClose={() => {}} />,
    );

  it("names the action, the target and what happens", () => {
    const out = view(suspendAction({ username: "bob", status: "active" })!, "");
    expect(out).toContain('role="dialog"');
    expect(out).toContain("Suspend bob?");
    expect(out).toContain("refuses every request bob makes, ends their sessions");
    expect(out).toContain("cancels their builds in flight");
  });

  it("requires a reason for suspend and end-session, not for the others", () => {
    const suspend = suspendAction({ username: "bob", status: "active" })!;
    const end = endSessionAction(board({ state: "reserved", owner: "bob", session }))!;
    for (const spec of [suspend, end]) {
      expect(spec.reasonRequired).toBe(true);
      expect(canConfirm(spec, "", false)).toBe(false);
      expect(canConfirm(spec, "   ", false)).toBe(false);
      expect(canConfirm(spec, "Shared their API key", false)).toBe(true);
    }
    expect(view(suspend, "")).toMatch(/type="submit"[^>]*disabled/);
    expect(view(suspend, "")).toContain("(required)");
    for (const spec of [
      resetBoardAction(board({ state: "error" }))!,
      cancelBuildAction(build({}))!,
      reactivateAction({ username: "bob", status: "suspended" })!,
    ]) {
      expect(spec.reasonRequired).toBe(false);
      expect(canConfirm(spec, "", false)).toBe(true);
    }
  });

  it("can't be confirmed twice: the button is disabled while the request is in flight", () => {
    const spec = suspendAction({ username: "bob", status: "active" })!;
    expect(canConfirm(spec, "reason", true)).toBe(false);
    const out = view(spec, "reason", true);
    expect(out).toContain("Suspending…");
    expect(out).toMatch(/type="submit"[^>]*disabled/);
  });

  it("refuses a reason past the API's 500 characters", () => {
    expect(canConfirm(suspendAction({ username: "bob", status: "active" })!, "x".repeat(501), false)).toBe(false);
  });

  it("shows the API's refusal", () => {
    const out = view(suspendAction({ username: "bob", status: "active" })!, "r", false, "Admins can't be suspended.");
    expect(out).toContain('role="alert"');
    expect(out).toContain("Admins can&#x27;t be suspended.");
  });
});

describe("what is sent", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function sent(spec: Parameters<typeof runAction>[0], reason: string) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ action: "x", target_type: "board", target: "3", reason: null, at: "2026-11-30T12:00:00Z" }), {
        status: 200,
      });
    });
    await runAction(spec, reason);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    return { path: new URL(url).pathname, body: JSON.parse(String(init.body)) };
  }

  it("ends the session the admin saw, by id, with the reason", async () => {
    const spec = endSessionAction(board({ state: "reserved", owner: "bob", session }))!;
    expect(await sent(spec, "  Stuck design ")).toEqual({
      path: "/admin/boards/3/end-session",
      body: { reason: "Stuck design", session_id: session.session_id },
    });
  });

  it("resets, cancels, suspends and reactivates at their endpoints", async () => {
    expect(await sent(resetBoardAction(board({ state: "error" }))!, "")).toEqual({ path: "/admin/boards/3/reset", body: {} });
    expect(await sent(cancelBuildAction(build({}))!, "runaway")).toEqual({
      path: "/admin/builds/5f0c0000-0000-4000-8000-000000000000/cancel",
      body: { reason: "runaway" },
    });
    expect(await sent(suspendAction({ username: "bob", status: "active" })!, "abuse")).toEqual({
      path: "/admin/users/bob/suspend",
      body: { reason: "abuse" },
    });
    expect(await sent(reactivateAction({ username: "bob", status: "suspended" })!, "")).toEqual({
      path: "/admin/users/bob/reactivate",
      body: {},
    });
  });

  it("leaves a blank optional reason out", () => {
    expect(actionBody(resetBoardAction(board({ state: "dirty" }))!, "   ")).toEqual({});
  });
});

describe("answers and errors", () => {
  it("explains each refusal, and refreshes the page after a stale-state one", () => {
    const changed = new ApiError(409, "session_changed", "x");
    expect(explainActionError(changed)).toMatch(/session on this board changed.*Nothing was ended/);
    expect(refreshAfterError(changed)).toBe(true);
    expect(explainActionError(new ApiError(409, "fpga_not_resettable", "x"))).toMatch(/can't be reset/);
    expect(explainActionError(new ApiError(409, "board_in_use", "x"))).toMatch(/End their session instead/);
    expect(explainActionError(new ApiError(409, "job_not_cancellable", "x"))).toMatch(/flashing onto a board or has finished/);
    expect(explainActionError(new ApiError(409, "cannot_suspend_admin", "x"))).toBe("Admins can't be suspended.");
    expect(explainActionError(new ApiError(403, "origin_not_allowed", "x"))).toMatch(/dashboard's own address/);
    expect(explainActionError(new ApiError(422, "unknown", "x"))).toMatch(/1 to 500 characters/);
    expect(explainActionError(new ApiError(409, "something_new", "The server's words."))).toBe("The server's words.");
    expect(refreshAfterError(new ApiError(403, "origin_not_allowed", "x"))).toBe(false);
  });

  it("says what a suspension did, including builds it couldn't cancel", () => {
    const text = successMessage({
      action: "user:suspended",
      target_type: "user",
      target: "bob",
      reason: "r",
      at: "2026-11-30T12:00:00Z",
      sessions_ended: [3],
      builds_cancelled: ["a", "b"],
      builds_not_cancelled: ["c"],
    });
    expect(text).toContain("Suspended bob.");
    expect(text).toContain("Board 3");
    expect(text).toContain("Cancelled 2 builds.");
    expect(text).toMatch(/1 build was already flashing/);
    expect(
      successMessage({ action: "board:session_ended", target_type: "board", target: "3", reason: "r", at: "", session_owner: "bob" }),
    ).toBe("Ended bob's session on Board 3. The board is being wiped.");
  });
});

describe("activity", () => {
  const entry = (over: Partial<AdminActivity>): AdminActivity => ({
    at: "2026-11-30T12:00:00Z",
    source: "audit",
    actor: "ana",
    actor_type: "admin",
    action: "user:suspended",
    target_type: "user",
    target: "bob",
    from_state: null,
    to_state: null,
    reason: "Shared their API key",
    via: "dashboard",
    ...over,
  });

  it("names the new admin actions and links their targets", () => {
    expect(describeActivity(entry({}))).toBe("User suspended");
    expect(describeActivity(entry({ action: "board:session_ended" }))).toBe("Session ended");
    expect(describeActivity(entry({ action: "build:cancelled" }))).toBe("Build cancelled");
    expect(html(<Target e={entry({})} />)).toContain('href="/admin/users/bob"');
    expect(html(<Target e={entry({ target_type: "build", target: "5f0c0000-0000-4000-8000-000000000000" })} />)).toContain(
      'href="/builds/5f0c0000-0000-4000-8000-000000000000"',
    );
    expect(html(<Target e={entry({ target_type: "board", target: "3" })} />)).toContain("Board 3");
  });
});

describe("build detail Cancel", () => {
  it("shows one Cancel: the owner's on your own build, the admin's on someone else's, none once on a board", () => {
    for (const phase of ["queued", "building", "waiting"]) {
      expect(detailCancelKind(phase, true, false)).toBe("owner");
      expect(detailCancelKind(phase, true, true)).toBe("owner");
      expect(detailCancelKind(phase, false, true)).toBe("admin");
      expect(detailCancelKind(phase, false, false)).toBeNull();
      // Still checking whether the viewer is an admin: no admin button yet.
      expect(detailCancelKind(phase, false, undefined)).toBeNull();
    }
    for (const phase of ["flashing", "running", "complete", "failed", "cancelled"]) {
      expect(detailCancelKind(phase, true, true)).toBeNull();
      expect(detailCancelKind(phase, false, true)).toBeNull();
    }
  });

  it("cancels someone else's build through the admin endpoint, reason optional", async () => {
    const spec = cancelSpec({ job_id: "5f0c0000-0000-4000-8000-000000000000", owner: "bob" });
    expect(spec.title).toBe("Cancel build #5f0c0000 by bob?");
    expect(spec.reasonRequired).toBe(false);
    expect(spec.path).toBe("/admin/builds/5f0c0000-0000-4000-8000-000000000000/cancel");
    expect(actionBody(spec, "")).toEqual({});
  });
});

describe("board online/offline", () => {
  it("offers Take offline on an online board, Bring online on an offline one, and neither on an older API", () => {
    expect(availabilityAction(board({}))).toBeNull();
    expect(availabilityAction(board({ online: true }))?.label).toBe("Take offline");
    expect(availabilityAction(board({ online: false }))?.label).toBe("Bring online");
    // Whatever the board is doing: offline never ends a session, so it is offered while held too.
    for (const state of ["idle", "programming", "reserved", "dirty", "error"])
      expect(availabilityAction(board({ state, online: true, owner: "bob", session }))).not.toBeNull();
    expect(html(<BoardActions board={board({ online: true })} onDone={() => {}} />)).toContain(">Take offline<");
    expect(html(<BoardActions board={board({ online: false })} onDone={() => {}} />)).toContain(">Bring online<");
  });

  it("says what offline does and doesn't do, and takes an optional note", () => {
    const off = availabilityAction(board({ online: true }))!;
    expect(off.title).toBe("Take Board 3 offline?");
    expect(off.consequence).toMatch(/stops being given new builds/);
    expect(off.consequence).toMatch(/Nothing running is ended: a session already on it runs until it's released/);
    expect(off.consequence).toMatch(/Builds waiting for peripherals that only offline boards have are failed/);
    expect(off.reasonRequired).toBe(false);
    expect(off.reasonLabel).toBe("Note");
    expect(canConfirm(off, "", false)).toBe(true);
    const out = html(
      <ActionDialogView spec={off} reason="" busy={false} error={null} onReason={() => {}} onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(out).toContain("Note");
    expect(out).toContain("(optional)");
    expect(out).not.toContain('aria-required="true"');
  });

  it("posts to the admin online/offline endpoints with the note, or no body fields without one", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ action: "board:offline", target_type: "board", target: "3", reason: null, at: "", audit_logged: true }));
    });
    try {
      await runAction(availabilityAction(board({ online: true }))!, "  JTAG flaky ");
      await runAction(availabilityAction(board({ online: false }))!, "");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/admin/boards/3/offline", "/admin/boards/3/online"]);
    expect(calls.map((c) => JSON.parse(String(c.init.body)))).toEqual([{ reason: "JTAG flaky" }, {}]);
    expect(calls.every((c) => c.init.method === "POST" && c.init.credentials === "include")).toBe(true);
  });

  it("warns when the change was made but not written to the audit log", () => {
    const r = { action: "board:offline", target_type: "board", target: "3", reason: "flaky", at: "" };
    expect(successMessage({ ...r, audit_logged: true })).toBe("Board 3 is offline: no new builds will be placed on it.");
    expect(successTone({ ...r, audit_logged: true })).toBe("good");
    // An older API without the field counts as logged.
    expect(successTone(r)).toBe("good");
    const lost = { ...r, audit_logged: false };
    expect(successMessage(lost)).toMatch(/^Board 3 is offline.*audit log couldn't be written.*won't appear on the Activity page/);
    expect(successTone(lost)).toBe("warn");
    expect(successMessage({ ...r, action: "board:online" })).toBe("Board 3 is back online.");
  });

  it("marks offline boards", () => {
    expect(html(<OfflineBadge board={{ online: false }} />)).toContain("Offline");
    expect(html(<OfflineBadge board={{ online: true }} />)).toBe("");
    expect(html(<OfflineBadge board={{}} />)).toBe("");
    expect(rotationText({ online: false })).toMatch(/^Offline: no new builds/);
    expect(rotationText({})).toMatch(/unknown/);
  });

  it("shows the actions in Activity with their note", () => {
    const e: AdminActivity = {
      at: "2026-12-02T12:00:00Z",
      source: "audit",
      actor: "ana",
      actor_type: "admin",
      action: "board:offline",
      target_type: "board",
      target: "4",
      from_state: null,
      to_state: null,
      reason: "JTAG drops out under load",
      via: "dashboard",
    };
    expect(describeActivity(e)).toBe("Board taken offline");
    expect(describeActivity({ ...e, action: "board:online" })).toBe("Board brought online");
    const row = html(
      <table>
        <tbody>
          <ActivityRow e={e} />
        </tbody>
      </table>,
    );
    expect(row).toContain("Board taken offline");
    expect(row).toContain("Board 4");
    expect(row).toContain("JTAG drops out under load");
    expect(row.replace(/<!-- -->/g, "")).toContain("via dashboard");
  });
});

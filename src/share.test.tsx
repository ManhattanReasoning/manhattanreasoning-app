// The Share control on Overview: the owner calls it makes (against a mocked
// fetch), how it reads errors, and what it shows in each state.
// Shapes follow the share-link contract; ids and tokens are made up.
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, createShare, getShare, revokeShare, setShareMode, type ShareLink } from "./api";
import { ShareControlView, type ShareActions } from "./components/ShareControl";
import keys from "./play/fixtures/share_v3/keys.json";
import screen from "./play/fixtures/share_v3/screen.json";
import { canPlay, loadShare, shareErrorMessage, shareRefreshMs, viewersLine } from "./share";

const SID = "3f9c2a71-0000-4000-8000-000000000001";

const LINK: ShareLink = {
  url: "https://app.example.test/#/play/AAAAAAAAAAAAAAAAAAAAAA",
  token: "AAAAAAAAAAAAAAAAAAAAAA",
  mode: "watch",
  channels: [screen, keys],
  channels_from: "detected",
  created_at: "2026-12-16T18:00:00Z",
  ends_at: "2026-12-16T20:00:00Z",
  viewers: 2,
  max_viewers: 50,
};

function mockFetch(status: number, body?: unknown) {
  const fn = vi.fn(async () =>
    status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

const call = (fn: ReturnType<typeof mockFetch>, i = 0) => {
  const [url, init] = fn.mock.calls[i] as unknown as [string, RequestInit];
  return { url, init, body: init.body ? JSON.parse(init.body as string) : undefined };
};

afterEach(() => vi.unstubAllGlobals());

describe("share calls", () => {
  it("creates a watch link by default, with the session cookie", async () => {
    const fetch = mockFetch(201, LINK);
    await expect(createShare(SID)).resolves.toEqual(LINK);
    const c = call(fetch);
    expect(c.url).toBe(`${API_URL}/sessions/${SID}/share`);
    expect(c.init.method).toBe("POST");
    expect(c.init.credentials).toBe("include");
    expect(c.body).toEqual({ mode: "watch" });
    expect(new Headers(c.init.headers).get("Content-Type")).toBe("application/json");
  });

  it("switches the mode with PATCH", async () => {
    const fetch = mockFetch(200, { ...LINK, mode: "play" });
    await expect(setShareMode(SID, "play")).resolves.toMatchObject({ mode: "play" });
    expect(call(fetch).init.method).toBe("PATCH");
    expect(call(fetch).body).toEqual({ mode: "play" });
  });

  it("revokes with DELETE (204)", async () => {
    const fetch = mockFetch(204);
    await expect(revokeShare(SID)).resolves.toBeUndefined();
    expect(call(fetch).init.method).toBe("DELETE");
  });

  it("reads the link with GET", async () => {
    const fetch = mockFetch(200, LINK);
    await expect(getShare(SID)).resolves.toEqual(LINK);
    expect(call(fetch).init.method).toBeUndefined();
  });

  it("turns API errors into codes", async () => {
    mockFetch(422, { detail: { error: "no_channels", message: "nothing to share" } });
    await expect(createShare(SID)).rejects.toMatchObject({ status: 422, code: "no_channels" });
  });
});

describe("loading a session's link", () => {
  it("is the link when shared", async () => {
    mockFetch(200, LINK);
    await expect(loadShare(SID)).resolves.toEqual(LINK);
  });

  it("is null when the session has no link", async () => {
    mockFetch(404, { detail: { error: "share_not_found", message: "no link" } });
    await expect(loadShare(SID)).resolves.toBeNull();
  });

  it("hides the control on an API without share routes, or for an ended session", async () => {
    mockFetch(404, { detail: "Not Found" });
    await expect(loadShare(SID)).resolves.toBe("unsupported");
    mockFetch(404, { detail: { error: "session_not_found", message: "gone" } });
    await expect(loadShare(SID)).resolves.toBe("unsupported");
  });

  it("passes other failures on", async () => {
    mockFetch(500, {});
    await expect(loadShare(SID)).rejects.toBeInstanceOf(ApiError);
  });

  it("polls only while shared", () => {
    expect(shareRefreshMs(LINK)).toBe(15_000);
    expect(shareRefreshMs(null)).toBe(0);
    expect(shareRefreshMs("unsupported")).toBe(0);
    expect(shareRefreshMs(undefined)).toBe(0);
  });
});

describe("share errors", () => {
  it.each([
    ["no_channels", 422, /nothing to share/],
    ["share_unavailable", 503, /isn't available/],
    ["board_unavailable", 503, /not answering/],
    ["session_not_found", 404, /ended/],
  ])("%s reads plainly", (code, status, re) => {
    expect(shareErrorMessage(new ApiError(status, code, "raw"))).toMatch(re);
  });

  it("falls back to the API's message", () => {
    expect(shareErrorMessage(new ApiError(400, "weird", "The API said no."))).toBe("The API said no.");
  });
});

const noop: ShareActions = {
  onShare: () => {},
  onCopy: () => {},
  onMode: () => {},
  onAskRevoke: () => {},
  onRevoke: () => {},
  onKeep: () => {},
};

function view(over: Partial<Parameters<typeof ShareControlView>[0]> = {}) {
  return renderToString(
    <ShareControlView share={LINK} busy={false} confirming={false} copied={null} error={null} actions={noop} {...over} />,
  );
}

describe("share control", () => {
  it("shows nothing until loaded, or when the API cannot share", () => {
    expect(view({ share: undefined })).toBe("");
    expect(view({ share: "unsupported" })).toBe("");
  });

  it("offers Share when there is no link", () => {
    const html = view({ share: null });
    expect(html).toContain(">Share<");
    expect(html).toContain("anyone can watch");
  });

  it("shows the link, copy, the watch/play switch, viewers and Stop sharing", () => {
    const html = view();
    expect(html).toContain(`value="${LINK.url}"`);
    expect(html).toContain("Copy link");
    expect(html).toMatch(/aria-checked="true"[^>]*>Watch only/);
    expect(html).toMatch(/aria-checked="false"[^>]*>Anyone can play/);
    expect(html).toContain("2 viewers of 50");
    expect(html).toContain("Stop sharing");
  });

  it("asks before turning the link off", () => {
    const html = view({ confirming: true });
    expect(html).toContain("Yes, turn off");
    expect(html).not.toContain("Stop sharing");
  });

  it("shows an error and the copy fallback", () => {
    const html = view({ error: "The board is not answering right now.", copied: "no" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Select the link and copy it.");
  });

  it("can't switch to play when the link has nothing viewers can send to", () => {
    const html = view({ share: { ...LINK, channels: [LINK.channels[0]] } });
    expect(html).toMatch(/disabled=""[^>]*title="This design has nothing viewers can play with\."[^>]*>Anyone can play/);
    expect(canPlay(LINK)).toBe(true);
    // by kind, never by a type name: any input, or a fifo going in
    expect(canPlay({ ...LINK, channels: [{ id: 3, name: "knobs", kind: "input", view: "dial", fields: [] }] })).toBe(true);
    expect(canPlay({ ...LINK, channels: [{ id: 4, name: "prompt", kind: "fifo", view: "text", direction: "in" }] })).toBe(true);
    expect(canPlay({ ...LINK, channels: [{ id: 5, name: "sound", kind: "fifo", view: "audio", direction: "out" }] })).toBe(false);
  });

  it("says so when the server can no longer show the link's address", () => {
    const html = view({ share: { ...LINK, url: null, token: null } });
    expect(html).toContain("can no longer show this link");
    expect(html).not.toContain("Copy link");
    expect(html).toContain("Stop sharing");
  });

  it("counts one viewer", () => {
    expect(viewersLine({ ...LINK, viewers: 1 })).toBe("1 viewer of 50");
  });
});

// The `mrg login` approval page, rendered to markup like render.test.tsx.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { CliLogin } from "./api";
import { Landing } from "./pages/Landing";
import { CliLoginView, type Outcome } from "./pages/CliLogin";

const NOW = Date.parse("2026-12-04T12:10:00Z");

function login(over: Partial<CliLogin> = {}): CliLogin {
  return {
    status: "pending",
    requested_ip: "203.0.113.7",
    viewer_ip: "198.51.100.2",
    created_at: "2026-12-04T12:08:00Z",
    expires_in: 480,
    ...over,
  };
}

function view(l: CliLogin | undefined, outcome: Outcome | null = null, problem: string | null = null) {
  return renderToString(
    <CliLoginView
      who="alice"
      login={l}
      outcome={outcome}
      busy={false}
      problem={problem}
      now={NOW}
      onDecide={() => {}}
    />,
  );
}

describe("cli login page", () => {
  it("asks once, naming the account, where and when it started", () => {
    const html = view(login());
    expect(html).toContain("alice");
    expect(html).toContain("Authorize");
    expect(html).toContain("Cancel");
    expect(html).toContain("203.0.113.7");
    expect(html).toContain("a different network");
    expect(html).toContain("2 minutes ago");
  });

  it("says when the request came from this network", () => {
    expect(view(login({ viewer_ip: "203.0.113.7" }))).toContain("(this network)");
  });

  it("confirms an approval and offers no buttons", () => {
    const html = view(login(), "approved");
    expect(html).toContain("Done.");
    expect(html).not.toContain("Authorize");
  });

  it("shows a login decided earlier as decided", () => {
    expect(view(login({ status: "approved" }))).toContain("Done.");
    expect(view(login({ status: "denied" }))).toContain("Cancelled.");
  });

  it("explains an expired or used link", () => {
    expect(view(undefined)).toContain("expired or was already used");
    expect(view(login(), "gone")).toContain("expired or was already used");
  });

  it("shows a failed action next to the buttons", () => {
    const html = view(login(), null, "Could not reach the Manhattan Reasoning API.");
    expect(html).toContain("Could not reach");
    expect(html).toContain("Authorize");
  });
});

describe("landing for a cli login link", () => {
  it("says why to sign in, and comes back to the same link", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/cli-login?id=abc"]}>
        <Landing loginError={null} expired={false} />
      </MemoryRouter>,
    );
    expect(html).toContain("finish <code>mrg login</code>");
    expect(html).toContain(encodeURIComponent("/#/cli-login?id=abc"));
  });
});

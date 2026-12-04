// The Reserved boards panel on Overview, rendered to markup like render.test.tsx.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { ApiError, type MySession } from "./api";
import { endsLine, releaseMessage, ReservedBoardsView, shortSession } from "./components/ReservedBoards";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function session(over: Partial<MySession> = {}): MySession {
  return {
    session_id: "3f9c2a71-0000-4000-8000-000000000001",
    job_id: "job-123",
    expires_at: "2026-12-04T12:48:00Z",
    created_at: "2026-12-04T11:48:00Z",
    idle_expires_at: "2026-12-04T12:48:00Z",
    max_expires_at: "2026-12-04T13:48:00Z",
    state: "reserved",
    current_job_id: null,
    peripherals: [],
    ...over,
  };
}

function view(sessions: MySession[], limit: number | null = 2) {
  return renderToString(
    <MemoryRouter>
      <ReservedBoardsView sessions={sessions} limit={limit} now={NOW} onChanged={() => {}} />
    </MemoryRouter>,
  );
}

describe("reserved boards", () => {
  it("shows nothing when you hold no board", () => {
    expect(view([])).toBe("");
  });

  it("lists each reservation with its short id, time held and time left", () => {
    const html = view([session()]);
    expect(html).toContain("Reserved boards");
    expect(html).toContain("1 of 2");
    expect(html).toContain(">3f9c2a71<");
    expect(html).toContain("held 12m 0s");
    expect(html).toContain("ends in 48m 0s if idle (at most 1h 48m)");
    expect(html).toContain('href="/builds/job-123"');
    expect(html).toContain("Release");
  });

  it("never shows which physical board", () => {
    const html = view([{ ...session(), fpga_id: 6 } as MySession]);
    expect(html).not.toMatch(/board 6|fpga/i);
  });

  it("says what is on the board", () => {
    const html = view([session({ current_job_id: "j2", peripherals: ["bme280", "mpu6050"] })]);
    expect(html).toContain("Running a job now.");
    expect(html).toContain("Peripherals: bme280, mpu6050.");
  });

  it("drops the idle clause when the hard deadline comes first", () => {
    expect(endsLine(session({ expires_at: "2026-12-04T12:05:00Z", idle_expires_at: "2026-12-04T12:30:00Z", max_expires_at: "2026-12-04T12:05:00Z" }), NOW)).toBe(
      "ends in 5m 0s",
    );
  });

  it("uses the short id mrg prints", () => {
    expect(shortSession("3f9c2a71-aaaa")).toBe("3f9c2a71");
  });

  it("explains a release that found nothing to release", () => {
    expect(releaseMessage(new ApiError(404, "session_not_found", "x"))).toBe("It had already ended.");
  });
});

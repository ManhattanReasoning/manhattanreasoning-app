// A board's history and numbers on the admin Boards detail panel: how each line reads, the kind
// filter, and the offline line. No markup here, so it can be tested without a browser.
// Data: GET /admin/boards/{id}/history and /summary (Cloud #185).
import type { AdminBoard, BoardHistoryItem, BoardSummary } from "./api";
import { formatSeconds, formatWhen, shortId } from "./format";

/** The filter tabs: label and the API's `kind`. */
export const HISTORY_KINDS: [string, string][] = [
  ["all", "All"],
  ["availability", "Availability"],
  ["sessions", "Sessions"],
  ["builds", "Builds"],
];

/** "ended by admin" from "ended_by_admin". */
const words = (s: string) => s.replace(/_/g, " ");

/** One history line as a title and a detail, in plain words. */
export function describeHistory(i: BoardHistoryItem): { title: string; detail: string | null } {
  const who = i.who ?? "someone";
  switch (i.kind) {
    case "availability": {
      const off = i.action === "board:offline";
      return {
        title: `${who} ${off ? "took the board offline" : "brought the board online"}${i.via ? ` (via ${i.via})` : ""}`,
        detail: i.reason ? `“${i.reason}”` : null,
      };
    }
    case "session": {
      const held = formatSeconds(i.seconds ?? null);
      const end = i.held_now
        ? `held now, ${held} so far`
        : i.ended_at
          ? `${held}, ended ${formatWhen(i.ended_at)}${i.end_reason ? ` (${words(i.end_reason)})` : ""}`
          : `${held}, end not recorded`;
      return { title: `${who} held the board`, detail: end };
    }
    case "build": {
      const status = words(i.display_status ?? i.status ?? "unknown");
      const failed = i.status === "failed" && i.failed_stage ? ` at ${i.failed_stage}` : "";
      return { title: `Build #${i.job_id ? shortId(i.job_id) : "—"} by ${who}`, detail: `${status}${failed}` };
    }
  }
}

/** The badge tone for a line. */
export function historyTone(i: BoardHistoryItem): "good" | "bad" | "live" | "plain" {
  if (i.kind === "availability") return i.action === "board:offline" ? "bad" : "good";
  if (i.kind === "session") return i.held_now ? "live" : "plain";
  if (i.status === "failed") return "bad";
  if (i.status === "complete") return "good";
  return i.status === "running" || i.status === "queued" ? "live" : "plain";
}

/**
 * The "Build rotation" line. For an offline board, who took it offline, when and their note, from
 * the summary's latest availability action; the general words until that has loaded.
 */
export function rotationLine(b: Pick<AdminBoard, "online">, s: Pick<BoardSummary, "last_availability"> | undefined): string {
  if (b.online === undefined) return "unknown (older API)";
  if (b.online) return "Online: takes new builds";
  const last = s?.last_availability;
  if (last && last.action === "board:offline") {
    const note = last.reason ? `: “${last.reason}”` : " (no note)";
    return `Offline since ${formatWhen(last.at)}, taken offline by ${last.who ?? "an admin"}${note}`;
  }
  return "Offline: no new builds are placed on it";
}

/** 0.375 → "37.5%", 1 → "100%". */
export const percent = (f: number) => `${Math.round(f * 1000) / 10}%`;

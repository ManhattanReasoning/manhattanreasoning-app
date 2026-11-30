/** "0b6f3c1e": enough of a job id to recognise, short enough for a table. */
export const shortId = (id: string) => id.slice(0, 8);

/** How admin views name a board. User views never show which board a build used. */
export const boardName = (id: string | number | null | undefined) =>
  id == null || id === "" ? "—" : /^\d+$/.test(String(id)) ? `Board ${id}` : String(id);

/** A stable, locale-aware timestamp; the raw value if it does not parse. */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "2026-11" → "November 2026". */
export function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Machine job status → the tone used for its badge. */
export function statusTone(status: string): "good" | "bad" | "live" | "plain" {
  switch (status.toLowerCase()) {
    case "complete":
    case "completed":
    case "passed":
      return "good";
    case "failed":
      return "bad";
    case "running":
    case "building":
    case "waiting":
    case "flashing":
      return "live";
    default:
      return "plain";
  }
}

export const isInFlight = (status: string) => status === "queued" || status === "running";

export const isFinished = (status: string) =>
  status === "complete" || status === "failed" || status === "cancelled";

/** "in 42 min", "in 1h 5m", or "now" once the time has passed. */
export function formatUntil(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "—";
  const ms = new Date(iso).getTime() - now;
  if (Number.isNaN(ms)) return "—";
  const min = Math.ceil(ms / 60000);
  if (min <= 0) return "now";
  if (min < 60) return `in ${min} min`;
  return `in ${Math.floor(min / 60)}h ${min % 60}m`;
}

/** The clock time only: "4:10 PM". */
export const formatClock = (iso: string | null | undefined): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

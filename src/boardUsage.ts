// The "Boards reserved" chart on the admin Boards page: range presets, the step-shaped line's
// geometry and the words around it. No markup here, so it can be tested without a browser.
// Data: GET /admin/boards/usage (Cloud #185), where `reserved` is the average number of boards
// reserved over each bucket (board time held in it / its length), not the peak.
import { ApiError, type BoardUsage, type BoardUsageBucket } from "./api";
import { explainError } from "./messages";

export interface Preset {
  key: string;
  label: string;
  ms: number;
  /** Bucket length sent as `step`, in seconds. */
  step: number;
  /** How a bucket is named in the tooltip and table. */
  stepWords: string;
  /** The range in words ("24 hours"). */
  rangeWords: string;
}

const HOUR = 3600_000;

export const PRESETS: Preset[] = [
  { key: "24h", label: "24h", ms: 24 * HOUR, step: 900, stepWords: "15 minutes", rangeWords: "24 hours" },
  { key: "7d", label: "7d", ms: 7 * 24 * HOUR, step: 3600, stepWords: "hour", rangeWords: "7 days" },
  { key: "30d", label: "30d", ms: 30 * 24 * HOUR, step: 6 * 3600, stepWords: "6 hours", rangeWords: "30 days" },
];

export const presetByKey = (key: string) => PRESETS.find((p) => p.key === key) ?? PRESETS[0];

/** The request for a preset: from `ms` before now, in `step`-second buckets (the API ends at now). */
export const usageQuery = (p: Preset, now: Date) => ({
  start: new Date(now.getTime() - p.ms).toISOString(),
  step: p.step,
});

/** Nothing to draw: no buckets, or no board held in any of them. */
export const isEmptyUsage = (d: BoardUsage) => d.items.length === 0 || d.items.every((b) => b.board_seconds === 0);

/** Average and peak bucket over the whole range. */
export function usageSummary(d: BoardUsage): { average: number; peak: number } {
  const span = (Date.parse(d.end) - Date.parse(d.start)) / 1000;
  const held = d.items.reduce((n, b) => n + b.board_seconds, 0);
  return { average: span > 0 ? held / span : 0, peak: Math.max(0, ...d.items.map((b) => b.reserved)) };
}

/** 1.5 → "1.5", 2 → "2", 0.3333 → "0.33". */
export const boards = (n: number) => (Math.round(n * 100) / 100).toString();

/** The chart's frame, in SVG units. */
export const FRAME = { w: 760, h: 220, left: 34, right: 14, top: 14, bottom: 26 };

export interface Geometry {
  yMax: number;
  yTicks: number[];
  /** Step-shaped line through the buckets, and the same closed down to zero for the fill. */
  line: string;
  area: string;
  refY: number;
  x: (t: number) => number;
  y: (v: number) => number;
  t0: number;
  t1: number;
}

/** Scales and paths for a series. The y axis always reaches the total so the reference line shows. */
export function usageGeometry(d: BoardUsage): Geometry {
  const { w, h, left, right, top, bottom } = FRAME;
  const t0 = Date.parse(d.items[0]?.start ?? d.start);
  const t1 = Date.parse(d.items[d.items.length - 1]?.end ?? d.end);
  const peak = Math.max(0, ...d.items.map((b) => b.reserved));
  const yMax = Math.max(1, Math.ceil(Math.max(d.total_boards, peak)));
  const every = yMax <= 8 ? 1 : Math.ceil(yMax / 4);
  const yTicks: number[] = [];
  for (let v = 0; v <= yMax; v += every) yTicks.push(v);
  const x = (t: number) => left + ((t - t0) / Math.max(1, t1 - t0)) * (w - left - right);
  const y = (v: number) => top + (1 - v / yMax) * (h - top - bottom);
  const r = (n: number) => Math.round(n * 10) / 10;
  let line = "";
  d.items.forEach((b, i) => {
    const xs = r(x(Date.parse(b.start)));
    const xe = r(x(Date.parse(b.end)));
    const yv = r(y(b.reserved));
    line += i === 0 ? `M${xs},${yv}H${xe}` : `V${yv}H${xe}`;
  });
  const area = line ? `${line}V${r(y(0))}H${r(x(t0))}Z` : "";
  return { yMax, yTicks, line, area, refY: r(y(d.total_boards)), x, y, t0, t1 };
}

/** Tick spacings to choose from: the smallest giving at most `max` ticks wins. */
const TICK_STEPS = [1, 2, 3, 6, 12, 24, 48, 72, 120, 168].map((h) => h * HOUR);

/**
 * Time ticks on round local times across the range: hours a multiple of the spacing for a day's
 * range (00:00, 06:00, ...), local midnights for longer ones.
 */
export function timeTicks(t0: number, t1: number, max = 6): number[] {
  if (t1 <= t0) return [t0];
  const every = TICK_STEPS.find((s) => (t1 - t0) / s <= max) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const midnight = new Date(t0);
  midnight.setHours(0, 0, 0, 0);
  const ticks: number[] = [];
  for (let t = midnight.getTime(); t <= t1; t += every) if (t >= t0) ticks.push(t);
  return ticks;
}

/** A tick label: time of day for a one-day range, the date otherwise. */
export function tickLabel(t: number, rangeMs: number): string {
  const d = new Date(t);
  return rangeMs <= 26 * HOUR
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Nov 17, 10:00 – 11:00" for a bucket. */
export function bucketWhen(b: BoardUsageBucket): string {
  const s = new Date(b.start);
  const e = new Date(b.end);
  const day = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return day(s) === day(e) || e.getTime() - s.getTime() < 24 * HOUR
    ? `${day(s)}, ${time(s)} – ${time(e)}`
    : `${day(s)} ${time(s)} – ${day(e)} ${time(e)}`;
}

/** The bucket under time `t` (the last one for anything past the end). */
export function bucketAt(d: BoardUsage, t: number): number {
  const i = d.items.findIndex((b) => t < Date.parse(b.end));
  return i < 0 ? d.items.length - 1 : i;
}

/** A failed load in plain words; an API without the endpoint says so. */
export function explainUsageError(err: unknown): string {
  if (err instanceof ApiError && err.status === 404)
    return "This chart needs a newer API (GET /admin/boards/usage, Cloud #185), which isn't deployed yet.";
  if (err instanceof ApiError && err.status === 422) return `The API refused the range: ${err.message}`;
  return explainError(err);
}

/** Average boards to one decimal; a share too small to show as 0.1 reads "<0.1", not "0.0". */
export function boards1(n: number): string {
  if (n > 0 && n < 0.05) return "<0.1";
  return n.toFixed(1);
}

/** At most this many owner lines in the tooltip; the rest go on one "N others" line. */
export const MAX_OWNER_LINES = 5;

export interface OwnerLine {
  /** The owner's name, or null for the "others" line. */
  owner: string | null;
  label: string;
  value: string;
}

/**
 * Who held the boards in a bucket, for the tooltip and the table: up to `MAX_OWNER_LINES` owners,
 * then one line for everyone else (the API's `others`, plus any owners past the limit). Empty on an
 * older API that sends no breakdown.
 */
export function ownerLines(b: BoardUsageBucket, max = MAX_OWNER_LINES): OwnerLine[] {
  const owners = b.by_owner ?? [];
  const shown = owners.slice(0, max);
  const lines: OwnerLine[] = shown.map((o) => ({ owner: o.owner, label: o.owner, value: boards1(o.reserved) }));
  const extra = owners.slice(max);
  const count = extra.length + (b.others?.owners ?? 0);
  const reserved = extra.reduce((n, o) => n + o.reserved, 0) + (b.others?.reserved ?? 0);
  if (count > 0) lines.push({ owner: null, label: `${count} other${count === 1 ? "" : "s"}`, value: boards1(reserved) });
  return lines;
}

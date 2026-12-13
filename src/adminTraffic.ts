// What the admin Traffic page computes from GET /admin/traffic, kept apart from the markup so it
// can be tested. The numbers are the daily email's; this only picks, averages and words them.
import type { AdminTraffic, TrafficCounts, TrafficDay } from "./api";

/** "" is the site and the docs together; otherwise a host. */
export type Scope = string;
export type Metric = keyof TrafficCounts;

export const METRICS: { key: Metric; label: string }[] = [
  { key: "visitors", label: "Unique visitors" },
  { key: "visits", label: "Visits" },
  { key: "views", label: "Page views" },
];

export const EMPTY: TrafficCounts = { visitors: null, visits: null, views: null };

/** One day's numbers for a scope. */
export function countsFor(day: TrafficDay, scope: Scope): TrafficCounts {
  return scope === "" ? day.total : (day.sites[scope] ?? EMPTY);
}

/** The scope's name: "Site + Docs" for the totals (named from the API's sites), else its label. */
export function scopeLabel(data: AdminTraffic, scope: Scope): string {
  if (scope !== "") return data.sites.find((s) => s.host === scope)?.label ?? scope;
  return data.sites.filter((s) => s.in_totals).map((s) => s.label).join(" + ") || "All sites";
}

/**
 * The average of the 7 whole days before today, or null when any of them has no count (Umami
 * started less than a week ago, a source is down) or is a Cloudflare estimate.
 */
export function weekAverage(days: TrafficDay[], scope: Scope, metric: Metric): number | null {
  const whole = days.filter((d) => !d.partial).slice(-7);
  if (whole.length < 7) return null;
  let sum = 0;
  for (const d of whole) {
    const v = countsFor(d, scope)[metric];
    if (v == null || (metric !== "visitors" && d.estimate)) return null;
    sum += v;
  }
  return sum / 7;
}

/** "12", "≈ 40" for a Cloudflare estimate, "—" for no count. */
export function formatCount(day: TrafficDay, metric: Metric, value: number | null): string {
  if (value == null) return "—";
  return metric !== "visitors" && day.estimate ? `≈ ${value.toLocaleString()}` : value.toLocaleString();
}

/** "Sat, Dec 12" from "2026-12-12", without the viewer's time zone shifting the day. */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** What the page should say about a source that isn't answering, or about Umami's first day. */
export function sourceNotes(data: AdminTraffic): { text: string; warn: boolean }[] {
  const out: { text: string; warn: boolean }[] = [];
  const word = { unavailable: "isn't answering", not_configured: "isn't set up on the server" } as const;
  if (data.cloudflare.status !== "ok")
    out.push({ text: `Cloudflare ${word[data.cloudflare.status]}: no visits or page views. Try again in a minute.`, warn: true });
  if (data.umami.status !== "ok") out.push({ text: `Umami ${word[data.umami.status]}: no unique visitors.`, warn: true });
  else if (data.umami.since && data.days.length > 0 && data.umami.since > data.days[0].day)
    out.push({ text: `Umami counts from ${dayLabel(data.umami.since)}; there are no unique visitors before that.`, warn: false });
  return out;
}

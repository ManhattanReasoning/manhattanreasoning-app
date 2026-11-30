// What the admin Overview computes from GET /admin/overview, kept apart from the markup so it can
// be tested. Every field from Cloud #170 is optional here: an API without it still renders.
import type { AdminOverview, AdminStageFailures, AdminUserBuildsOnDay } from "./api";
import { formatWhen, stageLabel } from "./format";

/** The rate the backend defaults to (4 vCPU / 30 GB Fargate in us-east-1), for wording only. */
const FALLBACK_RATE = 0.00492;

/**
 * Categorical slots for the per-user pie, in fixed order (never cycled), checked with the dataviz
 * validator against the white panel: CVD and normal-vision separation pass; contrast is relieved by
 * the legend, which names every slice with its count. Green and red are left out so a user never
 * reads as "complete" or "failed".
 */
export const PIE_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#6a4ce2"];
export const OTHER_COLOR = "#94A3B8";

export interface Slice {
  label: string;
  value: number;
  color: string;
  detail: string;
}

/** A day's builds per user as pie slices, biggest first; past the palette, the rest is "Other". */
export function userSlices(byUser: AdminUserBuildsOnDay[]): Slice[] {
  const sorted = [...byUser].filter((u) => u.builds > 0).sort((a, b) => b.builds - a.builds || a.username.localeCompare(b.username));
  const detail = (cloud: number, local: number) => splitText(cloud, local);
  const shown = sorted.length > PIE_COLORS.length ? sorted.slice(0, PIE_COLORS.length - 1) : sorted;
  const slices: Slice[] = shown.map((u, i) => ({
    label: u.username,
    value: u.builds,
    color: PIE_COLORS[i],
    detail: detail(u.cloud, u.local),
  }));
  const rest = sorted.slice(shown.length);
  if (rest.length > 0) {
    const sum = (k: "builds" | "cloud" | "local") => rest.reduce((n, u) => n + u[k], 0);
    slices.push({
      label: `${rest.length} others`,
      value: sum("builds"),
      color: OTHER_COLOR,
      detail: detail(sum("cloud"), sum("local")),
    });
  }
  return slices;
}

/** "2 cloud · 1 local", leaving out a zero side. */
export function splitText(cloud: number | undefined, local: number | undefined): string {
  if (cloud == null || local == null) return "";
  if (local === 0) return `${cloud} cloud`;
  if (cloud === 0) return `${local} local`;
  return `${cloud} cloud · ${local} local`;
}

/** SVG path for one pie slice from `start` to `end` (fractions of a turn), centred on (r, r). */
export function arcPath(r: number, start: number, end: number): string {
  if (end - start >= 0.9999) {
    // A full circle can't be one arc.
    return `M ${r} 0 A ${r} ${r} 0 1 1 ${r - 0.01} 0 Z`;
  }
  const at = (t: number) => {
    const a = 2 * Math.PI * t - Math.PI / 2;
    return `${(r + r * Math.cos(a)).toFixed(2)} ${(r + r * Math.sin(a)).toFixed(2)}`;
  };
  const large = end - start > 0.5 ? 1 : 0;
  return `M ${r} ${r} L ${at(start)} A ${r} ${r} 0 ${large} 1 ${at(end)} Z`;
}

export const money = (usd: number | null | undefined) => (usd == null ? "—" : `$${usd.toFixed(2)}`);

export const rateText = (rate: number | null | undefined) => `$${(rate ?? FALLBACK_RATE).toFixed(5)}`;

/** The explanation each "Last 7 days" tile shows on hover or focus: what is counted, over when. */
export function tileHelp(d: AdminOverview): Record<
  "active_users" | "builds" | "failure_rate" | "build_minutes" | "cost" | "board_time",
  string
> {
  const k = d.last_7_days;
  const since = k.since ?? new Date(Date.parse(d.generated_at) - 7 * 86400_000).toISOString();
  const window = `From ${formatWhen(since)} to ${formatWhen(d.generated_at)}, by when each build was submitted.`;
  const split =
    k.cloud_builds != null && k.local_builds != null
      ? ` ${k.cloud_builds} cloud (built on our Fargate build servers) and ${k.local_builds} local (built on the user's own machine; only the bitstream was uploaded).`
      : " Cloud and local builds together.";
  const sessions =
    k.board_sessions != null && k.board_users != null
      ? ` ${k.board_sessions} session${k.board_sessions === 1 ? "" : "s"} by ${k.board_users} ${k.board_users === 1 ? "person" : "people"}.`
      : "";
  return {
    active_users: `People who submitted at least one build, cloud or local. Counts build owners, not sign-ins or board sessions. ${window}`,
    builds: `Every build submitted, whatever became of it: complete, failed, cancelled or still running.${split} ${window}`,
    failure_rate: `Failed ÷ (complete + failed). Cancelled and running builds are left out, and a timed-out build counts as failed. ${k.failed} failed. ${window}`,
    build_minutes: `Cloud build time, each build rounded up to the minute. Local builds use none of our build time, so they add nothing. A build cancelled part-way counts until it stopped (at most 50 minutes); a running build counts once it ends. This is build history, not the monthly quota counter. ${window}`,
    cost: `Cloud build minutes × ${rateText(d.cost_per_build_minute_usd)} a minute, the Fargate price of the 4 vCPU / 30 GB build task. Local builds and board time cost nothing here. An estimate, not the AWS bill. ${window}`,
    board_time: `How long boards were held by sessions in this window; a session that began earlier counts from the start of the window.${sessions} Board time has no AWS cost. From ${formatWhen(since)} to ${formatWhen(d.generated_at)}.`,
  };
}

/** The stage's plain-words name: the API's label when it sends one. */
export const stageName = (f: AdminStageFailures) => f.label ?? stageLabel(f.stage);

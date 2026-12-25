// What the Share control on Overview knows about a session's share link, and
// how its errors read. The calls themselves are in api.ts.

import { ApiError, getShare, NetworkError, type ShareLink } from "./api";

/**
 * A session's link: the link, null when it has none, or "unsupported" when the
 * API has no share routes (an older server) or no longer knows the session.
 */
export type ShareState = ShareLink | null | "unsupported";

export async function loadShare(sessionId: string): Promise<ShareState> {
  try {
    return await getShare(sessionId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return err.code === "share_not_found" ? null : "unsupported";
    }
    throw err;
  }
}

/** Refresh the viewer count every so often while shared; not at all otherwise. */
export const shareRefreshMs = (s: ShareState | undefined): number =>
  s && typeof s === "object" ? 15_000 : 0;

const SHARE_ERRORS: Record<string, string> = {
  no_channels: "This design has nothing to share: no channels were declared or found on it.",
  share_unavailable: "Sharing isn't available on this server right now.",
  board_unavailable: "The board is not answering right now. Try again in a moment.",
  session_not_found: "This session has ended.",
  share_not_found: "This session is not shared any more.",
};

export function shareErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return SHARE_ERRORS[err.code] ?? err.message;
  if (err instanceof NetworkError) return err.message;
  return "That did not work. Try again.";
}

export function viewersLine(link: ShareLink): string {
  const n = link.viewers;
  return `${n} ${n === 1 ? "viewer" : "viewers"} of ${link.max_viewers}`;
}

/** Copy text; false when the browser would not (no clipboard, or not allowed). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Can viewers be let in to play? Only if the link has a viewer -> board channel. */
export const canPlay = (link: ShareLink): boolean =>
  link.channels.some((c) => c.kind === "input" || (c.kind === "fifo" && c.direction === "in"));

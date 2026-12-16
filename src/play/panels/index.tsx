// The play page is put together from the link's channel list: one panel per
// channel that has something to show. To support a new channel type (`text`
// for a chat or terminal, `registers` for readouts and knobs), add a component
// here and its shape in ../channels.ts; the page itself doesn't change.
import type { ComponentType } from "react";
import { firstOfType, type ChannelBase, type ChannelList, type KnownChannel } from "../channels";
import type { ShareMode } from "../client";
import { FramebufferPanel } from "./FramebufferPanel";
import { KeysPad } from "./KeysPad";
import type { PanelProps } from "./types";

export type { PanelProps };

type PanelFor<T extends KnownChannel["type"]> = ComponentType<PanelProps<Extract<KnownChannel, { type: T }>>>;

const PANELS: { [T in KnownChannel["type"]]: PanelFor<T> } = {
  framebuffer: FramebufferPanel,
  keys: KeysPad,
};

export interface PlannedPanel {
  channel: KnownChannel;
  Component: ComponentType<PanelProps<KnownChannel>>;
  /** It takes the keyboard. */
  keys: boolean;
}

export interface PanelPlan {
  panels: PlannedPanel[];
  /** The link sends keys, and playing is on. */
  playable: boolean;
  /** Channels this page can't show yet. */
  unknown: ChannelBase[];
}

/**
 * Which panels to show. The keyboard goes to the first picture, so you click
 * the game to play it; a `keys` channel gets its own pad only when there is no
 * picture.
 */
export function planPanels(list: ChannelList, mode: ShareMode): PanelPlan {
  const keys = firstOfType(list, "keys");
  const playable = !!keys && mode === "play";
  const firstPicture = firstOfType(list, "framebuffer");
  const panels: PlannedPanel[] = [];
  for (const c of list.known) {
    if (c.type === "keys" && (firstPicture || c !== keys)) continue;
    panels.push({
      channel: c,
      Component: PANELS[c.type] as ComponentType<PanelProps<KnownChannel>>,
      keys: playable && (c === firstPicture || (!firstPicture && c === keys)),
    });
  }
  return { panels, playable, unknown: list.unknown };
}

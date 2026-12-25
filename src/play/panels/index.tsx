// The play page is put together from the link's channel list. A panel is
// chosen by kind + view; a view this page doesn't know gets the kind's generic
// panel (generic.tsx), and only a kind it doesn't know is left out, with a
// note. To show a new view (`audio`, `text`, `readout`, `click`,
// `controls`), add a component to VIEWS; nothing else changes.
import type { ComponentType } from "react";
import {
  channelKey,
  isInbound,
  isKeysInput,
  isPaintableImage,
  type Channel,
  type ChannelList,
  type Kind,
  type SetAside,
} from "../channels";
import type { ShareMode } from "../client";
import { FifoPanel, HexDumpPanel, InputFormPanel } from "./generic";
import { ImagePanel } from "./ImagePanel";
import { KeysPad } from "./KeysPad";
import type { PanelProps } from "./types";

export type { PanelProps };

type AnyPanel = ComponentType<PanelProps<Channel>>;
const as = <C extends Channel>(p: ComponentType<PanelProps<C>>) => p as unknown as AnyPanel;

interface ViewEntry {
  kind: Kind;
  view: string;
  /** A view can need more than its name (an image format this page paints, fields a key capture needs). */
  accepts: (c: Channel) => boolean;
  Component: AnyPanel;
}

/** Views this page knows, by kind. */
const VIEWS: ViewEntry[] = [
  { kind: "region", view: "image", accepts: isPaintableImage, Component: as(ImagePanel) },
  { kind: "input", view: "keys", accepts: isKeysInput, Component: as(KeysPad) },
];

/** The generic panel for each kind. */
const GENERIC: Record<Kind, AnyPanel> = {
  region: as(HexDumpPanel),
  fifo: as(FifoPanel),
  input: as(InputFormPanel),
};

export interface PlannedPanel {
  channel: Channel;
  /** A React key: the same while the channel (id, kind, view, parameters) is unchanged. */
  key: string;
  Component: AnyPanel;
  /** The kind's generic panel, because the view isn't one this page shows. */
  generic: boolean;
  /** The `keys` input this panel captures the keyboard for, or null. */
  keys: number | null;
}

export interface PanelPlan {
  panels: PlannedPanel[];
  /** Play mode and the link has a viewer -> board channel. */
  playable: boolean;
  /** Where the keyboard is captured: the picture, a keys pad, or nowhere. */
  keyboard: "picture" | "pad" | null;
  /** Channels of a kind this page doesn't know. */
  unknown: SetAside[];
}

export function panelFor(c: Channel): { Component: AnyPanel; generic: boolean } {
  const entry = VIEWS.find((v) => v.kind === c.kind && v.view === c.view && v.accepts(c));
  return entry ? { Component: entry.Component, generic: false } : { Component: GENERIC[c.kind], generic: true };
}

/**
 * Which panels to show. The first `keys` input is captured on the first
 * picture, so you click the game to play it; it gets its own pad only when
 * there is no picture. Any other keys input gets a pad of its own.
 */
export function planPanels(list: ChannelList, mode: ShareMode): PanelPlan {
  const playable = mode === "play" && list.known.some(isInbound);
  const firstPicture = list.known.find(isPaintableImage);
  const firstKeys = list.known.find(isKeysInput);
  const panels: PlannedPanel[] = [];
  for (const c of list.known) {
    if (c === firstKeys && firstPicture) continue;
    const { Component, generic } = panelFor(c);
    const keys = playable && firstKeys && c === firstPicture ? firstKeys.id : null;
    panels.push({ channel: c, key: channelKey(c), Component, generic, keys });
  }
  const keyboard = !playable || !firstKeys ? null : firstPicture ? "picture" : "pad";
  return { panels, playable, keyboard, unknown: list.unknown };
}

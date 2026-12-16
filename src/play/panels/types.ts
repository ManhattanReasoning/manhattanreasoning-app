import type { ChannelBase } from "../channels";
import type { PlayClient, PlayState } from "../client";

/** What every channel panel is given. */
export interface PanelProps<C extends ChannelBase = ChannelBase> {
  channel: C;
  /** Null while the connection is being set up (and in tests). */
  client: PlayClient | null;
  state: PlayState;
  /** This panel takes the link's keyboard: the link has a `keys` channel and is in play mode. */
  keys: boolean;
  onFocusChange: (focused: boolean) => void;
}

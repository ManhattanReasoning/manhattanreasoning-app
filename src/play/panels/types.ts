import type { Channel } from "../channels";
import type { PlayClient, PlayState } from "../client";

/** What every channel panel is given. */
export interface PanelProps<C extends Channel = Channel> {
  channel: C;
  /** Null while the connection is being set up (and in tests). */
  client: PlayClient | null;
  state: PlayState;
  /** The `keys` input this panel captures the keyboard for, or null. */
  keys: number | null;
  /** Live and in play mode: inputs may be sent. */
  playable: boolean;
  onFocusChange: (focused: boolean) => void;
}

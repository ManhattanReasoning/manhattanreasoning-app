// A `keys` channel on a link with no picture to click: a focusable pad to type into.
import type { KeysChannel } from "../channels";
import { keyCaptureHandlers } from "./keyboard";
import type { PanelProps } from "./types";

export function KeysPad({ client, keys, onFocusChange }: PanelProps<KeysChannel>) {
  const capture = keyCaptureHandlers(client, keys, onFocusChange);
  return (
    <div className="play-keys" role="application" aria-label="Keyboard for the design" {...capture}>
      {keys ? "Click here, then type: keys go to the design." : "Keyboard (playing is off)."}
    </div>
  );
}

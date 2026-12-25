// An `input` with view `keys` and no picture to click: a focusable pad to type into.
import type { InputChannel } from "../channels";
import { keyCaptureHandlers } from "./keyboard";
import type { PanelProps } from "./types";

export function KeysPad({ channel, client, playable, onFocusChange }: PanelProps<InputChannel>) {
  const capture = keyCaptureHandlers(client, playable ? channel.id : null, onFocusChange);
  return (
    <div className="play-keys" role="application" aria-label={`Keyboard "${channel.name}"`} {...capture}>
      {playable ? "Click here, then type: keys go to the design." : "Keyboard (playing is off)."}
    </div>
  );
}

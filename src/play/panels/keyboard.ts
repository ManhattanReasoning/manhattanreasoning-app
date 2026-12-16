// Keyboard capture for a focused panel: the keys channel's input.
import type { KeyboardEvent } from "react";
import type { PlayClient } from "../client";
import { keyCode } from "../frames";

/** Event handlers for an element that sends keys while focused (when `enabled`). */
export function keyCaptureHandlers(
  client: PlayClient | null,
  enabled: boolean,
  onFocusChange: (focused: boolean) => void,
) {
  const onKey = (down: boolean) => (e: KeyboardEvent<HTMLElement>) => {
    if (!client || !enabled) return;
    // Browser shortcuts stay the browser's; Shift-Tab still moves focus away.
    // There are no codes for Ctrl, Shift, Alt or Meta themselves.
    if (down && (e.ctrlKey || e.metaKey || e.altKey)) return;
    if (e.key === "Tab" && e.shiftKey) return;
    const code = keyCode(e.key);
    if (code === null) return;
    e.preventDefault();
    client.key(code, down);
  };
  return {
    tabIndex: enabled ? 0 : -1,
    onKeyDown: onKey(true),
    onKeyUp: onKey(false),
    onFocus: () => onFocusChange(true),
    onBlur: () => {
      onFocusChange(false);
      client?.releaseAll();
    },
    onPointerDown: (e: { currentTarget: HTMLElement }) => {
      if (enabled) e.currentTarget.focus();
    },
  };
}

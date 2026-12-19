import type { KeyboardEvent } from "react";

/**
 * Alt+Enter (Option+Enter on macOS) types a newline at the caret, replacing any selection, as
 * Shift+Enter does natively; browsers type nothing for it. `insertText` keeps native undo and
 * fires `input`, so the textarea's `onChange` syncs the draft. IME composition is left alone.
 *
 * Fork-owned: upstream's composer-box stays close to its own version (the fork isolation
 * pattern), and both composers call this right before their `isSendKey` check.
 */
export function insertNewlineOnAltEnter(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Enter" || !e.altKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  document.execCommand("insertText", false, "\n");
}

import type { Item, ItemDelta } from "./items";
import { appendToolOutput } from "./tool-output";

/**
 * Apply an incremental delta to an item (pure), keeping streamed tool output to the last
 * `outputLimit` characters. The caller picks the limit: the server stores more than the web
 * preview keeps. Unknown combinations leave the item unchanged.
 */
export function applyItemDelta(item: Item, delta: ItemDelta, outputLimit: number): Item {
  switch (delta.type) {
    case "text":
      if (item.kind === "assistant_message" || item.kind === "reasoning" || item.kind === "plan") {
        return { ...item, text: item.text + delta.text };
      }
      return item;
    case "reasoning_summary":
      return item.kind === "reasoning"
        ? { ...item, summary: (item.summary ?? "") + delta.text }
        : item;
    case "tool_output":
      if (item.kind !== "tool_call") return item;
      return { ...item, output: appendToolOutput(item.output, delta.text, outputLimit) };
    case "tool_input":
      return item;
  }
}

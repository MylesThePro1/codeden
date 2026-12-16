import type { ToolOutput } from "./items";

/**
 * Tool output kept in transcript pages, live updates and the browser's live transcript. The
 * rest is fetched on demand (§6, `GET /api/sessions/:id/items/:itemId/output`).
 */
export const OUTPUT_PREVIEW_CHARS = 16_000;

/**
 * Most tool output the server stores on an item while it streams. Older output is dropped past
 * this, so every chunk rewrites a bounded row however long the command runs.
 */
export const STREAMED_OUTPUT_CHARS = 64_000;

/**
 * Most characters of one MCP text block CodeDen's MCP host lets enter a model's context
 * (`ProviderCapabilities.mcpOutputBudget`, #92). Longer text keeps its first budget worth of
 * characters behind a truncation notice; the full text goes to a file the notice names.
 */
export const MCP_TOOL_OUTPUT_BUDGET_CHARS = 32_000;

/**
 * Most characters of one whole MCP tool result (serialized) the host lets enter context after
 * the per-block budget: non-text content (images, structured content) counts toward it, so no
 * result shape bypasses the budget. Over the cap, the full result goes to the same file the
 * notice names and the agent receives only the notice.
 */
export const MCP_TOOL_OUTPUT_TOTAL_CHARS = 262_144;

/**
 * The first `budget` characters of `text`, never splitting a surrogate pair: when the cut would
 * land between a high and a low surrogate (an emoji or astral character), the pair is left out
 * whole, so the result never carries a lone surrogate.
 */
export function sliceToolTextForBudget(text: string, budget: number): string {
  if (text.length <= budget) return text;
  let end = Math.max(0, budget);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/**
 * The notice CodeDen's MCP host puts first in a truncated text block. It states what was cut
 * and where the full output is, so the agent can read the file when it needs the rest. The
 * server finds the named file to offer it as an artifact (`mcpTruncatedOutputPath`).
 */
export function mcpTruncationNotice(opts: {
  budgetChars: number;
  fullChars: number;
  path: string;
}): string {
  return (
    `[CodeDen truncated this tool result to ${opts.budgetChars} of ${opts.fullChars} characters ` +
    `(per-tool output budget). Full output: ${opts.path}]`
  );
}

const TRUNCATION_PATH = /Full output: (.+)\]/;

/** The file a truncation notice names, or undefined when `text` carries no such notice. */
export function mcpTruncatedOutputPath(text: string): string | undefined {
  const path = TRUNCATION_PATH.exec(text)?.[1]?.trim();
  return path ? path : undefined;
}

/** Size of `text` in UTF-8 bytes, as Node's `Buffer.byteLength` counts it (works in browsers). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i++;
    } else bytes += 3; // the rest of the BMP, and a lone surrogate (encoded as U+FFFD)
  }
  return bytes;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Append a streamed output chunk, keeping only the last `max` characters (the end of command
 * output is the useful part), marking the output `truncated` once anything is dropped and
 * counting every byte seen in `totalBytes`. The work per chunk is bounded by `max` and the
 * chunk, never by the output streamed so far. Pure.
 */
export function appendToolOutput(
  output: ToolOutput | undefined,
  chunk: string,
  max: number,
): ToolOutput {
  const prev = output?.text ?? "";
  const totalBytes = (output?.totalBytes ?? utf8ByteLength(prev)) + utf8ByteLength(chunk);
  if (prev.length + chunk.length <= max) {
    return { ...output, text: prev + chunk, truncated: output?.truncated ?? false, totalBytes };
  }
  const keep = max - chunk.length;
  let text = keep > 0 ? prev.slice(prev.length - keep) + chunk : chunk.slice(chunk.length - max);
  // Never start on the second half of a surrogate pair cut in two.
  if (isLowSurrogate(text.charCodeAt(0))) text = text.slice(1);
  return { ...output, text, truncated: true, totalBytes };
}

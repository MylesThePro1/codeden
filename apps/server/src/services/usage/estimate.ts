import type { Item } from "@codeden/contracts";
import { and, asc, eq, lte } from "drizzle-orm";
import { items, turns } from "../../db/schema";
import type { Tx } from "../../events/projection-db";

export interface TurnEstimate {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

/**
 * A tokenizer-style count for text whose provider reports no token usage: about four ASCII
 * characters to a token (what BPE vocabularies average for prose and code), and one token for
 * each non-ASCII character (CJK text is close to one token a character).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let wide = 0;
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) < 0x80) ascii++;
    else wide++;
  }
  return Math.ceil(ascii / 4) + wide;
}

export interface ItemText {
  /** Text that is part of the conversation context sent to the model. */
  context: string;
  /** Text the model produced in the item's turn (assistant text, reasoning, tool arguments). */
  output: string;
  /** The reasoning part of `output`. */
  reasoning: string;
}

/** The text an item adds to the context, the model's output and its reasoning. */
export function itemText(item: Item): ItemText {
  switch (item.kind) {
    case "user_message": {
      const files = item.input.attachments
        .map((a) => ("path" in a && a.path ? a.path : ""))
        .filter(Boolean)
        .join("\n");
      const text = [item.input.text, files].filter(Boolean).join("\n");
      return { context: text, output: "", reasoning: "" };
    }
    case "assistant_message":
      return { context: item.text, output: item.text, reasoning: "" };
    case "reasoning":
      return { context: "", output: item.text, reasoning: item.text };
    case "tool_call": {
      const args = item.input === undefined ? "" : JSON.stringify(item.input);
      const result = [item.output?.text ?? "", item.error?.message ?? ""]
        .filter(Boolean)
        .join("\n");
      return {
        context: [args, result].filter(Boolean).join("\n"),
        output: args,
        reasoning: "",
      };
    }
    default:
      return { context: "", output: "", reasoning: "" };
  }
}

/** One item in the order the session's turns and items ran. */
export interface TranscriptItem {
  turnId: string;
  data: Item;
}

/**
 * Estimate a turn's tokens from its transcript. Input counts the whole conversation the model
 * re-reads up to the end of the turn (prompts, earlier replies, tool calls and tool results);
 * output counts this turn's assistant text, reasoning and tool arguments. Reasoning is not
 * counted as context, since providers do not send it back.
 */
export function estimateTurnTokens(transcript: TranscriptItem[], turnId: string): TurnEstimate {
  let input = 0;
  let output = 0;
  let reasoning = 0;
  for (const { turnId: id, data } of transcript) {
    const text = itemText(data);
    input += estimateTokens(text.context);
    if (id === turnId) {
      output += estimateTokens(text.output);
      reasoning += estimateTokens(text.reasoning);
    }
  }
  return { inputTokens: input, outputTokens: output, reasoningTokens: reasoning };
}

/** The transcript of one session thread up to and including `turnId`, ordered as it ran. */
export function sessionTranscript(tx: Tx, sessionId: string, turnId: string): TranscriptItem[] {
  const target = tx
    .select({ threadId: turns.threadId, startedAt: turns.startedAt })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.id, turnId)))
    .get();
  if (!target) return [];
  return tx
    .select({ turnId: items.turnId, data: items.data })
    .from(items)
    .innerJoin(turns, and(eq(turns.sessionId, items.sessionId), eq(turns.id, items.turnId)))
    .where(
      and(
        eq(items.sessionId, sessionId),
        eq(items.threadId, target.threadId),
        lte(turns.startedAt, target.startedAt),
      ),
    )
    .orderBy(asc(turns.startedAt), asc(items.position), asc(items.id))
    .all();
}

/** Estimate one turn's tokens from the stored transcript, or undefined when it has none. */
export function estimateStoredTurn(
  tx: Tx,
  sessionId: string,
  turnId: string,
): TurnEstimate | undefined {
  const estimate = estimateTurnTokens(sessionTranscript(tx, sessionId, turnId), turnId);
  return estimate.inputTokens + estimate.outputTokens > 0 ? estimate : undefined;
}

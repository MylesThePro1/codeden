/** One model an endpoint listed. */
export interface ListedModel {
  /** The provider's own model id (a full CodeDen id adds the preset: `<preset>/<id>`). */
  id: string;
  label?: string;
  contextWindow?: number;
}

/** A message for a streamed chat request. */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: readonly ChatMessage[];
  maxTokens?: number;
  temperature?: number;
}

/** What a streamed turn produced, one event at a time. */
export type ChatEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool-call"; id?: string; name?: string; argumentsDelta: string }
  | {
      type: "done";
      finishReason?: string;
      /**
       * Only what the wire shape reported: cached input and cache writes are present when the
       * provider sent them, absent otherwise (never zero-filled or guessed).
       */
      usage?: {
        inputTokens?: number;
        outputTokens?: number;
        cachedInputTokens?: number;
        cacheWriteTokens?: number;
      };
    };

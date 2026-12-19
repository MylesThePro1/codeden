import { listAnthropicModels, streamAnthropicChat } from "./anthropic";
import type { ModelEndpoint } from "./endpoint";
import { listGeminiModels, streamGeminiChat } from "./gemini";
import { listOpenAiModels, streamOpenAiChat } from "./openai";
import type { ChatEvent, ChatRequest, ListedModel } from "./types";

export { listAnthropicModels, streamAnthropicChat } from "./anthropic";
export * from "./endpoint";
export * from "./errors";
export { listGeminiModels, streamGeminiChat } from "./gemini";
export { listOpenAiModels, streamOpenAiChat } from "./openai";
export * from "./sse";
export * from "./types";

/** The endpoint's model list, in its own shape (OpenAI-compatible, Anthropic or Gemini). */
export function listModels(endpoint: ModelEndpoint): Promise<ListedModel[]> {
  if (endpoint.kind === "anthropic-native") return listAnthropicModels(endpoint);
  if (endpoint.kind === "gemini-native") return listGeminiModels(endpoint);
  return listOpenAiModels(endpoint);
}

/** One streamed turn on the endpoint, in its own wire shape. */
export function streamChat(endpoint: ModelEndpoint, chat: ChatRequest): AsyncGenerator<ChatEvent> {
  if (endpoint.kind === "anthropic-native") return streamAnthropicChat(endpoint, chat);
  if (endpoint.kind === "gemini-native") return streamGeminiChat(endpoint, chat);
  return streamOpenAiChat(endpoint, chat);
}

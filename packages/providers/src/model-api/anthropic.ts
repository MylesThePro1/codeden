import { apiUrl, authHeaders, httpError, type ModelEndpoint, request } from "./endpoint";
import { ModelProviderError, providerMessage } from "./errors";
import { readSse, sseJson } from "./sse";
import type { ChatEvent, ChatRequest, ListedModel } from "./types";

interface AnthropicModelList {
  data?: Array<{ id?: unknown; display_name?: unknown }>;
  has_more?: boolean;
  last_id?: string | null;
}

/** Pages read at most: a huge account lists its models without unbounded requests. */
const MAX_PAGES = 5;

/** Read Anthropic's `GET /v1/models` list (a few pages at most). */
export async function listAnthropicModels(endpoint: ModelEndpoint): Promise<ListedModel[]> {
  const out: ListedModel[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = apiUrl(endpoint, "/models");
    url.searchParams.set("limit", "1000");
    if (after) url.searchParams.set("after_id", after);
    const response = await request(endpoint, url.toString(), {
      headers: authHeaders(endpoint),
    });
    if (!response.ok) throw await httpError(response, "Listing models");
    const body = (await response.json().catch(() => null)) as AnthropicModelList | null;
    if (!body || !Array.isArray(body.data))
      throw new ModelProviderError("bad-response", "The provider's model list isn't a list");
    for (const entry of body.data) {
      if (typeof entry.id !== "string" || !entry.id || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push({
        id: entry.id,
        ...(typeof entry.display_name === "string" && entry.display_name !== entry.id
          ? { label: entry.display_name }
          : {}),
      });
    }
    if (!body.has_more || !body.last_id) break;
    after = body.last_id;
  }
  return out;
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  /** Prompt-cache reads and writes, when the response reports them. */
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface AnthropicEvent {
  type?: string;
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
  content_block?: { type?: string; id?: string; name?: string };
  message?: { usage?: AnthropicUsage };
  usage?: AnthropicUsage;
  error?: { message?: string };
}

/** Stream an Anthropic Messages turn (`POST /v1/messages`, SSE). */
export async function* streamAnthropicChat(
  endpoint: ModelEndpoint,
  chat: ChatRequest,
): AsyncGenerator<ChatEvent> {
  const system = chat.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const messages = chat.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));
  const response = await request(endpoint, apiUrl(endpoint, "/messages").toString(), {
    method: "POST",
    headers: { ...authHeaders(endpoint), "content-type": "application/json" },
    body: JSON.stringify({
      model: chat.model,
      max_tokens: chat.maxTokens ?? 1024,
      messages,
      stream: true,
      ...(system ? { system } : {}),
      ...(chat.temperature !== undefined ? { temperature: chat.temperature } : {}),
    }),
  });
  if (!response.ok) throw await httpError(response, "The model turn");
  let finished = false;
  for await (const event of readSse(response.body, {
    timeoutMs: endpoint.timeoutMs,
    ...(endpoint.signal ? { signal: endpoint.signal } : {}),
  })) {
    const parsed = sseJson<AnthropicEvent>(event, "The model provider");
    if (parsed.type === "error")
      throw new ModelProviderError(
        "server",
        `The model provider failed: ${providerMessage(String(parsed.error?.message ?? ""))}`,
      );
    if (parsed.type === "content_block_start" && parsed.content_block?.type === "tool_use")
      yield {
        type: "tool-call",
        ...(parsed.content_block.id ? { id: parsed.content_block.id } : {}),
        ...(parsed.content_block.name ? { name: parsed.content_block.name } : {}),
        argumentsDelta: "",
      };
    if (parsed.type === "content_block_delta") {
      const delta = parsed.delta;
      if (delta?.type === "text_delta" && delta.text) yield { type: "text", text: delta.text };
      else if (delta?.type === "thinking_delta" && delta.thinking)
        yield { type: "reasoning", text: delta.thinking };
      else if (delta?.type === "input_json_delta" && delta.partial_json)
        yield { type: "tool-call", argumentsDelta: delta.partial_json };
    }
    if (parsed.type === "message_delta" && !finished) {
      const usage = parsed.usage;
      yield {
        type: "done",
        ...(usage
          ? {
              usage: {
                ...(usage.input_tokens !== undefined ? { inputTokens: usage.input_tokens } : {}),
                ...(usage.output_tokens !== undefined ? { outputTokens: usage.output_tokens } : {}),
                ...(usage.cache_read_input_tokens !== undefined
                  ? { cachedInputTokens: usage.cache_read_input_tokens }
                  : {}),
                ...(usage.cache_creation_input_tokens !== undefined
                  ? { cacheWriteTokens: usage.cache_creation_input_tokens }
                  : {}),
              },
            }
          : {}),
      };
      finished = true;
    }
    if (parsed.type === "message_stop") {
      if (!finished) yield { type: "done" };
      finished = true;
      break;
    }
  }
  if (!finished) yield { type: "done" };
}

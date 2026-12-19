import { apiUrl, authHeaders, httpError, type ModelEndpoint, request } from "./endpoint";
import { ModelProviderError, providerMessage } from "./errors";
import { readSse, sseJson } from "./sse";
import type { ChatEvent, ChatRequest, ListedModel } from "./types";

interface OpenAiModelEntry {
  id?: unknown;
  name?: unknown;
  model?: unknown;
  context_length?: unknown;
  context_window?: unknown;
}

interface OpenAiModelList {
  data?: unknown;
  models?: unknown;
}

/** Read an OpenAI-compatible `GET /models` list (OpenAI, Groq, vLLM, Ollama, LM Studio, …). */
export async function listOpenAiModels(endpoint: ModelEndpoint): Promise<ListedModel[]> {
  const url = apiUrl(endpoint, "/models").toString();
  const response = await request(endpoint, url, {
    headers: authHeaders(endpoint),
  });
  if (!response.ok) throw await httpError(response, "Listing models");
  const body = (await response.json().catch(() => null)) as OpenAiModelList | null;
  const entries = Array.isArray(body?.data)
    ? body.data
    : Array.isArray(body?.models)
      ? body.models
      : null;
  if (!entries)
    throw new ModelProviderError("bad-response", "The provider's model list isn't a list");
  const out: ListedModel[] = [];
  const seen = new Set<string>();
  for (const raw of entries as OpenAiModelEntry[]) {
    const id = typeof raw === "string" ? raw : (raw.id ?? raw.model ?? raw.name);
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    const context = raw.context_length ?? raw.context_window;
    out.push({
      id,
      ...(typeof raw.name === "string" && raw.name !== id ? { label: raw.name } : {}),
      ...(typeof context === "number" && Number.isInteger(context) && context > 0
        ? { contextWindow: context }
        : {}),
    });
  }
  return out;
}

interface OpenAiDelta {
  content?: unknown;
  reasoning_content?: unknown;
  reasoning?: unknown;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface OpenAiChunk {
  choices?: Array<{ delta?: OpenAiDelta; finish_reason?: string | null }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    /** Sent by providers that report prompt-cache hits; absent elsewhere. */
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string };
}

/** Stream an OpenAI-compatible `/chat/completions` turn as text, reasoning and tool calls. */
export async function* streamOpenAiChat(
  endpoint: ModelEndpoint,
  chat: ChatRequest,
): AsyncGenerator<ChatEvent> {
  const response = await request(endpoint, apiUrl(endpoint, "/chat/completions").toString(), {
    method: "POST",
    headers: { ...authHeaders(endpoint), "content-type": "application/json" },
    body: JSON.stringify({
      model: chat.model,
      messages: chat.messages,
      stream: true,
      ...(chat.maxTokens ? { max_tokens: chat.maxTokens } : {}),
      ...(chat.temperature !== undefined ? { temperature: chat.temperature } : {}),
    }),
    timeoutMs: endpoint.timeoutMs,
  });
  if (!response.ok) throw await httpError(response, "The model turn");
  let finished = false;
  for await (const event of readSse(response.body, {
    timeoutMs: endpoint.timeoutMs,
    ...(endpoint.signal ? { signal: endpoint.signal } : {}),
  })) {
    if (event.data.trim() === "[DONE]") {
      if (!finished) yield { type: "done" };
      finished = true;
      break;
    }
    const chunk = sseJson<OpenAiChunk>(event, "The model provider");
    if (chunk.error)
      throw new ModelProviderError(
        "server",
        `The model provider failed: ${providerMessage(String(chunk.error.message ?? ""))}`,
      );
    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content)
        yield { type: "text", text: delta.content };
      else if (Array.isArray(delta.content))
        for (const part of delta.content as Array<{ text?: unknown }>)
          if (typeof part.text === "string" && part.text) yield { type: "text", text: part.text };
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning) yield { type: "reasoning", text: reasoning };
      for (const call of delta.tool_calls ?? [])
        yield {
          type: "tool-call",
          ...(call.id ? { id: call.id } : {}),
          ...(call.function?.name ? { name: call.function.name } : {}),
          argumentsDelta: call.function?.arguments ?? "",
        };
      if (choice.finish_reason && !finished) {
        yield {
          type: "done",
          finishReason: choice.finish_reason,
          ...(chunk.usage
            ? {
                usage: {
                  ...(chunk.usage.prompt_tokens !== undefined
                    ? { inputTokens: chunk.usage.prompt_tokens }
                    : {}),
                  ...(chunk.usage.completion_tokens !== undefined
                    ? { outputTokens: chunk.usage.completion_tokens }
                    : {}),
                  ...(chunk.usage.prompt_tokens_details?.cached_tokens !== undefined
                    ? { cachedInputTokens: chunk.usage.prompt_tokens_details.cached_tokens }
                    : {}),
                },
              }
            : {}),
        };
        finished = true;
      }
    }
  }
  if (!finished) yield { type: "done" };
}

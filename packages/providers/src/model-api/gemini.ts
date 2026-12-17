import { apiUrl, authHeaders, httpError, type ModelEndpoint, request } from "./endpoint";
import { ModelProviderError, providerMessage } from "./errors";
import { readSse, sseJson } from "./sse";
import type { ChatEvent, ChatRequest, ListedModel } from "./types";

interface GeminiModelList {
  models?: Array<{
    name?: unknown;
    displayName?: unknown;
    inputTokenLimit?: unknown;
    supportedGenerationMethods?: unknown;
  }>;
  nextPageToken?: string;
}

const MAX_PAGES = 5;

/** `models/gemini-2.5-pro` → `gemini-2.5-pro` (the id a request path takes). */
function modelName(name: string): string {
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

/** Read Google's `GET /v1beta/models` list (a few pages at most). */
export async function listGeminiModels(endpoint: ModelEndpoint): Promise<ListedModel[]> {
  const out: ListedModel[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = apiUrl(endpoint, "/models");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await request(endpoint, url.toString(), {
      headers: authHeaders(endpoint),
    });
    if (!response.ok) throw await httpError(response, "Listing models");
    const body = (await response.json().catch(() => null)) as GeminiModelList | null;
    if (!body || !Array.isArray(body.models))
      throw new ModelProviderError("bad-response", "The provider's model list isn't a list");
    for (const entry of body.models) {
      if (typeof entry.name !== "string") continue;
      const id = modelName(entry.name);
      if (!id || seen.has(id)) continue;
      // Only models that can generate text are usable in a session.
      if (
        Array.isArray(entry.supportedGenerationMethods) &&
        !entry.supportedGenerationMethods.includes("generateContent")
      )
        continue;
      seen.add(id);
      out.push({
        id,
        ...(typeof entry.displayName === "string" && entry.displayName !== id
          ? { label: entry.displayName }
          : {}),
        ...(typeof entry.inputTokenLimit === "number" &&
        Number.isInteger(entry.inputTokenLimit) &&
        entry.inputTokenLimit > 0
          ? { contextWindow: entry.inputTokenLimit }
          : {}),
      });
    }
    if (!body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  return out;
}

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    /** Tokens served from Gemini's cache, when it reports them. */
    cachedContentTokenCount?: number;
  };
  error?: { message?: string };
}

/** Stream a Gemini `:streamGenerateContent?alt=sse` turn. */
export async function* streamGeminiChat(
  endpoint: ModelEndpoint,
  chat: ChatRequest,
): AsyncGenerator<ChatEvent> {
  const system = chat.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const contents = chat.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));
  const model = chat.model.startsWith("models/") ? chat.model.slice("models/".length) : chat.model;
  const url = apiUrl(endpoint, `/models/${encodeURIComponent(model)}:streamGenerateContent`);
  url.searchParams.set("alt", "sse");
  const response = await request(endpoint, url.toString(), {
    method: "POST",
    headers: { ...authHeaders(endpoint), "content-type": "application/json" },
    body: JSON.stringify({
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(chat.maxTokens || chat.temperature !== undefined
        ? {
            generationConfig: {
              ...(chat.maxTokens ? { maxOutputTokens: chat.maxTokens } : {}),
              ...(chat.temperature !== undefined ? { temperature: chat.temperature } : {}),
            },
          }
        : {}),
    }),
  });
  if (!response.ok) throw await httpError(response, "The model turn");
  let finished = false;
  for await (const event of readSse(response.body, {
    timeoutMs: endpoint.timeoutMs,
    ...(endpoint.signal ? { signal: endpoint.signal } : {}),
  })) {
    const chunk = sseJson<GeminiChunk>(event, "The model provider");
    if (chunk.error)
      throw new ModelProviderError(
        "server",
        `The model provider failed: ${providerMessage(String(chunk.error.message ?? ""))}`,
      );
    for (const candidate of chunk.candidates ?? []) {
      for (const part of candidate.content?.parts ?? [])
        if (typeof part.text === "string" && part.text) yield { type: "text", text: part.text };
      if (candidate.finishReason && !finished) {
        yield {
          type: "done",
          finishReason: candidate.finishReason,
          ...(chunk.usageMetadata
            ? {
                usage: {
                  ...(chunk.usageMetadata.promptTokenCount !== undefined
                    ? { inputTokens: chunk.usageMetadata.promptTokenCount }
                    : {}),
                  ...(chunk.usageMetadata.candidatesTokenCount !== undefined
                    ? { outputTokens: chunk.usageMetadata.candidatesTokenCount }
                    : {}),
                  ...(chunk.usageMetadata.cachedContentTokenCount !== undefined
                    ? { cachedInputTokens: chunk.usageMetadata.cachedContentTokenCount }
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

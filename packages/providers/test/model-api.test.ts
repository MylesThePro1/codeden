import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { type ChatEvent, listModels, ModelProviderError, streamChat } from "../src/model-api";

interface Fake {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

const servers: Fake[] = [];

async function fake(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<Fake> {
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const entry = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
  servers.push(entry);
  return entry;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function sse(res: ServerResponse, chunks: string[]): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const chunk of chunks) res.write(chunk);
  res.end();
}

async function collect(events: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe("model API: OpenAI-compatible", () => {
  it("lists models and streams chat completions", async () => {
    const endpoint = await fake((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "gpt-x", name: "GPT X", context_length: 128000 }, { id: "gpt-x" }],
          }),
        );
        return;
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        sse(res, [
          'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
          'data: {"choices":[{"delta":{"reasoning_content":"think","tool_calls":[{"id":"t1","function":{"name":"read","arguments":"{\\"p\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":1}}}\n\n',
          "data: [DONE]\n\n",
        ]);
        return;
      }
      res.writeHead(404).end();
    });
    const base = { kind: "openai-compatible" as const, baseUrl: endpoint.url, apiKey: "k" };
    expect(await listModels(base)).toEqual([
      { id: "gpt-x", label: "GPT X", contextWindow: 128000 },
    ]);
    const events = await collect(
      streamChat(base, {
        model: "gpt-x",
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(events).toEqual([
      { type: "text", text: "Hel" },
      { type: "reasoning", text: "think" },
      { type: "tool-call", id: "t1", name: "read", argumentsDelta: '{"p":' },
      { type: "text", text: "lo" },
      {
        type: "done",
        finishReason: "stop",
        usage: { inputTokens: 4, outputTokens: 2, cachedInputTokens: 1 },
      },
    ]);
  });
});

describe("model API: request URLs", () => {
  it("keeps the base URL's own query (an Azure api-version) and never puts the key in it", async () => {
    const endpoint = await fake((req, res) => {
      if (req.url === "/v1/models?api-version=2024-10-21") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
        return;
      }
      res.writeHead(404).end();
    });
    const models = await listModels({
      kind: "openai-compatible",
      baseUrl: `${endpoint.url}/v1?api-version=2024-10-21`,
      apiKey: "secret-key",
    });
    expect(models).toEqual([]);
    expect(endpoint.requests).toEqual(["GET /v1/models?api-version=2024-10-21"]);
  });
});

describe("model API: Anthropic Messages", () => {
  it("lists models and streams message events", async () => {
    const endpoint = await fake((req, res) => {
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "claude-x", display_name: "Claude X" }],
            has_more: false,
          }),
        );
        return;
      }
      if (req.url === "/v1/messages") {
        sse(res, [
          'event: message_start\ndata: {"type":"message_start"}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":3,"cache_read_input_tokens":7,"cache_creation_input_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
        return;
      }
      res.writeHead(404).end();
    });
    const base = { kind: "anthropic-native" as const, baseUrl: endpoint.url, apiKey: "k" };
    expect(await listModels(base)).toEqual([{ id: "claude-x", label: "Claude X" }]);
    expect(
      await collect(
        streamChat(base, { model: "claude-x", messages: [{ role: "user", content: "hi" }] }),
      ),
    ).toEqual([
      { type: "text", text: "Hi" },
      { type: "done", usage: { outputTokens: 3, cachedInputTokens: 7, cacheWriteTokens: 2 } },
    ]);
  });
});

describe("model API: Gemini", () => {
  it("lists models and streams generateContent chunks", async () => {
    const endpoint = await fake((req, res) => {
      if (req.url?.startsWith("/v1beta/models?")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-x",
                displayName: "Gemini X",
                inputTokenLimit: 1_000_000,
                supportedGenerationMethods: ["generateContent"],
              },
              { name: "models/embed", supportedGenerationMethods: ["embedContent"] },
            ],
          }),
        );
        return;
      }
      if (req.url?.startsWith("/v1beta/models/gemini-x:streamGenerateContent")) {
        sse(res, [
          'data: {"candidates":[{"content":{"parts":[{"text":"Hey"}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"text":"!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":1,"cachedContentTokenCount":1}}\n\n',
        ]);
        return;
      }
      res.writeHead(404).end();
    });
    const base = { kind: "gemini-native" as const, baseUrl: endpoint.url, apiKey: "k" };
    expect(await listModels(base)).toEqual([
      { id: "gemini-x", label: "Gemini X", contextWindow: 1_000_000 },
    ]);
    expect(
      await collect(
        streamChat(base, { model: "gemini-x", messages: [{ role: "user", content: "hi" }] }),
      ),
    ).toEqual([
      { type: "text", text: "Hey" },
      { type: "text", text: "!" },
      {
        type: "done",
        finishReason: "STOP",
        usage: { inputTokens: 2, outputTokens: 1, cachedInputTokens: 1 },
      },
    ]);
  });
});

describe("model API: named failures", () => {
  it("names an unreachable endpoint and a timeout", async () => {
    const closed = { kind: "openai-compatible" as const, baseUrl: "http://127.0.0.1:1" };
    await expect(listModels(closed)).rejects.toMatchObject({
      name: "ModelProviderError",
      code: "unreachable",
    });
    const hanging = await fake(() => {
      // Never responds.
    });
    const timeoutMs = 150;
    const started = Date.now();
    await expect(
      listModels({ kind: "openai-compatible", baseUrl: hanging.url, timeoutMs }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("gives up on a stream that stalls, not just on a hanging connection", async () => {
    const endpoint = await fake((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
      // Never ends.
    });
    const started = Date.now();
    const error = await collect(
      streamChat(
        { kind: "openai-compatible", baseUrl: endpoint.url, timeoutMs: 300 },
        { model: "m", messages: [{ role: "user", content: "hi" }] },
      ),
    ).catch((e: unknown) => e);
    expect((error as ModelProviderError).code).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("names an auth failure without echoing the key", async () => {
    const endpoint = await fake((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key sk-verysecret12345678" } }));
    });
    const key = "sk-verysecret12345678";
    const error = await listModels({
      kind: "openai-compatible",
      baseUrl: endpoint.url,
      apiKey: key,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelProviderError);
    expect((error as ModelProviderError).code).toBe("auth");
    expect((error as Error).message).not.toContain(key);
    expect((error as Error).message).toContain("[key]");
  });
});

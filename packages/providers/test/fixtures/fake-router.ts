/**
 * What an OpenAI-compatible provider/model router (FreeLLMAPI, 9Router, LiteLLM…) answers.
 *
 * CodeDen runs turns through OpenCode, which is the agent that speaks to a router, so these
 * shapes document the protocol a router must expose and back the SSE parser's stream test.
 * Tests that need a live endpoint start their own tiny HTTP server with them.
 */

/** `GET {baseUrl}/models`: OpenAI's list, with what some routers add. */
export const FAKE_ROUTER_MODELS = {
  object: "list",
  data: [
    { id: "gpt-6.1-sol", object: "model", owned_by: "openai", context_length: 400_000 },
    { id: "claude-opus-5-5", object: "model", owned_by: "anthropic" },
  ],
};

/**
 * `POST {baseUrl}/chat/completions` with `stream: true`: OpenAI's chunks as Server-Sent
 * Events, one JSON object per `data:` line, ended by `data: [DONE]`.
 */
export const FAKE_ROUTER_CHAT_STREAM = [
  `data: ${JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1_766_000_000,
    model: "gpt-6.1-sol",
    choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }],
  })}`,
  "",
  `data: ${JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1_766_000_000,
    model: "gpt-6.1-sol",
    choices: [{ index: 0, delta: { content: " from the router." }, finish_reason: null }],
  })}`,
  "",
  `data: ${JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1_766_000_000,
    model: "gpt-6.1-sol",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  })}`,
  "",
  "data: [DONE]",
  "",
].join("\n") + "\n";

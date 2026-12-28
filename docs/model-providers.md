# Model providers

CodeDen runs agent CLIs. Its model-provider list is the one in **Settings → Providers →
Routers**: an OpenAI-compatible router today is the common case, and a direct API or a server on
this machine is the same saved shape with a different wire kind. The list reaches agents through
their own provider config (OpenCode's custom providers); CodeDen never runs a chat of its own on
it, and never calls a model to pretend one exists.

## What is real today (the audit)

| Provider family | Reachable today through | Real gap |
|---|---|---|
| OpenAI, Anthropic, Gemini | Codex (OpenAI), Claude Code (Anthropic), OpenCode (all, through its own auth/config), Cursor/Antigravity (their own) | No CodeDen-managed entry with discovery and a named state for direct APIs |
| xAI, Groq, Mistral, DeepSeek, OpenRouter, Together, Fireworks, Cerebras, MiniMax, Moonshot, Z.AI, 302.AI, Venice, Scaleway, Nebius | OpenCode (models.dev catalog + env/config); Codex only with a hand-written `model_provider` | No CodeDen settings or `/models` discovery for these endpoints |
| Routers (FreeLLMAPI, 9Router, LiteLLM, …) | OpenCode only, as a global custom provider, before the router rail | Closed by the router rail (Settings → Providers → Routers) |
| Local Ollama, LM Studio, vLLM, SGLang, llama.cpp | OpenCode (local providers in config), Codex (`model_providers`) | No presets, bounded localhost probes or named not-running / wrong-port / auth states |
| Azure AI Foundry, Cloudflare Workers AI, DigitalOcean | OpenCode/Codex with hand-written config | No template for the `api-key` header or an account endpoint |
| Bedrock, Vertex, SAP AI Core, Snowflake Cortex | Claude Code (Bedrock/Vertex env), OpenCode via its provider config | Credential chains CodeDen does not own: detection and planned rows only |
| GitHub Copilot, ChatGPT Plus/Pro, Google AI Ultra | The agents that support those sign-ins | None to close: CodeDen never harvests or stores subscription tokens |
| Cursor, Antigravity | Their own provider surfaces | Not extensible from CodeDen |

OpenCode already aggregates the long tail (its models.dev catalog had 330 providers when
checked), so the real gap is CodeDen-owned configuration, secrets, discovery and honest
availability, not "200+ missing APIs".

## Settings shape (one model, converging with the router rail)

`Settings.providers.routers` is an array of `RouterConfig`, the single saved shape. It was built
for routers (#212/#687) and is extended here rather than duplicated:

- `id`, `name`, `baseUrl`: as before; the id prefixes its models (`<id>/<model>`).
- `kind`: the wire shape, `openai-compatible` (default), `anthropic-native` or `gemini-native`.
- `authHeader`: `authorization-bearer` (default), `x-api-key` or `api-key`.
- `credential`: `{type:"none"}` for a local server, `{type:"env", name}` for an environment
  variable, or `{type:"keychain"}` (the default; account `router.<id>.apiKey`).
- `enabled`: off leaves every list, like an agent turned off in Settings.
- `local`: a server on this machine.
- `models`, `modelsAt`, `modelsError`: the cached list and its named last error.
- `RouterView` (the API shape) adds `hasApiKey` and `cacheSupport`, both derived; neither is a
  secret.

There is no second settings model: a direct provider, a router and a local server are all
entries of this list. The add/edit/test/remove UI and API are `/api/routers`.

## Keys

A saved provider holds **no key**. Its `credential` is a name or a marker:

- `{ type: "env", name: "OPENAI_API_KEY" }`: the variable in the runner's environment;
- `{ type: "keychain" }`: the OS keychain through the existing `SecretStore`
  (`router.<id>.apiKey`);
- `{ type: "none" }`: a local server or one that needs no key.

Keys reach OpenCode only inside the inline config CodeDen gives the servers it starts; the
env-guard plugin keeps them out of the agent's shell commands. They never go to settings, the
event log, transcripts or logs. Base URLs are plain http(s): a URL with a user name, a password
or a key-like query parameter would put a secret in settings and is refused.

## Discovery, the catalog and local servers

- Discovery reads each shape's own list endpoint: OpenAI-compatible `/models`, Anthropic's
  paginated `/v1/models`, Gemini's `/v1beta/models`. A failed read keeps the previous list and
  stores a named error, which the picker shows on those models (#61-#63).
- **Models.dev** (`https://models.dev/api.json`, the primary source: a JSON object keyed by
  provider id) is ingested into a bounded on-disk cache: 32 MB response cap, at most 1000
  providers and 5000 models per provider. It refreshes on request (or once, on demand, when a
  first lookup needs it), never on a polling loop; past `ttlHours` it is served labelled stale.
- Local templates (Ollama `127.0.0.1:11434`, LM Studio `1234`, vLLM `8000`, SGLang `30000`,
  llama.cpp `8080`) are probed on localhost with a 1.5 s bound, in parallel, only on demand.
  States are named: **not running** (nothing listens), **wrong port** (something answers, but
  not this API), **auth** (401/403), **ready**. Nothing is downloaded or installed.

## Cloud credentials and subscriptions

| Provider | Verdict |
|---|---|
| OpenAI, xAI, Mistral, DeepSeek, OpenRouter, Groq, Together, Fireworks, Cerebras, MiniMax, Moonshot, Z.AI, 302.AI, Venice, Scaleway, Nebius | Implemented: plain HTTPS + key, OpenAI-compatible |
| Anthropic | Implemented: the Messages shape |
| Google Gemini | Implemented: the Generative Language shape |
| Azure AI Foundry | Implemented with an API key and the `api-key` header; keyless Entra sign-in is a credential chain (detected, not obtained) |
| Cloudflare Workers AI, DigitalOcean | Implemented as your account endpoint + key |
| Amazon Bedrock | Credential chain `aws-sigv4`: detected from `AWS_*` names and `~/.aws`; requests are not signed yet |
| Google Vertex AI | Credential chain `gcp-oauth`: detected from `GOOGLE_APPLICATION_CREDENTIALS` and `~/.config/gcloud`; CodeDen does not mint tokens |
| SAP AI Core | Credential chain `sap-oauth`: detected names only |
| Snowflake Cortex | Credential chain `snowflake-keypair`: detects the key file's name, never reads it |
| Baseten, Modal | Planned: deploy-specific URLs; add them today as custom OpenAI-compatible providers |
| GitHub Copilot, ChatGPT Plus/Pro, Google AI Ultra | Subscription sign-ins: documented only. They belong to the agents that support them, and **CodeDen never harvests or stores subscription tokens** |

Detection reports signal **names** (`AWS_PROFILE`, `~/.aws`), never values.

## Routing truth

- Providers are usable because **OpenCode** reads custom providers from its config: each saved
  entry becomes `provider.<id>` in the inline config (OpenAI-compatible, Anthropic or Gemini
  SDK package), so its models are listed and run as `<id>/<model>`. The utility model's shared
  server gets the same config, so a saved model works for side jobs too.
- **Claude Code, Codex, Cursor and Antigravity** keep their own provider surfaces. CodeDen does
  not invent a way in for them; the saved list is offered where the agent can take it.
- A provider turned off in Settings (`providers.disabled`) leaves every list; a saved entry with
  `enabled: false` is skipped by the runtime as well.

## Design rows (not built yet)

- **Model routing by task complexity.** The shape is `providers.taskRouting: { enabled, rules,
  source }`, a rule naming a task (`rename`, `format`, `classify`, `summarize`, `explain`,
  `architecture`, `debug`, `review`, `other`), an optional full `<provider>/<model>` and an
  optional `maxInputTokens`. `source` is what the Auto option resolves from: the rules alone,
  or the rules and then each model's measured 30-day outcomes. `TaskModelChoice` is a role's
  model choice: an explicit `<provider>/<model>` target, or Auto. The pure resolver is the
  server's `services/providers/task-router.ts` (`routeTask`): it filters candidates (the
  project's may-train block, health benches, per-model usage limits, the role's `read_only`
  capability) before reading any score, then orders explicit rules first, measured outcomes
  second (small samples labelled and ranked last) and the role default last. Nothing routes
  yet — no start path consults it. When it does, it must use an existing rail (utility model
  or `classify`) with a bounded, ledger-visible cost, never a parallel chat.
- **Prompt-cache visibility.** Per wire shape, from documented API fields only:
  Anthropic Messages reports cache reads and writes (`cache_read_input_tokens`,
  `cache_creation_input_tokens`) and accepts `cache_control` (5-minute default TTL); the
  OpenAI-compatible shape reports `prompt_tokens_details.cached_tokens` only when a provider
  sends it, with no TTL and no write count; Gemini reports `usageMetadata.cachedContentTokenCount`
  for its implicit cache (explicit caching is a separate API with a client-set TTL). CodeDen
  surfaces those fields when present and shows nothing when absent; no hit rate or TTL is
  invented. Stable-prefix prompt structuring belongs to the session-prompt owner, not this
  layer; this layer contributes only the per-provider cache flags (`ModelProviderCacheSupport`,
  derived from the wire shape).

## Limits of this slice

- AWS SigV4, Google OAuth, Entra, SAP OAuth and Snowflake key-pair signing are not implemented:
  those providers are detected and listed as planned.
- The catalog is a suggestion source for now; a provider's own list is what runs.

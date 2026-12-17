# Model providers

CodeDen runs agent CLIs. This layer lets an agent that reads custom providers from its own
config run models from endpoints you add in **Settings → Providers → Model providers**: direct
APIs, OpenAI-compatible routers, and servers on this machine. It is not a second chat UI, and
CodeDen never calls a model to pretend one exists.

## What is real today (the audit)

| Provider family | Reachable today through | Real gap |
|---|---|---|
| OpenAI, Anthropic, Gemini | Codex (OpenAI), Claude Code (Anthropic), OpenCode (all, through its own auth/config), Cursor/Antigravity (their own) | No CodeDen-managed preset, discovery, test or keychain entry |
| xAI, Groq, Mistral, DeepSeek, OpenRouter, Together, Fireworks, Cerebras, MiniMax, Moonshot, Z.AI, 302.AI, Venice, Scaleway, Nebius | OpenCode (models.dev catalog + env/config); Codex only with a hand-written `model_provider` | No CodeDen settings, `/models` discovery or named unreachable/auth states |
| Routers (FreeLLMAPI, 9Router, LiteLLM, …) | OpenCode only, as a global custom provider; CodeDen lists what OpenCode reports | No add/edit/test/remove, no keychain, no cached list, no availability marking |
| Local Ollama, LM Studio, vLLM, SGLang, llama.cpp | OpenCode (local providers in config), Codex (`model_providers`) | No presets, no bounded localhost probes, no named not-running / wrong-port / auth states |
| Azure AI Foundry, Cloudflare Workers AI, DigitalOcean | OpenCode/Codex with hand-written config | No preset for the `api-key` header or an account endpoint |
| Bedrock, Vertex, SAP AI Core, Snowflake Cortex | Claude Code (Bedrock/Vertex env), OpenCode via its provider config | Credential chains CodeDen does not own: detection and planned rows only |
| GitHub Copilot, ChatGPT Plus/Pro, Google AI Ultra | The agents that support those sign-ins | None to close: CodeDen never harvests or stores subscription tokens |
| Cursor, Antigravity | Their own provider surfaces | Not extensible from CodeDen |

The long tail is already reachable through OpenCode. The missing piece is CodeDen-owned
configuration, secrets, discovery and honest availability across agents.

## Settings shape

`Settings.providers.presets` is one record keyed by preset id (`ModelProviderPreset`), so a
router is just an `openai-compatible` preset: there is no second settings model for routers
(the in-flight router work converges here). Kinds:

- **`openai-compatible`**: OpenAI, xAI, Mistral, DeepSeek, OpenRouter, Groq, Together,
  Fireworks, Cerebras, MiniMax, Moonshot, Z.AI, 302.AI, Venice, Scaleway, Nebius, Azure AI
  Foundry (`api-key` header), Cloudflare Workers AI, DigitalOcean, routers, and local
  Ollama/LM Studio/vLLM/SGLang/llama.cpp.
- **`anthropic-native`**: the Messages shape, where the OpenAI-compatible one loses features.
- **`gemini-native`**: the Generative Language shape, which differs materially (model names,
  `:streamGenerateContent`, `usageMetadata`), so it has its own transport.

Every model is addressed by a full id, `<preset>/<model>` (the model id may hold slashes:
`lmstudio/openai/gpt-oss-20b`). `ModelProviderPreset.models` stores the provider's own ids;
`qualifiedModelId` adds the preset at every boundary.

## Keys

A preset holds **no key**. Its `credential` is:

- `{ type: "env", name: "OPENAI_API_KEY" }` — the name of a variable in the runner's environment;
- `{ type: "keychain" }` — the value is in the OS keychain under
  `modelProvider.<preset id>.apiKey` (the same `SecretStore` as every other CodeDen secret);
- `{ type: "none" }` — a local server, or one that takes no key.

Base URLs may not carry a user name, a password, or a query parameter such as `api_key` or
`token`: those would land in `settings.json`. Keys reach an agent only in its process
environment (`CODEDEN_MODEL_<ID>_API_KEY`), never in the config object, settings, events,
transcripts or logs; tests assert that by grepping each of those surfaces.

## Discovery and the catalog

- Reading a preset's model list speaks each shape's own list endpoint (`/models`,
  Anthropic's paginated `/v1/models`, Gemini's `/v1beta/models`) with bounded timeouts.
- **Models.dev** (`https://models.dev/api.json`, the primary source: a JSON object keyed by
  provider id) is ingested into a bounded on-disk cache: 32 MB response cap, at most 1000
  providers and 5000 models per provider. It refreshes on request (or once, on demand, when a
  first lookup needs it), never on a polling loop; past `ttlHours` it is served labelled stale.
- When an endpoint is down, discovery falls back to the catalog's entry for that provider,
  and otherwise keeps the cached list. The result says which source it used and why.
- An unreachable endpoint is a **named** state, not a ready-looking model:
  `not-running`, `wrong-port`, `auth`, `unreachable`, `rate-limited`, `unsupported`,
  `disabled` or `ready`. The picker marks the preset's models unavailable with that message
  (#61-#63).

## Local servers

Presets for Ollama (`127.0.0.1:11434`), LM Studio (`1234`), vLLM (`8000`), SGLang (`30000`) and
llama.cpp (`8080`) are probed on localhost with a 1.5 s bound, in parallel, only on demand.
States are named: **not running** (nothing listens), **wrong port** (something answers, but not
this API), **auth** (401/403), **ready**. Nothing is downloaded or installed.

## Cloud credentials and subscriptions

| Provider | Verdict |
|---|---|
| OpenAI, xAI, Mistral, DeepSeek, OpenRouter, Groq, Together, Fireworks, Cerebras, MiniMax, Moonshot, Z.AI, 302.AI, Venice, Scaleway, Nebius | Implemented: plain HTTPS + key, OpenAI-compatible |
| Azure AI Foundry | Implemented with an API key and the `api-key` header; keyless Entra sign-in is a credential chain (detected, not obtained) |
| Cloudflare Workers AI, DigitalOcean | Implemented as your account endpoint + key |
| Amazon Bedrock | Credential chain `aws-sigv4`: detected from `AWS_*` names and `~/.aws`; requests are not signed yet |
| Google Vertex AI | Credential chain `gcp-oauth`: detected from `GOOGLE_APPLICATION_CREDENTIALS` and `~/.config/gcloud`; CodeDen does not mint tokens |
| SAP AI Core | Credential chain `sap-oauth`: detected names only |
| Snowflake Cortex | Credential chain `snowflake-keypair`: detects the key file's name, never reads it |
| Baseten, Modal | Planned: deploy-specific URLs; add them today as custom OpenAI-compatible presets |
| GitHub Copilot, ChatGPT Plus/Pro, Google AI Ultra | Subscription sign-ins: documented only. They belong to the agents that support them, and **CodeDen never harvests or stores subscription tokens** |

Detection reports signal **names** (`AWS_PROFILE`, `~/.aws`), never values.

## Routing truth

- **OpenCode** declares `customModelProviders`: CodeDen layers the presets into the inline
  OpenCode config for a session (`provider.<id>` with the right SDK package, base URL, key
  reference and model list). Its picker shows the models as `<preset>/<model>`.
- **Claude Code, Codex, Cursor, Antigravity** keep their own provider surfaces. CodeDen does
  not invent a way in for them; a preset that only OpenCode can take is listed under OpenCode.
- A provider turned off in Settings (`providers.disabled`) leaves every list, and a disabled
  preset is omitted too.
- On a sandboxed runner, a preset's key is passed only when its provider declares that
  environment name in `runnerCredentials` (the existing delegated-credential rail); the home
  runner gets the ones its sessions can use.

## Limits of this slice

- Preset models reach **sessions** (agent, PM, orchestrator, factory). The utility model runs on
  OpenCode's shared utility server, which starts without a session's presets, so a preset model
  is not usable for utility jobs yet (nor for a health probe that uses one). Documented, not
  hidden.
- AWS SigV4, Google OAuth, Entra, SAP OAuth and Snowflake key-pair signing are not implemented:
  those providers are detected and listed as planned.
- The preset HTTP API (`/api/model-providers`) is complete; the Settings panel that drives it is
  the next UI slice.

## Design rows (not built yet)

- **Model routing by task complexity.** The shape is `providers.taskRouting: { enabled, rules }`,
  a rule naming a task (`rename`, `format`, `classify`, `summarize`, `explain`, `architecture`,
  `debug`, `review`, `other`), an optional full `<provider>/<model>` and an optional
  `maxInputTokens`. `resolveTaskModel` is the pure resolver. Nothing routes yet: cheap work on
  a small model and architecture/debug on a strong one is a follow-up that must use an existing
  rail (utility model or `classify`) with a bounded, ledger-visible cost, never a parallel chat.
  It shares the preset record with the router work, so a rule's model can be a router model.
- **Prompt-cache visibility.** Per wire shape, from documented API fields only:
  Anthropic Messages reports cache reads and writes (`cache_read_input_tokens`,
  `cache_creation_input_tokens`) and accepts `cache_control` (5-minute default TTL); the
  OpenAI-compatible shape reports `prompt_tokens_details.cached_tokens` only when a provider
  sends it, with no TTL and no write count; Gemini reports `usageMetadata.cachedContentTokenCount`
  for its implicit cache (explicit caching is a separate API with a client-set TTL). CodeDen
  surfaces those fields when present and shows nothing when absent; no hit rate or TTL is
  invented. Stable-prefix prompt structuring belongs to the session-prompt owner, not this
  layer; this layer contributes only the per-preset cache capability flags
  (`ModelProviderCacheSupport`).

import { ModelProviderTemplate } from "@codeden/contracts";

/**
 * The provider families CodeDen knows how to talk about (§7.2). A template is not a saved
 * preset: it fills in a kind, a URL and the honest state of that provider in this fork.
 *
 * - `implemented`: plain HTTPS with a key (or none, for local servers), in one of the three
 *   wire shapes CodeDen speaks, so a preset works today.
 * - `credential-chain`: the key comes from a chain CodeDen doesn't own (AWS SigV4, GCP OAuth,
 *   Entra, SAP OAuth, Snowflake key-pair). Detectable, documented, not obtainable.
 * - `subscription`: the user's plan signs in inside the agent that supports it. CodeDen never
 *   harvests or stores those tokens.
 * - `local`: a server on this machine, found by a bounded localhost probe.
 * - `planned`: documented only; no transport CodeDen can honestly speak yet.
 */
const TEMPLATES = [
  // ---------------------------------------------------------------- native shapes
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "anthropic-native",
    baseUrl: "https://api.anthropic.com",
    authHeader: "x-api-key",
    status: "implemented",
    notes: "The Messages shape, where the OpenAI-compatible one loses features.",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    kind: "gemini-native",
    baseUrl: "https://generativelanguage.googleapis.com",
    status: "implemented",
    notes: "The Generative Language shape; a Gemini key works here.",
  },
  // ---------------------------------------------------------------- OpenAI-compatible clouds
  {
    id: "openai",
    name: "OpenAI",
    kind: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    status: "implemented",
  },
  {
    id: "xai",
    name: "xAI",
    kind: "openai-compatible",
    baseUrl: "https://api.x.ai/v1",
    status: "implemented",
  },
  {
    id: "mistral",
    name: "Mistral",
    kind: "openai-compatible",
    baseUrl: "https://api.mistral.ai/v1",
    status: "implemented",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    kind: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    status: "implemented",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    status: "implemented",
  },
  {
    id: "groq",
    name: "Groq",
    kind: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    status: "implemented",
  },
  {
    id: "together",
    name: "Together",
    kind: "openai-compatible",
    baseUrl: "https://api.together.xyz/v1",
    status: "implemented",
  },
  {
    id: "fireworks",
    name: "Fireworks",
    kind: "openai-compatible",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    status: "implemented",
  },
  {
    id: "cerebras",
    name: "Cerebras",
    kind: "openai-compatible",
    baseUrl: "https://api.cerebras.ai/v1",
    status: "implemented",
  },
  {
    id: "minimax",
    name: "MiniMax",
    kind: "openai-compatible",
    baseUrl: "https://api.minimax.io/v1",
    status: "implemented",
  },
  {
    id: "moonshot",
    name: "Moonshot",
    kind: "openai-compatible",
    baseUrl: "https://api.moonshot.ai/v1",
    status: "implemented",
  },
  {
    id: "zai",
    name: "Z.AI",
    kind: "openai-compatible",
    baseUrl: "https://api.z.ai/api/paas/v4",
    status: "implemented",
  },
  {
    id: "302ai",
    name: "302.AI",
    kind: "openai-compatible",
    baseUrl: "https://api.302.ai/v1",
    status: "implemented",
  },
  {
    id: "venice",
    name: "Venice",
    kind: "openai-compatible",
    baseUrl: "https://api.venice.ai/api/v1",
    status: "implemented",
  },
  {
    id: "scaleway",
    name: "Scaleway",
    kind: "openai-compatible",
    baseUrl: "https://api.scaleway.ai/v1",
    status: "implemented",
  },
  {
    id: "nebius",
    name: "Nebius",
    kind: "openai-compatible",
    baseUrl: "https://api.studio.nebius.ai/v1",
    status: "implemented",
  },
  {
    id: "azure-foundry",
    name: "Azure AI Foundry",
    kind: "openai-compatible",
    authHeader: "api-key",
    status: "implemented",
    notes:
      "Paste your resource's endpoint and use the api-key header. Keyless deployments sign in with Entra, a credential chain CodeDen only detects.",
  },
  {
    id: "cloudflare-workers-ai",
    name: "Cloudflare Workers AI",
    kind: "openai-compatible",
    status: "implemented",
    notes:
      "Paste your account's OpenAI-compatible endpoint (…/accounts/<id>/ai/v1) and an API token.",
  },
  {
    id: "digitalocean",
    name: "DigitalOcean",
    kind: "openai-compatible",
    status: "implemented",
    notes: "Paste your Gradient AI endpoint and a personal access token.",
  },
  {
    id: "router",
    name: "OpenAI-compatible router",
    kind: "openai-compatible",
    status: "implemented",
    notes:
      "FreeLLMAPI, 9Router, LiteLLM and similar routers: a base URL and a key, then discover its models.",
  },
  // ---------------------------------------------------------------- credential chains
  {
    id: "bedrock",
    name: "Amazon Bedrock",
    kind: "openai-compatible",
    status: "credential-chain",
    credentialChain: "aws-sigv4",
    notes:
      "Requests are signed with AWS credentials (SigV4), not a bearer key. CodeDen detects AWS credentials but does not sign requests yet.",
  },
  {
    id: "vertex",
    name: "Google Vertex AI",
    kind: "gemini-native",
    status: "credential-chain",
    credentialChain: "gcp-oauth",
    notes:
      "Uses a Google Cloud access token from Application Default Credentials. CodeDen detects the credential files but does not mint tokens.",
  },
  {
    id: "sap",
    name: "SAP AI Core",
    kind: "openai-compatible",
    status: "credential-chain",
    credentialChain: "sap-oauth",
    notes:
      "OAuth client credentials with a deployment-specific URL. CodeDen detects the environment variables only.",
  },
  {
    id: "snowflake",
    name: "Snowflake Cortex",
    kind: "openai-compatible",
    status: "credential-chain",
    credentialChain: "snowflake-keypair",
    notes:
      "Key-pair signed requests. CodeDen detects the configured key file's name only, never reads it.",
  },
  // ---------------------------------------------------------------- documented only
  {
    id: "baseten",
    name: "Baseten",
    kind: "openai-compatible",
    status: "planned",
    notes: "OpenAI-compatible per-model endpoints; the URL shape is not verified here yet.",
  },
  {
    id: "modal",
    name: "Modal",
    kind: "openai-compatible",
    status: "planned",
    notes: "Your own deployed endpoint; add it as a custom OpenAI-compatible preset.",
  },
  // ---------------------------------------------------------------- subscription sign-ins
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    kind: "openai-compatible",
    status: "subscription",
    notes:
      "Sign in inside the agent that supports Copilot. CodeDen never harvests or stores subscription tokens.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT Plus/Pro",
    kind: "openai-compatible",
    status: "subscription",
    notes: "Sign in inside Codex. CodeDen never harvests or stores subscription tokens.",
  },
  {
    id: "google-ai-ultra",
    name: "Google AI Ultra",
    kind: "gemini-native",
    status: "subscription",
    notes: "Sign in inside the Google agent. CodeDen never harvests or stores subscription tokens.",
  },
  // ---------------------------------------------------------------- local servers
  {
    id: "ollama",
    name: "Ollama",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    status: "local",
    notes:
      "Probed on localhost; no key. Nothing is downloaded or installed. GPU offload is Ollama's own setting (OLLAMA_NUM_GPU or its model options).",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:1234/v1",
    status: "local",
    notes: "Start its local server; no key. Its GPU offload is set in LM Studio itself.",
  },
  {
    id: "vllm",
    name: "vLLM",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:8000/v1",
    status: "local",
    notes:
      "Its OpenAI-compatible server; no key unless you started it with one. GPU use is its own flags (--gpu-memory-utilization, --tensor-parallel-size).",
  },
  {
    id: "sglang",
    name: "SGLang",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:30000/v1",
    status: "local",
    notes: "Its OpenAI-compatible server; no key unless you started it with one.",
  },
  {
    id: "llama-cpp",
    name: "llama.cpp",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:8080/v1",
    status: "local",
    notes:
      "`llama-server`'s OpenAI-compatible endpoint; no key. `-ngl` offloads layers to the GPU.",
  },
] as const;

/** The known provider families, parsed once (defaults filled in). */
export const MODEL_PROVIDER_TEMPLATES: ModelProviderTemplate[] = TEMPLATES.map((template) =>
  ModelProviderTemplate.parse(template),
);

/** Templates that are local servers: the ones auto-discovery probes. */
export function localTemplates(): ModelProviderTemplate[] {
  return MODEL_PROVIDER_TEMPLATES.filter((t) => t.status === "local");
}

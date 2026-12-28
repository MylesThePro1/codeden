import { z } from "zod";
import { Timestamp } from "./common";

/**
 * Direct model providers (§7.2): the endpoints, routers and local servers an agent can run
 * models from. The user's saved list is `Settings.providers.routers` (`RouterConfig`): a
 * router is a model provider, and these shapes add what a preset needs beyond its id, URL and
 * model list (its wire shape, where its key comes from, what its API reports about caching).
 * CodeDen never runs a chat of its own on them.
 */
export const MODEL_PROVIDER_KINDS = [
  /** OpenAI `/chat/completions` + `/models`: OpenAI, xAI, Groq, local Ollama, routers, … */
  "openai-compatible",
  /** Anthropic Messages shape (`/v1/messages`), where the OpenAI shape loses features. */
  "anthropic-native",
  /** Google Generative Language shape (`/v1beta/models/…:streamGenerateContent`). */
  "gemini-native",
] as const;
export const ModelProviderKind = z.enum(MODEL_PROVIDER_KINDS);
export type ModelProviderKind = z.infer<typeof ModelProviderKind>;

/** An environment variable name that may hold a key (never the key itself). */
export const ModelProviderEnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

/** Which header carries the key to the endpoint. */
export const ModelProviderAuthHeader = z.enum(["authorization-bearer", "x-api-key", "api-key"]);
export type ModelProviderAuthHeader = z.infer<typeof ModelProviderAuthHeader>;

/**
 * Where a saved provider's key comes from:
 * - `none`: a local endpoint or one that needs no key.
 * - `env`: the named variable in the environment CodeDen's runner starts with.
 * - `keychain`: the OS keychain, under the provider's own key (`router.<id>.apiKey` today).
 */
export const ModelProviderCredential = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("env"), name: ModelProviderEnvName }),
  z.object({ type: z.literal("keychain") }),
]);
export type ModelProviderCredential = z.infer<typeof ModelProviderCredential>;

/** One model a provider lists, by its own id (a full id adds the provider: `<id>/<model>`). */
export const ModelProviderModel = z.object({
  /** The provider's own model id, used after the provider id: `<provider>/<id>`. */
  id: z.string().min(1).max(200),
  /** A display name the provider reports, when it differs from the id. */
  label: z.string().min(1).max(200).optional(),
  /** Context window the provider reports, when it does. */
  contextWindow: z.int().positive().optional(),
});
export type ModelProviderModel = z.infer<typeof ModelProviderModel>;

/** A full CodeDen model id: `<provider id>/<model id>` (the model id may hold slashes). */
export function qualifiedModelId(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/** Split a full model id at its first slash; null when it has no provider part. */
export function splitQualifiedModelId(id: string): { provider: string; model: string } | null {
  const slash = id.indexOf("/");
  if (slash <= 0 || slash === id.length - 1) return null;
  return { provider: id.slice(0, slash), model: id.slice(slash + 1) };
}

/**
 * What a check found, named so the picker can say why models can't run (#61-#63):
 * `ready`; `disabled` (the provider is off); `not-running` (nothing listens on a local port);
 * `wrong-port` (something answers, but not this provider's API); `auth` (401/403 or no key);
 * `unreachable` (network error, timeout or 5xx); `rate-limited` (429); `unsupported` (the
 * shape answered, but it isn't the kind the provider declares).
 */
export const ModelProviderHealthState = z.enum([
  "ready",
  "disabled",
  "not-running",
  "wrong-port",
  "auth",
  "unreachable",
  "rate-limited",
  "unsupported",
]);
export type ModelProviderHealthState = z.infer<typeof ModelProviderHealthState>;

export const ModelProviderHealth = z.object({
  state: ModelProviderHealthState,
  /** One line for the user; never a key, a header or a response body. */
  message: z.string(),
  checkedAt: Timestamp.optional(),
  httpStatus: z.int().optional(),
});
export type ModelProviderHealth = z.infer<typeof ModelProviderHealth>;

/**
 * What a wire shape's API actually reports about prompt caching, per shape (evidence, never
 * invented): Anthropic's Messages usage carries cache reads and writes and accepts
 * `cache_control` (5-minute TTL by default); OpenAI-compatible responses may carry
 * `prompt_tokens_details.cached_tokens` but state no TTL and no write count; Gemini's
 * `usageMetadata` carries `cachedContentTokenCount` for its implicit cache. A shape that
 * reports nothing says `none`; the UI shows only what is reported.
 */
export const ModelProviderCacheSupport = z
  .object({
    /** What the API reports: nothing, cached input only, or cached input and cache writes. */
    reports: z.enum(["none", "cached-input", "cached-input-and-writes"]).default("none"),
    /** The API accepts a cache marker on a request (Anthropic `cache_control`). */
    controllable: z.boolean().default(false),
    /** A TTL the API states, in seconds; null when it states none. */
    ttlSeconds: z.int().positive().nullable().default(null),
  })
  .prefault({});
export type ModelProviderCacheSupport = z.infer<typeof ModelProviderCacheSupport>;

/** The cache facts of each wire shape, as its API documents them. */
export function cacheSupportForKind(kind: ModelProviderKind): ModelProviderCacheSupport {
  if (kind === "anthropic-native")
    return { reports: "cached-input-and-writes", controllable: true, ttlSeconds: 300 };
  if (kind === "gemini-native")
    return { reports: "cached-input", controllable: false, ttlSeconds: null };
  // OpenAI-compatible: cached tokens only when the provider sends them; no TTL, no writes.
  return { reports: "cached-input", controllable: false, ttlSeconds: null };
}

/**
 * Routing by task complexity. A rule names a kind of task and the full `<provider>/<model>`
 * to run it on, so cheap work (rename, format, classify) can stay on a small model and
 * architecture or debugging go to a strong one. A pure resolver turns the rules and each
 * model's measured outcomes into an ordered candidate list (the server's `task-router.ts`);
 * nothing routes yet — no start path consults it. Any inference this drives later must use an
 * existing rail with a bounded cost, never a parallel chat.
 */
export const TaskRoutingTask = z.enum([
  "rename",
  "format",
  "classify",
  "summarize",
  "explain",
  "architecture",
  "debug",
  "review",
  "other",
]);
export type TaskRoutingTask = z.infer<typeof TaskRoutingTask>;

export const TaskRoutingRule = z.object({
  task: TaskRoutingTask,
  /** Full model id (`<provider>/<model>`); omitted keeps the session's model. */
  model: z.string().min(1).optional(),
  /** Skip the rule when the request would be larger than this (a cheap model's context). */
  maxInputTokens: z.int().positive().optional(),
});
export type TaskRoutingRule = z.infer<typeof TaskRoutingRule>;

/**
 * Where a routed choice comes from: `rules` consults only the explicit `taskRouting` rules;
 * `measured` also ranks each model's own measured outcomes (the scorecard's Accepted /
 * Sent back / Failed, 30 days) after the rules. Chosen by the user in Settings, never inferred
 * from a provider's id — the honesty rule every other rail follows.
 */
export const TaskRoutingSource = z.enum(["rules", "measured"]);
export type TaskRoutingSource = z.infer<typeof TaskRoutingSource>;

/**
 * An explicit model target: the provider id and the model on it (null: the provider's default
 * model, the way rails store a choice left to the provider).
 */
export const TaskRoutingTarget = z.object({
  auto: z.literal(false).default(false),
  provider: z.string().min(1),
  model: z.string().min(1).nullable().default(null),
});
export type TaskRoutingTarget = z.infer<typeof TaskRoutingTarget>;

/**
 * The Auto option: no model is named up front; the task router picks one from the routing
 * source, and the resolved choice is recorded like any explicit one. The resolver is pure —
 * it never starts an inference.
 */
export const TaskRoutingAuto = z.object({
  auto: z.literal(true),
});
export type TaskRoutingAuto = z.infer<typeof TaskRoutingAuto>;

/** A role's model choice: an explicit `<provider>/<model>` target, or Auto. */
export const TaskModelChoice = z.union([TaskRoutingTarget, TaskRoutingAuto]);
export type TaskModelChoice = z.infer<typeof TaskModelChoice>;

export const TaskRoutingSettings = z
  .object({
    /** Off: every task runs on the session's model, as today. */
    enabled: z.boolean().default(false),
    rules: z.array(TaskRoutingRule).default([]),
    /** What Auto resolves from when routing is on: the rules alone, or the rules and then
     * each model's measured 30-day outcomes. */
    source: TaskRoutingSource.default("rules"),
  })
  .prefault({});
export type TaskRoutingSettings = z.infer<typeof TaskRoutingSettings>;

/** The first rule for `task`, for a request within its size limit; undefined keeps the session's. */
export function resolveTaskModel(
  task: TaskRoutingTask,
  rules: readonly TaskRoutingRule[],
  inputTokens?: number,
): string | undefined {
  return rules.find(
    (rule) =>
      rule.task === task &&
      rule.model !== undefined &&
      (rule.maxInputTokens === undefined ||
        inputTokens === undefined ||
        inputTokens <= rule.maxInputTokens),
  )?.model;
}

/** How a built-in provider family stands in this fork. */
export const ModelProviderTemplateStatus = z.enum([
  /** Its transport is implemented: a provider can use it now. */
  "implemented",
  /** Credentials come from a chain CodeDen doesn't own (AWS SigV4, GCP OAuth, Entra). */
  "credential-chain",
  /** Signing in happens in the agent that supports it; CodeDen never stores those tokens. */
  "subscription",
  /** A local server, found by probing localhost. */
  "local",
  /** Documented only; no transport CodeDen can honestly speak yet. */
  "planned",
]);
export type ModelProviderTemplateStatus = z.infer<typeof ModelProviderTemplateStatus>;

/** Credential chains CodeDen can only detect, never obtain for the user. */
export const ModelProviderCredentialChain = z.enum([
  "aws-sigv4",
  "gcp-oauth",
  "azure-entra",
  "sap-oauth",
  "snowflake-keypair",
]);
export type ModelProviderCredentialChain = z.infer<typeof ModelProviderCredentialChain>;

/** A known provider family offered when adding one (not a saved setting). */
export const ModelProviderTemplate = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  kind: ModelProviderKind,
  baseUrl: z.url().optional(),
  authHeader: ModelProviderAuthHeader.default("authorization-bearer"),
  status: ModelProviderTemplateStatus,
  /** For `credential-chain`: which chain its key comes from. */
  credentialChain: ModelProviderCredentialChain.optional(),
  /** What a user gets today, and what is missing, in one or two sentences. */
  notes: z.string().optional(),
});
export type ModelProviderTemplate = z.infer<typeof ModelProviderTemplate>;

/**
 * Whether a credential chain looks configured on this machine, from the names of environment
 * variables or files that exist (never their values). Detection only: CodeDen does not obtain
 * or store those credentials.
 */
export const CredentialChainStatus = z.object({
  templateId: z.string(),
  chain: ModelProviderCredentialChain,
  detected: z.boolean(),
  /** Which signals were found, by name only, e.g. "AWS_PROFILE, ~/.aws". */
  signals: z.array(z.string()).default([]),
});
export type CredentialChainStatus = z.infer<typeof CredentialChainStatus>;

/** One local server's probe, by the template it belongs to. */
export const LocalProviderProbe = z.object({
  templateId: z.string(),
  name: z.string(),
  baseUrl: z.url(),
  state: ModelProviderHealthState,
  message: z.string(),
  models: z.array(ModelProviderModel).default([]),
});
export type LocalProviderProbe = z.infer<typeof LocalProviderProbe>;

// ---------------------------------------------------------------- models.dev catalog

/**
 * One model in the Models.dev catalog (`https://models.dev/api.json`, the primary source: a
 * JSON object keyed by provider id). Unknown fields are kept loose on purpose: the catalog adds
 * fields often, and ingestion only reads the ones below.
 */
export const ModelsDevModel = z.looseObject({
  id: z.string().min(1),
  name: z.string().optional(),
  family: z.string().optional(),
  reasoning: z.boolean().optional(),
  tool_call: z.boolean().optional(),
  attachment: z.boolean().optional(),
  open_weights: z.boolean().optional(),
  limit: z
    .looseObject({
      context: z.int().positive().optional(),
      output: z.int().positive().optional(),
    })
    .optional(),
  cost: z
    .looseObject({
      input: z.number().nonnegative().optional(),
      output: z.number().nonnegative().optional(),
    })
    .optional(),
  modalities: z
    .looseObject({
      input: z.array(z.string()).optional(),
      output: z.array(z.string()).optional(),
    })
    .optional(),
  release_date: z.string().optional(),
  last_updated: z.string().optional(),
});
export type ModelsDevModel = z.infer<typeof ModelsDevModel>;

/** One provider entry of the Models.dev catalog. */
export const ModelsDevProvider = z.looseObject({
  id: z.string().min(1),
  name: z.string().optional(),
  env: z.array(z.string()).optional(),
  npm: z.string().optional(),
  api: z.string().optional(),
  doc: z.string().optional(),
  models: z.record(z.string(), ModelsDevModel).default({}),
});
export type ModelsDevProvider = z.infer<typeof ModelsDevProvider>;

/** The whole Models.dev response: provider id → provider. */
export const ModelsDevCatalog = z.record(z.string(), ModelsDevProvider);
export type ModelsDevCatalog = z.infer<typeof ModelsDevCatalog>;

/** Bounds for ingestion: a bigger catalog is cut, never kept whole in memory. */
export const MODEL_CATALOG_MAX_BYTES = 32 * 1024 * 1024;
export const MODEL_CATALOG_MAX_PROVIDERS = 1000;
export const MODEL_CATALOG_MAX_MODELS_PER_PROVIDER = 5000;

/** One provider kept from the catalog, with only the fields CodeDen reads. */
export const ModelCatalogProvider = z.object({
  id: z.string(),
  name: z.string(),
  api: z.string().optional(),
  env: z.array(z.string()).default([]),
  models: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        contextWindow: z.int().positive().optional(),
        inputCost: z.number().nonnegative().optional(),
        outputCost: z.number().nonnegative().optional(),
        reasoning: z.boolean().optional(),
        toolCall: z.boolean().optional(),
      }),
    )
    .default([]),
});
export type ModelCatalogProvider = z.infer<typeof ModelCatalogProvider>;

/** The catalog as cached on disk: bounded, with where and when it came from. */
export const ModelCatalogSnapshot = z.object({
  sourceUrl: z.url(),
  fetchedAt: Timestamp,
  providers: z.array(ModelCatalogProvider).default([]),
});
export type ModelCatalogSnapshot = z.infer<typeof ModelCatalogSnapshot>;

/** What the UI knows about the cached catalog without loading it. */
export const ModelCatalogStatus = z.object({
  sourceUrl: z.url(),
  fetchedAt: Timestamp.nullable(),
  /** Past its TTL: still served, labelled as old, refreshed on request. */
  stale: z.boolean(),
  providerCount: z.int().nonnegative(),
  modelCount: z.int().nonnegative(),
});
export type ModelCatalogStatus = z.infer<typeof ModelCatalogStatus>;

export const ModelProviderCatalogSearchResponse = z.object({
  query: z.string(),
  providers: z.array(ModelCatalogProvider),
});
export type ModelProviderCatalogSearchResponse = z.infer<typeof ModelProviderCatalogSearchResponse>;

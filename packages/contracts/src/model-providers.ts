import { z } from "zod";
import { Timestamp } from "./common";

/**
 * Direct model-provider presets (§7.2): the endpoints and credentials an agent can use for
 * its models, listed in Settings → Providers. CodeDen never runs a chat of its own on them;
 * they reach an agent through that agent's own provider config (`capabilities.customModelProviders`).
 * A preset holds no secret: its credential is an environment variable name or a marker that
 * the value lives in the OS keychain (see `ModelProviderSecretKey`).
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

/** A preset id, also the agent-side provider id its models run under (`<id>/<model>`). */
export const ModelProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type ModelProviderId = z.infer<typeof ModelProviderId>;

/** An environment variable name that may hold a key (never the key itself). */
export const ModelProviderEnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

/** Which header carries the key to the endpoint. */
export const ModelProviderAuthHeader = z.enum(["authorization-bearer", "x-api-key", "api-key"]);
export type ModelProviderAuthHeader = z.infer<typeof ModelProviderAuthHeader>;

/**
 * Where a preset's key comes from:
 * - `none`: a local endpoint or one that needs no key.
 * - `env`: the named variable in the environment CodeDen's runner starts with.
 * - `keychain`: the OS keychain, under the preset's own key (`modelProvider.<id>.apiKey`).
 */
export const ModelProviderCredential = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("env"), name: ModelProviderEnvName }),
  z.object({ type: z.literal("keychain") }),
]);
export type ModelProviderCredential = z.infer<typeof ModelProviderCredential>;

/** The keychain account a preset's key is stored under. Never holds the key itself. */
export const MODEL_PROVIDER_SECRET_PREFIX = "modelProvider.";
/** `modelProvider.<preset id>.apiKey`: a secret-store account, never a value. */
export const ModelProviderSecretKey = z.templateLiteral([
  "modelProvider.",
  ModelProviderId,
  ".apiKey",
]);
export type ModelProviderSecretKey = z.infer<typeof ModelProviderSecretKey>;
export function modelProviderSecretKey(id: ModelProviderId): ModelProviderSecretKey {
  if (!ModelProviderId.safeParse(id).success) throw new Error(`Invalid model provider id: ${id}`);
  return `${MODEL_PROVIDER_SECRET_PREFIX}${id}.apiKey`;
}

/** Bounds for saved presets: a settings record, not a catalog of everything. */
export const MODEL_PROVIDER_MAX_PRESETS = 100;
export const MODEL_PROVIDER_MAX_MODELS = 2_000;

/** One model a preset offers, by the provider's own id (a full id adds the preset: `<preset>/<id>`). */
export const ModelProviderModel = z.object({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(120).optional(),
  contextWindow: z.int().positive().optional(),
});
export type ModelProviderModel = z.infer<typeof ModelProviderModel>;

/** A full CodeDen model id: `<preset id>/<provider model id>` (the model id may hold slashes). */
export function qualifiedModelId(provider: ModelProviderId, model: string): string {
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
 * `ready`; `disabled` (the preset is off); `not-running` (nothing listens on a local port);
 * `wrong-port` (something answers, but not this provider's API); `auth` (401/403 or no key);
 * `unreachable` (network error, timeout or 5xx); `rate-limited` (429); `unsupported` (the
 * shape answered, but it isn't the kind the preset declares).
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
 * A provider or router the user added. `baseUrl` is the API root (the OpenAI-compatible `/v1`
 * for those endpoints; `/v1` is added when the URL has no path). Its models are usable as full
 * `<id>/<model>` ids.
 */
export const ModelProviderPreset = z.object({
  id: ModelProviderId,
  name: z.string().trim().min(1).max(80),
  kind: ModelProviderKind.default("openai-compatible"),
  baseUrl: z.url(),
  /** Which header carries the key; local endpoints usually take none. */
  authHeader: ModelProviderAuthHeader.default("authorization-bearer"),
  credential: ModelProviderCredential.default({ type: "none" }),
  /** Off: its models are left out of every list and never injected into a session. */
  enabled: z.boolean().default(true),
  /** A server on this machine (Ollama, LM Studio, …): probed locally, no key needed. */
  local: z.boolean().default(false),
  /** Last known models (from the endpoint, the catalog or added by hand). */
  models: z.array(ModelProviderModel).max(MODEL_PROVIDER_MAX_MODELS).default([]),
  /** Where `models` came from. */
  modelsSource: z.enum(["endpoint", "catalog", "manual"]).optional(),
  modelsFetchedAt: Timestamp.optional(),
  /** The last check's result, so the picker degrades honestly while an endpoint is down. */
  health: ModelProviderHealth.optional(),
  /** What its wire shape reports about prompt caching (derived from `kind`, never invented). */
  cacheSupport: ModelProviderCacheSupport,
});
export type ModelProviderPreset = z.infer<typeof ModelProviderPreset>;

/** Presets by id, each entry's id equal to its key. */
export const ModelProviderPresets = z
  .record(ModelProviderId, ModelProviderPreset)
  .superRefine((presets, ctx) => {
    if (Object.keys(presets).length > MODEL_PROVIDER_MAX_PRESETS)
      ctx.addIssue({
        code: "custom",
        message: `At most ${MODEL_PROVIDER_MAX_PRESETS} model providers`,
      });
    for (const [key, preset] of Object.entries(presets)) {
      if (key !== preset.id)
        ctx.addIssue({
          code: "custom",
          path: [key, "id"],
          message: `Preset "${key}" must carry the same id`,
        });
    }
  });
export type ModelProviderPresets = z.infer<typeof ModelProviderPresets>;

/** How a built-in provider family stands in this fork. */
export const ModelProviderTemplateStatus = z.enum([
  /** Its transport is implemented: a preset can use it now. */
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

/**
 * Routing by task complexity (design shape; nothing routes yet). A rule names a kind of task
 * and the full `<provider>/<model>` to run it on, so cheap work (rename, format, classify) can
 * stay on a small model and architecture or debugging go to a strong one. Any inference this
 * drives later must use an existing rail with a bounded cost, never a parallel chat.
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

export const TaskRoutingSettings = z
  .object({
    /** Off: every task runs on the session's model, as today. */
    enabled: z.boolean().default(false),
    rules: z.array(TaskRoutingRule).default([]),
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

/** Credential chains CodeDen can only detect, never obtain for the user. */
export const ModelProviderCredentialChain = z.enum([
  "aws-sigv4",
  "gcp-oauth",
  "azure-entra",
  "sap-oauth",
  "snowflake-keypair",
]);
export type ModelProviderCredentialChain = z.infer<typeof ModelProviderCredentialChain>;

/** A known provider family offered when adding a preset (not a saved setting). */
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

// ---------------------------------------------------------------- API shapes

/**
 * A preset as sent when adding or editing: its id is the path's, and checks are recomputed.
 * `models` omitted keeps the ones already known; sending a list replaces them as manual.
 */
export const ModelProviderInput = z.object({
  name: z.string().trim().min(1).max(80),
  kind: ModelProviderKind.default("openai-compatible"),
  baseUrl: z.url(),
  authHeader: ModelProviderAuthHeader.default("authorization-bearer"),
  credential: ModelProviderCredential.default({ type: "none" }),
  enabled: z.boolean().default(true),
  local: z.boolean().default(false),
  models: z.array(ModelProviderModel).optional(),
});
export type ModelProviderInput = z.infer<typeof ModelProviderInput>;

export const ModelProviderTestResult = z.object({
  state: ModelProviderHealthState,
  message: z.string(),
  models: z.array(ModelProviderModel).default([]),
  latencyMs: z.int().nonnegative().optional(),
  httpStatus: z.int().optional(),
});
export type ModelProviderTestResult = z.infer<typeof ModelProviderTestResult>;

/** The result of reading a preset's `/models`, merged into the preset. */
export const ModelProviderDiscovery = z.object({
  providerId: ModelProviderId,
  models: z.array(ModelProviderModel),
  source: z.enum(["endpoint", "catalog", "cache"]),
  fetchedAt: Timestamp,
  message: z.string().optional(),
});
export type ModelProviderDiscovery = z.infer<typeof ModelProviderDiscovery>;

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

export const ModelProviderListResponse = z.object({
  presets: ModelProviderPresets,
  templates: z.array(ModelProviderTemplate),
  catalog: ModelCatalogStatus,
});
export type ModelProviderListResponse = z.infer<typeof ModelProviderListResponse>;

export const ModelProviderCatalogSearchResponse = z.object({
  query: z.string(),
  providers: z.array(ModelCatalogProvider),
});

/** Which presets have a key in the secret store. Values are never part of it. */
export const ModelProviderKeysResponse = z.object({
  keys: z.record(ModelProviderId, z.boolean()),
});
export type ModelProviderCatalogSearchResponse = z.infer<typeof ModelProviderCatalogSearchResponse>;

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type CredentialChainStatus,
  cacheSupportForKind,
  type LocalProviderProbe,
  MODEL_PROVIDER_MAX_MODELS,
  type ModelCatalogProvider,
  type ModelCatalogStatus,
  type ModelProviderDiscovery,
  type ModelProviderHealth,
  ModelProviderId,
  type ModelProviderInput,
  type ModelProviderListResponse,
  type ModelProviderModel,
  ModelProviderPreset,
  type ModelProviderTestResult,
  modelProviderSecretKey,
  type ProviderInfo,
  type SessionModelProvider,
  type SettingsPatch,
} from "@codeden/contracts";
import type { SettingsStore } from "../../settings-store";
import { ServiceError } from "../errors";
import type { SecretStore } from "../secrets";
import { ModelCatalog } from "./catalog";
import { withModelProviderModels } from "./model-list";
import {
  normalizeBaseUrl,
  probeLocalTemplate,
  probePreset,
  REMOTE_PROBE_TIMEOUT_MS,
} from "./probe";
import { localTemplates, MODEL_PROVIDER_TEMPLATES } from "./templates";

export interface ModelProviderServiceDeps {
  settings: SettingsStore;
  secrets: SecretStore;
  /** CodeDen's data directory (the catalog cache lives under `cache/`). */
  home: string;
  /** The user's home, for detecting credential folders by name only. */
  userHome?: string;
  fetch?: typeof fetch;
  /** The environment an `env` credential is read from (the runner's), for tests. */
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  log?: (message: string) => void;
}

/** Sensitive query parameters are refused: a URL with a key in it would land in settings.json. */
const SENSITIVE_QUERY = /^(api[-_]?key|key|token|access[-_]?token|auth|authorization|secret)$/i;

/**
 * The user's model-provider presets (§7.2): direct endpoints, routers and local servers that
 * agents with `capabilities.customModelProviders` can run models from. This service owns their
 * settings entry, their keys (OS keychain or an env var, never settings.json), model discovery
 * from the endpoint with the Models.dev catalog as a fallback, bounded localhost probes, and
 * the per-session config handed to the agent. It runs no chat of its own.
 */
export class ModelProviderService {
  private readonly catalog: ModelCatalog;

  constructor(private readonly deps: ModelProviderServiceDeps) {
    this.catalog = new ModelCatalog({
      home: deps.home,
      settings: () => {
        const { url, ttlHours } = deps.settings.get().providers.catalog;
        return { url, ttlHours };
      },
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.log ? { log: deps.log } : {}),
    });
  }

  /** Presets, the known templates and the catalog's state, for Settings → Providers. */
  list(): ModelProviderListResponse {
    return {
      presets: this.deps.settings.get().providers.presets,
      templates: MODEL_PROVIDER_TEMPLATES,
      catalog: this.catalog.status(),
    };
  }

  get(id: string): ModelProviderPreset | undefined {
    return this.deps.settings.get().providers.presets[id];
  }

  /** Add or replace a preset. Its key and last check stay as they were. */
  upsert(id: string, input: ModelProviderInput): ModelProviderPreset {
    const parsed = ModelProviderId.safeParse(id);
    if (!parsed.success)
      throw new ServiceError(400, "invalid_model_provider", `Invalid model provider id "${id}"`);
    const parsedId = parsed.data;
    const existing = this.get(parsedId);
    const baseUrl = normalizeBaseUrl(input.baseUrl, input.kind);
    assertSafeBaseUrl(baseUrl);
    const preset = ModelProviderPreset.parse({
      ...existing,
      ...input,
      id: parsedId,
      baseUrl,
      cacheSupport: cacheSupportForKind(input.kind),
      models: input.models
        ? input.models.map((m) => ({ ...m, id: m.id.trim() }))
        : (existing?.models ?? []),
      ...(input.models
        ? { modelsSource: "manual", modelsFetchedAt: new Date(this.now()).toISOString() }
        : {}),
    });
    this.deps.settings.update({
      providers: { presets: { [parsedId]: preset } },
    });
    return this.get(parsedId) ?? preset;
  }

  /** Remove a preset and its key. */
  async remove(id: string): Promise<void> {
    if (!this.get(id)) return;
    await this.deps.secrets.delete(modelProviderSecretKey(id));
    // `null` removes a record entry in the settings deep-merge; the patch type only describes
    // a partial preset, so the removal is cast.
    this.deps.settings.update({
      providers: { presets: { [id]: null } },
    } as unknown as SettingsPatch);
  }

  /** Store a preset's key in the OS keychain (or the in-memory store in tests). */
  async setKey(id: string, value: string): Promise<void> {
    if (!this.get(id))
      throw new ServiceError(404, "unknown_model_provider", `No model provider "${id}"`);
    const trimmed = value.trim();
    if (!trimmed) throw new ServiceError(400, "invalid_key", "An API key can't be empty");
    await this.deps.secrets.set(modelProviderSecretKey(id), trimmed);
  }

  async deleteKey(id: string): Promise<void> {
    await this.deps.secrets.delete(modelProviderSecretKey(id));
  }

  async hasKey(id: string): Promise<boolean> {
    return (await this.deps.secrets.get(modelProviderSecretKey(id))) !== null;
  }

  /** Read the preset's model list now, updating its health and (when successful) its models. */
  async test(id: string): Promise<ModelProviderTestResult> {
    const preset = this.require(id);
    const apiKey = await this.keyFor(preset);
    const result = await probePreset(preset, {
      ...(apiKey ? { apiKey } : {}),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(preset.local ? {} : { timeoutMs: REMOTE_PROBE_TIMEOUT_MS }),
    });
    const health: ModelProviderHealth = {
      state: result.state,
      message: result.message,
      checkedAt: new Date(this.now()).toISOString(),
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
    };
    this.deps.settings.update({
      providers: {
        presets: {
          [id]: {
            health,
            ...(result.state === "ready"
              ? {
                  models: result.models.slice(0, MODEL_PROVIDER_MAX_MODELS),
                  modelsSource: "endpoint",
                  modelsFetchedAt: health.checkedAt,
                }
              : {}),
          },
        },
      },
    });
    return {
      state: result.state,
      message: result.message,
      models: result.models,
      latencyMs: result.latencyMs,
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
    };
  }

  /**
   * Refresh a preset's models: from its endpoint when it answers, else from the Models.dev
   * catalog, else the cached list, labelled with why. Never silently pretends models are live.
   */
  async discover(id: string): Promise<ModelProviderDiscovery> {
    const preset = this.require(id);
    const apiKey = await this.keyFor(preset);
    const result = await probePreset(preset, {
      ...(apiKey ? { apiKey } : {}),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
    });
    const checkedAt = new Date(this.now()).toISOString();
    const health: ModelProviderHealth = {
      state: result.state,
      message: result.message,
      checkedAt,
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
    };
    if (result.state === "ready") {
      this.deps.settings.update({
        providers: {
          presets: {
            [id]: {
              health,
              models: result.models.slice(0, MODEL_PROVIDER_MAX_MODELS),
              modelsSource: "endpoint",
              modelsFetchedAt: checkedAt,
            },
          },
        },
      });
      return {
        providerId: preset.id,
        models: result.models,
        source: "endpoint",
        fetchedAt: checkedAt,
      };
    }
    const catalog = await this.catalog.ensure();
    const suggested = catalog ? this.catalog.suggestModels(preset) : undefined;
    this.deps.settings.update({ providers: { presets: { [id]: { health } } } });
    if (suggested?.models.length) {
      const models: ModelProviderModel[] = suggested.models
        .slice(0, MODEL_PROVIDER_MAX_MODELS)
        .map((m) => ({
          id: m.id,
          ...(m.name && m.name !== m.id ? { label: m.name } : {}),
          ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
        }));
      this.deps.settings.update({
        providers: {
          presets: { [id]: { models, modelsSource: "catalog", modelsFetchedAt: checkedAt } },
        },
      });
      return {
        providerId: preset.id,
        models,
        source: "catalog",
        fetchedAt: checkedAt,
        message: `${result.message}. Showing the Models.dev catalog's list for ${suggested.name}.`,
      };
    }
    return {
      providerId: preset.id,
      models: preset.models,
      source: "cache",
      fetchedAt: checkedAt,
      message: `${result.message}. Keeping the ${preset.models.length} model(s) already known.`,
    };
  }

  catalogStatus(): ModelCatalogStatus {
    return this.catalog.status();
  }

  refreshCatalog(): Promise<ModelCatalogStatus> {
    return this.catalog.refresh();
  }

  searchCatalog(query: string, limit = 20): ModelCatalogProvider[] {
    return this.catalog.search(query, limit);
  }

  /** Probe every local server's default address, bounded and in parallel. Nothing is installed. */
  async probeLocal(ids?: readonly string[]): Promise<LocalProviderProbe[]> {
    const templates = localTemplates().filter((t) => !ids || ids.includes(t.id));
    const probes = await Promise.all(
      templates.map((template) =>
        probeLocalTemplate(template, this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ),
    );
    return probes.map((probe) => {
      const template = templates.find((t) => t.id === probe.templateId);
      return {
        templateId: probe.templateId,
        name: template?.name ?? probe.templateId,
        baseUrl: template?.baseUrl ?? "http://127.0.0.1",
        state: probe.state,
        message: probe.message,
        models: probe.models,
      };
    });
  }

  /** Which credential chains look configured here, by signal name only (never a value). */
  credentialChains(): CredentialChainStatus[] {
    const env = this.env();
    const userHome = this.deps.userHome ?? homedir();
    const has = (name: string) => !!env[name];
    const dir = (path: string) => existsSync(path);
    const out: CredentialChainStatus[] = [];
    const add = (templateId: string, chain: CredentialChainStatus["chain"], signals: string[]) => {
      const found = signals.filter((s) =>
        s.startsWith("~/") ? dir(join(userHome, s.slice(2))) : has(s),
      );
      out.push({ templateId, chain, detected: found.length > 0, signals: found });
    };
    add("bedrock", "aws-sigv4", [
      "AWS_ACCESS_KEY_ID",
      "AWS_PROFILE",
      "AWS_ROLE_ARN",
      "AWS_WEB_IDENTITY_TOKEN_FILE",
      "~/.aws",
    ]);
    add("vertex", "gcp-oauth", [
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GOOGLE_CLOUD_PROJECT",
      "CLOUDSDK_CONFIG",
      "~/.config/gcloud",
    ]);
    add("azure-foundry", "azure-entra", [
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_ID",
      "AZURE_CLIENT_SECRET",
      "AZURE_FEDERATED_TOKEN_FILE",
    ]);
    add("sap", "sap-oauth", [
      "SAP_AICORE_CLIENT_ID",
      "SAP_AICORE_CLIENT_SECRET",
      "SAP_AICORE_BASE_URL",
    ]);
    add("snowflake", "snowflake-keypair", [
      "SNOWFLAKE_ACCOUNT",
      "SNOWFLAKE_USER",
      "SNOWFLAKE_PRIVATE_KEY_PATH",
    ]);
    return out;
  }

  /**
   * The presets and keys a session gets: enabled presets as non-secret config, each key in the
   * environment under its own variable. The key never enters the config, settings, events or logs.
   */
  async sessionConfig(): Promise<{
    providers: SessionModelProvider[];
    env: Record<string, string>;
  }> {
    const presets = Object.values(this.deps.settings.get().providers.presets).filter(
      (p) => p.enabled,
    );
    const providers: SessionModelProvider[] = [];
    const env: Record<string, string> = {};
    for (const preset of presets) {
      const apiKeyEnv = preset.credential.type === "none" ? undefined : apiKeyEnvName(preset.id);
      const key = await this.keyFor(preset);
      if (apiKeyEnv && key) env[apiKeyEnv] = key;
      providers.push({
        id: preset.id,
        name: preset.name,
        kind: preset.kind,
        baseUrl: preset.baseUrl,
        authHeader: preset.authHeader,
        ...(apiKeyEnv ? { apiKeyEnv } : {}),
        models: preset.models,
      });
    }
    return { providers, env };
  }

  /**
   * The runner's provider list with preset models added under every agent that can take
   * custom providers, as full `<preset>/<model>` ids. A preset whose last check failed adds
   * its models marked unavailable with that named reason (#61-#63); a disabled preset adds
   * nothing, like a disabled agent.
   */
  withModels(providers: readonly ProviderInfo[]): ProviderInfo[] {
    const { presets, disabled } = this.deps.settings.get().providers;
    return withModelProviderModels(providers, presets, disabled);
  }

  private require(id: string): ModelProviderPreset {
    const preset = this.get(id);
    if (!preset) throw new ServiceError(404, "unknown_model_provider", `No model provider "${id}"`);
    return preset;
  }

  /** The preset's key, in memory only: keychain, the named env var, or none. */
  private async keyFor(preset: ModelProviderPreset): Promise<string | undefined> {
    if (preset.credential.type === "keychain") {
      return (await this.deps.secrets.get(modelProviderSecretKey(preset.id))) ?? undefined;
    }
    if (preset.credential.type === "env") return this.env()[preset.credential.name] || undefined;
    return undefined;
  }

  private env(): NodeJS.ProcessEnv {
    return this.deps.env ? this.deps.env() : process.env;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }
}

/** The environment variable a preset's key is passed to an agent in. */
export function apiKeyEnvName(id: string): string {
  return `CODEDEN_MODEL_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
}

/** A base URL is plain http(s), with no userinfo and no key in its query. */
export function assertSafeBaseUrl(baseUrl: string): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ServiceError(400, "invalid_url", "The provider URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ServiceError(400, "invalid_url", "The provider URL must be http or https");
  if (url.username || url.password)
    throw new ServiceError(
      400,
      "invalid_url",
      "The provider URL must not carry a user name or password",
    );
  for (const name of url.searchParams.keys())
    if (SENSITIVE_QUERY.test(name))
      throw new ServiceError(
        400,
        "invalid_url",
        `The provider URL has "${name}" in it; put the key in the keychain instead, never in settings`,
      );
}

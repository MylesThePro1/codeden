import {
  cacheSupportForKind,
  type RouterConfig,
  type RouterCreateInput,
  type RouterModel,
  type RouterRuntime,
  type RouterTestResult,
  type RouterUpdateInput,
  type RouterView,
  routerSecretKey,
  type Settings,
} from "@codeden/contracts";
import { listModels, ModelProviderError } from "@codeden/providers";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import { badRequest, notFound } from "../errors";
import type { SecretStore } from "../secrets";

/**
 * Provider/model routers (FreeLLMAPI, 9Router, LiteLLM…): the user's OpenAI-compatible
 * endpoints, added in Settings → Providers → Routers.
 *
 * CodeDen runs agent CLIs rather than calling model APIs itself, so a router is offered
 * through OpenCode: its settings are kept here (non-secret, with the last model list) and the
 * runner configures each one as an OpenCode custom provider (`provider.configure`). The API key
 * is written only to the OS keychain (`router.<id>.apiKey`) and reaches a runner in memory.
 */

/** How long a router's `/models` may take before it counts as unreachable. */
export const ROUTER_MODELS_TIMEOUT_MS = 10_000;

/** More models than this are cut: no router has thousands a picker can use. */
export const ROUTER_MODELS_MAX = 500;

export interface RouterServiceDeps {
  settings: SettingsStore;
  store: EventStore;
  secrets: SecretStore;
  /** HTTP for the router's `/models` (tests point it at a local server). */
  fetch?: typeof fetch;
  /** The environment an `env` credential is read from (tests). */
  env?: NodeJS.ProcessEnv;
  /** Router settings changed: push them to the runners and list the models again. */
  onChanged?: () => void;
  log?: (message: string) => void;
}

/**
 * The routers as a runner gets them: their settings plus the API key from the keychain, in
 * memory only. Read at each runner handshake and after every router change.
 */
export async function routerRuntime(
  routers: readonly RouterConfig[],
  secrets: SecretStore,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RouterRuntime[]> {
  const out: RouterRuntime[] = [];
  for (const router of routers) {
    // A provider turned off leaves every list, like an agent turned off in Settings.
    if (router.enabled === false) continue;
    const credential = router.credential ?? { type: "keychain" as const };
    const apiKey =
      credential.type === "env"
        ? env[credential.name] || undefined
        : credential.type === "keychain"
          ? ((await secrets.get(routerSecretKey(router.id))) ?? undefined)
          : undefined;
    out.push({ ...router, ...(apiKey ? { apiKey } : {}) });
  }
  return out;
}

/**
 * A router id from its name: lower case, letters, digits and dashes, starting with a letter,
 * at most 40 characters, made unique against `taken`.
 */
export function routerIdFromName(name: string, taken: ReadonlySet<string>): string {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!/^[a-z]/.test(base)) base = `router-${base}`.replace(/-+$/g, "").slice(0, 40);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 36)}-${n}`;
  return id;
}

/** The base URL without a trailing slash; `/models` is appended to it. */
export function normalizeRouterBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/** Query parameters that would put a key into settings.json if a URL carried them. */
const SENSITIVE_QUERY = /^(api[-_]?key|key|token|access[-_]?token|auth|authorization|secret)$/i;

/**
 * A saved base URL is plain http(s): no user name, password or key-like query parameter, so a
 * secret can never land in settings.json through the URL. Query parameters the provider needs
 * (an Azure `api-version`) stay allowed.
 */
export function assertSafeRouterBaseUrl(baseUrl: string): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw badRequest("The provider URL is not a valid URL", "invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw badRequest("The provider URL must be http or https", "invalid_url");
  if (url.username || url.password)
    throw badRequest("The provider URL must not carry a user name or password", "invalid_url");
  for (const name of url.searchParams.keys())
    if (SENSITIVE_QUERY.test(name))
      throw badRequest(
        `The provider URL has "${name}" in it; put the key in the keychain instead, never in settings`,
        "invalid_url",
      );
}

/**
 * The model list of an OpenAI-style `/models` answer: `{ data: [...] }` or a bare array, each
 * entry a model object (`id`, optional `name`, context length) or an id string. Duplicates are
 * dropped, in the router's order.
 */
export function parseRouterModels(body: unknown): RouterModel[] {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.data)
      ? body.data
      : undefined;
  if (!list) throw new Error("The router's /models answer has no model list");
  const seen = new Set<string>();
  const models: RouterModel[] = [];
  for (const entry of list) {
    const model = routerModel(entry);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
    if (models.length >= ROUTER_MODELS_MAX) break;
  }
  return models;
}

function routerModel(entry: unknown): RouterModel | undefined {
  if (typeof entry === "string") return entry.trim() ? { id: entry.trim() } : undefined;
  if (!isRecord(entry)) return undefined;
  const raw = entry.id ?? entry.model;
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const id = raw.trim();
  const label = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
  const context = [
    entry.context_length,
    entry.context_window,
    entry.max_context_length,
    entry.max_model_len,
  ].find((value) => typeof value === "number" && Number.isInteger(value) && value > 0);
  return {
    id,
    ...(label && label !== id ? { label } : {}),
    ...(typeof context === "number" ? { contextWindow: context } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What one discovery read found; `modelsError` is set instead of throwing. */
type Discovery = Pick<RouterConfig, "models" | "modelsAt" | "modelsError">;

/**
 * Read a router's model list from `GET {baseUrl}/models`. Never throws: an unreachable router,
 * an HTTP refusal or a bad answer comes back as a named `modelsError`, and the previous list is
 * kept. The API key is sent as a bearer token and never appears in an error.
 */
export async function discoverRouterModels(
  router: Pick<RouterConfig, "baseUrl" | "models" | "kind" | "authHeader">,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = ROUTER_MODELS_TIMEOUT_MS,
): Promise<Discovery> {
  const base = normalizeRouterBaseUrl(router.baseUrl);
  const previous = router.models;
  const failed = (modelsError: string): Discovery => ({
    models: previous,
    modelsAt: null,
    modelsError,
  });
  const kind = router.kind ?? "openai-compatible";
  // Anthropic and Gemini have their own list endpoint and answer shape; the OpenAI-compatible
  // path below keeps the router rail's own error wording.
  if (kind !== "openai-compatible") {
    try {
      const listed = await listModels({
        kind,
        baseUrl: base,
        ...(apiKey ? { apiKey } : {}),
        ...(router.authHeader ? { authHeader: router.authHeader } : {}),
        fetch: fetchImpl,
        timeoutMs,
      });
      return {
        models: listed.map((model) => ({
          id: model.id,
          ...(model.label ? { label: model.label } : {}),
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        })),
        modelsAt: new Date().toISOString(),
        modelsError: null,
      };
    } catch (error) {
      return failed(
        error instanceof ModelProviderError
          ? error.message
          : `The provider could not be read: ${String(error)}`,
      );
    }
  }
  let res: Response;
  try {
    res = await fetchImpl(`${base}/models`, {
      headers: {
        accept: "application/json",
        ...(apiKey
          ? router.authHeader === "x-api-key"
            ? { "x-api-key": apiKey }
            : router.authHeader === "api-key"
              ? { "api-key": apiKey }
              : { authorization: `Bearer ${apiKey}` }
          : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return failed(describeUnreachable(error, base, timeoutMs));
  }
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? " Check its API key."
        : res.status === 404
          ? " It may have no /models endpoint: list its models by hand."
          : "";
    return failed(`The router answered HTTP ${res.status}.${hint}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return failed("The router's /models answer is not JSON");
  }
  try {
    return {
      models: parseRouterModels(body),
      modelsAt: new Date().toISOString(),
      modelsError: null,
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/** A short reason for a failed request, always naming the endpoint but never a key. */
function describeUnreachable(error: unknown, baseUrl: string, timeoutMs: number): string {
  const name = (error as { name?: string } | null)?.name;
  const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
  if (name === "TimeoutError" || name === "AbortError") {
    return `The router did not answer within ${Math.round(timeoutMs / 1000)}s (${baseUrl})`;
  }
  if (code === "ECONNREFUSED") return `The router refused the connection (${baseUrl})`;
  if (code === "ENOTFOUND") return `The router's host was not found (${baseUrl})`;
  if (code === "ECONNRESET") return `The connection to the router was reset (${baseUrl})`;
  return `The router could not be reached (${baseUrl})`;
}

/** Router settings: add, edit, remove and test, with the model list cached in settings. */
export class RouterService {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: RouterServiceDeps) {
    this.fetchImpl = deps.fetch ?? fetch;
  }

  async list(): Promise<RouterView[]> {
    const routers = this.deps.settings.get().providers.routers;
    return Promise.all(routers.map((router) => this.view(router)));
  }

  /** Add a router (its id from its name), reading its models when none were given. */
  async create(input: RouterCreateInput): Promise<RouterView> {
    const routers = this.deps.settings.get().providers.routers;
    const id = routerIdFromName(input.name, new Set(routers.map((router) => router.id)));
    const kind = input.kind ?? "openai-compatible";
    const baseUrl = normalizeRouterBaseUrl(input.baseUrl);
    assertSafeRouterBaseUrl(baseUrl);
    const base: RouterConfig = {
      id,
      name: input.name,
      baseUrl,
      kind,
      authHeader: input.authHeader ?? "authorization-bearer",
      credential: input.credential ?? { type: "keychain" },
      ...(input.local ? { local: true } : {}),
      models: [],
      modelsAt: null,
      modelsError: null,
    };
    const router =
      input.models !== undefined
        ? { ...base, models: input.models.map((model) => ({ id: model })) }
        : { ...base, ...(await this.discover(base, input.apiKey)) };
    // After discovery (which uses the new key directly), so a failed read leaves nothing behind.
    // Only a keychain credential stores a key; an env one reads the variable it names.
    if (input.apiKey && base.credential?.type !== "env" && base.credential?.type !== "none")
      await this.deps.secrets.set(routerSecretKey(id), input.apiKey);
    this.save([...routers, router]);
    return this.view(router);
  }

  /** Change a router; an omitted key keeps the stored one. */
  async update(id: string, input: RouterUpdateInput): Promise<RouterView> {
    const routers = this.deps.settings.get().providers.routers;
    const index = routers.findIndex((router) => router.id === id);
    if (index < 0) throw notFound(`No router "${id}"`, "unknown_router");
    const before = routers[index] as RouterConfig;
    const baseUrl = input.baseUrl ? normalizeRouterBaseUrl(input.baseUrl) : before.baseUrl;
    if (input.baseUrl) assertSafeRouterBaseUrl(baseUrl);
    const kind = input.kind ?? before.kind ?? "openai-compatible";
    const endpointChanged =
      baseUrl !== before.baseUrl ||
      input.apiKey !== undefined ||
      kind !== (before.kind ?? "openai-compatible") ||
      input.authHeader !== undefined;
    let router: RouterConfig = {
      ...before,
      baseUrl,
      kind,
      ...(input.authHeader !== undefined ? { authHeader: input.authHeader } : {}),
      ...(input.credential !== undefined ? { credential: input.credential } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.local !== undefined ? { local: input.local } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
    };
    if (input.models !== undefined) {
      router = {
        ...router,
        models: input.models.map((model) => ({ id: model })),
        modelsAt: null,
        modelsError: null,
      };
    } else if (endpointChanged) {
      router = { ...router, ...(await this.discover(router, input.apiKey)) };
    }
    if (input.apiKey && router.credential?.type !== "env" && router.credential?.type !== "none")
      await this.deps.secrets.set(routerSecretKey(id), input.apiKey);
    const next = [...routers];
    next[index] = router;
    this.save(next);
    return this.view(router);
  }

  /** Remove a router and its key. */
  async remove(id: string): Promise<void> {
    const routers = this.deps.settings.get().providers.routers;
    if (!routers.some((router) => router.id === id))
      throw notFound(`No router "${id}"`, "unknown_router");
    await this.deps.secrets.delete(routerSecretKey(id));
    this.save(routers.filter((router) => router.id !== id));
  }

  /** Test the connection: read `/models` again and keep what it answers. */
  async test(id: string): Promise<RouterTestResult> {
    const routers = this.deps.settings.get().providers.routers;
    const index = routers.findIndex((router) => router.id === id);
    if (index < 0) throw notFound(`No router "${id}"`, "unknown_router");
    const before = routers[index] as RouterConfig;
    const startedAt = Date.now();
    const discovery = await this.discover(before, undefined);
    const next = [...routers];
    next[index] = { ...before, ...discovery };
    this.save(next);
    return {
      ok: discovery.modelsError === null,
      models: discovery.models,
      ...(discovery.modelsError ? { error: discovery.modelsError } : {}),
      latencyMs: Date.now() - startedAt,
    };
  }

  private discover(router: RouterConfig, newKey: string | undefined): Promise<Discovery> {
    return (async () => {
      const credential = router.credential ?? { type: "keychain" as const };
      const key =
        newKey ??
        (credential.type === "env"
          ? (this.deps.env ?? process.env)[credential.name] || undefined
          : credential.type === "none"
            ? undefined
            : ((await this.deps.secrets.get(routerSecretKey(router.id))) ?? undefined));
      const discovery = await discoverRouterModels(router, key, this.fetchImpl);
      if (discovery.modelsError) {
        // The endpoint, never the key: safe for logs and the settings UI.
        this.deps.log?.(`router ${router.id}: ${discovery.modelsError}`);
      }
      return discovery;
    })();
  }

  private async view(router: RouterConfig): Promise<RouterView> {
    const credential = router.credential ?? { type: "keychain" as const };
    const hasApiKey =
      credential.type === "env"
        ? !!(this.deps.env ?? process.env)[credential.name]
        : credential.type === "keychain"
          ? (await this.deps.secrets.get(routerSecretKey(router.id))) !== null
          : false;
    return {
      ...router,
      hasApiKey,
      cacheSupport: cacheSupportForKind(router.kind ?? "openai-compatible"),
    };
  }

  /** Persist the list (the settings event carries no secret) and tell the runner. */
  private save(routers: RouterConfig[]): Settings {
    const settings = this.deps.settings.update({ providers: { routers } });
    this.deps.store.append([{ type: "settings.updated", sessionId: null, payload: { settings } }]);
    try {
      this.deps.onChanged?.();
    } catch (error) {
      this.deps.log?.(`router change not applied: ${String(error)}`);
    }
    return settings;
  }
}

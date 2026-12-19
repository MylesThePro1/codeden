import { join } from "node:path";
import {
  MODEL_CATALOG_MAX_BYTES,
  MODEL_CATALOG_MAX_MODELS_PER_PROVIDER,
  MODEL_CATALOG_MAX_PROVIDERS,
  type ModelCatalogProvider,
  ModelCatalogSnapshot,
  type ModelCatalogStatus,
  ModelsDevCatalog,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";

export interface ModelCatalogDeps {
  /** CodeDen's data directory: the cached catalog lives under `cache/`. */
  home: string;
  /** The catalog URL and TTL as configured now. */
  settings: () => { url: string; ttlHours: number };
  fetch?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * The Models.dev catalog (`https://models.dev/api.json`, the primary source: a JSON object
 * keyed by provider id), cached on disk and refreshed only on demand. Never polls: a read
 * serves the cache (labelled stale past its TTL), and a refresh happens when the user asks or
 * when a first lookup needs the catalog and there is none.
 *
 * Bounded: the response is cut at `MODEL_CATALOG_MAX_BYTES` while reading, and only
 * `MODEL_CATALOG_MAX_PROVIDERS` providers with `MODEL_CATALOG_MAX_MODELS_PER_PROVIDER` models
 * each are kept.
 */
export class ModelCatalog {
  private snapshot: ModelCatalogSnapshot | null | undefined;
  private refreshing: Promise<ModelCatalogStatus> | undefined;

  constructor(private readonly deps: ModelCatalogDeps) {}

  private get file(): string {
    return join(this.deps.home, "cache", "models-dev.json");
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** The cached catalog (loaded once from disk), or null when there is none. */
  cached(): ModelCatalogSnapshot | null {
    if (this.snapshot === undefined) {
      const parsed = ModelCatalogSnapshot.safeParse(readJsonFile(this.file));
      this.snapshot = parsed.success ? parsed.data : null;
    }
    return this.snapshot;
  }

  status(): ModelCatalogStatus {
    const snapshot = this.cached();
    const { url, ttlHours } = this.deps.settings();
    const stale = !snapshot || this.now() - Date.parse(snapshot.fetchedAt) > ttlHours * 3_600_000;
    return {
      sourceUrl: url,
      fetchedAt: snapshot?.fetchedAt ?? null,
      stale,
      providerCount: snapshot?.providers.length ?? 0,
      modelCount: snapshot?.providers.reduce((n, p) => n + p.models.length, 0) ?? 0,
    };
  }

  /** The catalog, fetching it once when none is cached (on demand, never in the background). */
  async ensure(): Promise<ModelCatalogSnapshot | null> {
    const cached = this.cached();
    if (cached) return cached;
    try {
      await this.refresh();
    } catch (error) {
      this.deps.log?.(
        `model catalog: could not fetch it: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    return this.cached();
  }

  /** Fetch and cache the catalog now (one fetch at a time). Errors leave the cache as it was. */
  refresh(): Promise<ModelCatalogStatus> {
    this.refreshing ??= this.fetchAndStore().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async fetchAndStore(): Promise<ModelCatalogStatus> {
    const { url } = this.deps.settings();
    const fetchImpl = this.deps.fetch ?? fetch;
    const response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`The catalog answered ${response.status}`);
    const text = await boundedText(response, MODEL_CATALOG_MAX_BYTES);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("The catalog isn't valid JSON");
    }
    const parsed = ModelsDevCatalog.safeParse(json);
    if (!parsed.success) throw new Error("The catalog doesn't have the expected shape");
    const snapshot: ModelCatalogSnapshot = {
      sourceUrl: url,
      fetchedAt: new Date(this.now()).toISOString(),
      providers: normalize(parsed.data),
    };
    writeJsonFile(this.file, snapshot);
    this.snapshot = snapshot;
    return this.status();
  }

  /** Search the cached catalog by provider or model name/id, bounded to `limit` providers. */
  search(query: string, limit = 20): ModelCatalogProvider[] {
    const q = query.trim().toLowerCase();
    const providers = this.cached()?.providers ?? [];
    if (!q) return providers.slice(0, limit);
    const out: ModelCatalogProvider[] = [];
    for (const provider of providers) {
      const providerHit =
        provider.id.toLowerCase().includes(q) || provider.name.toLowerCase().includes(q);
      const models = provider.models.filter(
        (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
      );
      if (!providerHit && models.length === 0) continue;
      out.push(providerHit ? provider : { ...provider, models });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Suggested models for a preset: the catalog provider with the same id, or one with the same host. */
  suggestModels(preset: { id: string; baseUrl: string }): ModelCatalogProvider | undefined {
    const providers = this.cached()?.providers ?? [];
    const byId = providers.find((p) => p.id === preset.id);
    if (byId) return byId;
    let host: string;
    try {
      host = new URL(preset.baseUrl).hostname.toLowerCase();
    } catch {
      return undefined;
    }
    return providers.find((p) => {
      if (!p.api) return false;
      try {
        return new URL(p.api).hostname.toLowerCase() === host;
      } catch {
        return false;
      }
    });
  }
}

/** Read a response body up to `maxBytes`; anything more is refused, not buffered. */
async function boundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`The catalog is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Only the fields CodeDen reads, in a stable order, within the bounds. */
function normalize(catalog: ModelsDevCatalog): ModelCatalogProvider[] {
  const providers = Object.entries(catalog)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, MODEL_CATALOG_MAX_PROVIDERS)
    .map(([key, provider]) => ({
      id: provider.id || key,
      name: provider.name ?? provider.id ?? key,
      ...(provider.api ? { api: provider.api } : {}),
      env: (provider.env ?? []).slice(0, 32),
      models: Object.values(provider.models)
        .slice(0, MODEL_CATALOG_MAX_MODELS_PER_PROVIDER)
        .map((model) => ({
          id: model.id,
          name: model.name ?? model.id,
          ...(model.limit?.context ? { contextWindow: model.limit.context } : {}),
          ...(model.cost?.input !== undefined ? { inputCost: model.cost.input } : {}),
          ...(model.cost?.output !== undefined ? { outputCost: model.cost.output } : {}),
          ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
          ...(model.tool_call !== undefined ? { toolCall: model.tool_call } : {}),
        })),
    }));
  return providers;
}

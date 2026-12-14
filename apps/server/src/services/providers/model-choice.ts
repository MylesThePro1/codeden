import type { ModelInfo, ProviderInfo, ReasoningEffort } from "@codeden/contracts";
import { autoOrder } from "../sessions/provider-order";

/**
 * Choosing the model a role or agent runs on, and the keys usage limits are tracked under
 * (§8.1): a provider and model count separately, so one limited model never blocks the others
 * of the same provider. Pure.
 */

/** The key a usage limit is tracked under: `provider/model`, or the provider alone. */
export function limitKey(provider: string, model: string | null | undefined): string {
  if (!model) return provider;
  // OpenCode's model ids already start with their provider (`opencode/x`): never double it.
  return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}

/**
 * When `provider`/`model` is limited until, or null. A provider-level entry (a limit recorded
 * without a model) blocks every model of that provider; a model entry blocks only itself.
 */
export function limitedUntil(
  limited: Readonly<Record<string, string>>,
  provider: string,
  model: string | null | undefined,
  now: number,
): string | null {
  const keys = model ? [limitKey(provider, model), provider] : [provider];
  let until: string | null = null;
  for (const key of keys) {
    const at = limited[key];
    if (!at || !(Date.parse(at) > now)) continue;
    if (!until || Date.parse(at) > Date.parse(until)) until = at;
  }
  return until;
}

/** Lowercase words of an id or a name: `claude-opus-5-5` and `Opus 5.5` → `claude opus 5 5`. */
export function modelWords(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s_\-./]+/g, " ")
    .trim();
}

/**
 * The listed model `name` means: its id or resolved id exactly, then its id or label as words
 * (`subq-savant-1.4-free` finds `SubQ Savant 1.4 Free`), then a versioned name one ends with
 * (`Opus 5.5` for `claude-opus-5-5`). Undefined when nothing matches.
 */
export function findModel(models: readonly ModelInfo[], name: string): ModelInfo | undefined {
  const exact = models.find((m) => m.id === name || m.resolvedId === name);
  if (exact) return exact;
  const key = modelWords(name);
  if (!key) return undefined;
  const byName = models.find((m) => modelWords(m.id) === key || modelWords(m.label) === key);
  if (byName) return byName;
  return models.find((m) => {
    const id = modelWords(m.id);
    const label = modelWords(m.label);
    return (
      (/\d/.test(key) && (id === key || id.endsWith(` ${key}`))) ||
      (/\d/.test(label) && (key === label || key.endsWith(` ${label}`)))
    );
  });
}

/** Up to `limit` model ids or labels close to `name`, for a refusal ("did you mean …"). */
export function modelSuggestions(models: readonly ModelInfo[], name: string, limit = 3): string[] {
  const key = modelWords(name);
  const words = new Set(key.split(" ").filter(Boolean));
  const score = (m: ModelInfo) => {
    const id = modelWords(m.id);
    const label = modelWords(m.label);
    let n = 0;
    if (id.startsWith(key) || key.startsWith(id)) n += 3;
    if (label.startsWith(key) || key.startsWith(label)) n += 3;
    for (const w of words) if (id.split(" ").includes(w) || label.split(" ").includes(w)) n += 1;
    return n;
  };
  return models
    .map((m) => ({ m, n: score(m) }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map(({ m }) => m.id);
}

/** The highest reasoning effort a model supports (its list is in CodeDen's order). */
export function highestEffort(model: ModelInfo | undefined): ReasoningEffort | null {
  return model?.efforts.at(-1) ?? null;
}

/** A provider and model a role may run on; a null model means the provider's default. */
export interface ModelCandidate {
  provider: string;
  model: string | null;
}

/** The model a choice settled on. */
export interface PickedModel {
  provider: string;
  /** The listed model id (a bare name is repaired to it), or null for the provider's default. */
  model: string | null;
  info: ModelInfo | null;
  /** The highest level the model supports; null when it has none. */
  effort: ReasoningEffort | null;
}

/** A configured model the provider no longer lists. */
export interface MissingModel {
  candidate: ModelCandidate;
  suggestions: string[];
}

export interface PickModelOptions {
  /** Models to try, in order. */
  preferred: readonly ModelCandidate[];
  /** The provider/model that just hit a limit: its provider's other models are tried next. */
  from?: ModelCandidate;
  /** The providers the home runner loaded. */
  providers: readonly ProviderInfo[];
  /** Ids of the providers that can run new work now; null: not known, so every loaded one. */
  ready: ReadonlySet<string> | null;
  limited: Readonly<Record<string, string>>;
  now: number;
  /**
   * Whether the work only reads (role sessions): then a provider must enforce read-only
   * natively. Agent sessions pass false. Default true.
   */
  readOnly?: boolean;
  /** Called for each configured model the provider no longer lists (skipped). */
  onMissing?: (missing: MissingModel) => void;
}

const defaultModel = (provider: ProviderInfo): ModelInfo | undefined =>
  provider.models.find((m) => m.isDefault) ?? provider.models[0];

/**
 * The first model that can take over, or null when none can. In order: each preferred entry,
 * then every other model of the failed entry's provider, then every other provider's default
 * model (in Auto's order). A provider must be loaded, able to run read-only (roles never
 * write) and ready (installed and signed in); a model must not be at a limit of its own. A
 * configured model the provider no longer lists is skipped with one `onMissing` call. Never
 * decided by a provider's id. Pure.
 */
export function pickModel(opts: PickModelOptions): PickedModel | null {
  const loaded = new Map(opts.providers.map((p) => [p.id, p]));
  const usable = (provider: string): ProviderInfo | null => {
    const info = loaded.get(provider);
    if (!info) return null;
    if ((opts.readOnly ?? true) && info.capabilities.readOnly !== true) return null;
    if (!(opts.ready?.has(provider) ?? true)) return null;
    return info;
  };
  const pick = (provider: string, model: string | null): PickedModel | null => {
    const info = usable(provider);
    if (!info) return null;
    const entry = model === null ? defaultModel(info) : findModel(info.models, model);
    if (!entry) {
      if (model !== null) {
        opts.onMissing?.({
          candidate: { provider, model },
          suggestions: modelSuggestions(info.models, model),
        });
      }
      return null;
    }
    if (limitedUntil(opts.limited, provider, entry.id, opts.now)) return null;
    return { provider, model: entry.id, info: entry, effort: highestEffort(entry) };
  };
  const seen = new Set<string>();
  for (const candidate of opts.preferred) {
    const key = limitKey(candidate.provider, candidate.model);
    if (seen.has(key)) continue;
    seen.add(key);
    const picked = pick(candidate.provider, candidate.model);
    if (picked) return picked;
  }
  // The failed provider's other models, when the settings name none that work.
  const order = opts.from
    ? [
        opts.from.provider,
        ...autoOrder([...loaded.keys()]).filter((p) => p !== opts.from?.provider),
      ]
    : autoOrder([...loaded.keys()]);
  for (const provider of order) {
    const info = loaded.get(provider);
    if (!info) continue;
    for (const model of info.models) {
      if (seen.has(limitKey(provider, model.id))) continue;
      seen.add(limitKey(provider, model.id));
      const picked = pick(provider, model.id);
      if (picked) return picked;
    }
  }
  return null;
}

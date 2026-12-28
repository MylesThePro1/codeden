import {
  type ApprovedPaidModels,
  freeModelBlockReason,
  hasFreeModel,
  ignoringTurnedOff,
  type ModelInfo,
  nextFreeModel,
  type ProviderInfo,
  type ReasoningEffort,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";

/**
 * Model names as people type them, matched against what the runner reports. A bare name
 * (`subq-savant-1.4-free`) is matched to the one full id it can only mean, or refused with
 * suggestions; a name with a provider prefix (`opencode/...`) is looked for on that provider.
 * The same matching repairs a stored session model after a provider renames or removes entries.
 */

/**
 * The providers with the user's custom models (`settings.models.custom`: ids a provider
 * doesn't list) merged in, as the picker offers them, so a list naming one resolves like any
 * other. A listed id wins; a custom entry takes the provider's default model's efforts.
 */
export function withCustomModels(
  providers: readonly ProviderInfo[],
  custom: Readonly<Record<string, readonly { id: string; label?: string }[]>> | undefined,
): ProviderInfo[] {
  if (!custom) return [...providers];
  return providers.map((p) => {
    // Only a list is custom models; anything else is the settings schema's to reject (400),
    // not a crash here (a PATCH body isn't validated before this runs).
    const raw = custom[p.id];
    const extra = Array.isArray(raw) ? raw : [];
    if (extra.length === 0) return p;
    const listed = new Set(
      p.models.flatMap((m) => [m.id, ...(m.resolvedId ? [m.resolvedId] : [])]),
    );
    const added: ModelInfo[] = extra
      .filter((m) => !listed.has(m.id))
      .map((m) => ({
        id: m.id,
        label: m.label ?? m.id,
        efforts: p.models.find((x) => x.isDefault)?.efforts ?? p.models[0]?.efforts ?? [],
        // A custom id's data use is unstated (#10): unknown, never guessed.
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      }));
    return added.length ? { ...p, models: [...p.models, ...added] } : p;
  });
}

/**
 * Resolve every entry of an ordered model list against `providers`, full ids back: a bare
 * name is matched to the one id it can only mean. The first entry that resolves to nothing
 * (unknown, or a name several models share) fails the whole save, with suggestions.
 */
export function resolveModelList<T extends { provider: string; model: string }>(
  providers: readonly ProviderInfo[],
  entries: readonly T[],
): T[] {
  return entries.map((entry) => {
    if (!providers.some((p) => p.id === entry.provider)) return entry;
    const resolved = resolveModel(providers, { provider: entry.provider, model: entry.model });
    if (!resolved.ok) throw Object.assign(new Error(resolved.message), { code: "unknown_model" });
    return { ...entry, provider: resolved.provider, model: resolved.model } as T;
  });
}

/**
 * Refuse saving a model the owner's free-models-only directive would never run: a named model
 * must be a FREE OpenCode/OpenCode Go model (unknown free status is refused, never assumed
 * free), and a provider left to its default must have at least one free model. A provider the
 * runner doesn't list (yet) can't be judged and is left as it is, like `resolveModelList`.
 * Throws an error with `code` `unknown_model` or `model_not_free`, which routes turn into 400s.
 */
export function assertFreeModel(
  loaded: readonly ProviderInfo[],
  input: { provider: string; model: string | null },
  what = "Model",
  approvedPaidModels?: ApprovedPaidModels,
): void {
  // A model the user turned off can still be saved: it is skipped until it is on again.
  const providers = loaded.map((p) => ({ ...p, models: p.models.map(ignoringTurnedOff) }));
  const provider = providers.find((p) => p.id === input.provider);
  if (!provider) return;
  const model = input.model;
  if (!model) {
    if (!hasFreeModel(providers, input.provider))
      throw Object.assign(
        new Error(
          `${what}: ${provider.displayName} offers no free model. Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi; pick a provider that lists one, or wait for its free models.`,
        ),
        { code: "model_not_free" },
      );
    return;
  }
  const resolved = resolveModel(providers, { provider: input.provider, model });
  if (!resolved.ok) throw Object.assign(new Error(resolved.message), { code: "unknown_model" });
  const choice = nextFreeModel(providers, resolved, { approvedPaidModels });
  if (!choice.ok)
    throw Object.assign(new Error(`${what} "${resolved.model}": ${choice.reason}.`), {
      code: "model_not_free",
    });
  if (choice.fellBack) {
    const free = provider.models
      .filter(
        (m) => !m.unavailable && freeModelBlockReason(m, provider.id, approvedPaidModels) === null,
      )
      .map((m) => m.id);
    throw Object.assign(
      new Error(
        `${what} "${resolved.model}" is not a free model${choice.reason ? ` (${choice.reason})` : ""}. Agents may only use free models from OpenCode, OpenCode Go and the providers set up in Pi. Free models on ${provider.displayName}: ${free.join(", ") || "none"}.`,
      ),
      { code: "model_not_free" },
    );
  }
}

/** `resolveModelList`, then every entry must be free (`assertFreeModel`). */
export function resolveFreeModelList<T extends { provider: string; model: string }>(
  providers: readonly ProviderInfo[],
  entries: readonly T[],
  what = "Model",
  approvedPaidModels?: ApprovedPaidModels,
): T[] {
  const resolved = resolveModelList(providers, entries);
  for (const entry of resolved) assertFreeModel(providers, entry, what, approvedPaidModels);
  return resolved;
}

/** Where a session's model lands under the free-models-only directive. */
export interface FreeSessionTarget {
  provider: string;
  model: string;
  effort: ReasoningEffort | null;
  /** True when the stored model was blocked and another free model took over. */
  fellBack: boolean;
  /** Why the stored model was blocked; null when it was kept. */
  reason: string | null;
}

/**
 * The model a session runs on under the owner's free-models-only directive: its stored one when
 * that is free, else the next free model of the same provider (its default first), else the
 * first free model of another configured free provider - the union - keeping the session's
 * history, branch and task. `blocked` with the reason when no free model is left anywhere.
 * Each provider is read from its own model list.
 */
export function freeSessionTarget(
  providers: readonly ProviderInfo[],
  current: { provider: string; model: string | null; effort?: ReasoningEffort | null },
  opts: {
    allow?: (provider: ProviderInfo, model: ModelInfo) => boolean;
    approvedPaidModels?: ApprovedPaidModels;
  } = {},
): FreeSessionTarget | { blocked: string } {
  const choice = nextFreeModel(
    providers,
    { provider: current.provider, model: current.model },
    opts,
  );
  if (choice.ok) {
    const provider = providers.find((p) => p.id === choice.provider);
    const info = provider?.models.find((m) => m.id === choice.model);
    const effort =
      current.effort && info?.efforts.includes(current.effort)
        ? current.effort
        : highestEffort(info);
    return {
      provider: choice.provider,
      model: choice.model,
      effort,
      fellBack: choice.fellBack,
      reason: choice.reason,
    };
  }
  // The session's own provider has no free model: any configured free provider may take it.
  for (const provider of providers) {
    if (provider.id === current.provider) continue;
    const other = nextFreeModel([provider], { provider: provider.id, model: null }, opts);
    if (!other.ok) continue;
    const info = provider.models.find((m) => m.id === other.model);
    return {
      provider: other.provider,
      model: other.model,
      effort: highestEffort(info),
      fellBack: true,
      reason: choice.reason,
    };
  }
  return { blocked: choice.reason };
}

/**
 * The effort levels, lowest to highest (the order `ReasoningEffort` declares).
 */
const EFFORT_ORDER: readonly ReasoningEffort[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** A model that could be meant, for a refusal's suggestions. */
export interface ModelSuggestion {
  provider: string;
  model: string;
  label: string;
}

export type ModelResolution =
  | { ok: true; provider: string; model: string }
  | {
      ok: false;
      /** `ambiguous`: several models match; `missing`: none does. */
      kind: "ambiguous" | "missing";
      message: string;
      suggestions: ModelSuggestion[];
    };

/** Lowercase words of an id or a name: `claude-opus-5-5` and `Opus 5.5` → `claude opus 5 5`. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The model entry a provider lists for `model` (by id, else the id an alias resolves to). */
export function findModel(
  provider: Pick<ProviderInfo, "models"> | undefined,
  model: string | null,
): ModelInfo | undefined {
  if (!provider) return undefined;
  if (!model) return provider.models.find((m) => m.isDefault) ?? provider.models[0];
  return (
    provider.models.find((m) => m.id === model) ??
    provider.models.find((m) => m.resolvedId === model)
  );
}

/**
 * The listed model a bare id is the tail of (`Worker` for OpenCode's `9router/Worker`), or null:
 * the id itself is listed, the provider lists no such model, or it lists none yet. A bare id sent
 * to such a provider fails its start, so a caller that would start on it says so instead.
 */
export function modelNeedingProvider(
  provider: Pick<ProviderInfo, "models"> | undefined,
  model: string | null,
): string | null {
  if (!provider || !model || provider.models.some((m) => m.id === model)) return null;
  return provider.models.find((m) => m.id.endsWith(`/${model}`))?.id ?? null;
}

/** The highest reasoning effort a model supports, or null when it supports none. */
export function highestEffort(model: ModelInfo | undefined): ReasoningEffort | null {
  if (!model?.efforts.length) return null;
  return (
    [...model.efforts].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)).at(-1) ??
    null
  );
}

/**
 * The effort to run `model` at: the one asked for when the model supports it, else the highest
 * level it supports (null when none). An unknown model (the runner hasn't listed it yet) keeps
 * what was asked.
 */
export function effortFor(
  provider: Pick<ProviderInfo, "models"> | undefined,
  model: string | null,
  wanted: ReasoningEffort | null | undefined,
): ReasoningEffort | null {
  const info = findModel(provider, model);
  if (!info) return wanted ?? null;
  if (wanted && info.efforts.includes(wanted)) return wanted;
  return highestEffort(info);
}

interface Candidate extends ModelSuggestion {
  entry: ModelInfo;
}

/**
 * Resolve a model name against the providers the runner loaded. `provider` (when given and
 * loaded) narrows the search; a name that starts with a loaded provider's id and a slash is
 * split there. Exact ids win, then the ids aliases resolve to, then the same words
 * case-insensitively, then a name that ends a model's id or label ("savant 1.4" for
 * "subq-savant-1.4-free"). One match: resolved. Several: refused as ambiguous. None: refused
 * with the closest suggestions.
 */
export function resolveModel(
  providers: readonly ProviderInfo[],
  input: { provider?: string | null; model: string },
): ModelResolution {
  const raw = input.model.trim();
  let provider =
    input.provider && providers.some((p) => p.id === input.provider) ? input.provider : null;
  let name = raw;
  const slash = raw.indexOf("/");
  if (!provider && slash > 0) {
    const prefix = raw.slice(0, slash);
    if (providers.some((p) => p.id === prefix)) {
      provider = prefix;
      name = raw.slice(slash + 1);
    }
  }
  const pool = providers.filter((p) => !provider || p.id === provider);
  const all: Candidate[] = pool.flatMap((p) =>
    p.models.map((entry) => ({
      provider: p.id,
      model: entry.id,
      label: entry.label,
      entry,
    })),
  );
  const tiers: ((c: Candidate) => boolean)[] = [
    (c) => c.model === name,
    (c) => c.entry.resolvedId === name,
    (c) => c.model.toLowerCase() === name.toLowerCase(),
    (c) => words(c.model) === words(name) || words(c.label) === words(name),
    (c) => {
      const w = words(name);
      return w.length > 0 && (words(c.model).endsWith(` ${w}`) || words(c.label).endsWith(` ${w}`));
    },
  ];
  for (const tier of tiers) {
    const found = dedupe(all.filter(tier));
    if (found.length === 1)
      return { ok: true, provider: found[0]?.provider as string, model: found[0]?.model as string };
    if (found.length > 1) {
      return {
        ok: false,
        kind: "ambiguous",
        message: `"${raw}" matches ${found.length} models. Name it with its provider: ${found
          .map((c) => `${c.provider}/${c.model}`)
          .join(", ")}.`,
        suggestions: found.map(suggestion),
      };
    }
  }
  const wanted = words(name);
  const scored = all
    .map((c) => {
      const id = words(c.model);
      const label = words(c.label);
      const score = sharedWords(wanted, id) * 2 + sharedWords(wanted, label);
      return { c, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ c }) => suggestion(c));
  const hint = scored.length
    ? ` Did you mean ${scored.map((s) => `"${s.model}" (${s.provider})`).join(", ")}?`
    : "";
  return {
    ok: false,
    kind: "missing",
    message: `Unknown model "${raw}".${hint}`,
    suggestions: scored,
  };
}

function suggestion(c: Candidate): ModelSuggestion {
  return { provider: c.provider, model: c.model, label: c.label };
}

function dedupe(list: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const key = `${c.provider}::${c.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sharedWords(a: string, b: string): number {
  const other = new Set(b.split(" "));
  return a.split(" ").filter((w) => w && other.has(w)).length;
}

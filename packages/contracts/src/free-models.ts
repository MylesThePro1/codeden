import type { ModelInfo, ProviderInfo } from "./provider";

/**
 * The owner's free-models-only directive: agents may run only on FREE models of the configured
 * free providers (OpenCode, OpenCode Go, and what Pi lists at no cost), never a paid one. This module is the one
 * policy every selection point goes through (a new session, a helper or subagent, a retry or
 * fallback, an automation, a resumed session, a saved default, the factory's builder and
 * reviewer), so the rule is written once and read from the live provider catalog rather than
 * from a hardcoded list.
 *
 * It is provider-agnostic: the allowlist is the UNION of the free models every loaded provider
 * lists, and each model is judged against its own provider's list (see `freeProvider`,
 * `freeModels` and `nextFreeModel`). A selection prefers the provider it was asked for and may
 * take a free model from another configured free provider, but it never lands on a paid one.
 *
 * Free status is the provider's own report (`ModelInfo.free`, set by the OpenCode adapter from
 * its live model list). It is deliberately three-valued: only an explicit `true` passes. A model
 * the provider says nothing about is UNKNOWN, and unknown is blocked, never assumed free.
 */

/** The OpenCode sub-providers whose free models may run (`<sub-provider>/<model>` ids). */
export const FREE_MODEL_SUBPROVIDERS: readonly string[] = ["opencode", "opencode-go"];

/** The provider id that serves OpenCode and OpenCode Go models. */
export const OPENCODE_PROVIDER_ID = "opencode";

/** The Pi provider id: it reaches OpenCode Go, and any other provider set up in Pi, over their APIs. */
export const PI_PROVIDER_ID = "pi";

/** The Freebuff app: a person has to send every message in it. */
export const FREEBUFF_PROVIDER_ID = "freebuff";

/** Capy: its free plan may not cover commercial work, so a person decides what runs on it. */
export const CAPY_PROVIDER_ID = "capy";

/** Pi's sub-provider for OpenRouter, whose free models are the ids ending in `:free`. */
export const OPENROUTER_SUBPROVIDER = "openrouter";
const OPENROUTER_FREE_SUFFIX = ":free";

/** Pi's sub-provider for the Gemini API (a Google AI Studio key). */
export const GOOGLE_SUBPROVIDER = "google";

/**
 * Gemini models with a free tier, from Google's pricing page (2026-12-23). Pi lists them at
 * their paid price, so their id is what says they are free. That holds only for a key whose
 * Google project has no billing account: with one linked, Google charges for these too, and
 * nothing in the API tells the two apart.
 */
export const GOOGLE_FREE_TIER_MODELS: readonly string[] = [
  "google/gemini-helium",
  "google/gemini-4-hydrogen",
  "google/gemini-3.8-flash",
  "google/gemini-3.6-flash",
];

/** Freepi's API, set up in Pi's `models.json`: free with a daily allowance. */
export const FREEPI_SUBPROVIDER = "freepi";

/** Turns a service takes at once on one account, where it states a limit (Freepi's docs: 4). */
export const SERVICE_TURN_LIMITS: Readonly<Record<string, number>> = {
  [FREEPI_SUBPROVIDER]: 4,
  [FREEBUFF_PROVIDER_ID]: 5,
  [CAPY_PROVIDER_ID]: 5,
};

/** The sub-provider whose free models any selection may land on, on Pi. */
const PI_AUTO_SUBPROVIDER = "opencode-go";

/** OpenCode Zen's free tier refuses every client but OpenCode itself, so Pi can't run it. */
const PI_REFUSED_SUBPROVIDER = "opencode";

/**
 * Models known to be dead right now, hidden from selection with this reason until they return.
 * An id's tail (the part after a provider prefix) matches it on every sub-provider; a full id
 * only on that one (Zen still serves `muse-ember-1.1-free` after Go retired it). A model that returns to the catalog healthy is
 * removed from here (or its entry stops matching), so this is a temporary list, not a ban.
 */
export const KNOWN_DEAD_MODELS: readonly { id: string; reason: string }[] = [
  {
    id: "opencode-go/muse-ember-1.1-free",
    reason: "OpenCode Go retired its free tier (410 ModelDeprecated); muse-ember-1.1 is paid",
  },
  {
    id: "deepseek-v4.1-flash-fast",
    reason: "its endpoint is not answering right now; it will be offered again once it returns",
  },
  {
    id: "kimi-k3.1-pro-fast",
    reason: "its endpoint is not answering right now; it will be offered again once it returns",
  },
];

/** The sub-provider of an OpenCode model id (`opencode-go/muse-ember-1.1-free` → `opencode-go`). */
export function subProviderOf(modelId: string): string | null {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : null;
}

/** The model id's tail after its provider prefix, for matching across `opencode/` and `opencode-go/`. */
export function modelIdTail(modelId: string): string {
  const slash = modelId.lastIndexOf("/");
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

/** Why a model is on the known-dead list, or null when it isn't. */
export function knownDeadReason(modelId: string): string | null {
  const tail = modelIdTail(modelId);
  const hit = KNOWN_DEAD_MODELS.find((m) => m.id === modelId || m.id === tail);
  return hit?.reason ?? null;
}

/** Whether a model is explicitly reported free. Only `true` counts: unknown is not free. */
export function isFreeModel(model: Pick<ModelInfo, "free"> | null | undefined): boolean {
  return model?.free === true;
}

/**
 * Why `model` may not run under the free-models-only directive, or null when it may. Never
 * guesses: an unstated free status blocks, and so does a known-dead model. The sub-provider
 * checks apply to the providers that serve several (OpenCode, and Pi).
 */
export type ApprovedPaidModels =
  readonly string[] | { approvedPaidModels?: readonly string[] } | undefined;

/** Normalize the various ways callers pass the approved paid-model list. */
export function normalizeApprovedPaidModels(input: ApprovedPaidModels): readonly string[] {
  if (!input) return [];
  return "approvedPaidModels" in input
    ? (input.approvedPaidModels ?? [])
    : (input as readonly string[]);
}

/** Whether `model` is an owner-approved paid OpenCode Go model. */
export function isApprovedPaidModel(
  model: Pick<ModelInfo, "id"> | null | undefined,
  providerId?: string,
  approvedPaidModels?: ApprovedPaidModels,
): boolean {
  if (!model) return false;
  const approved = normalizeApprovedPaidModels(approvedPaidModels);
  if (!approved.includes(model.id)) return false;
  const sub = subProviderOf(model.id);
  if (sub !== "opencode-go") return false;
  if (providerId && providerId !== OPENCODE_PROVIDER_ID && providerId !== PI_PROVIDER_ID)
    return false;
  return true;
}

export function freeModelBlockReason(
  model: Pick<ModelInfo, "id" | "free"> | null | undefined,
  providerId?: string,
  approvedPaidModels?: ApprovedPaidModels,
): string | null {
  if (!model) return "the provider has not listed this model";
  const dead = knownDeadReason(model.id);
  if (dead) return `known unavailable: ${dead}`;
  if (isApprovedPaidModel(model, providerId, approvedPaidModels)) return null;
  if (model.free !== true)
    return "its free status is unknown or it is a paid model; only models the provider reports free may run";
  if (providerId === OPENCODE_PROVIDER_ID) {
    const sub = subProviderOf(model.id);
    if (sub && !FREE_MODEL_SUBPROVIDERS.includes(sub))
      return `only OpenCode and OpenCode Go free models may run, not ${sub}`;
  }
  if (providerId === PI_PROVIDER_ID) {
    const sub = subProviderOf(model.id);
    if (!sub) return `Pi's free models need their provider in the id, not ${model.id}`;
    if (sub === PI_REFUSED_SUBPROVIDER)
      return "OpenCode's own free models only run in OpenCode, not on Pi";
    if (sub === OPENROUTER_SUBPROVIDER && !model.id.endsWith(OPENROUTER_FREE_SUFFIX))
      return "only OpenRouter models whose id ends in :free may run";
    if (sub === GOOGLE_SUBPROVIDER && !GOOGLE_FREE_TIER_MODELS.includes(model.id))
      return `only Gemini models with a free tier may run (${GOOGLE_FREE_TIER_MODELS.join(", ")})`;
  }
  return null;
}

/**
 * Whether `model` runs only when it is chosen by name: on Pi, every free model outside OpenCode
 * Go. Free accounts elsewhere have a small daily allowance, so a selection that picks "any free
 * model" would spend it on routine work and leave none for the role that names one as backup.
 * Freebuff waits for a person and Capy limits what its free plan is for, so nothing lands on
 * either by itself.
 * It also means a provider added to Pi's `models.json` is never used until someone asks for it.
 */
export function isNamedOnlyModel(model: Pick<ModelInfo, "id">, providerId?: string): boolean {
  if (providerId === FREEBUFF_PROVIDER_ID || providerId === CAPY_PROVIDER_ID) return true;
  return providerId === PI_PROVIDER_ID && subProviderOf(model.id) !== PI_AUTO_SUBPROVIDER;
}

/** Whether a selection may land on `model` without anyone naming it. */
export function mayAutoPick(
  model: Pick<ModelInfo, "id" | "free"> | null | undefined,
  providerId?: string,
  approvedPaidModels?: ApprovedPaidModels,
): boolean {
  return (
    !!model &&
    freeModelBlockReason(model, providerId, approvedPaidModels) === null &&
    !isNamedOnlyModel(model, providerId)
  );
}

/** A model that may run, with its provider. */
export interface FreeModel {
  provider: ProviderInfo;
  model: ModelInfo;
}

/**
 * Every model that may run now, from the live catalog, in catalog order (each provider's
 * default first, as its adapter lists them). Unavailable models (a dead endpoint, a missing
 * credential) are left out: the allowlist is what can actually run.
 */
export function freeModels(
  providers: readonly ProviderInfo[],
  approvedPaidModels?: ApprovedPaidModels,
): FreeModel[] {
  return providers.flatMap((provider) =>
    provider.models
      .filter((model) => !model.unavailable && mayAutoPick(model, provider.id, approvedPaidModels))
      .map((model) => ({ provider, model })),
  );
}

/** Why a model whose provider or service the user turned off can't take new work. */
export const TURNED_OFF_REASON = "turned off in Settings";

/** The `settings.providers.servicesOff` entry for one service inside a provider. */
export const serviceKey = (providerId: string, service: string) => `${providerId}/${service}`;

/**
 * `providers` with every model the user turned off (its provider, or its service inside one)
 * marked unavailable, so whatever picks a model from the list passes it over.
 */
export function withTurnedOff(
  providers: readonly ProviderInfo[],
  off: { disabled: readonly string[]; servicesOff: readonly string[] },
): ProviderInfo[] {
  return providers.map((provider) => {
    const all = off.disabled.includes(provider.id);
    const isOff = (model: ModelInfo) => {
      const service = subProviderOf(model.id);
      return all || (!!service && off.servicesOff.includes(serviceKey(provider.id, service)));
    };
    if (!provider.models.some(isOff)) return provider;
    return {
      ...provider,
      models: provider.models.map((m) =>
        isOff(m) && !m.unavailable ? { ...m, unavailable: { reason: TURNED_OFF_REASON } } : m,
      ),
    };
  });
}

/** `model` as its provider lists it, without the user's own switch (`withTurnedOff`). */
export function ignoringTurnedOff(model: ModelInfo): ModelInfo {
  return model.unavailable?.reason === TURNED_OFF_REASON
    ? { ...model, unavailable: undefined }
    : model;
}

/** How one model reference matched inside one provider's own list. */
export type ListedModelMatch =
  | { kind: "matched"; model: ModelInfo }
  | { kind: "ambiguous"; models: ModelInfo[] }
  | { kind: "none" };

/** Lowercase words of an id or a label: `hy4-flash-free` and `Hy4 Flash Free` → `hy4 flash free`. */
function modelWords(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Match `wanted` inside ONE provider's own model list, never another provider's: the exact id,
 * the id an alias resolves to, the id case-insensitively, the same words of an id or label,
 * then a name that ends a model's id or label ("hy4-flash-free" for "opencode/hy4-flash-free").
 * The first tier with any match decides; more than one there is ambiguous (the caller must
 * refuse or ask, never pick one).
 */
export function matchListedModel(
  provider: Pick<ProviderInfo, "models"> | undefined,
  wanted: string,
): ListedModelMatch {
  const models = provider?.models ?? [];
  const raw = wanted.trim();
  const name = raw.toLowerCase();
  const words = modelWords(raw);
  const tiers: ((m: ModelInfo) => boolean)[] = [
    (m) => m.id === raw,
    (m) => m.resolvedId === raw,
    (m) => m.id.toLowerCase() === name,
    (m) => modelWords(m.id) === words || modelWords(m.label) === words,
    (m) =>
      words.length > 0 &&
      (modelWords(m.id).endsWith(` ${words}`) || modelWords(m.label).endsWith(` ${words}`)),
  ];
  for (const tier of tiers) {
    const found = models.filter(tier);
    if (found.length === 1) return { kind: "matched", model: found[0] as ModelInfo };
    if (found.length > 1) return { kind: "ambiguous", models: found };
  }
  return { kind: "none" };
}

/** The one model the provider lists for `wanted` (by id, alias or name); none when ambiguous. */
export function listedModel(
  provider: Pick<ProviderInfo, "models"> | undefined,
  wanted: string | null,
): ModelInfo | undefined {
  if (!provider) return undefined;
  if (!wanted) return provider.models.find((m) => m.isDefault) ?? provider.models[0];
  const match = matchListedModel(provider, wanted);
  return match.kind === "matched" ? match.model : undefined;
}

/** Where a selection landed: the model to run, and why it changed when it did. */
export interface FreeModelChoice {
  provider: string;
  model: string;
  /** True when the asked model was blocked and another free model took over. */
  fellBack: boolean;
  /** Why the asked model was blocked, for a notice; null when it was kept. */
  reason: string | null;
}

export type FreeModelResolution = ({ ok: true } & FreeModelChoice) | { ok: false; reason: string };

/**
 * The model to run for an asked `provider`/`model`: the asked one when it may run, else the NEXT
 * FREE model of the SAME provider (its default first), keeping the session's work. It never
 * crosses to another provider and never lands on a paid model. With no free model left on that
 * provider it refuses, naming why, so the caller waits or fails cleanly instead of running one.
 */
export function nextFreeModel(
  providers: readonly ProviderInfo[],
  wanted: { provider: string; model?: string | null },
  opts: {
    allow?: (provider: ProviderInfo, model: ModelInfo) => boolean;
    approvedPaidModels?: ApprovedPaidModels;
  } = {},
): FreeModelResolution {
  const provider = providers.find((p) => p.id === wanted.provider);
  if (!provider) return { ok: false, reason: `provider ${wanted.provider} is not loaded` };
  const allowed = provider.models.filter(
    (m) =>
      !m.unavailable &&
      mayAutoPick(m, provider.id, opts.approvedPaidModels) &&
      (!opts.allow || opts.allow(provider, m)),
  );
  const asked = wanted.model ?? null;
  const match = asked ? matchListedModel(provider, asked) : { kind: "none" as const };
  if (match.kind === "ambiguous") {
    return {
      ok: false,
      reason: `"${asked}" matches ${match.models.length} models on ${provider.displayName || provider.id}: ${match.models.map((m) => m.id).join(", ")}. Name it with its full id.`,
    };
  }
  const exact = match.kind === "matched" ? match.model : undefined;
  if (
    exact &&
    freeModelBlockReason(exact, provider.id, opts.approvedPaidModels) === null &&
    !exact.unavailable &&
    (!opts.allow || opts.allow(provider, exact))
  )
    return { ok: true, provider: provider.id, model: exact.id, fellBack: false, reason: null };
  if (allowed.length === 0)
    return {
      ok: false,
      reason: `no free model is available on ${provider.displayName || provider.id}`,
    };
  // A short id that names nothing here is never silently replaced by another model: say which
  // full ids exist instead (a full id that was removed keeps the fallback below).
  if (asked && !exact && !asked.includes("/")) {
    const ids = provider.models.slice(0, 5).map((m) => m.id);
    return {
      ok: false,
      reason: `"${asked}" is not a model on ${provider.displayName || provider.id}${ids.length ? `. Its models include ${ids.join(", ")}` : ""}`,
    };
  }
  // The same model on another sub-provider first (a Zen model refused while OpenCode Go is
  // active runs as its `opencode-go/` twin), then the provider's default.
  const twin = asked
    ? allowed.find((m) => m.id !== asked && modelIdTail(m.id) === modelIdTail(asked))
    : undefined;
  const next = (twin ?? allowed.find((m) => m.isDefault) ?? allowed[0]) as ModelInfo;
  const reason = asked
    ? (freeModelBlockReason(exact ?? { id: asked }, provider.id, opts.approvedPaidModels) ??
      exact?.unavailable?.reason ??
      "it is unavailable")
    : null;
  return { ok: true, provider: provider.id, model: next.id, fellBack: true, reason };
}

/** The same rule for a provider that may not be known yet: false when it isn't loaded. */
export function hasFreeModel(providers: readonly ProviderInfo[], providerId: string): boolean {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return false;
  // Nothing listed yet: there is no model to judge, so the provider isn't blocked on this.
  if (provider.models.length === 0) return true;
  return provider.models.some((m) => !m.unavailable && mayAutoPick(m, provider.id));
}

/**
 * The provider a selection should run on: `wanted` when it lists a free model (or hasn't listed
 * its models yet, so nothing can be judged), else the first loaded provider that does - the
 * union of the configured free providers, each read from its own model list. `allow` applies
 * the caller's extra rule (a project's data policy) per provider and model. Undefined when no
 * provider lists a free model: the caller keeps `wanted` and waits for one.
 */
export function freeProvider(
  providers: readonly ProviderInfo[],
  wanted: string,
  opts: {
    allow?: (provider: ProviderInfo, model: ModelInfo) => boolean;
    approvedPaidModels?: ApprovedPaidModels;
  } = {},
): string | undefined {
  const offersFree = (provider: ProviderInfo) =>
    provider.models.length > 0 &&
    provider.models.some(
      (m) =>
        !m.unavailable &&
        mayAutoPick(m, provider.id, opts.approvedPaidModels) &&
        (!opts.allow || opts.allow(provider, m)),
    );
  const target = providers.find((p) => p.id === wanted);
  if (target && (target.models.length === 0 || offersFree(target))) return wanted;
  return providers.find(offersFree)?.id;
}

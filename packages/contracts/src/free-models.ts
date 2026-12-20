import type { ModelInfo, ProviderInfo } from "./provider";

/**
 * The owner's free-models-only directive: agents may run only on FREE models of the configured
 * free providers (OpenCode and OpenCode Go today), never a paid one. This module is the one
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

/**
 * Models known to be dead right now, hidden from selection with this reason until they return.
 * Kept as the model id's tail (the part after a provider prefix) so both `muse-ember-1.1-free`
 * and `opencode-go/muse-ember-1.1-free` match. A model that returns to the catalog healthy is
 * removed from here (or its entry stops matching), so this is a temporary list, not a ban.
 */
export const KNOWN_DEAD_MODELS: readonly { id: string; reason: string }[] = [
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
 * guesses: an unstated free status blocks, and so does a known-dead model. The OpenCode
 * sub-provider check applies to OpenCode models only, since only it has sub-providers.
 */
export function freeModelBlockReason(
  model: Pick<ModelInfo, "id" | "free"> | null | undefined,
  providerId?: string,
): string | null {
  if (!model) return "the provider has not listed this model";
  const dead = knownDeadReason(model.id);
  if (dead) return `known unavailable: ${dead}`;
  if (model.free !== true)
    return "its free status is unknown or it is a paid model; only models the provider reports free may run";
  if (providerId === OPENCODE_PROVIDER_ID) {
    const sub = subProviderOf(model.id);
    if (sub && !FREE_MODEL_SUBPROVIDERS.includes(sub))
      return `only OpenCode and OpenCode Go free models may run, not ${sub}`;
  }
  return null;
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
export function freeModels(providers: readonly ProviderInfo[]): FreeModel[] {
  return providers.flatMap((provider) =>
    provider.models
      .filter((model) => !model.unavailable && freeModelBlockReason(model, provider.id) === null)
      .map((model) => ({ provider, model })),
  );
}

/** The first model the provider lists for `wanted` (by id, else the id an alias resolves to). */
export function listedModel(
  provider: Pick<ProviderInfo, "models"> | undefined,
  wanted: string | null,
): ModelInfo | undefined {
  if (!provider) return undefined;
  if (!wanted) return provider.models.find((m) => m.isDefault) ?? provider.models[0];
  return (
    provider.models.find((m) => m.id === wanted) ??
    provider.models.find((m) => m.resolvedId === wanted)
  );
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
  opts: { allow?: (provider: ProviderInfo, model: ModelInfo) => boolean } = {},
): FreeModelResolution {
  const provider = providers.find((p) => p.id === wanted.provider);
  if (!provider) return { ok: false, reason: `provider ${wanted.provider} is not loaded` };
  const allowed = provider.models.filter(
    (m) =>
      !m.unavailable &&
      freeModelBlockReason(m, provider.id) === null &&
      (!opts.allow || opts.allow(provider, m)),
  );
  if (allowed.length === 0)
    return {
      ok: false,
      reason: `no free model is available on ${provider.displayName || provider.id}`,
    };
  const asked = wanted.model ?? null;
  const exact = asked ? listedModel(provider, asked) : undefined;
  if (
    exact &&
    freeModelBlockReason(exact, provider.id) === null &&
    !exact.unavailable &&
    (!opts.allow || opts.allow(provider, exact))
  )
    return { ok: true, provider: provider.id, model: exact.id, fellBack: false, reason: null };
  const next = (allowed.find((m) => m.isDefault) ?? allowed[0]) as ModelInfo;
  const reason = asked
    ? (freeModelBlockReason(exact ?? { id: asked }, provider.id) ?? "it is unavailable")
    : null;
  return { ok: true, provider: provider.id, model: next.id, fellBack: true, reason };
}

/** The same rule for a provider that may not be known yet: false when it isn't loaded. */
export function hasFreeModel(providers: readonly ProviderInfo[], providerId: string): boolean {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return false;
  // Nothing listed yet: there is no model to judge, so the provider isn't blocked on this.
  if (provider.models.length === 0) return true;
  return provider.models.some(
    (m) => !m.unavailable && freeModelBlockReason(m, provider.id) === null,
  );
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
  opts: { allow?: (provider: ProviderInfo, model: ModelInfo) => boolean } = {},
): string | undefined {
  const offersFree = (provider: ProviderInfo) =>
    provider.models.length > 0 &&
    provider.models.some(
      (m) =>
        !m.unavailable &&
        freeModelBlockReason(m, provider.id) === null &&
        (!opts.allow || opts.allow(provider, m)),
    );
  const target = providers.find((p) => p.id === wanted);
  if (target && (target.models.length === 0 || offersFree(target))) return wanted;
  return providers.find(offersFree)?.id;
}

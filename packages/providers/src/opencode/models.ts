import type { ModelInfo, ReasoningEffort } from "@codeden/contracts";
import {
  freeModelBlockReason,
  knownDeadReason,
  ReasoningEffort as ReasoningEffortSchema,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import { DEFAULT_MODEL_ID } from "../util/model";
import { modelId } from "./config";
import type { OcModel, OcModelRef, OcProvider } from "./protocol";

const CONFIGURED_MODEL =
  "The model configured in OpenCode (opencode.json), or OpenCode's own default";

/** Connecting a sub-provider in OpenCode (`detect.ts` names the same command for setup). */
const LOGIN_FIX_COMMAND = "opencode auth login";

/**
 * Sub-provider ids whose models can run (#61): every provider OpenCode lists (a saved
 * credential, an env entry, a config entry or the free tier activated it) plus every
 * integration with an active credential. A model under any other sub-provider has no
 * usable credential/env/config entry and is marked unavailable, not offered as ready.
 */
export function usableSubProviders(
  providers: readonly OcProvider[],
  connected?: readonly string[],
): string[] {
  const usable = new Set<string>(connected ?? []);
  for (const p of providers) {
    usable.add(p.id);
    if (p.integrationID) usable.add(p.integrationID);
  }
  return [...usable];
}

/**
 * Until OpenCode has listed its models, one entry that leaves the choice to the user's
 * OpenCode config. `note` says why the real list is missing when discovery failed.
 */
export function fallbackOpenCodeModels(note?: string): ModelInfo[] {
  return [
    {
      id: DEFAULT_MODEL_ID,
      label: "Default",
      description: note ? `${CONFIGURED_MODEL}. ${note}` : CONFIGURED_MODEL,
      efforts: [],
      isDefault: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    },
  ];
}

/** OpenCode variants that are CodeDen efforts, in CodeDen's order (`none`/`thinking` drop). */
export function effortsOf(m: Pick<OcModel, "variants">): ReasoningEffort[] {
  const ids = new Set((m.variants ?? []).map((v) => v.id));
  return ReasoningEffortSchema.options.filter((e) => ids.has(e));
}

/** True for models a coding session can use: enabled, not deprecated, with tool calling. */
export function isUsableModel(m: OcModel): boolean {
  return (
    m.enabled !== false && m.status !== "deprecated" && m.capabilities?.tools !== false && !!m.id
  );
}

/**
 * Whether OpenCode's live catalog reports a model free: `true`/`false` when it says (a zero or
 * positive price, or the `-free` id marker OpenCode and OpenCode Go use), absent when it says
 * nothing. A listed price wins over the name, so a model priced above zero is never taken as
 * free just because its id looks free; only a model with no price at all is trusted by its
 * `-free` marker. Only `true` may run under the owner's free-models-only directive; the policy
 * itself (`freeModelBlockReason`) decides, this just reads the catalog.
 */
export function freeStatusOf(m: Pick<OcModel, "id" | "cost">): boolean | undefined {
  const price = basePrice(m as OcModel);
  if (price !== undefined) return price === 0;
  if (/(^|[-_])free($|[-_.])/i.test(m.id)) return true;
  return undefined;
}

/**
 * Map an OpenCode model to CodeDen's `ModelInfo`. The id is `<providerID>/<modelID>`, the form
 * OpenCode itself uses on its command line; the description names the provider, since one
 * OpenCode install can serve the same model through several providers.
 */
export function modelInfoFromOpenCode(
  m: OcModel,
  providerName?: string,
  isDefault = false,
  unavailable?: ModelInfo["unavailable"],
): ModelInfo {
  const context = m.limit?.context;
  const free = freeStatusOf(m);
  return {
    id: modelId(m),
    label: m.name || m.id,
    description: providerName || m.providerID,
    efforts: effortsOf(m),
    ...(isDefault ? { isDefault: true } : {}),
    ...(context && Number.isInteger(context) && context > 0 ? { contextWindow: context } : {}),
    ...(free !== undefined ? { free } : {}),
    dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    ...(unavailable ? { unavailable } : {}),
  };
}

/**
 * The usable models as `ModelInfo`, the default first, then grouped by provider in OpenCode's
 * order. Duplicate ids keep their first entry. `unavailable` marks models whose sub-provider
 * has its own named problem (an unreachable router), over the connected check.
 */
export function openCodeModelList(
  models: readonly OcModel[],
  providers: readonly OcProvider[],
  defaultModel?: Pick<OcModel, "id" | "providerID"> | null,
  connected?: readonly string[],
  unavailable: Readonly<Record<string, ModelInfo["unavailable"]>> = {},
): ModelInfo[] {
  const names = new Map(providers.map((p) => [p.id, p.name ?? p.id]));
  const usable = new Set(usableSubProviders(providers, connected));
  const defaultId = defaultModel ? modelId(defaultModel) : undefined;
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const m of models) {
    const id = modelId(m);
    const dead = knownDeadReason(id);
    // A known-dead model stays listed (with its reason) even when deprecated, so the picker
    // can say why it is not offered; every other unusable one is left out.
    if (!isUsableModel(m) && !dead) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const blocked = dead
      ? { reason: `Unavailable: ${dead}` }
      : (unavailable[m.providerID] ??
        (usable.has(m.providerID)
          ? undefined
          : {
              reason: `${m.providerID} is not connected in OpenCode`,
              fixCommand: LOGIN_FIX_COMMAND,
            }));
    out.push(modelInfoFromOpenCode(m, names.get(m.providerID), id === defaultId, blocked));
  }
  const providerOrder = [...new Set(out.map((m) => m.id.split("/")[0]))];
  return out.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return providerOrder.indexOf(a.id.split("/")[0]) - providerOrder.indexOf(b.id.split("/")[0]);
  });
}

/**
 * A model's base price: input + output USD per million tokens of its entry without a context
 * tier. When no entry states both, every price the catalog does state decides: any positive one
 * is paid, and only several stated zeros are free (one lone zero stays unknown). Undefined when
 * the catalog states no price at all.
 */
function basePrice(m: OcModel): number | undefined {
  const cost = m.cost?.find((c) => !c.tier);
  const input = cost?.input;
  const output = cost?.output;
  if (typeof input === "number" && typeof output === "number") {
    const price = input + output;
    return Number.isFinite(price) && price >= 0 ? price : undefined;
  }
  const stated = (m.cost ?? [])
    .flatMap((c) => [c.input, c.output])
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (stated.length === 0) return undefined;
  const highest = Math.max(...stated);
  return highest > 0 ? highest : stated.length >= 2 ? 0 : undefined;
}

/**
 * The utility model on OpenCode when Settings name none (§7.4): a FREE model, preferring the
 * sub-provider of OpenCode's default model, then the cheapest by listed input + output price per
 * million tokens (base price), then OpenCode's list order; the default model wins when it is
 * itself a free candidate.
 *
 * The owner's free-models-only directive is applied here through the shared policy: only a model
 * the catalog reports free, on OpenCode or OpenCode Go, and not known dead. A paid model is never
 * picked, not even OpenCode's own default. Undefined when no free model is listed: the caller
 * must not fall back to a paid default.
 */
export function cheapUtilityModel(
  models: readonly OcModel[],
  defaultModel: OcModel | null | undefined,
): OcModelRef | undefined {
  const candidates = models.filter(
    (m) =>
      !!m.id &&
      m.enabled !== false &&
      m.status !== "deprecated" &&
      freeModelBlockReason({ id: modelId(m), free: freeStatusOf(m) }, "opencode") === null,
  );
  const sameProvider = (m: OcModel) =>
    !!defaultModel?.providerID && m.providerID === defaultModel.providerID;
  const ranked = candidates
    .map((m, order) => ({
      m,
      order,
      same: sameProvider(m) ? 0 : 1,
      isDefault: m.providerID === defaultModel?.providerID && m.id === defaultModel?.id ? 0 : 1,
      price: basePrice(m) ?? 0,
    }))
    .sort(
      (a, b) =>
        a.same - b.same || a.isDefault - b.isDefault || a.price - b.price || a.order - b.order,
    );
  const best = ranked[0]?.m;
  return best ? { providerID: best.providerID, id: best.id } : undefined;
}

/** Efforts of a model in a list, by CodeDen id. */
export function modelEfforts(
  list: readonly ModelInfo[],
  id: string | undefined,
): readonly ReasoningEffort[] | undefined {
  return id ? list.find((m) => m.id === id)?.efforts : undefined;
}

/** Whether a catalog reference may run under the free-models-only directive. */
export function isFreeModelRef(models: readonly OcModel[], ref: OcModelRef): boolean {
  const m = models.find((x) => x.providerID === ref.providerID && x.id === ref.id);
  return (
    !!m &&
    isUsableModel(m) &&
    freeModelBlockReason({ id: modelId(m), free: freeStatusOf(m) }, "opencode") === null
  );
}

/** Why a Zen model can't run while the account's OpenCode Go subscription is active. */
export const ZEN_WHILE_GO_ACTIVE =
  "OpenCode Go is active on this account, so OpenCode Zen models can't run; use its OpenCode Go model";

/** Why OpenCode doesn't offer a Go model. */
export const GO_ON_PI = "OpenCode Go models run on Pi, which uses less memory";

/**
 * What OpenCode offers: its Go models are left to Pi, and Zen is out while OpenCode refuses it.
 */
export function offered(models: readonly ModelInfo[], goActive: boolean): ModelInfo[] {
  return withGoActive(models, goActive).map((m) =>
    m.id.startsWith("opencode-go/") && !m.unavailable
      ? { ...m, unavailable: { reason: GO_ON_PI } }
      : m,
  );
}

/**
 * The list with every Zen (`opencode/`) model marked unavailable, once OpenCode has said its Go
 * subscription is active: OpenCode refuses each Zen call then, so offering one (or falling back
 * to one) only fails. Models already unavailable keep their own reason.
 */
export function withGoActive(models: readonly ModelInfo[], goActive: boolean): ModelInfo[] {
  if (!goActive) return [...models];
  return models.map((m) =>
    m.id.startsWith("opencode/") && !m.unavailable
      ? { ...m, unavailable: { reason: ZEN_WHILE_GO_ACTIVE } }
      : m,
  );
}

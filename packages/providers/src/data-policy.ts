import {
  type ModelDataPolicy,
  type ModelInfo,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";

/**
 * Model data-use labels (#10): whether a model may train on what is sent to it, and whether it
 * keeps that data. Only what a vendor's own data-use terms state is catalogued here, with the
 * source and the date it was last checked; everything else stays `unknown` rather than guessed.
 * Conservative by design: a free or third-party model whose terms were not checked is unknown,
 * however it is reached (through its own provider or through OpenCode).
 */
export interface ModelDataPolicyEntry {
  /** The CodeDen provider id the entry applies to (`claude`, `codex`, ...). */
  provider: string;
  /** Whether a model of that provider carries this policy (later entries never override). */
  match: (model: ModelInfo) => boolean;
  training: ModelDataPolicy["training"];
  retention: ModelDataPolicy["retention"];
  /** The vendor page that states the policy. */
  source: string;
  /** The `YYYY-MM-DD` date the source was last checked against the entry. */
  checkedAt: string;
}

const CHECKED_AT = "2026-12-13";

const isClaudeModel = (model: ModelInfo) =>
  model.id.startsWith("claude") ||
  model.resolvedId?.startsWith("claude") === true ||
  ["opus", "sonnet", "haiku"].includes(model.id);

const isOpenAiApiModel = (model: ModelInfo) =>
  model.id.startsWith("gpt-") ||
  model.id.startsWith("codex") ||
  model.id.startsWith("o1") ||
  model.id.startsWith("o3") ||
  model.id.startsWith("o4");

/** The data-use label for one model: first matching catalogued entry, else unknown. */
export function modelDataPolicy(
  providerId: string,
  modelId: string,
  resolvedId?: string,
): ModelDataPolicy {
  const probe = { id: modelId, resolvedId } as ModelInfo;
  const entry = MODEL_DATA_POLICIES.find((e) => e.provider === providerId && e.match(probe));
  if (!entry) return UNKNOWN_MODEL_DATA_POLICY;
  return {
    training: entry.training,
    retention: entry.retention,
    source: entry.source,
    checkedAt: entry.checkedAt,
  };
}

/** The catalogued policies, in the order they are tried. */
export const MODEL_DATA_POLICIES: readonly ModelDataPolicyEntry[] = [
  {
    provider: "claude",
    match: isClaudeModel,
    training: "no-train",
    retention: "unknown",
    source: "https://www.anthropic.com/legal/commercial-terms",
    checkedAt: CHECKED_AT,
  },
  {
    provider: "codex",
    match: isOpenAiApiModel,
    training: "no-train",
    retention: "unknown",
    source: "https://openai.com/policies/api-data-usage-policies/",
    checkedAt: CHECKED_AT,
  },
];

/**
 * Every model with its data-use label filled in: the first catalogued policy for its provider
 * that matches, else unknown. A policy a provider already reported (a training label that is
 * not unknown) is kept as it is.
 */
export function withDataPolicy(providerId: string, models: readonly ModelInfo[]): ModelInfo[] {
  return models.map((model) => {
    if (model.dataPolicy && model.dataPolicy.training !== "unknown") return model;
    const entry = MODEL_DATA_POLICIES.find((e) => e.provider === providerId && e.match(model));
    const dataPolicy: ModelDataPolicy = entry
      ? {
          training: entry.training,
          retention: entry.retention,
          source: entry.source,
          checkedAt: entry.checkedAt,
        }
      : (model.dataPolicy ?? UNKNOWN_MODEL_DATA_POLICY);
    return { ...model, dataPolicy };
  });
}

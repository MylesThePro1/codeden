import type { ModelDataPolicy, ModelInfo } from "@codeden/contracts";
import { unknownModelDataPolicy } from "@codeden/contracts";

/**
 * A known model data policy (§7.1): which provider it is about, which of its models it covers,
 * and the vendor's own page and the date it was checked. Only add an entry when the vendor says
 * so; a model nothing is known about stays unknown, never "no training".
 */
interface DataPolicyEntry {
  provider: string;
  match: (modelId: string) => boolean;
  training: ModelDataPolicy["training"];
  retention: ModelDataPolicy["retention"];
  source: string;
  checkedAt: string;
}

/**
 * The catalog of model data policies. Conservative on purpose: the vendor's API terms say
 * whether API inputs train a model, and a model or route that isn't covered shows as unknown.
 */
const ENTRIES: readonly DataPolicyEntry[] = [
  {
    // Claude models run through the user's Claude Code install and Anthropic's API.
    provider: "claude",
    match: () => true,
    training: "no-train",
    retention: "kept",
    source: "https://www.anthropic.com/legal/commercial-terms",
    checkedAt: "2026-12-13",
  },
  {
    // Codex models run through the user's Codex install and OpenAI's API.
    provider: "codex",
    match: () => true,
    training: "no-train",
    retention: "kept",
    source: "https://openai.com/enterprise-privacy",
    checkedAt: "2026-12-13",
  },
];

/** The data policy of one model: its catalog entry, else unknown. */
export function modelDataPolicy(providerId: string, modelId: string): ModelDataPolicy {
  for (const entry of ENTRIES) {
    if (entry.provider !== providerId || !entry.match(modelId)) continue;
    return {
      training: entry.training,
      retention: entry.retention,
      source: entry.source,
      checkedAt: entry.checkedAt,
    };
  }
  return unknownModelDataPolicy();
}

/** A provider's models with their data policy filled in. */
export function withDataPolicy(providerId: string, models: readonly ModelInfo[]): ModelInfo[] {
  return models.map((model) => ({ ...model, dataPolicy: modelDataPolicy(providerId, model.id) }));
}

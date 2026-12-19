import { type ModelInfo, UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";
import { modelsOf } from "../acp/config";
import type { AcpSessionSetup } from "../acp/protocol";
import { DEFAULT_MODEL_ID } from "../util/model";

const CONFIGURED_MODEL = "The model selected in Grok Build's CLI (its own default)";

/**
 * Until Grok Build has listed its models, one entry that leaves the choice to the CLI's own
 * setting. `note` says why the real list is missing when discovery failed.
 */
export function fallbackGrokModels(note?: string): ModelInfo[] {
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

/**
 * Grok Build's models as CodeDen lists them: the CLI's default first ("Default" follows
 * whatever the user picked in Grok Build), then each model the session reports through its
 * `model` option. The ACP docs say nothing about effort levels per model, so none are claimed.
 */
export function grokModelInfos(setup: AcpSessionSetup): ModelInfo[] {
  const reported = modelsOf(setup);
  const models = fallbackGrokModels();
  const seen = new Set([DEFAULT_MODEL_ID]);
  for (const m of reported?.models ?? []) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({
      id: m.id,
      label: m.name || m.id,
      ...(m.description ? { description: m.description } : {}),
      efforts: [],
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    });
  }
  return models;
}

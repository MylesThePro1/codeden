import type {
  FactoryModelScoreRow,
  FactoryTuning,
  FactoryTuningPatch,
  ProviderInfo,
  ScorecardAgent,
} from "@codeden/contracts";

/**
 * The Control page's model scores (#35), as figures: when a row is only a small sample, and
 * the settings patch that drops a model from a project's choices. The patch goes through the
 * existing Agents settings (`PUT /api/projects/:id/autonomy` tuning), never a config file.
 */

/** Finished items below which a row is labelled a small sample, not a verdict. */
export const SMALL_SAMPLE = 5;

/** Whether the row's finished work is too little to judge the model on. */
export function isSmallSample(row: FactoryModelScoreRow): boolean {
  return row.finished > 0 && row.finished < SMALL_SAMPLE;
}

/**
 * Whether a choice naming `choiceModel` on `providerId` is the model a session reported as
 * `agentModel`: the same id, or an alias and the full id it runs today in either direction
 * (`ModelInfo.resolvedId`), as the session model picker matches them. A null choice (the
 * provider's default) and a null reported model name no model to drop, so never match here.
 */
function choiceMatches(
  choiceModel: string | null,
  agent: ScorecardAgent,
  providerId: string,
  providers: readonly ProviderInfo[],
): boolean {
  if (!choiceModel || !agent.model || providerId !== agent.provider) return false;
  if (choiceModel === agent.model) return true;
  const models = providers.find((p) => p.id === providerId)?.models ?? [];
  return models.some(
    (m) =>
      (m.id === choiceModel && m.resolvedId === agent.model) ||
      (m.resolvedId === choiceModel && m.id === agent.model),
  );
}

/**
 * The tuning patch that drops `agent` from what new work in a project uses for `role`: the
 * chosen model is cleared (the provider's default then applies, as in Agents settings) and
 * fallback entries naming it are removed. For builders the docs builder choice goes too.
 * Null when the project's settings do not choose the model for this role at all — a model
 * reached only as a provider default or an automatic fallback is not an explicit choice to
 * drop, and Agents settings is where that is changed.
 */
export function dropModelPatch(
  tuning: FactoryTuning,
  role: "builder" | "reviewer",
  agent: ScorecardAgent,
  providers: readonly ProviderInfo[],
): FactoryTuningPatch | null {
  const patch: FactoryTuningPatch = {};
  if (role === "builder") {
    if (
      tuning.builderProvider === agent.provider &&
      choiceMatches(tuning.builderModel, agent, agent.provider, providers)
    )
      patch.builderModel = null;
    if (
      tuning.docsBuilderProvider === agent.provider &&
      choiceMatches(tuning.docsBuilderModel, agent, agent.provider, providers)
    )
      patch.docsBuilderModel = null;
    const builderModels = tuning.builderModels.filter(
      (m) => !choiceMatches(m.model, agent, m.provider, providers),
    );
    if (builderModels.length !== tuning.builderModels.length) patch.builderModels = builderModels;
  } else {
    if (
      tuning.reviewerProvider === agent.provider &&
      choiceMatches(tuning.reviewerModel, agent, agent.provider, providers)
    )
      patch.reviewerModel = null;
    const reviewerModels = tuning.reviewerModels.filter(
      (m) => !choiceMatches(m.model, agent, m.provider, providers),
    );
    if (reviewerModels.length !== tuning.reviewerModels.length)
      patch.reviewerModels = reviewerModels;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

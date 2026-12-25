import type { ModelInfo, ModelPrice, Project } from "@codeden/contracts";
import { projectDefaultProvider } from "../projects/project-config";
import { autoOrder } from "../sessions/provider-order";
import { findPrice } from "../usage/prices";
import { builderWanted, chooseAgent, scoutAgent } from "./agent-choice";
import type { FactoryContext } from "./context";
import { pickReviewer } from "./reviewer-choice";

/**
 * Whose work a budget in dollars may not see (§12.6): a turn whose model has no price here, and
 * whose provider reports no cost, counts as $0. The card that turns a factory on (`setup-mode.ts`)
 * says so before anyone relies on that budget.
 */

/** The model id that stands for "the provider's default model". */
const DEFAULT_MODEL_ID = "default";

/** Whether CodeDen can price what this provider runs, going by its models and the price table. */
function isPriced(
  provider: string,
  wanted: string | null,
  models: readonly ModelInfo[],
  overrides: ModelPrice[],
): boolean {
  const entry = wanted
    ? models.find((m) => m.id === wanted || m.resolvedId === wanted)
    : (models.find((m) => m.isDefault) ?? models[0]);
  const ids = [entry?.resolvedId, entry?.id, wanted].filter((id) => typeof id === "string");
  if (ids.some((id) => findPrice(provider, id, overrides))) return true;
  // A default whose model isn't known yet is one of the provider's, so it goes by those.
  const isNamed = ids.some((id) => id !== DEFAULT_MODEL_ID);
  return !isNamed && models.some((m) => findPrice(provider, m.id, overrides) !== null);
}

/** The names of the providers the factory would work on now that have no price for their model. */
export function unpricedProviders(
  ctx: FactoryContext,
  project: Project,
  isDark: boolean,
  overrides: ModelPrice[],
): string[] {
  const { sessions } = ctx;
  const { tuning } = ctx.store.loopOrNew(project.id);
  const role = ctx.settings.get().providers.agent;
  const available = sessions.providers(project.id);
  /** Where `auto` starts a session: the project's provider, the role's, else the first there is. */
  const settle = (agent: { provider: string; model: string | null }) => {
    if (agent.provider !== "auto") return agent;
    const usual = [projectDefaultProvider(project), role.provider];
    const provider =
      usual.find((id) => id && available.includes(id)) ?? autoOrder(available)[0] ?? "auto";
    if (provider === project.defaultProvider) return { provider, model: project.defaultModel };
    return { provider, model: provider === role.provider ? role.model : null };
  };
  const builds = [
    builderWanted({ type: "feature" }, tuning),
    ...(tuning.docsBuilderProvider ? [builderWanted({ type: "docs" }, tuning)] : []),
  ].map((wanted) => {
    const choice = chooseAgent(ctx, project, wanted, "build");
    return settle("waiting" in choice ? wanted : choice);
  });
  const scout = isDark ? scoutAgent(ctx, project, tuning) : null;
  const [author = { provider: null, model: null }] = builds;
  const unavailable = sessions.unavailable(project.id);
  const reviewer = pickReviewer({ author, tuning, available, unavailable });
  const agents = [
    ...builds,
    ...(reviewer.wait ? [] : [reviewer]),
    ...(scout ? [settle("waiting" in scout.choice ? scout.wanted : scout.choice)] : []),
  ];
  // One the runner hasn't listed has no models to go by.
  const unpriced = agents.filter(({ provider, model }) => {
    const models = sessions.models(provider);
    return models.length > 0 && !isPriced(provider, model, models, overrides);
  });
  return [...new Set(unpriced.map(({ provider }) => sessions.displayName(provider)))];
}

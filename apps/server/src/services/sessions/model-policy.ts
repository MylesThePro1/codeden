import type { ModelInfo, Project, ProviderInfo } from "@codeden/contracts";
import { modelMayTrain, projectBlocksTraining } from "@codeden/contracts";

/**
 * The model a session runs for `modelId` (§7.1): the exact id, an alias entry that resolves to
 * it, else the provider's default model. Mirrors how the picker resolves a stored id.
 */
export function modelFor(
  provider: ProviderInfo | undefined,
  modelId: string | null | undefined,
): ModelInfo | undefined {
  if (!provider) return undefined;
  if (modelId) {
    const exact = provider.models.find((m) => m.id === modelId);
    if (exact) return exact;
    const resolved = provider.models.find((m) => m.resolvedId === modelId);
    if (resolved) return resolved;
  }
  return provider.models.find((m) => m.isDefault) ?? provider.models[0];
}

/**
 * Whether a project keeps this model away because it may train on what it is sent (§9). A
 * project that doesn't block, or a provider that isn't loaded, blocks nothing.
 */
export function trainingBlocked(
  project: Pick<Project, "blockTrainingModels"> | null | undefined,
  provider: ProviderInfo | undefined,
  modelId: string | null | undefined,
): boolean {
  if (!projectBlocksTraining(project)) return false;
  const model = modelFor(provider, modelId);
  return model ? modelMayTrain(model) : false;
}

/** Why a model can't run for a project, as the user reads it. */
export function trainingBlockedMessage(
  project: Pick<Project, "name">,
  provider: ProviderInfo,
  modelId: string | null | undefined,
): string {
  const model = modelFor(provider, modelId);
  const name = model?.label ?? modelId ?? "The default model";
  return `${name} on ${provider.displayName} may train on what it is sent, and ${project.name} blocks models that may. Pick another model, or turn off "Block models that may train" in the project's settings.`;
}

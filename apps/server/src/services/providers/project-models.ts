import type {
  ModelProviderPresets,
  Project,
  ProjectModelsResponse,
  ProviderInfo,
} from "@codeden/contracts";
import { ServiceError } from "../errors";
import { withModelProviderModels } from "../model-providers/model-list";
import { type RunnerPort, toServiceError } from "../runner-port";

/** Listing a project's models may start the provider's CLI once (up to 20 s, then some). */
const PROJECT_MODELS_TIMEOUT_MS = 60_000;

/**
 * A provider's models for one project (#643). A provider whose list depends on the project
 * (`capabilities.projectModels`, OpenCode with a project `opencode.json`) is asked through the
 * home runner, which shares the server's disk, with the project's folder; the runner keeps the
 * list per project, so only `refresh` (or a change to the project's config) asks the provider
 * again. Any other provider answers with its usual list.
 */
export async function projectProviderModels(
  runner: RunnerPort,
  project: Project,
  providerId: string,
  refresh: boolean,
  presets?: ModelProviderPresets,
): Promise<ProjectModelsResponse> {
  if (!runner.isConnected()) {
    throw new ServiceError(503, "runner_unavailable", "The runner is not connected");
  }
  const provider = runner.providers().find((p) => p.id === providerId);
  if (!provider) {
    throw new ServiceError(404, "unknown_provider", `No provider "${providerId}" is loaded`);
  }
  const ids = { providerId, projectId: project.id };
  const withPresets = (models: ProviderInfo["models"]) =>
    presets
      ? (withModelProviderModels([{ ...provider, models }], presets)[0]?.models ?? models)
      : models;
  if (!provider.capabilities.projectModels)
    return { ...ids, models: withPresets(provider.models), warnings: [] };
  try {
    const result = await runner.request(
      {
        name: "provider.models",
        providerId,
        projectDir: project.path,
        ...(refresh ? { refresh: true } : {}),
      },
      PROJECT_MODELS_TIMEOUT_MS,
    );
    return { ...ids, models: withPresets(result.models), warnings: result.warnings };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * `providers` with each project-dependent provider's list replaced by what it reports for
 * `project` (a model only in the project's `opencode.json` counts; the global list would
 * wrongly refuse it). A provider whose project list can't be read keeps the list it has.
 */
export async function projectEffectiveProviders(
  runner: RunnerPort,
  project: Project,
  providers: readonly ProviderInfo[],
  presets?: ModelProviderPresets,
): Promise<ProviderInfo[]> {
  return Promise.all(
    providers.map(async (p) => {
      if (!p.capabilities.projectModels || !runner.isConnected()) return p;
      try {
        const res = await projectProviderModels(runner, project, p.id, false, presets);
        return { ...p, models: res.models };
      } catch {
        return p;
      }
    }),
  );
}

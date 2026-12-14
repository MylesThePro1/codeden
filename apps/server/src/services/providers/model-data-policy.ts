import {
  type ModelDataPolicy,
  type ModelTraining,
  type Project,
  type ProviderInfo,
  projectBlocksTraining,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import { conflict } from "../errors";
import { findModel } from "./model-choice";

/**
 * The data-use guard (#10): a project that blocks models that may train never starts, switches
 * to, or is automatically moved onto one. Unknown is not blocked — only a model known to may
 * train is. A session with no project (the orchestrator) has no private project to protect.
 */
type BlockingProject = Pick<Project, "name" | "blockTrainingModels">;

/** The data-use label of `model` on `provider` (null: the provider's default model). */
export function modelDataPolicy(
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): ModelDataPolicy {
  return findModel(provider, model ?? null)?.dataPolicy ?? UNKNOWN_MODEL_DATA_POLICY;
}

/** The training label of `model` on `provider`; unknown when the provider lists no such model. */
export function modelTrainingOf(
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): ModelTraining {
  return modelDataPolicy(provider, model).training;
}

/** Whether `model` may run in `project` under its training block. */
export function modelAllowed(
  project: BlockingProject | null | undefined,
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): boolean {
  if (!project || !projectBlocksTraining(project)) return true;
  return modelTrainingOf(provider, model) !== "may-train";
}

/** A model's name for people: its label, else its id, else the provider's default model. */
export function modelDisplayName(
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): string {
  const entry = findModel(provider, model ?? null);
  return entry?.label ?? model ?? entry?.id ?? "The default model";
}

/**
 * Refuse `model` on `provider` in a blocking project (409 `model_may_train`), naming the model
 * and where to allow it. Automatic paths use `modelAllowed` to skip instead of throwing.
 */
export function assertModelAllowed(
  project: BlockingProject | null | undefined,
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): void {
  if (modelAllowed(project, provider, model)) return;
  const name = modelDisplayName(provider, model);
  throw conflict(
    `${name} may train on what it is sent, and ${project?.name ?? "this project"} blocks models that may train. Choose another model, or allow it for this project in Settings → General → “Block models that may train”.`,
    "model_may_train",
  );
}

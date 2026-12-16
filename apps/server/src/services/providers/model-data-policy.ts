import {
  type ModelDataPolicy,
  type ModelTraining,
  type Project,
  type ProviderInfo,
  projectAllowsOpenModelsOnPrivate,
  projectBlocksTraining,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import { conflict } from "../errors";
import { findModel } from "./model-choice";

/**
 * The data-use guard (#10, #81): a project that blocks models that may train never starts,
 * switches to, or is automatically moved onto one. A project whose owner explicitly opted in
 * ("Allow open/free models on private projects", `blockTrainingModels: false`) may run them,
 * and that run is recorded (see `mayTrainAllowedRecord`). Unknown is not blocked — only a
 * model known to may train is. A session with no project (the orchestrator) has no private
 * project to protect.
 */
type BlockingProject = Pick<Project, "id" | "name" | "blockTrainingModels">;

/** The opt-in audit record stored on a session (#81). Identifiers only. */
export interface MayTrainAllowedRecord {
  projectId: string;
  projectName: string;
  provider: string;
  model: string | null;
  at: string;
}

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

/**
 * The audit record for `model` running on `provider` in `project` under its #81 opt-in, or
 * null when the model does not may-train or the project has not opted in. The model is the
 * resolved entry's id (the provider default's id when the choice followed it).
 */
export function mayTrainAllowedRecord(
  project: BlockingProject | null | undefined,
  provider: ProviderInfo | undefined,
  providerId: string,
  model: string | null | undefined,
  at: string = new Date().toISOString(),
): MayTrainAllowedRecord | null {
  if (!project || !projectAllowsOpenModelsOnPrivate(project)) return null;
  if (modelTrainingOf(provider, model) !== "may-train") return null;
  return {
    projectId: project.id,
    projectName: project.name,
    provider: providerId,
    model: findModel(provider, model ?? null)?.id ?? model ?? null,
    at,
  };
}

/** Whether two audit records name the same run (the timestamp is when it was first recorded). */
export function sameMayTrainAllowed(
  a: MayTrainAllowedRecord | null | undefined,
  b: MayTrainAllowedRecord | null | undefined,
): boolean {
  return a?.projectId === b?.projectId && a?.provider === b?.provider && a?.model === b?.model;
}

/**
 * The server log line for an opted-in may-train run (#81): project, model and provider
 * identifiers only — never prompt or config data.
 */
export function mayTrainAllowedLogLine(record: MayTrainAllowedRecord, sessionId?: string): string {
  const session = sessionId ? ` session=${sessionId}` : "";
  return (
    `may-train model allowed by project opt-in ("Allow open/free models on private projects"): ` +
    `project=${record.projectName} (${record.projectId}) provider=${record.provider} model=${record.model ?? "default"}${session}`
  );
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
    `${name} may train on what it is sent, and ${project?.name ?? "this project"} blocks models that may train. Choose another model, or allow open/free models for this project in Settings → General → Model data use (“Allow open/free models on private projects”).`,
    "model_may_train",
  );
}

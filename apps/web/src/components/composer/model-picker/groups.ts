import {
  type ApprovedPaidModels,
  freeModelBlockReason,
  isApprovedPaidModel,
  type ProviderInfo,
  subProviderOf,
} from "@codeden/contracts";
import { modelIdentity } from "@/lib/model-names";
import { type ModelChoice, type ModelRow, modelAvailability, resolveModel } from "./logic";

/** A titled block of the model list. */
export interface ModelGroup {
  id: string;
  title: string;
  /** Brand id the group's heading logo is bundled under (services from lib/model-names.ts). */
  brand?: string;
  rows: ModelRow[];
}

const UNAVAILABLE = ":unavailable";

/** Who serves a row's model: the service inside Pi or OpenCode, else the provider itself. */
export function serviceOf({ provider, model }: ModelRow): string {
  return modelIdentity(model.id, provider.id).service?.name ?? provider.displayName;
}

/** "1M", "131K". */
export function contextText(tokens: number | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 950_000) return `${Number((tokens / 1_000_000).toFixed(1))}M context`;
  return `${Math.round(tokens / 1000)}K context`;
}

/** The line under a model's name; `service` names who serves it where no heading does. */
export function detailText(
  row: ModelRow,
  service: boolean,
  approvedPaidModels?: ApprovedPaidModels,
): string {
  const { model, provider } = row;
  const blocked = model.unavailable?.reason;
  const { free } = modelIdentity(model.id, provider.id);
  const paid = isApprovedPaidModel(model, provider.id, approvedPaidModels);
  const known = new Set([subProviderOf(model.id), provider.id, provider.displayName, model.label]);
  known.add(`${provider.displayName} API`);
  const about = model.description && !known.has(model.description) ? model.description : null;
  return [
    service ? serviceOf(row) : null,
    paid ? "Paid" : free ? "Free" : null,
    blocked ?? contextText(model.contextWindow),
    blocked ? null : about,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Rows by the service that runs them, in list order; what can't run now comes last. */
export function groupRows(
  rows: readonly ModelRow[],
  approvedPaidModels?: ApprovedPaidModels,
): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  const resting: ModelRow[] = [];
  for (const row of rows) {
    if (!modelAvailability(row.model, row.provider.id, approvedPaidModels).ready) {
      resting.push(row);
      continue;
    }
    const title = serviceOf(row);
    const group = groups.get(title) ?? {
      id: title,
      title,
      brand: modelIdentity(row.model.id, row.provider.id).service?.id ?? row.provider.id,
      rows: [],
    };
    group.rows.push(row);
    groups.set(title, group);
  }
  const out = [...groups.values()];
  if (resting.length)
    out.push({ id: UNAVAILABLE, title: "Not available right now", rows: resting });
  return out;
}

/**
 * The providers with only the models that may run: free ones, and the paid OpenCode Go models
 * the owner approved. The current choice stays listed whatever it is, so the picker never hides
 * what is running.
 */
export function freeProviders(
  providers: readonly ProviderInfo[],
  choice: Pick<ModelChoice, "provider" | "model"> | null,
  approvedPaidModels?: ApprovedPaidModels,
): ProviderInfo[] {
  return providers.flatMap((provider) => {
    const chosen = choice?.provider === provider.id;
    const current = chosen ? resolveModel(provider, choice.model).model?.id : undefined;
    const models = provider.models.filter(
      (m) => freeModelBlockReason(m, provider.id, approvedPaidModels) === null || m.id === current,
    );
    return models.length || chosen ? [{ ...provider, models }] : [];
  });
}

import { freeModelBlockReason, type ProviderInfo, subProviderOf } from "@codeden/contracts";
import { ROUTE_NAMES } from "@/components/usage/format";
import { type ModelChoice, type ModelRow, modelAvailability, resolveModel } from "./logic";

/** A titled block of the model list. */
export interface ModelGroup {
  id: string;
  title: string;
  rows: ModelRow[];
}

const UNAVAILABLE = ":unavailable";

/** Who serves a row's model: the service inside Pi or OpenCode, else the provider itself. */
export function serviceOf({ provider, model }: ModelRow): string {
  const sub = subProviderOf(model.id);
  return (sub && ROUTE_NAMES[sub]) || (sub && provider.id === "pi" ? sub : provider.displayName);
}

/** The label without what the list already says: "Beam (Kilo, free)" and "Iceman Free" → the name. */
export function shortLabel(label: string): string {
  const name = label
    .replace(/\s*\((?:[^()]*,\s*)?free\)\s*$/i, "")
    .replace(/[\s:-]+free$/i, "")
    .trim();
  return name || label;
}

/** "1M", "131K". */
export function contextText(tokens: number | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 950_000) return `${Number((tokens / 1_000_000).toFixed(1))}M context`;
  return `${Math.round(tokens / 1000)}K context`;
}

/** The line under a model's name; `service` names who serves it where no heading does. */
export function detailText(row: ModelRow, service: boolean): string {
  const { model, provider } = row;
  const blocked = model.unavailable?.reason;
  const known = new Set([subProviderOf(model.id), provider.id, provider.displayName, model.label]);
  known.add(`${provider.displayName} API`);
  const about = model.description && !known.has(model.description) ? model.description : null;
  return [
    service ? serviceOf(row) : null,
    blocked ?? contextText(model.contextWindow),
    blocked ? null : about,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Rows by the service that runs them, in list order; what can't run now comes last. */
export function groupRows(rows: readonly ModelRow[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  const resting: ModelRow[] = [];
  for (const row of rows) {
    if (!modelAvailability(row.model).ready) {
      resting.push(row);
      continue;
    }
    const title = serviceOf(row);
    const group = groups.get(title) ?? { id: title, title, rows: [] };
    group.rows.push(row);
    groups.set(title, group);
  }
  const out = [...groups.values()];
  if (resting.length)
    out.push({ id: UNAVAILABLE, title: "Not available right now", rows: resting });
  return out;
}

/**
 * The providers with only their free models, since agents may run on nothing else. The current
 * choice stays listed whatever it is, so the picker never hides what is running.
 */
export function freeProviders(
  providers: readonly ProviderInfo[],
  choice: Pick<ModelChoice, "provider" | "model"> | null,
): ProviderInfo[] {
  return providers.flatMap((provider) => {
    const chosen = choice?.provider === provider.id;
    const current = chosen ? resolveModel(provider, choice.model).model?.id : undefined;
    const models = provider.models.filter(
      (m) => freeModelBlockReason(m, provider.id) === null || m.id === current,
    );
    return models.length || chosen ? [{ ...provider, models }] : [];
  });
}

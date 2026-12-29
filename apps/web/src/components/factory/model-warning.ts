import type { ApprovedPaidModels, ProviderInfo } from "@codeden/contracts";
import { modelAvailability, resolveModel } from "@/components/composer/model-picker/logic";

/**
 * Why a factory model saved in Settings can't run as saved, or null when it can (or nothing is
 * known yet): the provider no longer lists it (unless the user added it as a custom model), or
 * the model itself is unavailable (its sub-provider is not connected) or blocked by the
 * free-models-only rule (`approvedPaidModels` are the paid models the owner approved).
 */
export function factoryModelWarning(
  provider: ProviderInfo | undefined,
  model: string | null,
  custom: readonly string[] = [],
  approvedPaidModels?: ApprovedPaidModels,
): string | null {
  if (!provider || !model) return null;
  // Nothing listed yet (the runner still loading): nothing to judge.
  if (provider.models.length === 0) return null;
  const resolved = resolveModel(provider, model);
  if (resolved.missing && provider.models.length > 0 && !custom.includes(model)) {
    return `${provider.displayName} doesn't list "${model}" any more: pick another model, or add it under Settings → Providers → Custom models.`;
  }
  const availability = modelAvailability(resolved.model, provider.id, approvedPaidModels);
  if (!availability.ready) {
    const command = availability.command ? ` (run ${availability.command})` : "";
    return `${resolved.model?.label ?? model} can't run now: ${availability.reason ?? "unavailable"}${command}.`;
  }
  return null;
}

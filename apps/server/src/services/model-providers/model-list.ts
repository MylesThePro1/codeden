import {
  type ModelInfo,
  type ModelProviderPresets,
  type ProviderInfo,
  qualifiedModelId,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";

/**
 * A provider list with the user's model-provider presets added under every agent that can take
 * custom providers (`capabilities.customModelProviders`), as full `<preset>/<model>` ids. A
 * preset whose last check failed adds its models marked unavailable with that named reason
 * (#61-#63); a disabled preset adds nothing, like a disabled agent. An id the agent already
 * lists keeps the agent's own entry (its real efforts and context).
 */
export function withModelProviderModels(
  providers: readonly ProviderInfo[],
  presets: ModelProviderPresets,
  /** Agents turned off in Settings: their models stay out, as the picker does it. */
  disabledAgents: readonly string[] = [],
): ProviderInfo[] {
  const usable = Object.values(presets).filter((p) => p.enabled && p.models.length > 0);
  if (usable.length === 0) return [...providers];
  return providers.map((provider) => {
    if (!provider.capabilities.customModelProviders || disabledAgents.includes(provider.id))
      return provider;
    const known = new Set(provider.models.map((m) => m.id));
    const extra: ModelInfo[] = [];
    for (const preset of usable) {
      for (const model of preset.models) {
        const id = qualifiedModelId(preset.id, model.id);
        if (known.has(id)) continue;
        known.add(id);
        extra.push({
          id,
          label: model.label ?? model.id,
          description: preset.name,
          efforts: [],
          dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(preset.health && preset.health.state !== "ready"
            ? { unavailable: { reason: preset.health.message } }
            : {}),
        });
      }
    }
    return extra.length ? { ...provider, models: [...provider.models, ...extra] } : provider;
  });
}

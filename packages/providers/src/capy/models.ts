import type { ModelInfo } from "@codeden/contracts";
import { UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** The only model Capy exposes through its API that CodeDen offers. */
export const CAPY_MODEL_ID = "particle-1";
export const CAPY_MODEL_LABEL = "Particle-1";

/** Capy's model list shape. */
export interface CapyModel {
  id: string;
  name: string;
}

/** Keep only Particle-1 from Capy's catalog. */
export function capyModelsFromList(list: CapyModel[]): ModelInfo[] {
  return list
    .filter((m) => m.id === CAPY_MODEL_ID)
    .map((m) => ({
      id: m.id,
      label: m.name || CAPY_MODEL_LABEL,
      efforts: ["low", "medium", "high"],
      isDefault: true,
      free: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    }));
}

/** A single-model fallback when the API call fails but a token is present. */
export function capyFallbackModels(): ModelInfo[] {
  return [
    {
      id: CAPY_MODEL_ID,
      label: CAPY_MODEL_LABEL,
      efforts: ["low", "medium", "high"],
      isDefault: true,
      free: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    },
  ];
}
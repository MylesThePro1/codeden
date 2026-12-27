import type { ModelInfo } from "@codeden/contracts";
import { UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** The only model Capy exposes through its API that CodeDen offers. */
export const CAPY_MODEL_ID = "particle-1";
export const CAPY_MODEL_LABEL = "Particle-1";

/**
 * The model ids Capy's API will run. Capy does not allow its ad-funded models through its
 * API, so they are refused by name and never offered.
 */
export const CAPY_ALLOWED_MODEL_IDS: readonly string[] = [CAPY_MODEL_ID];

/** Whether `id` is a model Capy's API allows CodeDen to offer. */
export function isCapyModelAllowed(id: string): boolean {
  return CAPY_ALLOWED_MODEL_IDS.includes(id);
}

/** Capy's model list shape (`ModelEncoded` in the API schema). */
export interface CapyModel {
  id: string;
  name: string;
  billing?: string;
  route?: string;
  reasoningModes?: string[];
  flex?: boolean;
  fast?: boolean;
  pro?: boolean;
  ultrafast?: boolean;
}

/** Keep only the allowed model from Capy's catalog; the ad-funded models are refused by name. */
export function capyModelsFromList(list: CapyModel[]): ModelInfo[] {
  return list
    .filter((m) => isCapyModelAllowed(m.id))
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

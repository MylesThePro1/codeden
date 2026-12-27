import type { ModelInfo } from "@codeden/contracts";
import { UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** The only model Capy exposes through its API that CodeDen offers. */
export const CAPY_MODEL_ID = "particle/particle-1";
export const CAPY_MODEL_LABEL = "Particle-1";

/**
 * The model ids Capy's API will run. Capy does not allow its ad-funded models through its
 * API, so they are refused by name and never offered.
 */
export const CAPY_ALLOWED_MODEL_IDS: readonly string[] = [CAPY_MODEL_ID];

/**
 * Capy's free versions paid for by an ad. They run only in threads a person messages from Capy's
 * own web or desktop app, so CodeDen shows what to send there and reads the answer.
 */
const HAND_SENT_MODELS: readonly { id: string; name: string }[] = [
  { id: "zai/glm-5.3-flash-ads", name: "GLM-5.3-Flash" },
  { id: "deepseek/deepseek-v4.1-flash-1214-ads", name: "DeepSeek V4.1 Flash" },
];

/** The model's name in Capy when a person has to send its messages there, else null. */
export function capyHandSentModel(id: string | undefined): string | null {
  return HAND_SENT_MODELS.find((m) => m.id === id)?.name ?? null;
}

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
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    }));
}

/** Reading the live list needs the token, which only a session gets, so the list is fixed. */
export function capyModels(): ModelInfo[] {
  return [
    {
      id: CAPY_MODEL_ID,
      label: CAPY_MODEL_LABEL,
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    },
    ...HAND_SENT_MODELS.map((m) => ({
      id: m.id,
      label: `${m.name} (free with ads)`,
      efforts: [],
      isDefault: false,
      free: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    })),
  ];
}

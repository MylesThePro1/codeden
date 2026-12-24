import { type ModelInfo, UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** freecode's free models. The app decides the real one: it is picked in the listening chat. */
const MODELS = [
  { id: "ember", label: "Muse Ember 1.1" },
  { id: "deepseek", label: "DeepSeek 4.1 Flash" },
  { id: "helium", label: "Gemini Helium" },
] as const;

export const DEFAULT_FREECODE_MODEL = "ember";
export const FREECODE_MODEL_IDS: readonly string[] = MODELS.map((m) => m.id);

export function freecodeModel(id: string): { id: string; label: string } {
  return MODELS.find((m) => m.id === id) ?? { id, label: id };
}

/** What to do in the app so its agent answers this model's CodeDen chats. */
export function startHint(id: string): string {
  return `Open the freecode app, start a chat with ${freecodeModel(id).label} and Full access, and send: "Use the codeden-chat skill and listen to CodeDen as ${id}."`;
}

/** The model list, with the ones nobody listens for marked as unable to run. */
export function freecodeModelInfos(listening: ReadonlySet<string>): ModelInfo[] {
  return MODELS.map((m) => ({
    ...m,
    efforts: [],
    isDefault: m.id === DEFAULT_FREECODE_MODEL,
    free: true,
    dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    ...(listening.has(m.id) ? {} : { unavailable: { reason: startHint(m.id) } }),
  }));
}

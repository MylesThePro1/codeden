import { type ModelInfo, UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** freecode's free models. The app decides the real one: it is picked in the listening chat. */
const MODELS = [
  { id: "deepseek", label: "DeepSeek 4.1 Flash" },
  { id: "ember", label: "Muse Ember 1.1" },
  { id: "helium", label: "Gemini Helium" },
] as const;

/** Named by its path: freecode does not always find the skill by name. */
const SKILL_FILE = "~/.freecode/skills/codeden-chat/SKILL.md";

export const DEFAULT_FREECODE_MODEL = "deepseek";
export const FREECODE_MODEL_IDS: readonly string[] = MODELS.map((m) => m.id);

export function freecodeModel(id: string): { id: string; label: string } {
  return MODELS.find((m) => m.id === id) ?? { id, label: id };
}

/** What to do in the app so its agent answers this model's CodeDen chats. */
export function startHint(id: string): string {
  return `Open the freecode app, start a chat with ${freecodeModel(id).label} and Full access, and send: "Read the file ${SKILL_FILE} and follow it: listen to CodeDen as ${id}, and keep waiting for messages until I stop you." If that chat already exists, just send it: continue. For more work at once, start more chats the same way, each with its own name: "listen to CodeDen as ${id}, chat name b".`;
}

/** The model list, with the ones nobody listens for marked as unable to run. */
export function freecodeModelInfos(listening: ReadonlyMap<string, number>): ModelInfo[] {
  return MODELS.map((m) => ({
    ...m,
    efforts: [],
    isDefault: m.id === DEFAULT_FREECODE_MODEL,
    free: true,
    dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    parallelTurns: listening.get(m.id) ?? 0,
    ...(listening.has(m.id) ? {} : { unavailable: { reason: startHint(m.id) } }),
  }));
}

import type {
  ModelInfo,
  ProviderInfo,
  ReasoningEffort,
  Session,
  Settings,
} from "@codeden/contracts";
import { limitKey, type ModelCandidate, pickModel } from "../providers/model-choice";

/** A model an agent session can continue on: another one of its own provider. */
export interface AgentModelChoice {
  provider: string;
  model: string;
  effort: ReasoningEffort | null;
}

/** A limit without a reset time keeps its model out for this long. */
const UNKNOWN_RESET_MS = 60 * 60_000;

/**
 * Moves an agent session to its next model when the one it runs on hits a usage limit (§8.1,
 * `settings.providers.autoSwitchOnLimit`). A session can't change provider, so only another
 * model of the same provider is taken; limits are remembered per session, provider and model,
 * so the model that just failed is never chosen again before its reset. Kept in memory: after a
 * restart the session's own retry after the reset still works.
 */
export class AgentModelSwitch {
  /** Limited models by session id: `provider/model` (or the provider) → until. */
  private readonly limited = new Map<string, Record<string, string>>();

  constructor(
    private readonly deps: {
      providers: () => readonly ProviderInfo[];
      settings: () => Settings;
      update: (
        sessionId: string,
        choice: { model: string; effort: ReasoningEffort | null },
      ) => Promise<void>;
      now?: () => number;
    },
  ) {}

  /** The next model to continue `session` on, or null when its provider has none left. */
  next(session: Session, error: { retryAt?: string | null }): AgentModelChoice | null {
    const now = this.deps.now?.() ?? Date.now();
    const known = this.limited.get(session.id) ?? {};
    const limited: Record<string, string> = {};
    for (const [key, until] of Object.entries(known)) {
      if (Date.parse(until) > now) limited[key] = until;
    }
    const info = this.deps.providers().find((p) => p.id === session.provider);
    const from = session.model ?? defaultModel(info);
    const until =
      error.retryAt && Date.parse(error.retryAt) > now
        ? error.retryAt
        : new Date(now + UNKNOWN_RESET_MS).toISOString();
    limited[limitKey(session.provider, from)] = until;
    this.limited.set(session.id, limited);

    const role = this.deps.settings().providers.agent;
    const preferred: ModelCandidate[] = [
      { provider: role.provider === "auto" ? session.provider : role.provider, model: role.model },
      ...role.fallbackModels,
    ];
    const picked = pickModel({
      preferred,
      from: { provider: session.provider, model: from },
      providers: this.deps.providers(),
      ready: null,
      limited,
      now,
      readOnly: false,
    });
    // An agent session keeps its provider: another provider's model is not a switch here.
    if (!picked || picked.provider !== session.provider || !picked.model) return null;
    return { provider: picked.provider, model: picked.model, effort: picked.effort };
  }

  /** Apply the model to the session (the next turn uses it; the session and history stay). */
  async apply(
    sessionId: string,
    choice: { model: string; effort: ReasoningEffort | null },
  ): Promise<void> {
    await this.deps.update(sessionId, choice);
  }
}

function defaultModel(info: ProviderInfo | undefined): string | null {
  const entry: ModelInfo | undefined = info?.models.find((m) => m.isDefault) ?? info?.models[0];
  return entry?.id ?? null;
}

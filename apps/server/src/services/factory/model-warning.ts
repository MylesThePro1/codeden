import type { FactoryItem } from "@codeden/contracts";
import type { ModelFallback } from "./agent-choice";
import type { FactoryContext } from "./context";
import { recordDecision } from "./unattended";

/**
 * A factory start that had to run on another model than the one asked for: the item says so,
 * and the call reaches the inbox and the daily digest so the owner can fix the setting.
 */

/** One line for the item: "Model "X" is unavailable (…): ran on Y instead". */
export function fallbackText(f: ModelFallback): string {
  return `Model "${f.asked}" is unavailable (${f.reason}): ran on ${f.used} instead`;
}

/**
 * Record the fallback: an inbox decision (listed in the daily digest, never waiting on the
 * user), once per asked model - the same dead setting does not raise it again.
 */
export function recordModelFallback(
  ctx: FactoryContext,
  item: Pick<FactoryItem, "projectId">,
  f: ModelFallback,
): void {
  recordDecision(
    ctx,
    { projectId: item.projectId, sessionId: null },
    {
      question: `The factory's model "${f.asked}" is unavailable. Which model should it use?`,
      decision: `Ran the work on ${f.used}`,
      reasoning: `${f.reason}. A requested model that can run is always kept; this one was checked against the provider's model list before the session started.`,
      options: [],
    },
  );
}

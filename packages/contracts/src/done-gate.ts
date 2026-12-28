import type { Session } from "./entities/session";
import { isFactorySession } from "./work";

/**
 * Whether the server's done gate applies to a session's done-claim in a project whose
 * `.codeden/project.json` is `config` (#576): only agent sessions with a linked issue, not
 * read-only (review sessions start read-only), not factory-started (the factory gates its own
 * items), and never when the project turned the gate off (`doneGate: false`). A missing or
 * invalid config keeps the default on.
 */
export function doneGateEligible(
  session: Pick<Session, "role" | "autonomy" | "issue" | "startedBy">,
  config: { doneGate?: boolean } | null | undefined,
): boolean {
  if (config?.doneGate === false) return false;
  if (session.role !== "agent") return false;
  if (session.autonomy === "read_only") return false;
  if (session.issue == null) return false;
  if (isFactorySession(session)) return false;
  return true;
}

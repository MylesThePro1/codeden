import type { Session, TerminalRunCheckResponse } from "@codeden/contracts";
import { classifyCommand, readOnlyCommandDenial } from "@codeden/providers";

/**
 * Read-only sessions: the orchestrator and PMs (always), agent sessions with the `read_only`
 * level, and plan mode. They may inspect a repository but never change it (§11.2).
 */
export function sessionIsReadOnly(
  session: Pick<Session, "role" | "autonomy" | "planMode">,
): boolean {
  return session.role !== "agent" || session.autonomy === "read_only" || session.planMode === true;
}

/**
 * May a chat code block run in the bottom terminal? It is a shell command, so it gets the same
 * rails as one the agent would run: the read-only allowlist first (`readOnlyCommandDenial`),
 * then the risk classifier (`classifyCommand`). A risky command is never run silently: the
 * person confirms it with the classifier's reason (`ask`), and a read-only session refuses it
 * (`deny`) instead. Safe commands run as typed.
 */
export function checkTerminalRun(
  session: Session,
  command: string,
  codedenHome: string,
): TerminalRunCheckResponse {
  const readOnly = sessionIsReadOnly(session);
  if (readOnly) {
    const denial = readOnlyCommandDenial(command, { allowChecks: session.role === "agent" });
    if (denial) return { decision: "deny", reason: denial };
  }
  const risk = classifyCommand(command, {
    cwd: session.worktreePath ?? session.cwd,
    codedenHome,
    ...(session.branch ? { ownBranch: session.branch } : {}),
  });
  if (!risk.risky) return { decision: "allow" };
  return readOnly
    ? { decision: "deny", reason: risk.reason }
    : { decision: "ask", reason: risk.reason };
}

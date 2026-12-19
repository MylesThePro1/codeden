import type { ApprovalAction, ItemOf } from "@codeden/contracts";
import type { RiskAssessment } from "./assessment";

/**
 * What an ACP or OpenCode read-only session does with a shell command the read-only allowlist
 * lets through (`../acp/policy`, `../opencode/policy`). Allowing it outright would run reads
 * that Auto asks about: an agent's or gh's login files, SSH keys, `.env` files, a folder
 * outside the worktree. Here it asks about exactly what Auto asks about (every risky verdict),
 * as Claude's read-only sessions already do (`../claude/permissions`, `gate`). CodeDen's own
 * home and credentials are refused before this.
 */
export function readOnlyAsk(
  risk: RiskAssessment,
): { kind: "ask"; action: ApprovalAction; reason: string } | undefined {
  if (!risk.risky) return undefined;
  return { kind: "ask", action: risk.action, reason: risk.reason };
}

type ApprovalItem = ItemOf<"approval_request">;

/**
 * An approval asked in a read-only session: no "allow for the session". Nothing approved there
 * may take effect, unasked, once the level changes to Auto or Supervised, so only "allow once"
 * and "deny" are offered.
 */
export function readOnlyApproval(item: ApprovalItem, readOnly: boolean): ApprovalItem {
  if (!readOnly) return item;
  return { ...item, options: item.options.filter((option) => option !== "allow_session") };
}

/** Whether an answer may remember the approval: `allow_session` was offered and chosen. */
export function remembersApproval(item: ApprovalItem, decision: string): boolean {
  return decision === "allow_session" && item.options.includes("allow_session");
}

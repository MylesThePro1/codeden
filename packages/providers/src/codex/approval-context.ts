import type { AutonomyLevel, ItemOf, RuntimeResponse } from "@codeden/contracts";
import type { ApprovalBroker, ItemCtx } from "../approvals";
import { refusesAtUnrestricted } from "../policy/assessment";
import type { RiskAssessment, RiskContext } from "../policy/risk";
import { levelAllows } from "./policy";

export interface ApprovalContext {
  broker: ApprovalBroker;
  risk: RiskContext;
  /**
   * The session's current permission level. Under Auto and Full, requests the level allows are
   * approved by policy instead of reaching the user (§11.2). Under Unrestricted every request
   * is approved by policy or refused, never shown. Default `supervised`: ask for all.
   */
  autonomy?: () => AutonomyLevel;
  /**
   * Where a request's item goes, from the Codex thread and turn that raised it (a sub-agent's
   * requests go to its child thread).
   */
  ctx: (codexThreadId: string, turnId: string) => ItemCtx;
  /** Paths touched by a pending file change item, if known. */
  filePaths: (itemId: string) => string[] | undefined;
}

export type ApprovalItem = ItemOf<"approval_request">;

const LEVEL_NAMES: Partial<Record<AutonomyLevel, string>> = {
  full: "Full",
  unrestricted: "Unrestricted",
};

export const decisionOf = (r: RuntimeResponse) => (r.kind === "approval" ? r.decision : "cancel");

/** What CodeDen does with a request before it can reach the user. */
export type PolicyOutcome = "approved" | "refused" | "ask";

/**
 * Decide `item` by policy when the permission level allows `risk`: record it as decided by
 * policy (shown in the transcript, never waited on) and return `approved`. Under
 * Unrestricted a hard refusal is recorded and returned as `refused`: the level never asks.
 * Otherwise return `ask` and the caller asks the user, with the classifier's reason.
 */
export function policyOutcome(
  ac: ApprovalContext,
  p: { threadId: string; turnId: string },
  item: ApprovalItem,
  risk: RiskAssessment,
): PolicyOutcome {
  const autonomy = ac.autonomy?.() ?? "supervised";
  if (autonomy === "unrestricted") {
    if (refusesAtUnrestricted(risk)) {
      ac.broker.record(ac.ctx(p.threadId, p.turnId), {
        ...item,
        status: "declined",
        reason: `Refused at Unrestricted: ${risk.risky ? risk.reason : "the action could not be read"}`,
        decision: "deny",
        decidedBy: "policy",
      });
      return "refused";
    }
    const reason = `No ask at Unrestricted: ${risk.risky ? risk.reason : "ordinary action"}`;
    ac.broker.record(ac.ctx(p.threadId, p.turnId), {
      ...item,
      status: "completed",
      reason,
      decision: "allow_once",
      decidedBy: "policy",
      autoApproved: { level: autonomy, reason },
    });
    return "approved";
  }
  if (!levelAllows(autonomy, risk)) return "ask";
  ac.broker.record(ac.ctx(p.threadId, p.turnId), {
    ...item,
    status: "completed",
    reason: `Allowed by the ${LEVEL_NAMES[autonomy] ?? "Auto"} permission level`,
    decision: "allow_once",
    decidedBy: "policy",
  });
  return "approved";
}

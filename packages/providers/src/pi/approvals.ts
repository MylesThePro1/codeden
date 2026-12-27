import { approvalItem } from "../acp/approvals";
import type { AcpPolicy } from "../acp/policy";
import type { PreToolGate } from "../adapter";
import type { ApprovalBroker, ItemCtx } from "../approvals";
import type { PiApprovalAnswer } from "./extension";
import { mcpTarget, type PiToolCall, toolItemId, toolStateOf } from "./items";

export interface PiApprovalDeps {
  broker: ApprovalBroker;
  policy: AcpPolicy;
  /** The worktree, for the card's paths and the policy's judgement. */
  cwd: string;
  mcpServers: readonly string[];
  /** CodeDen's own MCP servers, whose tools run without asking. */
  trustedServers: readonly string[];
  /** The turn the call belongs to; absent means nothing can wait for an answer. */
  ctx: ItemCtx | undefined;
  /** The project's `pre_tool` hooks. */
  preTool?: PreToolGate;
  /** Ends a running hook when the turn is interrupted. */
  signal?: AbortSignal;
  /** Tells the user about a hook that could not answer. */
  warn?: (message: string) => void;
}

const ALLOW: PiApprovalAnswer = { decision: "allow_once" };

/**
 * Decide one tool call Pi's gate reports (§11.2). Pi has no permission system of its own: the gate
 * (`./extension`) sends every call to CodeDen before it runs, and this applies the same classifier
 * and levels as the other providers, so a level change reaches the next call. Approved calls show
 * in the transcript as decided by the policy; a call that needs the user becomes an
 * `approval_request` and the gate waits for `respond`. A denial's reason goes back to Pi, which
 * hands it to the model instead of running the tool.
 */
export async function decideToolCall(
  call: PiToolCall,
  deps: PiApprovalDeps,
): Promise<PiApprovalAnswer> {
  const state = toolStateOf(call, deps.mcpServers);
  let decision = deps.policy.decide(state);
  // Hooks only ever add a refusal, and run no command for a call that is already refused.
  if (deps.preTool && decision.kind !== "deny" && deps.policy.level !== "read_only") {
    const verdict = await deps.preTool({ toolName: call.toolName, input: call.input }, deps.signal);
    for (const message of verdict.warnings) deps.warn?.(message);
    // Decided again: the permission level may have been tightened while a hook ran.
    decision = verdict.blocked
      ? { kind: "deny", message: verdict.blocked }
      : deps.policy.decide(state);
  }
  const item = approvalItem(state, decision, deps, toolItemId(call.toolCallId));
  if (decision.kind === "allow") {
    if (deps.ctx && !isTrustedCall(call, deps)) {
      deps.broker.record(deps.ctx, {
        ...item,
        status: "completed",
        reason: `Allowed by the ${levelName(deps.policy.level)} permission level`,
        decision: "allow_once",
        decidedBy: "policy",
      });
    }
    return ALLOW;
  }
  if (decision.kind === "deny") {
    if (deps.ctx) {
      deps.broker.record(deps.ctx, {
        ...item,
        status: "declined",
        reason: decision.message,
        decision: "deny",
        decidedBy: "policy",
      });
    }
    return { decision: "deny", reason: decision.message };
  }
  if (!deps.ctx) {
    return { decision: "deny", reason: "No turn is running to answer the approval request" };
  }
  const response = await deps.broker.request(deps.ctx, item);
  if (response.kind === "approval" && response.decision !== "deny") {
    if (response.decision === "allow_session") deps.policy.allowForSession(state);
    return ALLOW;
  }
  if (response.kind === "approval") {
    return {
      decision: "deny",
      reason: response.message || "The user declined this tool call",
    };
  }
  return { decision: "deny", reason: "The session is stopping" };
}

/** A trusted call: a tool of CodeDen's own MCP server, recognised by the name Pi assigned. */
function isTrustedCall(call: PiToolCall, deps: PiApprovalDeps): boolean {
  const mcp = mcpTarget(call.toolName, deps.mcpServers);
  return mcp !== undefined && deps.trustedServers.includes(mcp.server);
}

function levelName(level: string): string {
  if (level === "full") return "Full";
  if (level === "supervised") return "Supervised";
  return level === "read_only" ? "Read-only" : "Auto";
}
